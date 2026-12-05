// SPDX-License-Identifier: MPL-2.0

import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { timeFs } from "./wave-time";
import { readVcsWaveSignalList } from "./vcs-wave-signal-list";
import { splitHdlPath } from "./hdl-path";
import type { TraceDirection } from "./rtl-trace";

type Site = {
  instance: string;
  reportedFile: string;
  file?: string;
  line: number;
  count: number;
  passThrough: boolean;
  statement: string;
};

export type VhdlTraceReport = {
  signal: string;
  direction: TraceDirection;
  provider: "verdiKdb";
  sites: Site[];
  active?: VhdlActiveTrace;
};

export type VhdlTracePosition = { tick: string; changeOrder?: number };

export type VhdlActiveTrace = {
  cursorTick: string;
  waveformTick?: string;
  changeOrder?: number;
  value?: string;
  source?: Pick<Site, "instance" | "reportedFile" | "file" | "line">;
  issue?: string;
  behavior?: VhdlBehaviorTrace;
};

const behaviorGroups = ["fanin", "control", "data", "activeValue"] as const;
type BehaviorMarker = {
  tick: string;
  status?: "verified" | "multipleChanges" | "notRecorded" | "outsideRecording" | "timeUnitMismatch";
  value?: string;
};

type BehaviorSignal = {
  reportedPath: string;
  signal?: string;
  recordedTick?: string;
  cursorValue?: string;
  markers?: BehaviorMarker[];
};
export type VhdlBehaviorTrace = {
  groups: Record<(typeof behaviorGroups)[number], BehaviorSignal[]>;
  unavailable: (typeof behaviorGroups)[number][];
  markerScale?: string;
  markerIssue?: string;
};

type ActiveRequest = VhdlActiveTrace & { timeFs?: string };

export function selectVhdlSameTickValue(values: readonly string[], changeOrder: number) {
  if (!Number.isSafeInteger(changeOrder) || changeOrder < 1) return undefined;
  let previous: string | undefined;
  let order = 0;
  for (const value of values) {
    if (value === previous) continue;
    previous = value;
    if (++order === changeOrder) return value;
  }
  return undefined;
}

function parseActiveTrace(text: string, request: ActiveRequest): VhdlActiveTrace {
  const [cursorTick, unit, result, ...location] = text.trimEnd().split("\n").map(value =>
    Buffer.from(value, "hex").toString("utf8"));
  const evidence = {
    cursorTick: request.cursorTick,
    waveformTick: request.waveformTick,
    changeOrder: request.changeOrder,
    value: request.value,
  };
  let matched = false;
  try {
    matched = unit === "1fs" && timeFs(cursorTick, 1n) === request.timeFs;
  } catch { /* Unsupported native cursor spelling or precision. */ }
  if (!matched) return { ...evidence, issue: "Verdi did not confirm the requested cursor time." };
  if (result === "none") return { ...evidence, issue: "Verdi returned no active driver source." };
  const [instance, reportedFile, rawLine] = location;
  const line = Number(rawLine);
  if (result !== "source" || location.length !== 3 || !instance || !reportedFile || !Number.isSafeInteger(line) || line < 1)
    return { ...evidence, issue: "Verdi returned an unsupported active-driver result." };
  return { ...evidence, source: { instance, reportedFile, line } };
}

export function parseBehaviorTrace(text: string, session?: string): VhdlBehaviorTrace {
  const lines = text.trimEnd().split("\n");
  const markerScale = lines.shift();
  const groups = {} as VhdlBehaviorTrace["groups"];
  const unavailable: VhdlBehaviorTrace["unavailable"] = [];
  const rows: { path?: string; options?: string }[] = [];
  if (session) readVcsWaveSignalList(session, row => rows.push(row));
  const evidence: VhdlBehaviorTrace = { groups, unavailable, markerScale };
  if (!session) evidence.markerIssue = "Verdi did not export the Behavior Trace signal session.";
  for (const group of behaviorGroups) {
    const header = lines.shift();
    groups[group] = [];
    if (header === "-1") {
      unavailable.push(group);
      continue;
    }
    const match = /^(\d+) (\d+)$/.exec(header ?? "");
    if (!match) throw Error("Invalid Verdi Behavior Trace signal group.");
    const offset = Number(match[1]);
    const count = Number(match[2]);
    if (!Number.isSafeInteger(offset) || count > 512 || lines.length < count)
      throw Error("Invalid Verdi Behavior Trace signal group.");
    groups[group] = lines.splice(0, count).map((value, index) => {
      const reportedPath = Buffer.from(value, "hex").toString("utf8");
      const row = rows[offset + index];
      if (!session) return { reportedPath };
      // Match every displayed row before carrying its saved transition marker forward.
      if (row?.path !== splitHdlPath(reportedPath, "/").join(".")) {
        evidence.markerIssue = "Saved Behavior Trace rows differ from the displayed signal list.";
        return { reportedPath };
      }
      const option = /(?:^|\s)-tri\s+(\d+)\s+\{([^}]*)\}/.exec(row.options ?? "");
      if (!option) return { reportedPath };
      const ticks = option[2].trim().split(/\s+/);
      if (ticks.length !== Number(option[1]) || !ticks.every(tick => /^\d{1,20}$/.test(tick))) {
        evidence.markerIssue = "Verdi returned an unsupported transition marker.";
        return { reportedPath };
      }
      return { reportedPath, markers: [...new Set(ticks)].map(tick => ({ tick })) };
    });
  }
  if (lines.length) throw Error("Unexpected entries in the Verdi Behavior Trace report.");
  return evidence;
}

export function parseVhdlTraceReport(text: string, signal: string, direction: TraceDirection): VhdlTraceReport {
  const [header, ...lines] = text.trimEnd().split(/\r?\n/);
  if (header.trim() !== signal) throw Error("Verdi trace report identifies a different signal.");
  const sites: Site[] = [];
  const trace = { signal, direction, provider: "verdiKdb" as const, sites };
  const name = direction === "drivers" ? "driver" : "load";
  if (lines.length === 1 && lines[0].trim() === "Cannot find any " + name + " results.") return trace;
  const marker = direction === "drivers" ? "D" : "L";
  const row = new RegExp("^\\s*(\\*)?<([0-9]*)" + marker + ">\\s+(.+?)\\(([0-9]+)\\):\\s+(.*)$");
  const summary = /^(\d+) (driver|load)( pass-through)?\(s\)$/;
  const totals = (items: Site[]) => [false, true].map(pass =>
    items.reduce((sum, site) => sum + (site.passThrough === pass ? site.count : 0), 0));
  let pending: Site[] = [];
  let done = false;
  for (const line of lines) {
    if (!line.trim()) continue;
    if (done) throw Error("Unexpected text after Verdi trace totals.");
    const match = row.exec(line);
    if (match) {
      const [, direct, multiplicity, reportedFile, location, statement] = match;
      const count = Number(multiplicity || 1);
      const sourceLine = Number(location);
      if (!Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(sourceLine) || sourceLine < 1)
        throw Error("Invalid Verdi trace location.");
      pending.push({ instance: "", reportedFile, line: sourceLine, count, passThrough: !direct, statement });
      continue;
    }
    const section = /^\s*\*?(\S+)\s+:\s+(\d+ .*)$/.exec(line);
    if (!section) throw Error("Unrecognized Verdi trace report row.");
    const [, instance, counts] = section;
    const entries = counts.split(/,\s*/).map(value => summary.exec(value.trim()));
    const expected = [false, true].map(pass => entries.find(value => Boolean(value?.[3]) === pass)?.[1] ?? "0");
    const total = instance === "Total";
    if (entries.some(value => !value || value[2] !== name) ||
        totals(total ? sites : pending).some((value, index) => String(value) !== expected[index]) ||
        (total ? pending.length > 0 : pending.length === 0))
      throw Error("Inconsistent Verdi trace site counts.");
    if (total) {
      done = true;
    } else {
      for (const site of pending) sites.push({ ...site, instance });
      pending = [];
    }
  }
  if (!done) throw Error("Incomplete Verdi trace report.");
  return trace;
}

export async function queryVhdlTrace(
  database: string, signals: string[], direction: TraceDirection,
  verdiHome: string | undefined, operation: AbortSignal,
  active?: { waveform: string; requests: (ActiveRequest | undefined)[] },
) {
  operation.throwIfAborted();
  if (!signals.length || signals.length > 32 || signals.some(name => !name.length || name.length > 4096 || /[\r\n\0]/.test(name)))
    throw Error("Specify 1–32 VHDL trace signal paths.");
  const directory = await mkdtemp(join(tmpdir(), "wave-verdi-trace-"));
  try {
    const command = direction === "drivers" ? "npiSrcTraceDriver" : "npiSrcTraceLoad";
    const script = join(directory, "trace.tcl");
    const tclWord = (value: string) => "[encoding convertfrom utf-8 [binary format H* " +
      Buffer.from(value).toString("hex") + "]]";
    const needsActive = active?.requests.some(request => request?.timeFs !== undefined);
    const commands = needsActive ? [
      "set activeReady [expr {[wvSetWindowTimeUnit 1 fs] == 1}]",
      "srcSetPreference -traceActiveSnapTransition on",
      "srcSetPreference -traceActiveShowInactive off",
      "proc writeBehaviorGroup {out ready args} {",
      "  set before [wvGetDisplaySignals -all]",
      "  if {!$ready || [catch {uplevel 1 $args} status] || $status ne {1}} { puts $out -1; return }",
      "  set after [wvGetDisplaySignals -all]",
      "  set first [llength $before]",
      "  if {$first > [llength $after] || [lrange $after 0 [expr {$first - 1}]] ne $before} { puts $out -1; return }",
      "  set added [lrange $after $first end]",
      "  if {[llength $added] > 512} { puts $out -1; return }",
      "  puts $out [list $first [llength $added]]",
      "  foreach row $added { binary scan [encoding convertto utf-8 $row] H* hex; puts $out $hex }",
      "}",
    ] : [];
    if (needsActive) {
      const scopes = [...new Set(signals.map(signal => signal.split(".")[0]))];
      const scopeWords = scopes.map(scope => tclWord(scope)).join(" ");
      commands.push("set behaviorReady 0",
        "if {$activeReady && ![catch {tfgBehaviorAnalysis -scope [list " + scopeWords +
          "]} status] && $status eq {1}} { set behaviorReady 1 }");
    }
    for (const [index, name] of signals.entries()) {
      const endpoint = tclWord(name);
      commands.push("if {[" + command + " " + endpoint + " -output trace-" + index + ".txt] != 1} { exit 2 }");
      const time = active?.requests[index]?.timeFs;
      if (time === undefined) continue;
      if (!/^\d{1,40}$/.test(time)) throw Error("Invalid active trace time.");
      commands.push(
        "set cursor { }",
        "set result error",
        "if {$activeReady && [wvSetCursor " + time + "] == 1} {",
        "  set cursor [wvGetCursor]",
        "  if {[catch {srcActiveTrace " + endpoint + "} site] == 0} {",
        "    if {$site eq {0}} { set result none } elseif {[llength $site] == 3} { set result source }",
        "  }",
        "}",
        "set out [open active-" + index + ".txt w]",
        "set fields [list [lindex $cursor 1] [lindex $cursor 3] $result]",
        "if {$result eq {source}} { set fields [concat $fields $site] }",
        "foreach field $fields { binary scan [encoding convertto utf-8 $field] H* hex; puts $out $hex }",
        "close $out",
        "set ref " + endpoint + "#" + time,
        "set out [open behavior-" + index + ".txt w]",
        "puts $out [wvGetFileTimeUnit]",
        "writeBehaviorGroup $out $behaviorReady tfgNWNodeDisplayFaninSignal $ref -active",
        "writeBehaviorGroup $out $behaviorReady tfgNWNodeDisplayCtrl $ref",
        "writeBehaviorGroup $out $behaviorReady tfgNWNodeDisplayDP $ref",
        "writeBehaviorGroup $out $behaviorReady tfgNWNodeDisplayTraceActive $ref -mode signal -stopLevel 8",
        "close $out",
        "if {$behaviorReady} { wvSaveSignal behavior-" + index + ".sav }",
      );
    }
    await writeFile(script, commands.concat("exit").join("\n") + "\n", { mode: 0o600 });
    const binary = verdiHome ? join(verdiHome, "bin", "verdi") : "verdi";
    try {
      await promisify(execFile)(binary, ["-batch", "-nologo", "-dbdir", database,
        ...(needsActive && active ? ["-ssf", active.waveform] : []), "-play", script], {
        cwd: directory, signal: operation, timeout: 120_000, maxBuffer: 4 * 1024 * 1024,
        env: verdiHome ? { ...process.env, VERDI_HOME: verdiHome } : process.env,
      });
    } catch (error) {
      operation.throwIfAborted();
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        throw Error("VHDL source tracing requires Verdi. Set waveWorkbench.verdiHome.");
      throw Error("Verdi batch source trace failed.", { cause: error });
    }
    const reports: VhdlTraceReport[] = [];
    for (const [index, signal] of signals.entries()) {
      const file = join(directory, "trace-" + index + ".txt");
      const info = await stat(file);
      if (!info.isFile() || info.size > 4 * 1024 * 1024) throw Error("Invalid Verdi trace report size.");
      const report = parseVhdlTraceReport(await readFile(file, { encoding: "utf8", signal: operation }), signal, direction);
      const request = active?.requests[index];
      if (request?.timeFs !== undefined) {
        const filename = join(directory, "active-" + index + ".txt");
        const { size } = await stat(filename);
        if (size > 64 * 1024) throw Error("Invalid Verdi active-driver report size.");
        report.active = parseActiveTrace(await readFile(filename, { encoding: "utf8", signal: operation }), request);
        if (report.active.issue !== "Verdi did not confirm the requested cursor time.") {
          const filename = join(directory, "behavior-" + index + ".txt");
          const { size } = await stat(filename);
          if (size > 4 * 1024 * 1024) throw Error("Invalid Verdi Behavior Trace report size.");
          const sessionFile = join(directory, "behavior-" + index + ".sav");
          const session = await stat(sessionFile).catch(() => undefined);
          report.active.behavior = parseBehaviorTrace(
            await readFile(filename, { encoding: "utf8", signal: operation }),
            session?.isFile() && session.size <= 4 * 1024 * 1024
              ? await readFile(sessionFile, { encoding: "utf8", signal: operation }) : undefined,
          );
        }
      } else if (request) {
        report.active = request;
      }
      reports.push(report);
    }
    return reports;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

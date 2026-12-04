// SPDX-License-Identifier: MPL-2.0

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import { parseLiveLaunch } from "./rtl-live-trace";
import { vcsDesignScope } from "./shared/live-wave";
import { timeFs as parseTimeToFs } from "./wave-time";
import { uvmFactoryCreationMethods } from "./verification-uvm-history";
import { addVcsRecordFields, readOriginalSolverObject, readSolverDistribution, readSolverPartitions, readSolverVariableLocation, readSolverVariables, readTemporarySolverConstraints, readVcsAggregate, readVcsPackedMemberType, solverPackedColumnType, splitVcsPackedStruct, type SolverPackedLayout, type SolverPackedMember } from "./vcs-solver-distribution";

export type VcsSolverObjectComparison = {
  object: string;
  failed: boolean;
  originalPartitions?: ReturnType<typeof readSolverPartitions>;
  fields: { name: string; original?: string | null; before?: string | null; after?: string | null; originalEqual?: boolean }[];
};

// Commands are parsed both as the braced catch body and as Tcl command words.
const quote = (text: string) => '"' + text.replace(/[\\$"[\]{}]/g, "\\$&") + '"';
const time = /^\d{1,30}(?:\.\d{1,15})?(?:fs|ps|ns|us|ms|s)$/;
const signalPath = /^[\w$.[\]-]+$/;
export const vcsForceValue = /^(?:-?\d[\d_]*|'[01xz]|(?:\d{1,6})?'[sS]?(?:[bB][01xz?_]+|[oO][0-7xz?_]+|[dD][0-9xz?_]+|[hH][0-9a-fxz?_]+))$/i;
export const vcsDebugReal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
export const vcsDebugString = /^"(?:[^"\\\x00-\x1f]|\\["\\nrt])*"$/u;
const forcePath = /^[\w$.[\]-]+(?:\[-?\d+:-?\d+\])?$/;
const readPath = /^(?:[\w$.[\]-]+|[\w$]+(?:\[(?:-?\d+|"(?:[^"\\\r\n\0]|\\[^\r\n\0])*")\]|\.[\w$]+)+)$/;
const waveKinds = /^(bits|string|reference|real|collection|collection-vpi|collection-vpi-real)$/;
const readRealVpi = String.raw`call [format {%s("%s","%s")} {$wave_workbench_read_real} [binary encode hex [encoding convertto utf-8 $path]] $tag]`;
const readCollectionVpi = String.raw`call [format {%s("%s","%s")} {$wave_workbench_collection_member} [binary encode hex [encoding convertto utf-8 $path]] $tag]`;
const collectionValue = "(?:s(?:[0-9a-f]{2})*|[hr][0-9a-f]{16}|a[0-9a-fnprs=;?!]*|null|\\?)";
const collectionMonitor = (task: "watch" | "unwatch" | "pin" | "watch_reference" | "pin_reference", path: string, tag: string) =>
  "call " + quote('$wave_workbench_collection_' + task + '("' + Buffer.from(path).toString("hex") + '","' + tag + '")');
// Return a single wire-protocol token even for empty strings and whitespace.
const waveValueTcl = String.raw`apply {{path kind width} {
  if {$kind in {string collection}} {
    if {![catch {get $path -radix binary} value] && [string length $value] <= 8192} {
      return "s[binary encode hex [encoding convertto utf-8 $value]]"
    };
    return "?"
  };
  if {$kind eq "reference"} {
    if {![catch {get $path.m_inst_id -radix decimal} id] && [regexp {^[0-9]{1,16}$} $id]} {
      return "o$id"
    };
    if {![catch {get $path -radix decimal} value] && $value eq "null"} {
      return "null"
    };
    return "?"
  };
  if {![catch {get $path -radix binary} bits] && [regexp {^'b([01xXzZ]+)$} $bits -> digits] &&
      ($width eq {} || [string length $digits] == $width)} {return [string tolower $digits]};
  if {$width eq {}} {return "?"};
  return [string repeat x $width]
}}`.replace(/\n\s*/g, " ");
export const isVcsReadPath = (value: string) => readPath.test(value);
const routinePath = /^(?=.*\w)[\w$.[\]:\\ -]+$/;
export const vcsFactoryClass = /^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)::([A-Za-z_$][\w$]*)$/;
const objectRoutinePath = new RegExp(routinePath.source + "|" + readPath.source);
const qualifiedObjectId = /^[^\0\r\n{}]+ @\d+$/;
const objectConstructorPath = /^(?=.*\w)[\w$.[\]:\\ #(),-]+$/;
const constructorScope = /^([\w$.\[\]-]+)\.\\([\w$]+(?:#\(-?\d+\))?)::new $/;
const svCommentsAndStrings = String.raw`/\*.*?\*/|//[^\n]*|"(?:\\.|[^"\\])*"`;

const vcsClassDefinition = String.raw`{{constructor} {
  if {![regexp {^(.+)\.\\([^ ]+)::new $} $constructor -> owner name]} { return {} };
  set selector [format "%s::%s" $owner $name];
  if {[string first "#" $name] >= 0} {
    set selector [format {%s.\%s } $owner $name]
  };
  if {[catch {show $selector -type -where} info] || [lindex $info 1] ne "ClassDefn"} { return {} };
  return [lindex $info 2]
}}`.replaceAll("\n", " ");

const vcsQualifiedBase = String.raw`{{location baseName} {
  lassign $location file line;
  if {![string is integer -strict $line] || $line <= 0 || ![file isfile $file]} { return {} };
  set source [open $file r];
  try {
    for {set number 1} {$number < $line} {incr number} {
      if {[gets $source text] < 0} {return {}}
    };
    set header {};
    set code {};
    for {set count 0} {$count < 32 && [gets $source text] >= 0} {incr count} {
      append header $text "\n";
      set code [regsub -all {${svCommentsAndStrings}} $header " "];
      if {[string first ";" $code] >= 0} { break }
    };
    set header [lindex [split $code ";"] 0];
    if {[regexp {^\s*(?:virtual\s+)?class\s+.*?\mextends\M\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*::\s*([a-zA-Z_$][a-zA-Z0-9_$]*)} $header -> owner name] &&
        $name eq [lindex [split $baseName "#"] 0]} { return $owner };
    return {}
  } finally {
    close $source
  }
}}`.replaceAll("\n", " ");

const vcsDeclarationPackage = String.raw`{{location} {
  lassign $location file line;
  if {![string is integer -strict $line] || $line <= 0 || ![file isfile $file]} { return {} };
  set source [open $file r];
  try {
    set prefix {};
    for {set number 1} {$number <= $line && [gets $source text] >= 0} {incr number} {
      append prefix $text "\n"
    };
    set code [regsub -all {${svCommentsAndStrings}} $prefix " "];
    set package {};
    foreach {token name} [regexp -all -inline {\m(?:package\s+(?:(?:automatic|static)\s+)?([a-zA-Z_$][a-zA-Z0-9_$]*)\s*;|endpackage\M)} $code] {
      set package $name
    };
    return $package
  } finally {
    close $source
  }
}}`.replaceAll("\n", " ");

function objectConstructor(objectId: string) {
  const match = /^\\([\w$.\[\]-]+)::([\w$]+(?:#\(-?\d+\))?) @\d+$/.exec(objectId);
  if (!match) return;
  const [, scope, className] = match;
  const stackName = scope + ".\\" + className + "::new";
  // VCS uses the specialization name without the scope to set this breakpoint.
  const routine = className.includes("#") ? className + "::new" : stackName + " ";
  return { routine, stackName };
}
const solverField = /^[A-Za-z_][\w$]*(?:\[-?\d+\]|\.[A-Za-z_][\w$]*)*$/;
const solverSizeSuffix = ".size()";
const solverVariable = /^[A-Za-z_][\w$.[\]-]*(?:\.size\(\))?$/;
const sourcePath = /^[^\0\r\n{}]+$/;
const maxCheckpointDepth = 50;

export function isVcsCheckpointDepth(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 2 && value <= maxCheckpointDepth;
}

export class VcsUcliExited extends Error {
  constructor(readonly code: number | null, readonly signal: NodeJS.Signals | null) {
    super("VCS UCLI exited (" + (signal ?? code) + ").");
  }
}

function hitPolicy(value: unknown) {
  if (value === undefined || value === "") return;
  const match = typeof value === "string" && /^\s*(>=|==|%)?\s*(\d{1,10})\s*$/.exec(value);
  const count = match ? Number(match[2]) : 0;
  if (count < 1 || count > 0x7fffffff)
    throw Error("Use a positive VCS hit count up to 2147483647, >= N or % N.");
  const mode = match && match[1];
  return { count, skip: count - 1, once: mode !== ">=" && mode !== "%", periodic: mode === "%" && count > 1 };
}

// VCS leaves Tcl debugger state in place when the HDL state moves backward.
// Keep native tick positions here so restoring a count needs no per-hit I/O to Node.
const breakpointTimeline = String.raw`
proc ww_count_hit {id} {
  global ww_breakpoint_hits ww_breakpoint_ticks ww_breakpoint_gap;
  incr ww_breakpoint_hits($id);
  if {[info exists ww_breakpoint_ticks($id)] && ![info exists ww_breakpoint_gap($id)]} {
    if {[regexp -line {^time:\s+([0-9]+)\s*$} [senv] _ tick]} {
      lappend ww_breakpoint_ticks($id) $tick;
    } else {
      unset ww_breakpoint_ticks($id);
    };
  };
};
proc ww_counts_before {tick atStart} {
  global ww_breakpoint_ticks ww_breakpoint_gap;
  set counts {};
  foreach id [array names ww_breakpoint_ticks] {
    if {[info exists ww_breakpoint_gap($id)]} {
      set gap $ww_breakpoint_gap($id);
      if {$tick > $gap || ($tick == $gap && !$atStart)} { continue; };
      unset ww_breakpoint_gap($id);
    };
    set ticks $ww_breakpoint_ticks($id);
    set lo 0;
    set hi [llength $ticks];
    while {$lo < $hi} {
      set mid [expr {($lo + $hi) / 2}];
      if {[lindex $ticks $mid] < $tick} {
        set lo [expr {$mid + 1}];
      } else {
        set hi $mid;
      };
    };
    if {!$atStart && [lindex $ticks $lo] eq $tick} {
      set ww_breakpoint_gap($id) $tick;
      set ww_breakpoint_ticks($id) [lrange $ticks 0 [expr {$lo - 1}]];
    } else {
      lappend counts $id $lo;
    };
  };
  return $counts;
};
proc ww_checkpoint_counts {} {
  global ww_breakpoint_hits ww_breakpoint_gap;
  set counts {};
  foreach {id hits} [array get ww_breakpoint_hits] {
    if {![info exists ww_breakpoint_gap($id)]} { lappend counts $id $hits; };
  };
  return $counts;
};
proc ww_mark_count_gap {tick} {
  global ww_breakpoint_hits ww_breakpoint_gap;
  foreach id [array names ww_breakpoint_hits] {
    if {![info exists ww_breakpoint_gap($id)] || $tick < $ww_breakpoint_gap($id)} {
      set ww_breakpoint_gap($id) $tick;
    };
  };
};
proc ww_save_timeline {checkpoint} {
  global ww_breakpoint_ticks ww_breakpoint_gap ww_saved_ticks;
  foreach {id ticks} [array get ww_breakpoint_ticks] {
    if {![info exists ww_breakpoint_gap($id)]} { set ww_saved_ticks($checkpoint,$id) $ticks; };
  };
  return {};
};
proc ww_load_timeline {checkpoint id} {
  global ww_breakpoint_ticks ww_saved_ticks;
  if {[info exists ww_saved_ticks($checkpoint,$id)]} {
    set ww_breakpoint_ticks($id) $ww_saved_ticks($checkpoint,$id);
  };
  return {};
};
proc ww_restore_count {id hits} {
  global ww_breakpoint_hits ww_breakpoint_ticks ww_breakpoint_gap;
  if {$hits == 0} {
    set ww_breakpoint_ticks($id) {};
  } elseif {[info exists ww_breakpoint_ticks($id)]} {
    if {[llength $ww_breakpoint_ticks($id)] < $hits} {
      unset ww_breakpoint_ticks($id);
    } else {
      set ww_breakpoint_ticks($id) [lrange $ww_breakpoint_ticks($id) 0 [expr {$hits - 1}]];
    };
  };
  unset -nocomplain ww_breakpoint_gap($id);
  set ww_breakpoint_hits($id) $hits;
}`.replace(/\n\s*/g, " ").trim();

function breakpointLogCommand(message: string, prefix: string) {
  const commands = ["set ww_log " + quote(prefix)];
  const placeholders = [...message.matchAll(/\{([^{}]+)\}/g)];
  if (placeholders.some(([, field]) => field === "$tick" || field === "$instance")) {
    commands.push("set ww_state [senv]");
  }
  let offset = 0;
  for (const match of placeholders) {
    const [placeholder, field] = match;
    commands.push("append ww_log " + quote(message.slice(offset, match.index)));
    offset = match.index + placeholder.length;
    if (field === "$tick" || field === "$instance") {
      const property = field === "$tick" ? "time" : "activeScope";
      commands.push(
        "if {[regexp -line {^" + property + ":\\s+(\\S+)} $ww_state _ ww_value]}" +
          " {append ww_log $ww_value} else {append ww_log unavailable}",
      );
    } else if (signalPath.test(field)) {
      commands.push(
        "if {[catch {get " + quote(field) + " -radix binary} ww_value] || [regexp {[\\r\\n]} $ww_value]}" +
          " {append ww_log " + quote(placeholder) + "} else {append ww_log $ww_value}",
      );
    } else {
      commands.push("append ww_log " + quote(placeholder));
    }
  }
  commands.push("append ww_log " + quote(message.slice(offset)), "puts $ww_log", "flush stdout");
  return commands.join("; ");
}

const actions = {
  stack: "stack",
  threads: "thread -all",
  checkpoints: "checkpoint -list",
  position: "senv",
  activeScope: "scope -active",
} as const;

type CountedBreakpoint = {
  observer: string;
  policy: NonNullable<ReturnType<typeof hitPolicy>>;
};
export type VcsCheckpointCounts = ReadonlyMap<CountedBreakpoint, bigint | undefined>;

export class VcsUcliSession {
  private readonly countedBreakpoints = new Map<string, CountedBreakpoint>();
  private readonly logPrefix = "WW_UCLI_LOG_" + randomUUID() + " ";
  private readonly sequencePrefix = "WW_UCLI_SEQUENCE_" + randomUUID() + " ";
  private readonly sequenceProbeIds = new Set<string>();
  private readonly factoryPrefix = "WW_UCLI_FACTORY_" + randomUUID() + " ";
  private readonly factoryProbeIds = new Set<string>();
  private child?: ChildProcessWithoutNullStreams;
  private processClosed?: Promise<void>;
  private readonly fieldWavePrefix = "WW_VCS_FIELD_" + randomUUID() + " ";
  private readonly fieldProbeIds = new Set<string>();
  private closing?: Promise<boolean>;
  private reverse = false;
  private processGroup = false;
  private solverActive = false;
  private objectBrowseQueryReady = false;
  private commands = new Set<string>();
  private pending?: {
    marker: string;
    lines: string[];
    bytes: number;
    interruptible: boolean;
    interrupted?: boolean;
    finish: (result: string | Error) => void;
  };

  constructor(
    private readonly root: string,
    private readonly emitLog?: (message: string) => void,
    private readonly emitSequence?: (message: string) => void,
    private readonly emitField?: (message: string) => void,
    private readonly emitFactory?: (message: string) => void,
  ) {}

  async invoke(args: Record<string, unknown>, operation: AbortSignal) {
    operation.throwIfAborted();
    const { action } = args;
    if (action === "close") {
      await this.close();
      return { closed: true };
    }
    if (action === "open") {
      if (this.closing) await this.closing;
      operation.throwIfAborted();
      if (this.child) throw Error("Close the current VCS UCLI session first.");
      if (typeof args.program !== "string" || !args.program)
        throw Error("Select the VCS simv executable.");
      const { workingDirectory, plusargs } = parseLiveLaunch({
        workingDirectory: args.cwd,
        plusargs: args.plusargs,
      });
      if (args.forceList !== undefined && typeof args.forceList !== "boolean")
        throw Error("Specify whether to enable the VCS force list.");
      const checkpoint = args.checkpointPath;
      if (checkpoint !== undefined &&
          (typeof checkpoint !== "string" || !sourcePath.test(checkpoint)))
        throw Error("Invalid VCS saved-state path.");
      let startup: { directory: string; filename: string; ready: string } | undefined;
      if (typeof checkpoint === "string") {
        const file = resolve(this.root, checkpoint);
        if (!(await stat(file)).isFile() || !sourcePath.test(file))
          throw Error("Invalid VCS saved-state file.");
        const directory = await mkdtemp(resolve(tmpdir(), "wave-vcs-restore-"));
        startup = { directory, filename: resolve(directory, "restore.tcl"), ready: "WW_RESTORED_" + randomUUID() };
        try {
          await writeFile(startup.filename, [
            `if {[catch {restore ${quote(file)}} message]} {puts stderr $message; quit}`,
            `puts "${startup.ready}"`,
            "flush stdout",
          ].join("\n") + "\n", { flag: "wx", mode: 0o600 });
          operation.throwIfAborted();
        } catch (error) {
          await rm(directory, { recursive: true, force: true });
          throw error;
        }
      }
      this.processGroup =
        args.interruptible === true && process.platform !== "win32";
      const child = spawn(
        resolve(this.root, args.program),
        [
          ...(args.reverse === true ? ["-ucli2Proc"] : []),
          "-ucli",
          ...(args.forceList === true ? ["-force_list"] : []),
          ...(startup ? ["-do", startup.filename] : []),
          ...(plusargs ?? []),
        ],
        {
          cwd: resolve(this.root, workingDirectory ?? "."),
          windowsHide: true,
          stdio: "pipe",
          detached: this.processGroup,
          env: { ...process.env, WAVE_WORKBENCH_VPI_LIVE: "0" },
        },
      );
      this.child = child;
      this.processClosed = new Promise(resolve => child.once("close", () => resolve()));
      const fail = (error: Error) => {
        if (this.child !== child) return;
        this.pending?.finish(error);
      };
      child.once("close", () => {
        if (this.child === child) this.child = undefined;
      });
      child.on("error", fail);
      child.stdin.on("error", fail);
      child.on("exit", (code, signal) => fail(new VcsUcliExited(code, signal)));
      const append = (line: string) => {
        if (this.child !== child) return;
        const marker = line.replace(/^(?:(?:ucli|cstr)%\s*)+/, "");
        if (this.emitSequence && marker.startsWith(this.sequencePrefix)) {
          this.emitSequence(marker.slice(this.sequencePrefix.length));
          return;
        }
        if (marker.startsWith(this.factoryPrefix)) {
          const event = marker.slice(this.factoryPrefix.length);
          const probe = /^probe (\d+)$/.exec(event);
          if (probe) this.factoryProbeIds.add(probe[1]);
          else if (event.startsWith("discovery-unavailable "))
            this.emitLog?.("VCS could not bind the installed UVM factory " + event.slice("discovery-unavailable ".length) + ".");
          else this.emitFactory?.(event);
          return;
        }
        if (this.emitField && marker.startsWith(this.fieldWavePrefix)) {
          this.emitField(marker.slice(this.fieldWavePrefix.length));
          return;
        }
        if (this.fieldProbeIds.size) {
          const probe = /^\s*Stop point #(\d+) @ [^;]+;/.exec(marker)?.[1];
          if (probe && this.fieldProbeIds.has(probe)) return;
        }
        if (this.sequenceProbeIds.size || this.factoryProbeIds.size) {
          const probe = /^\s*Stop point #(\d+) @ [^;]+;\s*$/i.exec(marker)?.[1];
          if (probe && (this.sequenceProbeIds.has(probe) || this.factoryProbeIds.has(probe))) return;
        }
        const logpoint = marker.startsWith(this.logPrefix);
        if (logpoint && this.emitLog) {
          this.emitLog(marker.slice(this.logPrefix.length));
          return;
        }
        const request = this.pending;
        if (!request) return;
        request.bytes += Buffer.byteLength(line) + 1;
        if (request.bytes > 1024 * 1024) {
          this.dispose();
          return;
        }
        request.lines.push(logpoint ? marker.slice(this.logPrefix.length) : marker);
        // Long UCLI commands can emit a continuation prompt before the completion marker.
        const completion = marker.replace(/^(?:> )+/, "");
        if (!completion.startsWith(request.marker + " ")) return;
        const status = completion.slice(request.marker.length + 1);
        const output = request.lines.slice(0, -1).join("\n").trim();
        const [code, ...result] = status.split(" ");
        if (code !== "0" && !(request.interrupted && /\bINT-2\b/.test(output)))
          request.finish(
            Error(result.join(" ") || output || "VCS UCLI command failed."),
          );
        else
          request.finish([output, result.join(" ")].filter(Boolean).join("\n"));
      };
      createInterface({ input: child.stdout, crlfDelay: Infinity }).on(
        "line",
        append,
      );
      createInterface({ input: child.stderr, crlfDelay: Infinity }).on(
        "line",
        append,
      );
      try {
        const capabilityOutput = await this.send("info commands", operation);
        if (startup && !capabilityOutput.split("\n").includes(startup.ready))
          throw Error("VCS did not confirm saved-state restoration.");
        this.commands = new Set(capabilityOutput.split(/\s+/));
        this.reverse =
          args.reverse === true &&
          /(^|\n)on$/.test(
            await this.send("config reversedebug on", operation),
          );
        if (args.keepFuture === true &&
            (!this.reverse || !/(^|\n)on$/.test(await this.send("config keepfuture on", operation))))
          throw Error("This VCS session cannot retain future checkpoints.");
        return {
          open: true,
          ...this.status(),
          capabilityOutput,
        };
      } catch (error) {
        this.dispose();
        throw error;
      } finally {
        if (startup) await rm(startup.directory, { recursive: true, force: true });
      }
    }
    if (!this.child) throw Error("Open a VCS UCLI session first.");
    const arg = (key: string, pattern: RegExp) => {
      const value = args[key];
      if (
        typeof value !== "string" ||
        value.length > 4096 ||
        !pattern.test(value)
      )
        throw Error("Invalid UCLI " + key + ".");
      return value;
    };
    const breakpointCondition = () => args.condition === undefined
      ? ""
      : " -cond " + quote(arg("condition", /^(?=.*\S)[^\0\r\n]+$/));
    const breakpointObject = (allowSavedPair = false) => {
      if (!allowSavedPair && args.objectId !== undefined && args.objectPath !== undefined)
        throw Error("Specify one VCS breakpoint object selector.");
      const path = args.objectPath === undefined ? "" : " -object " + quote(arg("objectPath", signalPath));
      const id = args.objectId === undefined ? "" :
        " -object_id " + quote(arg("objectId", /^\d+$/.test(String(args.objectId)) ? /^\d+$/ : qualifiedObjectId));
      return path + id;
    };
    let command: string;
    switch (action) {
      case "step":
      case "next":
      case "reverseStep":
        if (action === "reverseStep" && !this.reverse)
          throw Error("Reverse step requires a reverse-enabled VCS build and runtime license.");
        command = (action === "reverseStep" ? "step -reverse" : action) +
          (args.thread === undefined ? "" : " -thread " + arg("thread", /^[1-9]\d*$/));
        break;
      case "run":
        command =
          args.duration === undefined ? "run" : "run " + arg("duration", time);
        break;
      case "forceHdlValue": {
        const path = quote(arg("path", forcePath));
        const mode = arg("mode", /^(?:freeze|deposit|release)$/);
        const at = args.at === undefined ? "" : " @" + arg("at", time);
        if (mode === "release") {
          command = at ? "force " + path + " -cancel" + at : "release " + path;
          break;
        }
        const kind = args.kind === undefined ? "integral" : arg("kind", /^(?:real|enum)$/);
        const pattern = kind === "real" ? vcsDebugReal
          : kind === "enum" ? new RegExp(vcsForceValue.source + "|^[A-Za-z_$][\\w$]*$", "i") : vcsForceValue;
        const points = args.points ?? [];
        if (!Array.isArray(points) || !points.every(point => point && typeof point.value === "string" &&
            point.value.length <= 4096 && pattern.test(point.value) &&
            typeof point.at === "string" && time.test(point.at)))
          throw Error("Invalid UCLI force waveform points.");
        const later = points.map(point => " , " + quote(point.value) + " @" + point.at).join("");
        const repeat = args.repeat === undefined ? "" : " -repeat " + arg("repeat", time);
        const cancel = args.cancel === undefined ? "" : " -cancel @" + arg("cancel", time);
        command = "force " + path + " " + quote(arg("value", pattern)) + at + later + repeat + cancel + " -" + mode;
        break;
      }
      case "findHdlForces": {
        const scope = args.scope === undefined ? "" : " -scope " + quote(arg("scope", vcsDesignScope));
        const level = args.level === undefined ? "" : " -level " + arg("level", /^\d{1,10}$/);
        command = "find_forces" + scope + level;
        break;
      }
      case "forceTargetKind": {
        const path = quote(arg("path", signalPath));
        command = String.raw`apply {{path} {
          set prefix {};
          set inDesign 0;
          foreach part [split $path .] {
            set base [lindex [split $part {[}] 0];
            set root $prefix$base;
            set selected $prefix$part;
            set rootFound [expr {![catch {show $root -type -fullname -limit 1} info] &&
                [lindex $info 2] eq $root}];
            if {$rootFound &&
                [lindex $info 1 0] in {ARRAY_DYNAMIC ARRAY_QUEUE ARRAY_ASSOC}} {
              return "WW_FORCE_TARGET collection"
            };
            if {$root ne $selected} {
              if {[catch {show $selected -type -fullname -limit 1} info] ||
                  [lindex $info 2] ne $selected} {return "WW_FORCE_TARGET unavailable"}
            } elseif {!$rootFound} {
              return "WW_FORCE_TARGET unavailable"
            };
            set type [lindex $info 1];
            set kind [lindex $type 0];
            if {$kind eq "INSTANCE"} {
              if {[lindex $type end] ni {module interface program generate genblk package}} {
                return "WW_FORCE_TARGET unavailable"
              };
              set inDesign 1
            } elseif {!$inDesign} {
              return "WW_FORCE_TARGET unavailable"
            } elseif {$kind eq "CLASS"} {
              return "WW_FORCE_TARGET object"
            };
            append prefix $part .;
          };
          return [expr {$inDesign ? "WW_FORCE_TARGET static" : "WW_FORCE_TARGET unavailable"}]
        }} ${path}`.replace(/\n\s*/g, " ");
        break;
      }
      case "readDebugValue": {
        const path = quote(arg("path", readPath));
        // VCS omits the backing type from ENUM descriptions. A zero from an
        // enum view can be a projection of an X or Z observed through another view.
        command = String.raw`apply {{path} {
          set type [lindex [show $path -type -limit 1] end];
          set kind [lindex $type 0];
          set names {};
          set dimensions {};
          if {$type in {{BASE {} real} {BASE {} shortreal} {BASE {} realtime}}} {
            set kind real;
            set format [config printrealasdouble];
            set precision [config printrealasdoubleprecision];
            try {
              config printrealasdouble on;
              config printrealasdoubleprecision 17;
              set value [get $path -radix decimal]
            } finally {
              config printrealasdoubleprecision $precision;
              config printrealasdouble $format
            }
          } elseif {$type eq {BASE {} string}} {
            set kind string;
            set value [get $path -radix binary]
          } elseif {$kind eq "ENUM"} {
            set kind enum;
            foreach element [lindex $type 2] {lappend names [lindex $element 0]};
            set value [get $path -radix binary]
          } elseif {$kind in {PACKED_STRUCT PACKED_UNION} ||
              ($kind eq "ARRAY_PACKED" && [lindex $type 3] in {PACKED_STRUCT PACKED_UNION})} {
            set originalKind $kind;
            set packedBits {{read path type remaining} {
              set kind [lindex $type 0];
              if {$kind eq "ARRAY_PACKED" && [lindex $type 3] in {PACKED_STRUCT PACKED_UNION}} {
                if {$remaining <= 0} {return {}};
                set suffixes [list {}];
                set ranges [lindex $type 2];
                if {![regexp {^(\{-?\d+ -?\d+\}[ \t]*)+$} $ranges]} {return {}};
                foreach {range first last} [regexp -all -inline {\{(-?\d+) (-?\d+)\}} $ranges] {
                  if {(abs($last - $first) + 1) * [llength $suffixes] > 512} {return {}};
                  set next {};
                  set step [expr {$first <= $last ? 1 : -1}];
                  foreach suffix $suffixes {
                    for {set i $first} {$i != $last + $step} {incr i $step} {
                      lappend next [format {%s[%s]} $suffix $i]
                    }
                  };
                  set suffixes $next
                };
                set bits {};
                set projection {};
                foreach suffix $suffixes {
                  lassign [apply $read $read $path$suffix [lrange $type 3 end] [expr {$remaining - 1}]] part projected;
                  if {$part eq {}} {return {}};
                  append bits $part;
                  append projection $projected
                };
                return [list $bits $projection]
              };
              if {$kind ni {PACKED_STRUCT PACKED_UNION}} {
                set value [get $path -radix binary];
                if {![regexp {^'b([01xXzZ]+)$} $value all bits]} {return {}};
                set canProject [expr {$kind eq "ENUM" || [lindex $type end] eq "bit"}];
                return [list [string tolower $bits] [string repeat $canProject [string length $bits]]]
              };
              set fields [lindex $type end];
              if {$remaining <= 0 || [llength $fields] > 512} {return {}};
              set bits {};
              set projection {};
              foreach field $fields {
                set name [lindex $field 0];
                if {![regexp {^[A-Za-z_$][A-Za-z0-9_$]*$} $name]} {return {}};
                set member $path.$name;
                set memberType [lindex [show $member -type -limit 1] end];
                lassign [apply $read $read $member $memberType [expr {$remaining - 1}]] part projected;
                if {$part eq {}} {return {}};
                if {$kind eq "PACKED_UNION" && $bits ne {}} {
                  if {[string length $bits] != [string length $part]} {return {}};
                  set merged {};
                  set mergedProjection {};
                  foreach a [split $bits {}] b [split $part {}] aProjected [split $projection {}] bProjected [split $projected {}] {
                    if {$a eq $b} {
                      append merged $a;
                      append mergedProjection [expr {$aProjected && $bProjected}]
                    } elseif {$a eq "0" && $aProjected && $b in {x z}} {
                      append merged $b;
                      append mergedProjection 0
                    } elseif {$b eq "0" && $bProjected && $a in {x z}} {
                      append merged $a;
                      append mergedProjection 0
                    } else {
                      return {}
                    }
                  };
                  set bits $merged;
                  set projection $mergedProjection
                } else {
                  append bits $part;
                  append projection $projected
                }
              };
              return [list $bits $projection]
            }};
            if {![catch {apply $packedBits $packedBits $path $type 8} packed] && [lindex $packed 0] ne {}} {
              set kind packed;
              if {$originalKind eq "ARRAY_PACKED"} {set dimensions [lindex $type 2]};
              set value "'b[lindex $packed 0]"
            } else {
              set kind integral;
              set value [get $path -radix binary]
            }
          } else {
            set kind integral;
            set value [get $path -radix binary]
          };
          return [format "WW_DEBUG_VALUE %s %s:%s:%s" $kind [binary encode hex [encoding convertto utf-8 $value]] [binary encode hex [encoding convertto utf-8 [join $names \n]]] [binary encode hex $dimensions]]
        }} ${path}`.replace(/\n\s*/g, " ");
        break;
      }
      case "depositDebugValue": {
        const path = quote(arg("path", readPath));
        const kind = arg("kind", /^(?:integral|real|string|enum|packed)$/);
        const pattern = kind === "string" ? vcsDebugString
          : kind === "real" ? vcsDebugReal : kind === "enum" ? new RegExp(vcsForceValue.source + "|^[A-Za-z_$][\\w$]*$", "i") : vcsForceValue;
        command = "force " + path + " " + quote(arg("value", pattern)) + " -deposit";
        break;
      }
      case "recordUvmSequenceThreads":
        return { action, output: await this.installUvmSequenceThreadProbes(operation) };
      case "recordUvmFactoryCreations":
        if (args.classes !== undefined && (!Array.isArray(args.classes) || args.classes.length > 8 ||
            !args.classes.every(name => typeof name === "string" && vcsFactoryClass.test(name))))
          throw Error("Specify up to eight VCS factory classes as scope::class.");
        return { action, output: await this.installUvmFactoryCreationProbes(operation, [...new Set<string>(args.classes as string[] | undefined)]) };
      case "stopUvmFactoryCreations":
        await this.removeFactoryCreationProbes(operation);
        return { action, output: "" };
      case "waveDesignScope": {
        const scope = quote(args.path === undefined ? "$root" : arg("path", vcsDesignScope));
        const kinds = args.portsOnly === true ? "ports"
          : args.path === undefined ? "instances" : "instances scopes ports signals variables";
        const categories = quote(arg("categories", /^(?:(?:packedmda|mda|struct) ?)*$/));
        // VCS prints adjacent range pairs without a space and can label a complex ARRAY element as BASE.
        command = `apply {{scope kinds categories} {
          if {$scope ne {$root} && [catch {show $scope -type -limit 1}]} {return "scopeUnavailable"};
          set rows {};
          set expand {{expand path description categories} {
            set description [string map [list [format {%c%c} 125 123] [format {%c %c} 125 123]] $description];
            set type [lindex $description 0];
            if {$type in {BASE VECTOR ENUM NET}} {return [list $path]};
            if {$type in {STRUCT UNION PACKED_STRUCT PACKED_UNION} && "struct" in $categories} {
              set members {};
              foreach member [lindex $description 2] {
                set memberPath "$path.[lindex $member 0]";
                set memberType [lrange $member 1 end];
                if {[llength $memberType] == 1 && ![catch {show $memberPath -type} memberRow]} {
                  set memberType [lindex $memberRow end];
                };
                lappend members {*}[apply $expand $expand $memberPath $memberType $categories];
                if {[llength $members] > 256} {return [lrange $members 0 256]};
              };
              return $members;
            };
            if {$type eq "ARRAY" && "mda" in $categories} {
              set dimensions [lindex $description 2];
            } elseif {$type eq "ARRAY_PACKED" && ("mda" in $categories || "packedmda" in $categories)} {
              set dimensions [lindex $description 2];
              set element [lrange $description 3 end];
              if {[lindex $element 0] in {PACKED_STRUCT PACKED_UNION}} {
                if {"struct" ni $categories} {return {}};
              } else {
                set dimensions [lrange $dimensions 0 end-1];
                set element {VECTOR};
              }
            } else {return {}};
            set elements [list $path];
            foreach range $dimensions {
              lassign $range first last;
              if {![string is integer -strict $first] || ![string is integer -strict $last]} {return {}};
              set next {};
              set step [expr {$first <= $last ? 1 : -1}];
              foreach elementPath $elements {
                for {set i $first} {$step * ($last - $i) >= 0} {incr i $step} {
                  lappend next [format {%s[%s]} $elementPath $i];
                  if {[llength $next] > 256} {break};
                };
                if {[llength $next] > 256} {break};
              };
              set elements $next;
            };
            if {$type eq "ARRAY"} {
              if {[catch {show [lindex $elements 0] -type} elementRow]} {return {}};
              set element [lindex $elementRow end];
            };
            set leaves {};
            foreach elementPath $elements {
              lappend leaves {*}[apply $expand $expand $elementPath $element $categories];
              if {[llength $leaves] > 256} {return [lrange $leaves 0 256]};
            };
            return $leaves;
          }};
          foreach kind $kinds {
            set result [show $scope -$kind -type -fullname -limit 257];
            if {[llength [split $result "\\n"]] > 256} {lappend rows "truncated"};
            foreach row [lrange [split $result "\\n"] 0 255] {
              if {[catch {llength $row} count] || $count != 3} {continue};
              lassign $row name type path;
              if {[lindex $type 0] eq "INSTANCE"} {
                set type [lindex $type end];
                if {$type ni {module interface program generate genblk named_block}} {continue};
                lappend rows [join [list scope [binary encode hex [encoding convertto utf-8 $path]] $type] ":"];
                continue;
              };
              if {[lindex $type 0] in {ARRAY_DYNAMIC ARRAY_QUEUE ARRAY_ASSOC}} {
                lappend rows [join [list collection [binary encode hex [encoding convertto utf-8 $path]] [lindex $type 0]] ":"];
                continue;
              };
              if {[lindex $type 0] eq "CLASS"} {
                lappend rows [join [list object [binary encode hex [encoding convertto utf-8 $path]] CLASS] ":"];
                continue;
              };
              set kindOfRow [expr {$kind eq "ports" ? "port" : "signal"}];
              set declaration [binary encode hex [encoding convertto utf-8 $path]];
              set leaves [apply $expand $expand $path $type $categories];
              if {[llength $leaves] > 256} {lappend rows "truncated"};
              foreach leaf [lrange $leaves 0 255] {
                lappend rows [join [list $kindOfRow [binary encode hex [encoding convertto utf-8 $leaf]] $declaration] ":"];
                if {[llength $rows] >= 1024} {return [join [linsert $rows end "truncated"] "\\n"]};
              };
            };
          };
          return [join $rows "\\n"];
        }} ${scope} {${kinds}} ${categories}`.replace(/\n\s*/g, " ");
        break;
      }
      case "waveValueKind": {
        const path = quote(arg("path", readPath));
        command = String.raw`apply {{path} {
          set declaration [lindex [show $path -type -limit 1] end];
          if {$declaration eq {BASE {} string}} {return string};
          if {$declaration in {{BASE {} real} {BASE {} shortreal} {BASE {} realtime}}} {return real};
          if {[lindex $declaration 0] eq "CLASS" && [regexp {\mm_inst_id\M} $declaration]} {return reference};
          set type [lindex $declaration 0];
          if {$type eq "VECTOR"} {
            set dimensions [lindex $declaration 2];
            if {[regexp {^\{(-?[0-9]+) (-?[0-9]+)\}$} $dimensions -> left right]} {
              return [list bits $left $right]
            };
            set base $path;
            set selected 0;
            while {$dimensions eq {} && [regsub {\[-?[0-9]+\]$} $base {} base]} {
              incr selected;
              if {[catch {show $base -type} baseDeclaration]} {continue};
              set baseType [lindex $baseDeclaration end];
              if {[lindex $baseType 0] eq "ARRAY_PACKED"} {
                set ranges [regexp -all -inline {\{-?[0-9]+ -?[0-9]+\}} [lindex $baseType 2]];
                if {[llength $ranges] == 1 + $selected} {
                  lassign [string trim [lindex $ranges end] "{}"] left right;
                  return [list bits $left $right]
                };
                break
              }
            }
          };
          return bits
        }} `.replace(/\n\s*/g, " ") + path;
        break;
      }
      case "waveCollectionType": {
        const path = quote(arg("path", readPath));
        command = "lindex [show " + path + " -type -limit 1] end";
        break;
      }
      case "waveCollectionMembers": {
        const path = quote(arg("path", readPath));
        command = String.raw`apply {{path} {
          set root [lindex [show $path -type -limit 1] end];
          set queue [list [list $path $root 0]];
          set rows {};
          set truncated 0;
          for {set index 0} {$index < [llength $queue]} {incr index} {
            lassign [lindex $queue $index] current type depth;
            set kind [lindex $type 0];
            lappend rows [format {member %s %s} [binary encode hex [encoding convertto utf-8 $current]] $kind];
            if {$kind ni {CLASS STRUCT PACKED_STRUCT UNION PACKED_UNION}} { continue };
            foreach field [lindex $type 2] {
              if {$depth >= 8 || [llength $queue] >= 128} {set truncated 1; break};
              set name [lindex $field 0];
              if {![regexp {^[A-Za-z_$][A-Za-z0-9_$]*$} $name]} {continue};
              lappend queue [list "$current.$name" [lrange $field 1 end] [expr {$depth + 1}]]
            }
          };
          lappend rows "member_limit $truncated";
          return [join $rows "\n"]
        }}`.replace(/\n\s*/g, " ") + " " + path;
        break;
      }
      case "waveCollectionVpiMembers": {
        const path = arg("path", readPath);
        command = "apply {{path tag} {" + readCollectionVpi + "}} " +
          [path, args.direct === true ? "WW_VCS_OBJECT_MEMBERS" : "WW_VCS_ASSOC_MEMBERS"].map(quote).join(" ");
        break;
      }
      case "waveCollectionKeys": {
        const path = arg("path", readPath);
        const request = '$wave_workbench_collection_keys("' + Buffer.from(path).toString("hex") + '","WW_VCS_KEYS")';
        const output = await this.send("call " + quote(request), operation).catch(() => "");
        operation.throwIfAborted();
        return { action, output };
      }
      case "readWaveValue":
        if (args.kind === "collection-vpi" || args.kind === "collection-vpi-real") {
          const path = arg("path", readPath);
          const output = await this.send("apply {{path tag} {" + readCollectionVpi + "}} " +
            [path, "WW_VCS_ASSOC_VALUE"].map(quote).join(" "), operation).catch(() => "");
          operation.throwIfAborted();
          const raw = new RegExp("^WW_VCS_ASSOC_VALUE (" + collectionValue + ")$", "m").exec(output)?.[1];
          if (raw === undefined)
            throw Error("This associative key requires the Workbench VPI collection reader.");
          return { action, output: raw };
        }
        if (args.kind === "real") {
          const path = arg("path", readPath);
          const output = await this.send("apply {{path tag} {" + readRealVpi + "}} " +
            [path, "WW_VCS_REAL"].map(quote).join(" "), operation).catch(() => "");
          operation.throwIfAborted();
          const raw = /^WW_VCS_REAL (r[0-9a-f]{16})$/m.exec(output)?.[1];
          return { action, output: raw ?? "?" };
        }
        command = waveValueTcl + " " + [
          arg("path", readPath), arg("kind", waveKinds), "",
        ].map(quote).join(" ");
        break;
      case "watchCollectionStatements": {
        const path = arg("path", readPath);
        const key = arg("key", /^\d+$/);
        const pin = args.pinRoot === undefined ? undefined : arg("pinRoot", readPath);
        if (pin && path !== pin && !path.startsWith(pin + ".")) throw Error("The selected member is outside the class handle.");
        const selector = pin ? pin + "|" + path.slice(pin.length) : path;
        const task = args.reference === true ? (pin ? "pin_reference" : "watch_reference") : (pin ? "pin" : "watch");
        const output = await this.send(collectionMonitor(task, selector, this.fieldWavePrefix + key), operation).catch(() => "");
        operation.throwIfAborted();
        const result = new RegExp("^WW_COLLECTION_WATCH ([\\w$.[\\]-]+) (\\d+) (\\d+) (" + collectionValue + ")$", "m").exec(output);
        if (!result)
          throw Error("VCS could not register statement sampling for " + path + ". Use a VCS build linked with the current Workbench VPI library or choose source lines.");
        return { action, output: result.slice(1).join(" ") };
      }
      case "recordWaveValue": {
        const identity = args.objectPath === undefined ? undefined : {
          path: arg("objectPath", readPath) + ".m_inst_id",
          id: arg("runtimeId", /^\d+$/),
        };
        const sampleAt = args.file === undefined ? undefined : {
          file: arg("file", sourcePath),
          line: arg("line", /^[1-9]\d*$/),
        };
        return { action, output: await this.installWaveValueProbe(
          arg("path", readPath), arg("key", /^\d+$/), arg("width", /^[1-9]\d{0,3}$/),
          arg("kind", waveKinds), identity, sampleAt, operation,
        ) };
      }
      case "removeWaveValue": {
        const id = arg("id", /^(?:auto:)?\d+$/);
        return { action, output: id.startsWith("auto:")
          ? await this.send(collectionMonitor("unwatch", "remove", this.fieldWavePrefix + id.slice(5)), operation)
          : await this.removeWaveValueProbe(id, operation) };
      }
      case "recordTransactionFsdb":
      case "recordScopedFsdb": {
        const path = arg("path", sourcePath);
        const scope = quote(arg("scope", signalPath));
        command = action === "recordTransactionFsdb"
          ? "fsdbDumpfile " + quote(path) + "; fsdbDumpvars 0 " + scope
          : "fsdbDumpvars 0 " + scope + " " + quote("+fsdbfile+" + path);
        break;
      }
      case "switchScopedFsdb":
        command = "fsdbSwitchDumpfile " + quote(arg("next", sourcePath)) + " " + quote("+fsdbfile+" + arg("path", sourcePath));
        break;
      case "runToTime":
      case "reverseToTime":
        command =
          "run " +
          (action === "reverseToTime" ? "-reverse " : "") +
          "-absolute " +
          arg("time", time);
        break;
      case "reverseContinue":
        command = "run -reverse";
        break;
      case "reverseToSource":
        command =
          "run -reverse -line " +
          arg("line", /^[1-9]\d*$/) +
          " -file " +
          quote(arg("path", sourcePath));
        break;
      case "atSignal":
        command =
          "stop -" +
          ({ change: "change", rising: "posedge", falling: "negedge" } as Record<string, string>)[arg("edge", /^(?:change|rising|falling)$/)] +
          " " +
          quote(arg("path", /^(?:[\w$.[\]-]+)(?:\[-?\d+:-?\d+\])?$/)) + breakpointCondition();
        break;
      case "packedSignalType":
        command = "lindex [show -type " + quote(arg("path", signalPath)) + "] 1";
        break;
      case "atTime":
        command = "stop -" + (args.relative === true || args.repeat === true ? "relative " : "absolute ") +
          arg("time", time) + (args.repeat === true ? " -repeat" : "") +
          (args.disabled === true ? " -disable" : "") +
          (args.once === true ? " -once" : "") +
          (args.skip === undefined ? "" : " -skip " + arg("skip", /^\d+$/)) +
          breakpointCondition();
        break;
      case "atSolver":
        if (!this.status().solver)
          throw Error("This VCS does not expose its constraint debugger.");
        command = "stop -solver -serial " + arg("serial", /^[1-9]\d*$/);
        break;
      case "atAssertion":
        command = "stop -assert " + quote(arg("path", signalPath)) + " -failure";
        break;
      case "atThread": {
        const event = arg("event", /^(enter|end|both)$/);
        command = "stop -thread " + arg("thread", /^[1-9]\d*$/) +
          (event === "both" ? "" : " -" + event) + breakpointCondition();
        break;
      }
      case "assertionReport":
        command = "assertion report -v " + quote(arg("path", signalPath));
        break;
      case "deleteBreakpoint":
        command = "stop -delete " + arg("breakpoint", /^\d+$/);
        {
          const id = args.breakpoint as string;
          const entry = this.countedBreakpoints.get(id);
          if (entry) {
            await this.send("stop -delete " + entry.observer, operation);
            this.countedBreakpoints.delete(id);
            await this.send("unset -nocomplain ww_breakpoint_hits(" + id +
              ") ww_breakpoint_ticks(" + id + ") ww_breakpoint_gap(" + id + ")", operation);
          }
        }
        break;
      case "reverseToTimePoint":
      case "reverseToSignal": {
        if (!this.reverse)
          throw Error("Reverse execution is unavailable in this VCS session.");
        const stop = action === "reverseToTimePoint"
          ? "stop -absolute " + arg("time", time)
          : "stop -" + arg("edge", /^(?:change|rising|falling)$/) + " " + quote(arg("path", signalPath));
        const breakpoint = await this.send(
          stop,
          operation,
        );
        if (!/^\d+$/.test(breakpoint))
          throw Error("VCS did not return a temporary breakpoint ID.");
        try {
          const command = "run -reverse -breakpoint " + breakpoint;
          const output = this.solverActive
            ? await this.runWithSolverCheckpointCleanup(command, operation, true)
            : await this.send(command, operation, true);
          return { action, output };
        } finally {
          this.solverActive = false;
          if (this.child && !operation.aborted)
            await this.send("stop -delete " + breakpoint, operation);
        }
      }
      case "reverseToObjectCreation": {
        if ((args.objectId === undefined) === (args.objectPath === undefined))
          throw Error("Specify one class variable path or qualified VCS object ID.");
        const objectId = args.objectId === undefined ? undefined : arg("objectId", qualifiedObjectId);
        const objectPath = objectId === undefined ? arg("objectPath", signalPath) : undefined;
        const routine = args.path === undefined ? undefined : arg("path", objectConstructorPath);
        return { action, output: await this.reverseToObjectCreation(routine, objectPath, objectId, operation) };
      }
      case "get":
        command = "get " + quote(arg("path", readPath)) + " -radix " +
          (args.radix === undefined ? "binary" : arg("radix", /^(binary|decimal)$/));
        break;
      case "valueType":
        command = "show " + quote(arg("path", readPath)) + " -type -limit 1";
        break;
      case "uvmFactoryPrint":
        command = "call {this.print(2)}";
        break;
      case "uvmPhaseCatalog":
        command = `apply {{} {
          if {[catch {get wave_workbench_uvm_phases.node_count -radix decimal} count]} {return ""};
          if {![string is integer -strict $count] || $count < 0 || $count > 1024} {return ""};
          set truncated [get wave_workbench_uvm_phases.truncated -radix decimal];
          set rows {};
          for {set i 0} {$i < $count} {incr i} {
            set path [format {wave_workbench_uvm_phases.nodes[%d]} $i];
            if {[catch {
              set id [get $path.m_inst_id -radix decimal];
              set state [get $path.m_state -radix decimal];
              set name [get $path.m_leaf_name -radix decimal];
              set domain [get [format {wave_workbench_uvm_phases.domains[%d]} $i] -radix decimal];
              set schedule [get [format {wave_workbench_uvm_phases.schedules[%d]} $i] -radix decimal];
              set fields [list $id $state];
              foreach value [list $name $domain $schedule] {
                lappend fields [binary encode hex [encoding convertto utf-8 $value]];
              };
              if {![catch {
                set objid [get $path.phase_done.m_inst_id -radix decimal];
                set objname [get $path.phase_done.m_leaf_name -radix decimal];
              }] && [string is integer -strict $objid] && $objname ne ""} {
                set total -1;
                catch {set total [get [format {wave_workbench_uvm_phases.objection_totals[%d]} $i] -radix decimal]};
                lappend fields $objid [binary encode hex [encoding convertto utf-8 $objname]] $total;
              };
              lappend rows "WW_UVM_PHASE [join $fields :]";
            }]} {set truncated 1};
          };
          return [join [linsert $rows 0 [format {WW_UVM_CATALOG %s} $truncated]] "\\n"];
        }}`.replace(/\n\s*/g, " ");
        break;
      case "arrayElements": {
        const path = quote(arg("path", signalPath));
        const indices = quote(arg("indices", /^-?\d+(?: -?\d+){0,255}$/));
        command = `apply {{path indices} {
          set rows {};
          foreach index $indices {
            set element [format {%s[%s]} $path $index];
            if {[catch {get $element -radix decimal} value]} { set value Unavailable };
            set objectPath {};
            set kind {};
            if {$value ni {null ()} && [string index $value 0] eq "(" &&
                ![catch {show $element -type -fullname -limit 1} detail]} {
              set kind [lindex $detail 1 0];
              if {$kind eq "CLASS"} {set objectPath [lindex $detail 2]}
            };
            if {$kind in {PACKED_STRUCT PACKED_UNION}} {
              set editable 3
            } elseif {$kind in {STRUCT UNION}} {
              set editable 2
            } else {
              set editable [expr {$objectPath eq {} && $value ne "Unavailable" &&
                ![catch {get $element -radix binary} bits] && $value ne $bits && [regexp {^'b[01xXzZ]+$} $bits]}]
            };
            lappend rows [format {WW_ARRAY %s:%s:%d} \
              [binary encode hex [encoding convertto utf-8 $value]] \
              [binary encode hex [encoding convertto utf-8 $objectPath]] $editable]
          };
          join $rows "\\n"
        }} ${path} ${indices}`.replace(/\n\s*/g, " ");
        break;
      }
      case "staticReference": {
        const path = quote(arg("path", signalPath));
        const scopeOnly = args.scope === true ? "1" : "0";
        command = `set isStatic [apply {{path scopeOnly} {
          set prefix {};
          set parts [split $path .];
          foreach part $parts {
            if {$prefix ne {}} { append prefix . };
            append prefix $part;
            if {[catch {show $prefix -type -fullname} info] ||
                [lindex $info 2] ne $prefix} { return 0 };
            set type [lindex $info 1];
            if {[lindex $type 0] ne "INSTANCE"} { return [expr {!$scopeOnly && $prefix ne [lindex $parts 0]}] };
            if {[lindex $type end] ni {module interface program generate genblk package}} { return 0 };
          };
          return $scopeOnly
        }} ${path} ${scopeOnly}]; format "WW_STATIC_REFERENCE %s" $isStatic`.replaceAll("\n", " ");
        break;
      }
      case "aggregateMembers": {
        const path = quote(arg("path", readPath));
        command = `apply {{path} {
          set type [lindex [show $path -type -limit 1] 1];
          if {[lindex $type 0] ni {STRUCT UNION PACKED_STRUCT PACKED_UNION}} {return {}};
          set rows {};
          foreach field [lrange [lindex $type end] 0 127] {
            set name [lindex $field 0];
            if {![regexp {^[A-Za-z_$][A-Za-z0-9_$]*$} $name]} {continue};
            if {[catch {show $path.$name -value -type -limit 1} detail] ||
                [llength $detail] != 3} {continue};
            set fields {};
            foreach value [list $name [lindex $detail 1] [lindex $detail 2]] {
              lappend fields [binary encode hex [encoding convertto utf-8 $value]]
            };
            lappend rows "WW_AGGREGATE [join $fields :]"
          };
          join $rows "\n"
        }} ${path}`.replace(/\n\s*/g, " ");
        break;
      }
      case "object":
        command =
          "show " +
          quote(arg("path", /^[\w$.[\]-]+$/)) +
          " -variables -value -limit 128";
        break;
      case "browseObjects": {
        const scope = args.path === undefined ? "$root" : arg("path", args.members === true ? readPath : signalPath);
        const object = args.members === true ? "1" : "0";
        const locals = args.locals === true ? "1" : "0";
        const sequences = args.sequences === true ? "1" : "0";
        const arrayLimit = args.arrayLimit === undefined ? "-1" : arg("arrayLimit", /^\d{1,3}$/);
        const elements = args.elements === undefined ? [] : args.elements;
        if (!Array.isArray(elements) || elements.length > 256 ||
            !elements.every(path => typeof path === "string" && path.length <= 512 && readPath.test(path)))
          throw Error("Choose up to 256 qualified VCS class elements.");
        const definition = `set ww_browse_objects {{scope object locals sequences arrayLimit elements} {
          set rows {WW_VCS_OBJECTS};
          set handles {};
          set raw {};
          if {[llength $elements]} {
            foreach element $elements {
              if {[catch {show $element -type -fullname -limit 1} detail] ||
                  [lindex $detail 2] ne $element || [lindex [lindex $detail 1] 0] ne "CLASS"} { continue };
              lappend handles [list [lindex $detail 1] $element]
            };
          } elseif {$locals} {
            thread -active;
            set scope [scope -active];
            if {![regexp {^thread #([0-9]+)} [thread -current] -> threadId] ||
                [catch {show $scope -type} scopeInfo] ||
                [lindex [lindex $scopeInfo 1] end] ni {task function begin block fork}} { return [lindex $rows 0] };
            lappend rows [format "WW_VCS_LOCAL_THREAD %s" $threadId]
          } elseif {!$object} {
            set children [show $scope -instances -type -fullname -limit 512];
            catch {append children "\\n" [show $scope -scopes -type -fullname -limit 512]};
            foreach row [split $children "\\n"] {
              if {[catch {lassign $row name type path}] || [lindex $type 0] ne "INSTANCE"} { continue };
              set kind [lindex $type end];
              if {$kind ni {module interface program generate genblk package named_block}} { continue };
              set fields {};
              foreach field [list scope $path $kind] { lappend fields [binary encode hex [encoding convertto utf-8 $field]] };
              lappend rows [join $fields ":"]
            }
          };
          if {![llength $elements]} {
            if {$locals} {
              set raw [show -variables -type -fullname -limit 128]
            } else {
              set raw [show $scope -variables -type -fullname -limit 128]
            }
          };
          set entry {};
          set inspected 0;
          set associative 0;
          set truncated 0;
          foreach line [split $raw "\\n"] {
            append entry $line "\\n";
            if {[catch {llength $entry} count]} { continue };
            set row $entry;
            set entry {};
            if {$count != 3} { continue };
            lassign $row name type path;
            if {$locals && $path ne "$scope.$name"} { continue };
            set typeKind [lindex $type 0];
            if {$typeKind eq "CLASS"} {
              lappend handles [list $type $path];
              continue
            };
            if {$arrayLimit < 0 || [lindex $type 3] ne "CLASS"} { continue };
            if {$typeKind eq "ARRAY_ASSOC"} {
              if {[lindex $type 2] > 0} {
                incr associative;
                set fields {};
                foreach field [list assoc $path [lindex $type 2]] { lappend fields [binary encode hex [encoding convertto utf-8 $field]] };
                lappend rows [join $fields ":"]
              };
              continue
            };
            set ranges [lindex $type 2];
            if {$typeKind in {ARRAY_DYNAMIC ARRAY_QUEUE}} {
              if {![string is integer -strict $ranges] || $ranges <= 0} { continue };
              set ranges [list [list 0 [expr {$ranges - 1}]]]
            } elseif {$typeKind ne "ARRAY"} { continue };
            set remaining [expr {$arrayLimit - $inspected}];
            if {$remaining <= 0} { set truncated 1; continue };
            set elements [list $path];
            foreach range $ranges {
              lassign $range first last;
              if {![string is integer -strict $first] || ![string is integer -strict $last]} {
                set elements {};
                break
              };
              set direction [expr {$first <= $last ? 1 : -1}];
              set expanded {};
              foreach prefix $elements {
                for {set index $first} {($index - $last) * $direction <= 0} {incr index $direction} {
                  if {[llength $expanded] >= $remaining} { set truncated 1; break };
                  lappend expanded [format {%s[%s]} $prefix $index]
                }
              };
              set elements $expanded
            };
            foreach element $elements {
              incr inspected;
              if {![catch {show $element -type -fullname} detail] &&
                  [lindex [lindex $detail 1] 0] eq "CLASS" && [lindex $detail 2] eq $element} {
                lappend handles [list [lindex $detail 1] $element]
              } else {
                lappend handles [list CLASS $element]
              }
            }
          };
          lappend rows [format "WW_VCS_ARRAYS %d %d %d" $inspected $associative $truncated];
          foreach handle $handles {
            lassign $handle type path;
            set class [lindex $type 1];
            set identity {};
            set state unknown;
            if {[regexp {^CLASS[[:space:]]+\\\\?([a-zA-Z_$][a-zA-Z0-9_$]*(?:#\\(-?[0-9]+\\))?)[[:space:]]} $type -> class]} {
              if {[catch {stop -in [format "%s::new" $class] -object $path} probe]} {
                if {[string match "*UCLI-STOP-OBJECT-NULL*" $probe]} { set state null }
              } elseif {[string is digit -strict $probe]} {
                try {
                  if {[regexp -- {-object_id\\s+\\{([^{}]+ @[0-9]+)\\}} [stop -show $probe] -> identity]} {
                    set state live
                  }
                } finally { stop -delete $probe }
              }
            };
            set fields {};
            set kind object;
            if {$sequences && $identity ne "" &&
                [lsearch -index 0 -exact [lindex $type end] m_sequence_state] >= 0 &&
                [lsearch -index 0 -exact [lindex $type end] m_sequencer] >= 0} {
              set kind sequence
            };
            foreach field [list $kind $path $class $state $identity] { lappend fields [binary encode hex [encoding convertto utf-8 $field]] };
            lappend rows [join $fields ":"]
          };
          join $rows "\\n"
        }}; list`.replace(/\n\s*/g, " ");
        const query = "apply $ww_browse_objects " + [quote(scope), object, locals, sequences, arrayLimit,
          "[list " + elements.map(quote).join(" ") + "]"].join(" ");
        if (this.objectBrowseQueryReady) {
          const output = await this.send("if {[info exists ww_browse_objects]} {" + query +
            "} else {list WW_VCS_BROWSE_QUERY_MISSING}", operation);
          if (output !== "WW_VCS_BROWSE_QUERY_MISSING") return { action, output };
        }
        await this.send(await this.stageTcl(definition, operation), operation);
        this.objectBrowseQueryReady = true;
        return { action, output: await this.send(query, operation) };
      }
      case "objectIdentity":
        return { action, output: await this.bindObjectId(arg("path", readPath), operation) ?? "" };
      case "objectClass": {
        const identity = await this.bindObjectId(arg("path", readPath), operation);
        const constructor = identity && objectConstructor(identity);
        return { action, output: JSON.stringify({ identity, constructor: constructor && constructor.stackName + " " }) };
      }
      case "variables":
        command =
          "show" + (args.path === undefined ? "" : " " + quote(arg("path", signalPath))) +
          " -variables -value -object_id -limit 128" +
          (args.frame === undefined ? "" : " -frame " + arg("frame", /^\d+$/));
        break;
      case "variableObjectPaths":
        command = "show" + (args.path === undefined ? "" : " " + quote(arg("path", signalPath))) +
          " -variables -type -fullname -limit 128";
        break;
      case "watchObjectPath": {
        const path = quote(arg("path", readPath));
        command = `apply {{path} {
          set info [show $path -type -fullname -limit 1];
          set name [lindex $info 2];
          if {[lindex [lindex $info 1] 0] ne "CLASS" || $name eq "" ||
              [catch {show $name -variables -value -limit 1}]} { return {} };
          format "WW_WATCH_OBJECT %s" [binary encode hex [encoding convertto utf-8 $name]]
        }} ${path}`.replace(/\n\s*/g, " ");
        break;
      }
      case "frameObjectMembers": {
        const path = quote(arg("path", signalPath));
        // A fully qualified automatic variable can resolve in the running thread.
        // Enumerate from the relative handle's type and read each relative member.
        command = `apply {{path} {
          set type [lindex [show $path -type -limit 1] 1];
          if {[lindex $type 0] ne "CLASS"} {return {}};
          set rows {};
          foreach field [lrange [lindex $type end] 0 127] {
            set name [lindex $field 0];
            if {![regexp {^[a-zA-Z_$][a-zA-Z0-9_$]*$} $name]} {continue};
            set member "$path.$name";
            if {[catch {show $member -value -type -limit 1} detail] || [llength $detail] != 3} {continue};
            lassign $detail identifier value type;
            set object 0;
            if {[lindex $type 0] eq "CLASS" && ![catch {get $member -radix decimal} actual]} {
              set value $actual;
              set object [expr {$actual ni {null ()}}]
            };
            set fields {};
            foreach field [list $name $value $type $member $object] {
              lappend fields [binary encode hex [encoding convertto utf-8 $field]]
            };
            lappend rows [join $fields ":"]
          };
          join $rows "\\n"
        }} ${path}`.replace(/\n\s*/g, " ");
        break;
      }
      case "declaration": {
        const path = quote(arg("path", readPath));
        command = `set location [lindex [show ${path} -where] 1]; ` +
          `list [binary encode hex [encoding convertto utf-8 [lindex $location 0]]] [lindex $location 1]`;
        break;
      }
      case "classConstructorDeclaration": {
        const constructor = quote(arg("path", constructorScope));
        command = `set location [lindex [show ${constructor} -where] 1]; ` +
          `list [binary encode hex [encoding convertto utf-8 [lindex $location 0]]] [lindex $location 1]`;
        break;
      }
      case "classDeclaration": {
        const constructor = quote(arg("path", constructorScope));
        command = `set location [apply ${vcsClassDefinition} ${constructor}]; ` +
          `list [binary encode hex [encoding convertto utf-8 [lindex $location 0]]] [lindex $location 1]`;
        break;
      }
      case "objectMembers": {
        const path = arg("path", readPath);
        const objectId = await this.bindObjectId(path, operation).catch(() => undefined);
        const constructor = objectId && objectConstructor(objectId);
        const scope = constructor ? constructor.stackName + " " : "";
        const depth = args.inheritanceDepth === undefined ? -1 : Number(arg("inheritanceDepth", /^(?:[0-9]|[12][0-9]|3[01])$/));
        // UCLI returns one Tcl list per member, with quoted values that may span lines.
        command = `apply {{path constructor depth} {
          set members {};
          set row {};
          foreach line [split [show $path -variables -value -type -fullname -limit 128] "\\n"] {
            append row $line "\\n";
            if {[catch {llength $row} count]} { continue };
            if {$count == 4} { dict set members [lindex $row 0] $row };
            set row {};
          };
          if {$constructor ne "" && [string first {.m_children[} $path] >= 0} {
            foreach row [split [show $constructor -variables -type -limit 128] "\\n"] {
              if {[catch {lassign $row name type}] || $name ne "this"} { continue };
              foreach field [lrange [lindex $type end] 0 127] {
                set name [lindex $field 0];
                if {![regexp {^[a-zA-Z_$][a-zA-Z0-9_$]*$} $name] || [dict exists $members $name]} { continue };
                set member "$path.$name";
                if {[catch {get $member -radix decimal} value]} { continue };
                dict set members $name [list $name $value [lrange $field 1 end] $member];
              }
            }
          };
          if {$depth >= 0 && $constructor ne ""} {
            set readClass {{constructor} {
              set result {};
              foreach row [split [show $constructor -variables -type -limit 128] "\\n"] {
                if {![catch {lassign $row name type}] && $name in {this super} && [lindex $type 0] eq "CLASS"} {
                  dict set result $name $type
                }
              };
              return $result
            }};
            set currentConstructor $constructor;
            set objectPath $path;
            set classInfo {};
            catch {set classInfo [apply $readClass $constructor]};
            for {set level 0} {$level <= $depth && [dict exists $classInfo this]} {incr level} {
              set declared [lindex [dict get $classInfo this] end];
              set base {};
              if {[dict exists $classInfo super]} {
                set base [dict get $classInfo super]
              };
              set inherited [lindex $base end];
              set size [llength $inherited];
              if {$size > [llength $declared] || ($size && [lrange $declared 0 [expr {$size - 1}]] ne [lrange $inherited 0 end])} { break };
              set baseClass [string trimleft [lindex $base 1] "\\\\"];
              set baseConstructor {};
              set baseInfo {};
              if {[regexp {^[a-zA-Z_$][a-zA-Z0-9_$]*(#\\(-?[0-9]+\\))?$} $baseClass]} {
                set owner {};
                catch {set owner [apply ${vcsQualifiedBase} [apply ${vcsClassDefinition} $currentConstructor] $baseClass]};
                set lastField [lindex $inherited end 0];
                set actual {};
                if {$lastField ne ""} {
                  catch {set actual [lindex [show [format "%s.super.%s" $currentConstructor $lastField] -where] 1]}
                };
                set scopePrefix [string range $currentConstructor 0 [expr {[string last "\\\\" $currentConstructor] - 2}]];
                set candidates [list $owner];
                if {$owner eq ""} {
                  set candidates [list $scopePrefix];
                  set declaringPackage {};
                  catch {set declaringPackage [apply ${vcsDeclarationPackage} $actual]};
                  if {$declaringPackage ne "" && $declaringPackage ne $scopePrefix} { lappend candidates $declaringPackage }
                };
                foreach owner $candidates {
                  set candidateConstructor [format "%s.%c%s::new " $owner 92 $baseClass];
                  if {[catch {apply $readClass $candidateConstructor} info] ||
                      ![dict exists $info this] || [dict get $info this] ne $base} { continue };
                  if {$lastField ne "" &&
                      ($actual eq "" || [catch {show [format "%s.this.%s" $candidateConstructor $lastField] -where} candidate] ||
                      $actual ne [lindex $candidate 1])} { continue };
                  set baseConstructor $candidateConstructor;
                  set baseInfo $info;
                  break
                };
              };
              set own [lrange $declared $size end];
              if {$level == $depth} {
                set group {};
                if {$baseClass ne "" && ![dict exists $baseInfo this]} { break };
                if {$baseClass ne "" && $depth < 31} { set group [list super {} $baseClass $baseConstructor 2] };
                set grouped {};
                foreach field $own {
                  set name [lindex $field 0];
                  if {![regexp {^[a-zA-Z_$][a-zA-Z0-9_$]*$} $name]} { continue };
                  set member "$objectPath.$name";
                  if {![catch {show $member -value -type} detail] && ![catch {llength $detail} size] && $size == 3} {
                    dict set grouped $name [list $name [lindex $detail 1] [lindex $detail 2] $member]
                  }
                };
                if {[dict size $grouped] == [llength $own]} { set members $grouped };
                break
              };
              set objectPath "$objectPath.super";
              set currentConstructor $baseConstructor;
              set classInfo $baseInfo
            };
            if {![info exists grouped] || [dict size $grouped] != [llength $own]} {
              if {$depth > 0} {return {}};
              set depth -1
            }
          };
          if {$depth < 0 && $constructor ne "" && ![catch {show $constructor -variables -type -limit 128} classRows]} {
            foreach classRow [split $classRows "\\n"] {
              if {[catch {lassign $classRow name type}] || $name ne "this" || [lindex $type 0] ne "CLASS"} { continue };
              foreach field [lindex $type end] {
                if {[dict size $members] >= 128} { break };
                set name [lindex $field 0];
                if {![regexp {^[a-zA-Z_$][a-zA-Z0-9_$]*$} $name] || [dict exists $members $name]} { continue };
                set member "$path.$name";
                if {![catch {show $member -value -type} detail] && ![catch {llength $detail} size] && $size == 3} {
                  dict set members $name [list $name [lindex $detail 1] [lindex $detail 2] $member];
                };
              };
              break;
            };
          };
          set rows {};
          if {$depth >= 0 && [info exists group] && $group ne ""} {
            set fields {};
            foreach field $group { lappend fields [binary encode hex [encoding convertto utf-8 $field]] };
            lappend rows [join $fields ":"]
          };
          dict for {name row} $members {
            lassign $row name value type member;
            set object 0;
            if {[string match "CLASS *" $type] && $value ne "()" &&
                ![catch {show $member -variables -value -limit 1}]} { set object 1 };
            set fields {};
            foreach field [list $name $value $type $member $object] {
              lappend fields [binary encode hex [encoding convertto utf-8 $field]]
            };
            lappend rows [join $fields ":"];
          };
          join [linsert $rows 0 "WW_OBJECT_MEMBERS"] "\\n"
        }} ${quote(path)} ${quote(scope)} ${depth}`.replaceAll("\n", " ");
        command = await this.stageTcl(command, operation);
        break;
      }
      case "thread":
        command = "thread -attach " + arg("thread", /^\d+$/);
        break;
      case "threadStack":
        command = "thread " + arg("thread", /^\d+$/) + " -all";
        break;
      case "stackUp":
        command = "stack -up " + arg("count", /^[1-9]\d*$/);
        break;
      case "stackDown":
        command = "stack -down " + arg("count", /^[1-9]\d*$/);
        break;
      case "atSource":
        command =
          "stop -line " +
          arg("line", /^[1-9]\d*$/) +
          " -file " +
          quote(arg("path", sourcePath)) +
          (args.instance !== undefined
            ? " -instance " + quote(arg("instance", /^[\w$.[\]-]+$/))
            : "") +
          (args.macroIndex !== undefined || args.macroOffset !== undefined
            ? " -mindex " + arg("macroIndex", /^\d+$/) + " -moffset " + arg("macroOffset", /^[1-9]\d*$/)
            : "") +
          (args.startColumn !== undefined || args.endColumn !== undefined
            ? " -start_col " + arg("startColumn", /^\d+$/) + " -end_col " + arg("endColumn", /^\d+$/)
            : "") +
          breakpointObject(true) +
          breakpointCondition();
        break;
      case "atTask":
        command =
          "stop -in " +
          quote(arg("path", args.objectId === undefined ? routinePath : objectRoutinePath)) +
          breakpointObject() +
          breakpointCondition();
        break;
      case "save":
      case "restore":
        command =
          action +
          " " +
          quote(resolve(this.root, arg("path", /^[^\0\r\n{}]+$/)));
        break;
      case "checkpoint":
        command = "checkpoint -add " + quote(arg("label", /^[\w .-]{1,100}$/));
        break;
      case "rewind":
        command = "checkpoint -join " + arg("checkpoint", /^\d+$/);
        break;
      case "deleteCheckpoint":
        command = "checkpoint -kill " + arg("checkpoint", /^\d+$/);
        break;
      case "stepSolver": {
        if (!this.status().solver)
          throw Error("This VCS does not expose its constraint debugger.");
        const output = await this.send("step -solver", operation, true);
        const location = await this.send(
          "constraints show -where",
          operation,
        ).catch((error) => {
          operation.throwIfAborted();
          if (
            !this.child ||
            !/constraint solver debug mode/i.test(String(error))
          )
            throw error;
          return "";
        });
        this.solverActive = !!location;
        return { action, output, solverActive: this.solverActive, location };
      }
      case "solverLocation":
      case "solverStats":
      case "solverInconsistent":
      case "solverVariables":
        if (!this.solverActive)
          throw Error(
            "Pause inside randomize() with a constraint solver step.",
          );
        command = "constraints show " + {
          solverLocation: "-where",
          solverStats: "-stats",
          solverInconsistent: "-inconsistent",
          solverVariables: "-variables -inconsistent",
        }[action];
        break;
      case "solverConstraint": {
        if (!this.solverActive) throw Error("Pause in the live VCS constraint solver first.");
        const mode = arg("mode", /^(?:enable|disable)$/);
        const object = arg("object", signalPath);
        const block = arg("block", /^[\w$]+$/);
        const id = arg("id", /^\d{1,10}$/);
        command = "constraints " + mode + " -object " + quote(object) + " -block " + quote(block) + " -id " + id;
        break;
      }
      case "solverAddConstraint":
      case "solverRemoveConstraint": {
        if (!this.solverActive) throw Error("Pause in the live VCS constraint solver first.");
        const object = quote(arg("object", signalPath));
        const block = quote(arg("block", /^[A-Za-z_][\w$]*$/));
        command = "constraints " + (action === "solverAddConstraint" ? "add" : "delete") +
          " -object " + object + " -block " + block;
        if (action === "solverAddConstraint") {
          const expression = arg("expression", /^(?=.*\S)[^\0\r\n]+$/).trim();
          command += " -expr " + quote("{ " + expression + (expression.endsWith(";") ? "" : ";") + " }");
        }
        break;
      }
      case "solverTemporaryBlocks": {
        if (!this.solverActive) throw Error("Pause in the live VCS constraint solver first.");
        const directory = await mkdtemp(resolve(tmpdir(), "wave-vcs-constraints-"));
        try {
          const file = resolve(directory, "changes.txt");
          await this.send("constraints savechange -file " + quote(file), operation);
          const report = await readFile(file, "utf8");
          const temporaryBlocks = readTemporarySolverConstraints(report);
          const output = [...report.matchAll(/^\s+constraint (wave_workbench_[a-f0-9]{32})\s+\{/gm)]
            .map(row => row[1]).join("\n");
          return { action, output, temporaryBlocks };
        } finally {
          await rm(directory, { recursive: true, force: true });
        }
      }
      case "solverRelations": {
        if (!this.solverActive) throw Error("Pause in the live VCS constraint solver first.");
        const variable = quote(arg("variable", solverVariable));
        const field = args.field === undefined ? undefined : arg("field", solverVariable);
        const filtered = await this.send("constraints show -vars " + variable + " -verbosity high", operation);
        const unfiltered = /\bInvalid variable name/.test(filtered);
        if (unfiltered && !field)
          throw Error("VCS has no solver relationships for this variable.");
        const constraints = unfiltered
          ? await this.send("constraints show -verbosity high", operation) : filtered;
        const related = unfiltered ? "" : await this.send("constraints show -var_stats -related " + variable, operation);
        const solvedTogether = unfiltered ? "" : await this.send("constraints show -var_stats -solved_together " + variable, operation);
        const object = args.object === undefined ? undefined : arg("object", signalPath);
        const declaration = field === undefined ? undefined : await this.solverDeclaration(field, object, operation);
        return { action, constraints, related, solvedTogether, declaration, unfiltered };
      }
      case "solverRerandomizeOnce": {
        if (!this.solverActive) throw Error("Pause in the live VCS constraint solver first.");
        const object = arg("object", signalPath);
        const variables = await this.send("constraints show -variables", operation);
        const names = new Set(readSolverVariables(variables).map(({ name }) => name));
        const before = await this.readSolverObject(object, names, operation);
        if (!before.values.size) throw Error("VCS could not read any solver fields from " + object + ".");
        const original = readOriginalSolverObject(variables);
        const layouts = new Map<string, string>();
        for (const [name, value] of original.values) {
          if (!solverField.test(name) || value === "NULL" || this.solverObjectValue(original, name) == null) continue;
          if (!/^\([A-Za-z_][\w$]*\s*=>/.test(before.values.get(name) ?? "")) continue;
          const binary = await this.readPackedSolverRecord(object, name, operation);
          if (binary) layouts.set(name, binary);
        }
        // The native variable report continues to describe the original solve.
        const output = await this.runWithSolverCheckpointCleanup("step -solver -re_randomize", operation);
        const failed = /(?:Error|Fatal)-\[/.test(output);
        const after = failed ? undefined : await this.readSolverObject(object, names, operation);
        const originalEquals = new Map<string, boolean>();
        const packedMembers: SolverPackedMember[] = [];
        for (const [name, layout] of layouts) {
          const packed = splitVcsPackedStruct(name, layout, original.values.get(name));
          if (!packed) continue;
          const binary = after?.values.has(name) ? await this.readPackedSolverRecord(object, name, operation) : undefined;
          const live = binary ? splitVcsPackedStruct(name, binary) : undefined;
          const sameLayout = live && live.members.length === packed.members.length &&
            packed.members.every(({ name, bits }, index) => {
              const sample = live.members[index];
              return name === sample.name && bits.length === sample.bits.length;
            });
          if (sameLayout) {
            originalEquals.set(name, packed.bits === live.bits);
            packedMembers.push(...await this.describePackedSolverMembers(object, packed, operation));
          }
          for (const [index, member] of packed.members.entries()) {
            if (original.values.has(member.name)) continue;
            original.values.set(member.name, member.bits.length + "'b" + member.bits);
            if (sameLayout) originalEquals.set(member.name, member.bits === live.members[index].bits);
          }
        }
        const compared = new Set([...before.values.keys(), ...(after?.values.keys() ?? [])]);
        for (const name of original.values.keys()) {
          if (this.solverObjectValue(original, name) != null) compared.add(name);
        }
        const fields = [...compared].map(name => {
          const value = this.solverObjectValue(original, name);
          const originalEqual = originalEquals.get(name);
          return {
            name, before: this.solverObjectValue(before, name),
            ...(value === undefined || value === "NULL" ? {} : { original: value }),
            ...(originalEqual === undefined ? {} : { originalEqual }),
            ...(after ? { after: this.solverObjectValue(after, name) } : {}),
          };
        });
        const comparison: VcsSolverObjectComparison = { object, failed, fields,
          ...(!failed ? { originalPartitions: readSolverPartitions(variables) } : {}),
        };
        return { action, output, comparison, reportedVariables: [...names], packedMembers };
      }
      case "solverRerandomize": {
        if (!this.solverActive) throw Error("Pause in the live VCS constraint solver first.");
        const samples = arg("samples", /^(?:[2-9]|[1-9]\d{1,2}|1000)$/);
        const object = args.object === undefined ? undefined : arg("object", signalPath);
        const original = await this.send("constraints show -variables", operation).catch(error => {
          operation.throwIfAborted();
          if (!this.child) throw error;
          return "";
        });
        const sourceDirectory = typeof args.sourceDirectory === "string" ? args.sourceDirectory : this.root;
        const layouts = object ? await this.readPackedSolverLayouts(object, original, sourceDirectory, operation) : [];
        const directory = await mkdtemp(resolve(tmpdir(), "wave-vcs-solver-"));
        try {
          const file = resolve(directory, "distribution.txt");
          const output = await this.runWithSolverCheckpointCleanup(
            "step -solver -re_randomize -dist_num " + samples, operation,
          );
          await this.send("constraints dumpdist -file " + quote(file), operation);
          const info = await stat(file);
          if (info.size > 4 * 1024 * 1024) throw Error("VCS returned more than 4 MiB of solver samples.");
          const distribution = (await readFile(file, "utf8")).trim();
          const packedLayouts = await this.verifyPackedSolverLayouts(object, layouts, distribution, operation);
          return { action, output, distribution, original, packedLayouts, object };
        } finally {
          await rm(directory, { recursive: true, force: true });
        }
      }
      default:
        if (typeof action !== "string" || !Object.hasOwn(actions, action))
          throw Error("Unknown VCS UCLI action.");
        command = actions[action as keyof typeof actions];
    }
    if (
      typeof action === "string" &&
      action.startsWith("reverse") &&
      !this.reverse
    )
      throw Error("Reverse execution is unavailable in this VCS session.");
    const sourceBreakpoint = action === "atSource" || action === "atTask";
    const policy = sourceBreakpoint || action === "atThread" || action === "atSignal"
      ? hitPolicy(args.hitCondition) : undefined;
    const logMessage = sourceBreakpoint && args.logMessage !== undefined
      ? arg("logMessage", /^[^\0\r\n]*$/)
      : undefined;
    const trackCount = policy && (policy.once || policy.skip > 0) &&
      args.trackHitCount === true && this.status().checkpoint;
    if (trackCount && !this.countedBreakpoints.size)
      await this.send(breakpointTimeline, operation);
    const observer = trackCount
      ? await this.send(command, operation) : undefined;
    if (observer !== undefined && !/^\d+$/.test(observer))
      throw Error("VCS did not return a breakpoint observer ID.");
    const motion = /^(?:run|step|next)\b/.test(command);
    let output: string;
    try {
      output = this.solverActive && (motion || action === "rewind")
        ? await this.runWithSolverCheckpointCleanup(command, operation, motion)
        : await this.send(command, operation, motion);
    } catch (error) {
      if (observer && this.child && !operation.aborted)
        await this.send("stop -delete " + observer, operation).catch(() => this.dispose());
      throw error;
    }
    if (policy || logMessage !== undefined) {
      if (!/^\d+$/.test(output)) throw Error("VCS did not return a breakpoint ID.");
      const skip = "stop -skip " + (policy?.skip ?? 0) + " " + output;
      try {
        if (policy?.skip) await this.send(skip, operation);
        if (policy?.once && !observer) await this.send("stop -once " + output, operation);
        const callback = [
          ...(policy?.periodic ? [skip] : []),
          ...(logMessage === undefined ? [] : [breakpointLogCommand(logMessage, this.logPrefix)]),
          // Keep the native ID so a checkpoint before the one-shot hit can rearm it.
          ...(policy?.once && observer ? ["stop -disable " + output] : []),
        ].join("; ");
        if (callback) await this.send("stop -command " + quote(callback) + " " + output, operation);
        if (logMessage !== undefined) {
          await this.send("stop -quiet " + output, operation);
          await this.send("stop -continue " + output, operation);
        }
        if (observer && policy) {
          const variable = "ww_breakpoint_hits(" + output + ")";
          await this.send("set " + variable + " 0", operation);
          await this.send("set ww_breakpoint_ticks(" + output + ") {}", operation);
          await this.send("stop -quiet " + observer, operation);
          await this.send("stop -continue " + observer, operation);
          await this.send("stop -command " + quote("ww_count_hit " + output) + " " + observer, operation);
          this.countedBreakpoints.set(output, { observer, policy });
        }
      } catch (error) {
        if (this.child && !operation.aborted) {
          const ids = observer ? [observer, output] : [output];
          for (const id of ids)
            await this.send("stop -delete " + id, operation).catch(() => this.dispose());
        }
        throw error;
      }
    }
    if (/^(?:run|step|restore|rewind|reverse)/.test(String(action)))
      this.solverActive = false;
    return { action, output };
  }

  private async solverDeclaration(field: string, object: string | undefined, operation: AbortSignal, fallback = true) {
    // For a packed struct member the solver report lists the whole struct.
    if (object && solverField.test(field)) {
      const path = quote(object + "." + field);
      try {
        const output = await this.send('join [lindex [show ' + path + ' -where] 1] "\\n"', operation);
        const match = /^([^\r\n]+)\r?\n([1-9]\d*)$/.exec(output);
        if (match && Number.isSafeInteger(Number(match[2]))) return { file: match[1], line: Number(match[2]) };
      } catch (error) {
        operation.throwIfAborted();
        if (!/UCLI-CMD-UNKNOWN-OBJ/.test(String(error))) throw error;
      }
    }
    if (!fallback) return;
    const report = await this.send("constraints show -variables -verbosity high", operation);
    return readSolverVariableLocation(report, field);
  }

  private async readPackedSolverRecord(object: string, name: string, operation: AbortSignal) {
    const path = quote(object + "." + name);
    try {
      return await this.send(
        "if {[lindex [show " + path + " -type] 1 0] eq \"PACKED_STRUCT\"} {get " + path + " -radix binary}",
        operation,
      );
    } catch (error) {
      operation.throwIfAborted();
      if (!/UCLI-CMD-UNKNOWN-OBJ/.test(String(error))) throw error;
    }
  }

  private async readPackedSolverLayouts(object: string, original: string, sourceDirectory: string, operation: AbortSignal) {
    const layouts: SolverPackedLayout[] = [];
    const report = await this.send("constraints show -variables -verbosity high", operation);
    const { values } = readOriginalSolverObject(original);
    const resolveSource = (file: string) => {
      const filename = resolve(sourceDirectory, file);
      return realpath(filename).catch(() => filename);
    };
    for (const [root, value] of values) {
      if (!solverField.test(root)) continue;
      const expected = readSolverVariableLocation(report, root);
      if (!expected) continue;
      const binary = await this.readPackedSolverRecord(object, root, operation);
      // After a distribution run the object can hold the last sample.
      // The original solver value and the live member layout are separate inputs.
      const packed = binary && splitVcsPackedStruct(root, binary, value);
      if (!packed) continue;
      const location = await this.solverDeclaration(root, object, operation, false);
      if (!location || expected.line !== location.line ||
          await resolveSource(expected.file) !== await resolveSource(location.file)) continue;
      layouts.push({ root, originalBits: packed.bits, members: await this.describePackedSolverMembers(object, packed, operation) });
    }
    return layouts;
  }

  private async describePackedSolverMembers(
    object: string, packed: NonNullable<ReturnType<typeof splitVcsPackedStruct>>, operation: AbortSignal,
  ): Promise<SolverPackedLayout["members"]> {
    const members: SolverPackedLayout["members"] = [];
    for (const [index, range] of packed.ranges.entries()) {
      const type = await this.send(
        "if {![catch {show " + quote(object + "." + range.name) + " -type} ww_type]} {lindex $ww_type 1}",
        operation,
      );
      members.push({
        ...range, selection: packed.selections[index].selection,
        ...readVcsPackedMemberType(type, range.high - range.low + 1),
      });
    }
    return members;
  }

  private async verifyPackedSolverLayouts(
    object: string | undefined, layouts: SolverPackedLayout[], distribution: string, operation: AbortSignal,
  ) {
    if (!object || !layouts.length) return [];
    const columns = readSolverDistribution(distribution);
    const verified: SolverPackedLayout[] = [];
    for (const layout of layouts) {
      if (!columns.some(column => column.name === layout.root && solverPackedColumnType(column.type, layout.originalBits.length)))
        continue;
      const binary = await this.readPackedSolverRecord(object, layout.root, operation);
      const live = binary && splitVcsPackedStruct(layout.root, binary);
      if (live && live.bits.length === layout.originalBits.length && live.ranges.length === layout.members.length &&
          live.ranges.every(({ name, high, low }, index) => {
            const member = layout.members[index];
            return name === member.name && high === member.high && low === member.low;
          }))
        verified.push(layout);
    }
    return verified;
  }

  private async readSolverObject(object: string, names: ReadonlySet<string>, operation: AbortSignal) {
    const values = new Map<string, string>();
    const sizes = new Map<string, number>();
    const read = async (name: string) => {
      try {
        return await this.send("get " + quote(object + "." + name), operation);
      } catch (error) {
        operation.throwIfAborted();
        if (!/UCLI-CMD-UNKNOWN-OBJ/.test(String(error))) throw error;
      }
    };
    for (const name of names) {
      if (!name.endsWith(solverSizeSuffix)) continue;
      const array = name.slice(0, -solverSizeSuffix.length);
      if (!solverField.test(array)) continue;
      const value = await read(array);
      const elements = value === undefined ? undefined : readVcsAggregate(value);
      if (!elements || elements.some(element => /^[A-Za-z_][\w$]*\s*=>/.test(element))) continue;
      sizes.set(array, elements.length);
      values.set(name, String(elements.length));
      for (const [index, element] of elements.entries()) addVcsRecordFields(values, array + "[" + index + "]", element);
    }
    const snapshot = { values, sizes };
    for (const name of names) {
      if (!solverField.test(name) || this.solverObjectValue(snapshot, name) !== undefined) continue;
      const value = await read(name);
      if (value !== undefined) addVcsRecordFields(values, name, value);
    }
    return snapshot;
  }

  private solverObjectValue(snapshot: Awaited<ReturnType<VcsUcliSession["readSolverObject"]>>, name: string) {
    for (const [array, size] of snapshot.sizes) {
      if (!name.startsWith(array + "[")) continue;
      const index = /^\[(\d+)\]/.exec(name.slice(array.length));
      if (index && Number(index[1]) >= size) return null;
    }
    return snapshot.values.get(name);
  }

  status() {
    return {
      active: this.child !== undefined,
      reverseStep: this.reverse,
      checkpoint: this.reverse && this.commands.has("checkpoint"),
      threads: this.commands.has("thread"),
      stack: this.commands.has("stack"),
      variables: this.commands.has("show"),
      objects: this.commands.has("show") && this.commands.has("get"),
      breakpoints: this.commands.has("stop"),
      statementStep: this.commands.has("step"),
      solver: this.commands.has("step") && this.commands.has("constraints"),
      solverActive: this.solverActive,
    };
  }

  private async runWithSolverCheckpointCleanup(command: string, operation: AbortSignal, motion = false) {
    if (!this.status().checkpoint) return this.send(command, operation, motion);
    return this.withCheckpointSlot(operation, async existing => {
      try {
        return await this.send(command, operation, motion);
      } finally {
        if (this.child && !operation.aborted) {
          const current = await this.send("checkpoint -list", operation);
          for (const [, id] of current.matchAll(/^[\t ]*(\d+):[^\r\n]*\bDescr\s*:\s*after (?:constraints|re-randomize)[\t ]*$/gm)) {
            if (!existing.has(id)) await this.send("checkpoint -kill " + id, operation);
          }
        }
      }
    });
  }

  private async bindObjectId(objectPath: string, operation: AbortSignal) {
    // The declared type provides a probe method. VCS reports the dynamic class in its binding.
    const type = await this.send("show " + quote(objectPath) + " -type -limit 1", operation);
    const className = /\bCLASS\s+\\?([\w$]+(?:#\(-?\d+\))?)(?=\\? )/.exec(type)?.[1];
    if (!className) return;
    const probe = await this.send("stop -in " + quote(className + "::new") + " -object " + quote(objectPath), operation);
    if (!/^\d+$/.test(probe)) throw Error("VCS did not return an object breakpoint ID.");
    try {
      const binding = await this.send("stop -show " + probe, operation);
      return /-object_id\s+\{([^{}\n]+ @\d+)\}/.exec(binding)?.[1];
    } finally {
      if (this.child && !operation.aborted) await this.send("stop -delete " + probe, operation);
    }
  }

  private async reverseToObjectCreation(
    routine: string | undefined, objectPath: string | undefined, objectId: string | undefined, operation: AbortSignal,
  ) {
    if (!this.reverse || !this.status().checkpoint)
      throw Error("Reverse object creation requires a VCS session with reverse checkpoints.");
    if (!routine && objectPath) objectId = await this.bindObjectId(objectPath, operation);
    const resolved = !routine && objectId ? objectConstructor(objectId) : undefined;
    routine ??= resolved?.routine;
    if (!routine) throw Error("Enter the qualified VCS constructor name for this object.");
    if (!/(?:\.|::)new\s*$/.test(routine))
      throw Error("Specify the VCS constructor name ending in new.");
    const constructor = routine;
    const selector = objectId ? "-object_id " + quote(objectId) : objectPath && "-object " + quote(objectPath);
    if (!selector) throw Error("VCS could not bind the selected object.");
    return this.withCheckpointSlot(operation, async (existing, temporarySlot, depth) => {
      if (depth !== undefined && !temporarySlot && existing.size >= depth)
        throw Error("The VCS checkpoint table has no slot for the current position.");
      const keepFuture = await this.send("config keepfuture", operation);
      if (keepFuture !== "off" && keepFuture !== "on")
        throw Error("VCS did not report the checkpoint retention setting.");
      const breakpoint = await this.send(
        "stop -in " + quote(constructor) + " " + selector, operation,
      );
      if (!/^\d+$/.test(breakpoint)) throw Error("VCS did not return an object breakpoint ID.");
      let checkpoint: string | undefined;
      let moved = false;
      let reachedCreation = false;
      try {
        const binding = await this.send("stop -show " + breakpoint, operation);
        if (!/-object_id\s+[^\n]*@\d+/.test(binding))
          throw Error("VCS could not bind the selected object.");
        if (keepFuture === "off" && await this.send("config keepfuture on", operation) !== "on")
          throw Error("VCS could not retain the current position for reverse object creation.");
        checkpoint = await this.send("checkpoint -add {Wave Workbench object creation}", operation);
        if (!/^\d+$/.test(checkpoint)) throw Error("VCS did not return the current checkpoint ID.");
        moved = true;
        const command = "run -reverse -breakpoint " + breakpoint;
        const output = this.solverActive
          ? await this.runWithSolverCheckpointCleanup(command, operation, true)
          : await this.send(command, operation, true);
        const stack = await this.send("stack", operation);
        if (/\b(?:UCLI-REV-(?:RS|START)|INT-2)\b/.test(output) ||
            !stack.includes(resolved?.stackName ?? constructor.trimEnd()))
          throw Error("VCS did not reach the selected object's constructor.");
        reachedCreation = true;
        return output;
      } catch (error) {
        if (moved && this.child && !operation.aborted)
          await this.send("checkpoint -join " + checkpoint, operation);
        throw error;
      } finally {
        if (reachedCreation) this.solverActive = false;
        if (this.child && !operation.aborted) {
          await this.send("stop -delete " + breakpoint, operation);
          if (checkpoint && /^\d+$/.test(checkpoint))
            await this.send("checkpoint -kill " + checkpoint, operation);
          if (keepFuture === "off") await this.send("config keepfuture off", operation);
        }
      }
    });
  }

  private async withCheckpointSlot<T>(
    operation: AbortSignal, task: (existing: Set<string>, temporarySlot: boolean, depth?: number) => Promise<T>,
  ) {
    const previous = await this.send("checkpoint -list", operation);
    const existing = new Set([...previous.matchAll(/^[\t ]*(\d+):/gm)].map(row => row[1]));
    const value = Number(await this.send("config checkpointdepth", operation));
    const depth = isVcsCheckpointDepth(value) ? value : undefined;
    const temporarySlot = depth !== undefined && depth < maxCheckpointDepth && existing.size >= depth;
    if (temporarySlot) await this.send("config checkpointdepth " + (depth + 1), operation);
    try {
      return await task(existing, temporarySlot, depth);
    } finally {
      if (temporarySlot && this.child && !operation.aborted)
        await this.send("config checkpointdepth " + depth, operation);
    }
  }

  async configureCheckpointDepth(depth: number, operation: AbortSignal) {
    if (!this.status().checkpoint) throw Error("vcsCheckpointDepth requires a reverse-enabled VCS session.");
    if (Number(await this.send("config checkpointdepth " + depth, operation)) !== depth)
      throw Error("VCS did not confirm the configured checkpoint capacity.");
  }

  async checkpointBreakpointCounts(operation: AbortSignal): Promise<VcsCheckpointCounts> {
    if (!this.countedBreakpoints.size) return new Map();
    const counts = this.parseBreakpointCounts(await this.send("ww_checkpoint_counts", operation));
    return new Map([...this.countedBreakpoints].map(([id, point]) => [point, counts.get(id)]));
  }

  async exportCheckpointArchive(path: string, operation: AbortSignal) {
    if (!this.status().checkpoint || !sourcePath.test(path))
      throw Error("A reverse-enabled VCS session and valid archive path are required.");
    return this.withCheckpointSlot(operation, async (existing, temporarySlot, depth) => {
      let saved: string[] = [];
      try {
        await this.send("checkpoint -session " + quote(path) + " -save", operation);
      } finally {
        if (this.child && !operation.aborted) {
          const current = await this.send("checkpoint -list", operation);
          saved = [...current.matchAll(/^[\t ]*(\d+):[^\r\n]*\bDescr[\t ]*:[\t ]*at session save[\t ]*$/gm)]
            .map(row => row[1]).filter(id => !existing.has(id));
          // The new anchor is already in the archive. Release its temporary live slot.
          if (temporarySlot)
            for (const id of saved) await this.send("checkpoint -kill " + id, operation);
        }
      }
      if (saved.length !== 1) throw Error("VCS did not identify the checkpoint created by the archive.");
      return { checkpoint: saved[0], retained: !temporarySlot, depth };
    });
  }

  async importCheckpointArchive(path: string, id: string, keepFuture: boolean, operation: AbortSignal,
    relativeBreakpoints: ReadonlyMap<string, string> = new Map(),
  ) {
    if (!this.status().checkpoint || !sourcePath.test(path) || !/^\d+$/.test(id))
      throw Error("A reverse-enabled VCS session and valid archive are required.");
    await this.send("checkpoint -session " + quote(path) + " -restore", operation);
    await this.send("checkpoint -join " + id, operation);
    const restored = new Set<string>();
    if (relativeBreakpoints.size) {
      const listing = await this.send("stop -show *", operation);
      const visible = [...listing.matchAll(/^\s*(\d+):\s+(.+)$/gm)];
      const remove: string[] = [];
      for (const [, breakpoint, description] of visible) {
        const delay = relativeBreakpoints.get(breakpoint);
        const nativeDelay = /^-relative\s+(\S+)/.exec(description)?.[1];
        if (delay !== undefined && nativeDelay && time.test(nativeDelay) &&
            parseTimeToFs(nativeDelay) === delay)
          restored.add(breakpoint);
        else
          remove.push(breakpoint);
      }
      if (remove.length)
        await this.send("foreach id {" + remove.join(" ") + "} {stop -delete $id}", operation);
    } else {
      await this.send("stop -delete *", operation);
    }
    await this.send("config keepfuture " + (keepFuture ? "on" : "off"), operation);
    return restored;
  }

  async detectRestoredSolver(operation: AbortSignal) {
    try {
      this.solverActive = /\bserial:\s*\d+/.test(await this.send("constraints show -where", operation));
    } catch (error) {
      operation.throwIfAborted();
      if (!/UCLI-REV-RO|constraint solver debug mode/i.test(String(error))) throw error;
      this.solverActive = false;
    }
  }

  async archiveBreakpointCounts(operation: AbortSignal) {
    return this.countedBreakpoints.size
      ? this.parseBreakpointCounts(await this.send("ww_checkpoint_counts", operation))
      : new Map<string, bigint>();
  }

  checkpointCountForBreakpoint(snapshot: VcsCheckpointCounts, id: string) {
    const point = this.countedBreakpoints.get(id);
    if (!point) return undefined;
    return snapshot.has(point) ? snapshot.get(point) ?? null : 0n;
  }

  bindCheckpointCount(snapshot: VcsCheckpointCounts, id: string, hits: bigint | undefined): VcsCheckpointCounts {
    const point = this.countedBreakpoints.get(id);
    return point ? new Map(snapshot).set(point, hits) : snapshot;
  }

  async archiveBreakpointTicks(id: string, hits: bigint, operation: AbortSignal, checkpoint?: string) {
    const variable = checkpoint === undefined
      ? "ww_breakpoint_ticks(" + id + ")"
      : "ww_saved_ticks(" + checkpoint + "," + id + ")";
    const length = await this.send(
      "if {[info exists " + variable + "]} {llength $" + variable + "} else {set ww_length -1}", operation,
    );
    if (length !== String(hits)) return undefined;
    const ticks: string[] = [];
    for (let start = 0n; start < hits; start += 128n) {
      const slice = await this.send("lrange $" + variable + " " + start + " " + (start + 127n), operation);
      ticks.push(...slice.split(/\s+/));
    }
    return ticks;
  }

  async restoreArchiveBreakpointCount(
    id: string, hits: bigint, ticks: string[] | undefined, operation: AbortSignal,
  ) {
    if (ticks?.length) await this.writeArchiveTicks("ww_breakpoint_ticks(" + id + ")", ticks, operation);
    await this.restoreBreakpointCounts(new Map([[id, hits]]), operation);
  }

  async bindArchiveCheckpointTicks(checkpoint: string, id: string, ticks: string[], operation: AbortSignal) {
    if (this.countedBreakpoints.has(id))
      await this.writeArchiveTicks("ww_saved_ticks(" + checkpoint + "," + id + ")", ticks, operation);
  }

  private async writeArchiveTicks(variable: string, ticks: string[], operation: AbortSignal) {
    await this.send("set " + variable + " {}", operation);
    for (let start = 0; start < ticks.length; start += 128) {
      const chunk = ticks.slice(start, start + 128);
      await this.send("lappend " + variable + " " + chunk.join(" ") + "; set ww_buffer {}", operation);
    }
  }

  async saveCheckpointTimeline(checkpoint: string, operation: AbortSignal) {
    if (this.countedBreakpoints.size)
      await this.send("ww_save_timeline " + checkpoint, operation);
  }

  async forgetCheckpointTimelines(checkpoints: string[], operation: AbortSignal) {
    if (checkpoints.length)
      await this.send("foreach checkpoint {" + checkpoints.join(" ") +
        "} {array unset ww_saved_ticks \"$checkpoint,*\"}", operation);
  }

  async restoreCheckpointBreakpointCounts(
    snapshot: VcsCheckpointCounts,
    operation: AbortSignal,
    timeline?: string,
  ) {
    const counts = new Map<string, bigint>();
    for (const [id, point] of this.countedBreakpoints) {
      // A definition added after this checkpoint begins counting on replay.
      const hits = snapshot.has(point) ? snapshot.get(point) : 0n;
      if (hits === undefined) continue;
      if (timeline && hits > 0n)
        await this.send("ww_load_timeline " + timeline + " " + id, operation);
      counts.set(id, hits);
    }
    await this.restoreBreakpointCounts(counts, operation);
  }

  async restoreBreakpointCountsBefore(tick: bigint, atStart: boolean, operation: AbortSignal) {
    if (!this.countedBreakpoints.size) return true;
    const counts = this.parseBreakpointCounts(
      await this.send("ww_counts_before " + tick + " " + Number(atStart), operation),
    );
    await this.restoreBreakpointCounts(counts, operation);
    return counts.size === this.countedBreakpoints.size;
  }

  async markBreakpointCountGap(tick: bigint, operation: AbortSignal) {
    if (!this.countedBreakpoints.size) return false;
    await this.send("ww_mark_count_gap " + tick, operation);
    return true;
  }

  private parseBreakpointCounts(output: string) {
    const counters = new Map<string, bigint>();
    const items = output.split(/\s+/);
    for (let index = 0; index + 1 < items.length; index += 2) {
      const id = items[index];
      if (this.countedBreakpoints.has(id) && /^\d+$/.test(items[index + 1]))
        counters.set(id, BigInt(items[index + 1]));
    }
    return counters;
  }

  private async restoreBreakpointCounts(counts: ReadonlyMap<string, bigint>, operation: AbortSignal) {
    for (const [id, hits] of counts) {
      const entry = this.countedBreakpoints.get(id);
      if (!entry) continue;
      const { count, once, periodic } = entry.policy;
      const target = BigInt(count);
      const elapsed = periodic ? hits % target : hits;
      const remaining = elapsed < target ? target - 1n - elapsed : 0n;
      const enabled = !once || hits < target;
      // Re-enable the breakpoint to reset VCS's pending skip state.
      await this.send("stop -disable " + id, operation);
      try {
        await this.send("stop -skip " + remaining + " " + id, operation);
        await this.send("ww_restore_count " + id + " " + hits, operation);
      } finally {
        if (enabled && this.child && !operation.aborted)
          await this.send("stop -enable " + id, operation);
      }
    }
  }

  interrupt() {
    const pid = this.child?.pid;
    if (!pid || !this.processGroup || !this.pending?.interruptible)
      return false;
    try {
      const interrupted = process.kill(-pid, "SIGINT");
      if (interrupted) this.pending.interrupted = true;
      return interrupted;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      return false;
    }
  }

  private async installWaveValueProbe(path: string, key: string, width: string, kind: string,
    object: { path: string; id: string } | undefined,
    sampleAt: { file: string; line: string } | undefined, operation: AbortSignal) {
    const callback = String.raw`apply {{prefix path identity runtimeId key width kind} {
      set env [senv];
      if {![regexp -line {^time:[ \t]+([0-9]+)} $env -> tick] ||
          ![regexp -line {^timePrecision:[ \t]+([0-9]+)[ \t]*([a-z]+)} $env -> multiplier unit]} {return};
      if {$kind eq "bits"} {set value [string repeat x $width]} else {set value "?"};
      if {$identity eq {} || (![catch {get $identity -radix decimal} actual] && $actual eq $runtimeId)} {
        if {$kind in {real collection-vpi collection-vpi-real}} {
          set tag [format {%s%s %s %s%s} $prefix $key $tick $multiplier $unit];
          if {$kind eq "real"} {
            if {![catch {${readRealVpi}}]} {return}
          } else {
            if {![catch {${readCollectionVpi}}]} {return}
          };
        } else {
          set value [${waveValueTcl} $path $kind $width]
        }
      };
      puts "$prefix$key $tick $multiplier$unit $value";
      flush stdout
    }} `.replace(/\n\s*/g, " ") +
      [this.fieldWavePrefix, path, object?.path ?? "", object?.id ?? "", key, width, kind].map(quote).join(" ");
    const point = sampleAt
      ? "stop -line " + sampleAt.line + " -file " + quote(sampleAt.file)
      : "stop -change " + quote(path);
    const id = await this.send(point + " -continue -command " + quote(callback), operation);
    if (!/^\d+$/.test(id)) throw Error("VCS could not watch " + path + ".");
    this.fieldProbeIds.add(id);
    if (sampleAt) {
      const binding = await this.send("stop -show " + id, operation).catch(() => "");
      if (!new RegExp(`(?:^|\\s)-line ${sampleAt.line}(?:\\s|$)`).test(binding)) {
        await this.removeWaveValueProbe(id, operation).catch(() => {});
        throw Error("VCS did not bind " + sampleAt.file + ":" + sampleAt.line + ".");
      }
    }
    return id;
  }
  private async removeWaveValueProbe(id: string, operation: AbortSignal) {
    const output = await this.send("stop -delete " + id, operation);
    this.fieldProbeIds.delete(id);
    return output;
  }

  private async installUvmSequenceThreadProbes(operation: AbortSignal) {
    const routine = "uvm_pkg.\\uvm_sequence_base::start ";
    const declaration = await this.send(`set p [lindex [show ${quote(routine)} -where] 1]; \
      list [binary encode hex [encoding convertto utf-8 [lindex $p 0]]] [lindex $p 1]`, operation);
    const [, encoded, line] = /^([0-9a-f]+) ([1-9]\d*)$/.exec(declaration) ?? [];
    if (!encoded || !line) throw Error("VCS could not locate UVM sequence_base::start.");
    const file = Buffer.from(encoded, "hex").toString("utf8");
    const source = (await readFile(file, "utf8")).split(/\r?\n/);
    const bodyLines: number[] = [];
    for (let index = Number(line) - 1; index < source.length && !/^\s*endtask\b/.test(source[index]); index++) {
      if (/^\s*body\(\s*\)\s*;\s*$/.test(source[index])) bodyLines.push(index + 1);
    }
    if (bodyLines.length !== 1 || !sourcePath.test(file))
      throw Error("The VCS UVM sequence body dispatch location is unavailable.");
    const installed: string[] = [];
    const probes = [
      ["start", "stop -in " + quote(routine)],
      ["body", "stop -line " + bodyLines[0] + " -file " + quote(file)],
      ["end", "stop -in " + quote(routine) + " -end"],
    ];
    try {
      for (const [phase, spec] of probes) {
        const id = await this.send(spec, operation);
        if (!/^\d+$/.test(id)) throw Error("VCS did not return a sequence tracepoint ID.");
        installed.push(id);
        const callback = String.raw`apply {{prefix phase} {
          set env [senv];
          if {![regexp -line {^activeThread:[ \t]+([1-9][0-9]*)} $env -> thread] ||
              ![regexp -line {^time:[ \t]+([0-9]+)} $env -> tick] ||
              ![regexp -line {^timePrecision:[ \t]+([0-9]+)[ \t]*([a-z]+)} $env -> multiplier unit] ||
              [catch {get this.m_inst_id -radix decimal} object] || ![string is digit -strict $object]} { return };
          set name {};
          catch {set name [get this.m_leaf_name -radix decimal]};
          set encoded [binary encode hex [encoding convertto utf-8 $name]];
          puts "$prefix$phase $tick $multiplier$unit $thread $object $encoded";
          flush stdout
        }} ${quote(this.sequencePrefix)} ${phase}`.replace(/\n\s*/g, " ");
        await this.send("stop -command " + quote(callback) + " " + id, operation);
        await this.send("stop -continue " + id, operation);
      }
    } catch (error) {
      if (this.child && !operation.aborted)
        for (const id of installed) await this.send("stop -delete " + id, operation).catch(() => undefined);
      throw error;
    }
    for (const id of installed) this.sequenceProbeIds.add(id);
    return installed.join(" ");
  }

  private async installUvmFactoryCreationProbes(operation: AbortSignal, classes: readonly string[]) {
    const recorder = String.raw`namespace eval ::ww_factory_recording {
      variable points {};
      variable classes {};
      proc returned {prefix factory routine method} {
        variable points;
          set frames [split [string trim [stack]] "\n"];
          set active [lindex $frames end];
          if {[string trim [lindex $active end]] ne [string trim $routine]} {return};
          set caller [string trim [lindex [lindex $frames end-1] end]];
          if {$factory eq {} && $caller ne [string trim $routine] && [string match "*::$method" $caller] &&
              [dict exists $points $caller]} {return};
          set state [senv];
          if {![regexp { -line ([1-9][0-9]*) -file (.+?) -scope } $active -> line source] ||
              ![regexp -line {^time:[ \t]+([0-9]+)} $state -> tick] ||
              ![regexp -line {^timePrecision:[ \t]+([0-9]+)[ \t]*([a-z]+)} $state -> multiplier unit] ||
              [catch {get name -radix decimal} name] ||
              [catch {get parent_inst_path -radix decimal} parent]} {
            puts [format {%smissed} $prefix]; return
          };
          set id null;
          if {![catch {get $method.m_inst_id -radix decimal} found] && [string is digit -strict $found]} {
            set id $found;
            set missing [catch {get $method.type_name -radix decimal} type];
            if {!$missing && $type eq {}} {set missing 1};
          } elseif {![catch {get $method -radix decimal} result] && $result eq "null"} {
            set requested [expr {[string match *_by_name $method] ? "requested_type_name" : "requested_type.type_name"}];
            set type {};
            catch {set type [get $requested -radix decimal]};
            set missing 0;
          } else {set missing 1};
          set path [join [lsearch -all -inline -not -exact [list $parent $name] {}] "."];
          if {$id ne "null" && [string match create_component_* $method] &&
              ![catch {get $method.m_name -radix decimal} component] && $component ne {}} {
            set path $component
          };
          if {$missing || [string length $path]+[string length $type] > 8192} {
            puts [format {%smissed} $prefix]; return
          };
          set callers [join [lrange $frames end-2 end] "\n"];
          if {[string length $callers] > 2048} {set callers {}};
          lassign [lmap value [list [string trim $source "{}"] $path $type $callers $factory] {
            binary encode hex [encoding convertto utf-8 $value]
          }] sourceHex pathHex typeHex callerHex factoryHex;
          if {$callerHex eq {}} {set callerHex -};
          puts [string trimright "$prefix$tick $multiplier$unit $method $id $sourceHex $line $pathHex $typeHex $callerHex $factoryHex"];
          flush stdout
      };
      proc bind {prefix factory} {
        variable points;
        variable classes;
        if {[dict exists $classes $factory]} {return 1};
        if {![regexp {^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)::([A-Za-z_$][\w$]*)$} $factory -> owner name]} {return 0};
        set label [expr {$factory eq "uvm_pkg::uvm_default_factory" ? {} : $factory}];
        set count 0;
        foreach method {__METHODS__} {
          set routine [format {%s.\%s::%s } $owner $name $method];
          if {[dict exists $points [string trim $routine]]} {incr count; continue};
          if {[catch {show $routine -where} located] ||
              [string trim [lindex $located 0]] ne [string trim $routine]} {continue};
          set id [stop -in $routine -end];
          if {![string is digit -strict $id]} {error "VCS did not return a factory method tracepoint ID."};
          try {
            stop -command [list ::ww_factory_recording::returned $prefix $label $routine $method] $id;
            stop -quiet $id;
            stop -continue $id;
          } on error {detail} {
            stop -delete $id;
            error $detail
          };
          dict set points [string trim $routine] $id;
          puts [format "%sprobe %s" $prefix $id];
          incr count
        };
        if {$count} {dict set classes $factory 1};
        flush stdout;
        return $count
      };
      proc installed {prefix} {
        if {[catch {stop -in uvm_factory::new -object f} probe] || ![string is digit -strict $probe]} {return};
        try {
          set binding [stop -show $probe];
        } finally {
          stop -delete $probe
        };
        if {![regexp -- {-object_id[ \t]+\{\\?([^{} \t]+) @[0-9]+\}} $binding -> factory]} {return};
        if {[catch {bind $prefix $factory} count] || !$count} {
          puts [format "%sdiscovery-unavailable %s" $prefix $factory];
          flush stdout
        }
      };
    }`.replace("__METHODS__", Object.keys(uvmFactoryCreationMethods).join(" "));
    await this.send(await this.stageTcl(recorder, operation), operation);
    const prefix = quote(this.factoryPrefix);
    try {
      for (const factory of new Set(["uvm_pkg::uvm_default_factory", ...classes])) {
        const count = await this.send("::ww_factory_recording::bind " + prefix + " " + quote(factory), operation);
        if (!/^[1-9]\d*$/.test(count)) throw Error("VCS could not bind a creation method declared by " + factory + ".");
      }
      const service = quote("uvm_pkg.\\uvm_default_coreservice_t::set_factory ");
      const install = await this.send("if {![catch {show " + service + " -where} found] && [llength $found] > 1} {stop -in " + service + "}", operation);
      if (/^\d+$/.test(install)) {
        this.factoryProbeIds.add(install);
        await this.send("stop -command " + quote("::ww_factory_recording::installed " + prefix) + " " + install, operation);
        await this.send("stop -quiet " + install, operation);
        await this.send("stop -continue " + install, operation);
      }
    } catch (error) {
      await this.removeFactoryCreationProbes(operation).catch(() => undefined);
      throw error;
    }
    return [...this.factoryProbeIds].join(" ");
  }

  private async removeFactoryCreationProbes(operation: AbortSignal) {
    for (const id of this.factoryProbeIds) {
      await this.send("stop -delete " + id, operation);
      this.factoryProbeIds.delete(id);
    }
    await this.send("if {[namespace exists ::ww_factory_recording]} {namespace delete ::ww_factory_recording}", operation);
  }

  private async stageTcl(command: string, operation: AbortSignal) {
    // Interactive UCLI can split a long input line inside a Tcl word.
    const encoded = Buffer.from(command).toString("base64");
    await this.send("set ww_object_query {}", operation);
    for (const chunk of encoded.match(/.{1,2048}/g) ?? [])
      await this.send("append ww_object_query {" + chunk + "}; list", operation);
    return "try { eval [encoding convertfrom utf-8 [binary decode base64 $ww_object_query]] } " +
      "finally { unset -nocomplain ww_object_query }";
  }

  private send(
    command: string,
    operation: AbortSignal,
    motion = false,
  ): Promise<string> {
    operation.throwIfAborted();
    if (this.pending) throw Error("A VCS UCLI command is already running.");
    const child = this.child;
    if (!child) throw Error("VCS UCLI is disconnected.");
    return new Promise((resolve, reject) => {
      const marker = "WW_UCLI_" + randomUUID();
      const cancel = () => this.dispose();
      const interruptible = motion && this.processGroup;
      const timeout = interruptible
        ? undefined
        : setTimeout(() => this.dispose(), 30000);
      operation.addEventListener("abort", cancel, { once: true });
      this.pending = {
        marker,
        lines: [],
        bytes: 0,
        interruptible,
        finish: (result) => {
          this.pending = undefined;
          clearTimeout(timeout);
          operation.removeEventListener("abort", cancel);
          if (result instanceof Error) reject(result);
          else resolve(result);
        },
      };
      // Encode Tcl's result before printing the marker so multiline output
      // cannot be mistaken for the end of an operation.
      child.stdin.write(
        "set ww_code [catch {" +
          command +
          '} ww_result]; foreach ww_line [split $ww_result "\\n"] {puts $ww_line}; puts "' +
          marker +
          ' $ww_code"; flush stdout\n',
      );
    });
  }

  private shutdown(graceMs: number) {
    if (this.closing) return this.closing;
    const child = this.child;
    const processGroup = this.processGroup;
    this.child = undefined;
    this.reverse = false;
    this.processGroup = false;
    this.solverActive = false;
    this.objectBrowseQueryReady = false;
    this.sequenceProbeIds.clear();
    this.factoryProbeIds.clear();
    this.fieldProbeIds.clear();
    this.commands.clear();
    this.countedBreakpoints.clear();
    this.pending?.finish(
      Error("VCS UCLI session closed or exceeded its command limit."),
    );
    if (!child) return Promise.resolve(true);
    const signalChild = (signal: NodeJS.Signals) => {
      if (processGroup && child.pid) {
        try {
          process.kill(-child.pid, signal);
          return;
        } catch {
          // The process group may already have exited.
        }
      }
      child.kill(signal);
    };
    this.closing = new Promise<boolean>(resolve => {
      let forced = false;
      let force: NodeJS.Timeout | undefined;
      let deadline: NodeJS.Timeout | undefined;
      const finish = (clean: boolean) => {
        clearTimeout(grace);
        clearTimeout(force);
        clearTimeout(deadline);
        resolve(clean);
      };
      const grace = setTimeout(() => {
        forced = true;
        signalChild("SIGTERM");
        force = setTimeout(() => {
          signalChild("SIGKILL");
          deadline = setTimeout(() => finish(false), 1000).unref();
        }, 1000).unref();
      }, graceMs).unref();
      child.once("close", (code, signal) => finish(!forced && code === 0 && signal === null));
      child.stdin.end("quit\n");
    }).finally(() => { this.closing = undefined; });
    return this.closing;
  }

  async close() {
    this.interrupt();
    if (!await this.shutdown(30_000))
      throw Error("VCS did not shut down cleanly. Simulation output may be incomplete.");
  }

  async waitForProcessClose() {
    await this.processClosed;
  }

  dispose() {
    void this.shutdown(1000);
  }
}

// SPDX-License-Identifier: MPL-2.0

import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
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
};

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
) {
  operation.throwIfAborted();
  if (!signals.length || signals.length > 32 || signals.some(name => !name.length || name.length > 4096 || /[\r\n\0]/.test(name)))
    throw Error("Specify 1–32 VHDL trace signal paths.");
  const directory = await mkdtemp(join(tmpdir(), "wave-verdi-trace-"));
  try {
    const command = direction === "drivers" ? "npiSrcTraceDriver" : "npiSrcTraceLoad";
    const script = join(directory, "trace.tcl");
    await writeFile(script, signals.map((name, index) => {
      const encoded = Buffer.from(name).toString("hex");
      return "if {[" + command + " [encoding convertfrom utf-8 [binary format H* " + encoded +
        "]] -output trace-" + index + ".txt] != 1} { exit 2 }";
    }).join("\n") + "\nexit\n", { mode: 0o600 });
    const binary = verdiHome ? join(verdiHome, "bin", "verdi") : "verdi";
    try {
      await promisify(execFile)(binary, ["-batch", "-nologo", "-dbdir", database, "-play", script], {
        cwd: directory, signal: operation, timeout: 120_000, maxBuffer: 4 * 1024 * 1024,
        env: verdiHome ? { ...process.env, VERDI_HOME: verdiHome } : process.env,
      });
    } catch (error) {
      operation.throwIfAborted();
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        throw Error("VHDL source tracing requires Verdi. Set waveWorkbench.verdiHome.");
      throw Error("Verdi batch source trace failed.", { cause: error });
    }
    const reports = [];
    for (const [index, signal] of signals.entries()) {
      const file = join(directory, "trace-" + index + ".txt");
      const info = await stat(file);
      if (!info.isFile() || info.size > 4 * 1024 * 1024) throw Error("Invalid Verdi trace report size.");
      reports.push(parseVhdlTraceReport(await readFile(file, { encoding: "utf8", signal: operation }), signal, direction));
    }
    return reports;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

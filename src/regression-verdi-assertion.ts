// SPDX-License-Identifier: MPL-2.0

import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { findVcsKdb } from "./regression-dvsim";
import { assertFsdbRecordingIdentity, inspectFsdbRecording } from "./fsdb-recording";
import { verdiAssertionDump } from "./verdi-assertion-operations";

export async function collectVerdiAssertionAnalysis(
  output: string, simulation: string, waveform: string, path: string,
  timing: { start: string; end?: string; scaleFs: string },
  run: (
    command: { program: string; args: string[] }, cwd: string, log: string,
  ) => Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: string }>,
  verdiHome = process.env.VERDI_HOME || process.env.NOVAS_HOME,
) {
  const report = { path, waveform, ...timing };
  if (!timing.end || ![timing.start, timing.end].every(tick => /^\d+$/.test(tick)) ||
      !/^[\w$]+(?:\.[\w$]+|\[\d+\])*$/.test(path))
    return { status: "unavailable" as const, ...report, error: "Verdi analysis requires a timed hierarchical assertion." };
  if (!(await findVcsKdb(simulation)))
    return { status: "unavailable" as const, ...report, error: "The rerun executable has no VCS KDB." };

  const recordingIdentity = (await inspectFsdbRecording(waveform))?.identity;
  const directory = resolve(output, "verdi-assertion");
  await mkdir(directory);
  const script = resolve(directory, "analyze.tcl");
  const log = resolve(directory, "verdi.log");
  const logDirectory = resolve(directory, "verdiLog");
  const nativeLog = resolve(logDirectory, "turbo.log");
  const annotations = resolve(directory, "annotations.txt");
  const evidence = { ...report, script, log, nativeLog, ...(recordingIdentity && { recordingIdentity }) };
  await writeFile(script, [
    'if {![llength [info commands srcDumpAssertDebWin]]} {puts stderr "Verdi Analyzer dump command is unavailable."; exit 2}',
    'if {![srcAssertDebOpen -AssertName {' + path + '} -beginTime ' + timing.start + ' -endTime ' + timing.end + ']} {exit 3}',
    'if {![srcDumpAssertDebWin]} {exit 4}',
    'exit 0',
    '',
  ].join("\n"), { flag: "wx", mode: 0o600 });
  const exit = await run({
    program: verdiHome ? resolve(verdiHome, "bin", "verdi") : "verdi",
    args: ["-batch", "-simflow", "-simBin", simulation, "-ssf", waveform, "-logdir", logDirectory, "-play", script],
  }, directory, log);
  if (exit.code !== 0)
    return { status: "unavailable" as const, ...evidence, exit };

  try {
    await assertFsdbRecordingIdentity(waveform, recordingIdentity);
    const info = await stat(nativeLog);
    if (!info.isFile() || info.size > 16 * 1024 * 1024)
      throw Error("The Verdi Analyzer log is missing or exceeds 16 MiB.");
    const contents = await readFile(nativeLog, "utf8");
    const dump = verdiAssertionDump(contents, { path, waveform, start: timing.start, end: timing.end });
    await writeFile(annotations, dump, { flag: "wx", mode: 0o600 });
    return { status: "collected" as const, ...evidence, exit, annotations };
  } catch (error) {
    return { status: "unavailable" as const, ...evidence, exit, error: String(error) };
  }
}

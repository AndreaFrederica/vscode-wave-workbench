// SPDX-License-Identifier: MPL-2.0

import { open, realpath, stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";

export function readRdaRecipe(value: unknown, root: string) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Specify the RDA Debug Facilitator scripts.");
  const data = value as Record<string, unknown>;
  const path = (input: unknown) => {
    if (typeof input !== "string" || !input || /[\0\r\n]/.test(input))
      throw Error("Specify RDA script and bucket list paths.");
    return resolve(root, input);
  };
  const options = (input: unknown) => {
    if (input === undefined) return;
    if (typeof input !== "string" || input.includes("\0"))
      throw Error("Specify RDA compiler and simulator options as strings.");
    return input;
  };
  return {
    buildScript: path(data.buildScript),
    rerunScript: path(data.rerunScript),
    bucketList: data.bucketList === undefined ? undefined : path(data.bucketList),
    compileOptions: options(data.compileOptions),
    runOptions: options(data.runOptions),
  };
}

async function lastLines(filename: string, count: number) {
  const file = await open(filename, "r");
  try {
    const { size } = await file.stat();
    const offset = Math.max(0, size - 65536);
    const { buffer, bytesRead } = await file.read(Buffer.alloc(size - offset), 0, size - offset, offset);
    const lines = buffer.toString("utf8", 0, bytesRead).replace(/\r?\n$/, "").split(/\r?\n/);
    if (offset) lines.shift();
    if (lines.length < count) throw Error("RDA script output is missing its result lines.");
    return lines.slice(-count).map(line => line.trim());
  } finally {
    await file.close();
  }
}

export async function readRdaBuildResult(stdout: string) {
  const [status, program] = await lastLines(stdout, 2);
  if (status === "FAIL") return { status } as const;
  if (status === "NO_SIMV" && program === "EMPTY_PATH") return { status, program } as const;
  if (status !== "SUCCESS" || !isAbsolute(program) || program.includes("\0"))
    throw Error("Invalid RDA build result.");
  const executable = await realpath(program);
  if (!(await stat(executable)).isFile())
    throw Error("The RDA build script did not return a simulation executable.");
  return { status, program: executable } as const;
}

export async function readRdaRunResult(stdout: string, originalLog: string) {
  const [workingDirectory, log, waveform] = await lastLines(stdout, 3);
  if (!isAbsolute(workingDirectory) || !log || !/\.fsdb$/i.test(waveform) ||
      [workingDirectory, log, waveform].some(path => path.includes("\0")))
    throw Error("Invalid RDA rerun result. Expected a working directory, simulation log and FSDB.");
  const directory = await realpath(workingDirectory);
  if (!(await stat(directory)).isDirectory())
    throw Error("Invalid RDA working directory.");
  const events = await realpath(resolve(directory, log));
  const wave = await realpath(resolve(directory, waveform));
  if (events === await realpath(originalLog))
    throw Error("The RDA rerun returned the original simulation log.");
  return { directory, events, wave };
}

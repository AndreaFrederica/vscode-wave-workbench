// SPDX-License-Identifier: MPL-2.0

import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const comparisonTimeoutMs = 120_000;

function ruleWord(value: string) {
  if (/[\r\n\0]/.test(value)) throw Error("Native comparison arguments must fit on one line.");
  if (/^[\w./:@+%(),-]+$/.test(value)) return value;
  let braces = 0;
  for (const character of value) {
    if (character === "{") braces++;
    if (character === "}" && --braces < 0) break;
  }
  if (braces !== 0 || value.includes("\\") || value.includes(";"))
    throw Error("Native comparison could not quote this rule argument.");
  return "{" + value + "}";
}

type NativeCommands = { command: string; args: string[] }[];

export async function withNCompareRuleFile<T>(
  commands: NativeCommands,
  operation: AbortSignal,
  use: (rule: string, directory: string) => Promise<T>,
) {
  operation.throwIfAborted();
  const directory = await mkdtemp(join(tmpdir(), "wave-ncompare-"));
  const rule = join(directory, "comparison.ncr");
  try {
    await writeFile(rule, commands.map(({ command, args }) =>
      [command, ...args.map(ruleWord)].join(" ")).join("\n") + "\n", { mode: 0o600 });
    return await use(rule, directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function withNativeNCompareReport<T>(
  commands: NativeCommands,
  verdiHome: string | undefined,
  operation: AbortSignal,
  read: (filename: string) => Promise<T>,
) {
  return withNCompareRuleFile(commands, operation, async (rule, directory) => {
    const report = join(directory, "comparison.nce");
    const binary = verdiHome ? join(verdiHome, "bin", "nCompare") : "nCompare";
    try {
      await promisify(execFile)(binary, ["-rule", rule, "-report", report], {
        cwd: directory,
        signal: operation,
        timeout: comparisonTimeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        env: verdiHome ? { ...process.env, VERDI_HOME: verdiHome } : process.env,
      });
    } catch (error) {
      operation.throwIfAborted();
      const failure = error as NodeJS.ErrnoException & {
        stderr?: string;
        stdout?: string;
        killed?: boolean;
        signal?: NodeJS.Signals;
      };
      if (failure.code === "ENOENT") throw Error("Verdi nCompare is required for combined comparison triggers. Set waveWorkbench.verdiHome.");
      if (failure.killed && failure.signal === "SIGTERM" && failure.code === null)
        throw Error("Verdi nCompare timed out after " + comparisonTimeoutMs / 1000 + " seconds.");
      if (typeof failure.code === "number" && !failure.signal) {
        const info = await stat(report).catch(() => undefined);
        if (info?.isFile() && info.size <= 128 * 1024 * 1024) {
          const contents = await readFile(report, { encoding: "utf8", signal: operation });
          if (/^101 [0-9]+ /m.test(contents) && /^500 /m.test(contents) &&
              /; end of error report file\s*$/.test(contents))
            return await read(report);
        }
      }
      const diagnostics = failure.stdout?.split(/\r?\n/)
        .filter(line => /^\s*(?:\[ERROR\]|\*ERROR\*|ERROR\b|FATAL\b)/i.test(line))
        .slice(-4).map(line => line.trim()).join("\n");
      throw Error("Verdi nCompare failed. " + (diagnostics || failure.stderr?.trim() || failure.message));
    }
    return await read(report);
  });
}

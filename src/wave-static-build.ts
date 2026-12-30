// SPDX-License-Identifier: MPL-2.0

import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import type { TraceHost } from "./wave-analysis-types";
import { VerilatorDesign } from "./verilator";
import { traceVideManifest } from "./vide-project-config";

export type StaticCompileSettings = Parameters<typeof traceVideManifest>[0];
const execute = promisify(execFile);

export async function buildStaticDesign(
  workingDirectory: string,
  project: StaticCompileSettings,
  host: TraceHost,
  operation: AbortSignal,
) {
  if (project.topModules.length > 1)
    throw Error(
      "Static hierarchy generation needs a single top module. Supply top or designJson.",
    );
  if (
    project.compilationUnitOptions?.some(
      (unit) => unit.defines?.length || unit.include_dirs?.length,
    )
  )
    throw Error(
      "Per-compilation-unit defines or include directories need a designJson from the original build.",
    );
  if (project.libraryMaps?.length || project.sourceLibraries?.length)
    throw Error(
      "Library-specific source mappings need a designJson from the original build.",
    );
  const directory = await mkdtemp(path.join(tmpdir(), "wave-static-design-"));
  try {
    const settings = host.workspace.getConfiguration("waveWorkbench");
    const configured = settings.get<string>("verilatorPath");
    const executable =
      process.env.WAVE_WORKBENCH_VERILATOR_PATH ??
      process.env.VERILATOR ??
      configured ??
      "verilator";
    const tree = path.join(directory, "design.tree.json");
    const args = [
      "--json-only",
      "--json-only-output",
      tree,
      "--json-only-meta-output",
      path.join(directory, "design.tree.meta.json"),
      "--Mdir",
      directory,
      "-Wno-fatal",
      ...project.topModules.flatMap((top) => ["--top-module", top]),
      ...project.includeDirectories.map((include) => "-I" + include),
      ...project.defines.map((define) => "-D" + define),
      ...project.parameterOverrides.map((value) => "-G" + value),
      ...project.libraryFiles.flatMap(({ path }) => ["-v", path]),
      ...project.sources.map(({ path }) => path),
    ];
    try {
      await execute(executable, args, {
        cwd: workingDirectory,
        signal: operation,
        timeout: 120_000,
        maxBuffer: 4 * 1024 * 1024,
      });
    } catch (error) {
      operation.throwIfAborted();
      const failure = error as Error & {
        stderr?: string;
        code?: string;
        killed?: boolean;
      };
      if (
        failure.code === "ENOENT" ||
        /Invalid option: .*json-only/i.test(failure.stderr ?? "")
      )
        throw Error(
          "Static hierarchy generation needs a Verilator executable with --json-only. Set WAVE_WORKBENCH_VERILATOR_PATH or supply designJson.",
        );
      const reason = failure.killed
        ? "Verilator timed out."
        : failure.stderr?.trim().slice(-2400) || failure.message;
      throw Error("Verilator RTL elaboration failed. " + reason);
    }
    operation.throwIfAborted();
    const design = await VerilatorDesign.open(tree, [], [workingDirectory]);
    return { directory, design };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

export async function writeStaticManifest(
  directory: string,
  settings: StaticCompileSettings,
) {
  const manifest = path.join(directory, "vide.toml");
  await writeFile(manifest, traceVideManifest(settings), { flag: "wx" });
  return manifest;
}

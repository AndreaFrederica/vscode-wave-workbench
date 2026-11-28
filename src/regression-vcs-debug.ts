// SPDX-License-Identifier: MPL-2.0

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { failureTime, triageVerificationRegression } from "./verification-regression";
import type { VerificationBackend } from "./verification-events";
import type { VcsUcliSession } from "./vcs-ucli";
import { femtosecondsPerTick } from "./wave-compare";

export async function openRegressionVcsFailure(
  session: VcsUcliSession,
  workspace: string,
  args: Record<string, unknown>,
  operation: AbortSignal,
  backend?: VerificationBackend,
) {
  if (session.status().active) throw Error("Close the current VCS UCLI session first.");
  if (typeof args.path !== "string" || typeof args.run !== "string" ||
      typeof args.record !== "number" || !Number.isSafeInteger(args.record) || args.record < 1)
    throw Error("Select a regression manifest, run and failure record.");
  const triage = await triageVerificationRegression(resolve(workspace, args.path), operation, backend);
  const run = triage.runs.find(run => run.name === args.run);
  const failure = triage.groups.flatMap(group => group.failures).find(
    failure => failure.run === args.run && failure.event.record === args.record,
  );
  if (!run || !failure) throw Error("Regression failure record not found.");
  const { diagnostic, source, kind, path } = failure.event;
  if (!diagnostic && kind !== "assertion") throw Error("Select a VCS assertion, constraint or null-object failure.");
  const scale = run.scale ? femtosecondsPerTick(run.scale) : undefined;
  const timed = diagnostic?.timeFs ?? (kind === "assertion" ? failureTime(failure.event, scale)?.toString() : undefined);
  if (kind === "assertion") {
    if (timed === undefined) throw Error("The assertion failure does not have a recorded end time.");
    const duplicates = triage.groups.flatMap(group => group.failures).filter(row =>
      row.run === run.name && row.event.kind === "assertion" &&
      row.event.path === path && failureTime(row.event, scale)?.toString() === timed);
    if (duplicates.length > 1)
      throw Error("VCS reports multiple failures for this assertion at the selected time. Inspect the recorded attempts.");
  }
  if (diagnostic?.type === "constraint" && (!diagnostic.serial || !Number.isSafeInteger(diagnostic.serial)))
    throw Error("The VCS log did not record the failing randomize call serial.");
  if (diagnostic?.type === "nullObject" && !source)
    throw Error("The VCS log did not record the null access source location.");
  if (!run.vcsDebug) throw Error("Configure vcsDebug for this regression run.");
  const { program, reverse } = run.vcsDebug;
  const plusargs = [...(run.vcsDebug.plusargs ?? [])];
  const seeds = plusargs.filter(arg => arg.startsWith("+ntb_random_seed=") || arg === "+ntb_random_seed_automatic");
  if (seeds.length > 1 || (seeds.length === 1 && seeds[0] !== "+ntb_random_seed=" + run.seed))
    throw Error("The VCS debug seed conflicts with the selected regression run.");
  if (!seeds.length && /^\d+$/.test(run.seed)) plusargs.push("+ntb_random_seed=" + run.seed);
  const cwd = run.vcsDebug.cwd ?? await mkdtemp(resolve(tmpdir(), "wave-vcs-failure-"));
  const invoke = (action: string, options?: Record<string, unknown>) =>
    session.invoke({ action, ...options }, operation);
  await invoke("open", { program, reverse, cwd, plusargs, interruptible: true });
  try {
    const breakpoint = kind === "assertion"
      ? await invoke("atAssertion", { path })
      : diagnostic?.type === "constraint"
      ? await invoke("atSolver", { serial: String(diagnostic.serial) })
      : await invoke("atSource", {
        line: String(source!.line),
        path: resolve(run.sourceWorkingDirectory ?? run.sourceRoot ?? dirname(program), source!.file),
      });
    if (!("output" in breakpoint) || !/^\d+$/.test(breakpoint.output ?? ""))
      throw Error("VCS did not return a breakpoint ID for the failed operation.");
    const stoppedAtBreakpoint = new RegExp("\\bStop point #" + breakpoint.output + "\\b", "i");
    const runToBreakpoint = async () => {
      const stopped = await invoke("run");
      if (!("output" in stopped) || !stoppedAtBreakpoint.test(stopped.output ?? ""))
        throw Error("The VCS run did not reach the selected failure breakpoint.");
      return stopped;
    };
    let stopped = await runToBreakpoint();
    if (timed !== undefined) {
      for (;;) {
        const time = /@\s*(\d+(?:\.\d+)?)\s*(fs|ps|ns|us|ms|s)\b/.exec(stopped.output ?? "");
        if (!time) throw Error("VCS did not report the breakpoint time.");
        const timeFs = Number(time[1]) === 0 ? 0n : femtosecondsPerTick(time[1] + time[2]);
        if (timeFs === BigInt(timed)) break;
        if (timeFs > BigInt(timed)) throw Error("VCS passed the recorded failure time.");
        stopped = await runToBreakpoint();
      }
    }
    const position = await invoke("position");
    if (kind === "assertion") {
      const report = await invoke("assertionReport", { path });
      return { assertion: failure.event, cwd, stopped, position, report };
    }
    if (diagnostic?.type === "constraint") {
      const step = await invoke("stepSolver");
      if (!("solverActive" in step) || !step.solverActive)
        throw Error("VCS did not enter the constraint solver.");
      const stats = await invoke("solverStats");
      const constraints = await invoke("solverInconsistent");
      const variables = await invoke("solverVariables");
      return { diagnostic, cwd, stopped, position, step, stats, constraints, variables };
    }
    const stack = await invoke("stack");
    const variables = await invoke("variables");
    return { diagnostic, cwd, stopped, position, stack, variables };
  } catch (error) {
    session.dispose();
    throw error;
  }
}

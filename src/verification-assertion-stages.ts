// SPDX-License-Identifier: MPL-2.0

export const assertionStagePrefix = "WW_SVA_STAGE ";

export interface AssertionStage {
  path: string;
  sequence: string;
  stage: string;
  startFs: string;
  tickFs: string;
  record: number;
  localVariables?: Record<string, string>;
}

const label = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 4096;
const tick = (value: unknown): value is string => typeof value === "string" && /^\d{1,20}$/.test(value);

export function readAssertionStage(line: string, record: number): AssertionStage {
  const entry = JSON.parse(line.slice(assertionStagePrefix.length));
  if (!entry || !label(entry.path) || !label(entry.sequence) || !label(entry.stage) ||
      !tick(entry.start) || !tick(entry.tick) || !tick(entry.scaleFs) ||
      BigInt(entry.scaleFs) === 0n || BigInt(entry.tick) < BigInt(entry.start))
    throw Error("Invalid simulator assertion stage.");
  const locals: unknown = entry.localVariables;
  if (locals !== undefined &&
      (!locals || typeof locals !== "object" || Array.isArray(locals) || Object.keys(locals).length > 64 ||
        Object.entries(locals).some(([name, value]) => !label(name) || !label(value) || /[\r\n\0]/.test(name + value))))
    throw Error("Invalid recorded assertion local values.");
  const scale = BigInt(entry.scaleFs);
  return {
    path: entry.path, sequence: entry.sequence, stage: entry.stage, record,
    startFs: String(BigInt(entry.start) * scale),
    tickFs: String(BigInt(entry.tick) * scale),
    ...(locals !== undefined && { localVariables: locals as Record<string, string> }),
  };
}

export function selectAssertionStages(
  recording: { stages: AssertionStage[]; complete: boolean },
  path: string, startFs: string, endFs: string, attemptsAtStart: number,
) {
  const matches = recording.stages.filter(stage => stage.path === path && stage.startFs === startFs);
  const outside = matches.filter(stage => BigInt(stage.tickFs) > BigInt(endFs)).length;
  const status = !recording.complete ? "incomplete"
    : !matches.length ? "notRecorded"
    : attemptsAtStart !== 1 ? "ambiguous"
    : outside ? "outsideAttempt"
    : "associated";
  const stages = status === "associated" ? matches.sort((a, b) => {
    const difference = BigInt(a.tickFs) - BigInt(b.tickFs);
    return difference < 0n ? -1 : difference > 0n ? 1 : a.record - b.record;
  }) : [];
  return { status, records: matches.length, outside, stages };
}

// SPDX-License-Identifier: MPL-2.0

export type BreakpointEdge = "change" | "rising" | "falling";

type BreakpointPolicy = {
  condition?: string;
  skip?: number;
  once?: true;
};

export type SourceSimulationBreakpoint = BreakpointPolicy & {
  kind: "source";
  enabled: boolean;
  file: string;
  line: number;
  instance?: string;
  columns?: [number, number];
  macro?: { index: number; offset: number };
  objectPath?: string;
  objectId?: string;
};

export type SimulationBreakpoint = { enabled: boolean } & (
  | (BreakpointPolicy & { kind: "absolute"; timeFs: string })
  | (BreakpointPolicy & { kind: "relative"; timeFs: string; repeat?: true })
  | (BreakpointPolicy & { kind: "signal"; signal: string; edge: BreakpointEdge; bitOffset?: number; bitWidth?: number; partSelect?: true })
  | SourceSimulationBreakpoint
);

export function breakpointHitCondition(point: BreakpointPolicy) {
  if (point.once) return "== " + ((point.skip ?? 0) + 1);
  if (point.skip) return ">= " + (point.skip + 1);
}

export function readSimulationBreakpoints(
  value: unknown,
): SimulationBreakpoint[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 512)
    throw Error("A wave project supports up to 512 simulation breakpoints.");
  return value.map((entry) => {
    if (entry && typeof entry.enabled === "boolean") {
      const { enabled, kind } = entry;
      const { condition, skip, once } = entry;
      if ((condition !== undefined && (typeof condition !== "string" ||
            !condition.trim() || condition.length > 4096 || /[\x00-\x1f]/.test(condition))) ||
          (skip !== undefined && (!Number.isInteger(skip) || skip < 0 || skip >= 0x7fffffff)) ||
          (once !== undefined && once !== true))
        throw Error("Invalid simulation breakpoint condition or hit count.");
      const predicate = condition === undefined ? {} : { condition };
      const policy = { ...predicate, ...(skip ? { skip } : {}), ...(once ? { once: true as const } : {}) };
      if (kind === "source") {
        const { file, line, instance, columns, macro, objectPath, objectId } = entry;
        if (
          typeof file === "string" && file.trim() && file.length <= 4096 &&
          !/[\x00-\x1f]/.test(file) &&
          Number.isSafeInteger(line) && line > 0 &&
          (instance === undefined || (typeof instance === "string" &&
            instance.length <= 4096 && /^[A-Za-z_$][\w$]*(?:\[-?\d+\])*(?:\.[A-Za-z_$][\w$]*(?:\[-?\d+\])*)*$/.test(instance))) &&
          (columns === undefined || (Array.isArray(columns) && columns.length === 2 &&
            columns.every(Number.isSafeInteger) && columns[0] >= 0 && columns[1] >= columns[0] &&
            (columns[0] > 0 || columns[1] === 0))) &&
          (macro === undefined || (macro && Number.isSafeInteger(macro.index) && macro.index >= 0 &&
            Number.isSafeInteger(macro.offset) && macro.offset > 0)) &&
          (objectPath === undefined || (typeof objectPath === "string" && objectPath.length <= 4096 &&
            /^[\w$.[\]-]+$/.test(objectPath))) &&
          (objectId === undefined || (typeof objectId === "string" && objectId.length <= 4096 &&
            /^(?:\d+|[^\x00-\x1f{}]+ @\d+)$/.test(objectId)))
        ) return {
          enabled, kind, file, line,
          ...(instance === undefined ? {} : { instance }),
          ...(columns === undefined ? {} : { columns: [columns[0], columns[1]] as [number, number] }),
          ...(macro === undefined ? {} : { macro: { index: macro.index, offset: macro.offset } }),
          ...(objectPath === undefined ? {} : { objectPath }),
          ...(objectId === undefined ? {} : { objectId }),
          ...policy,
        };
      }
      if (
        (kind === "absolute" || kind === "relative") &&
        typeof entry.timeFs === "string" &&
        /^\d{1,40}$/.test(entry.timeFs)
      ) {
        const timeFs = BigInt(entry.timeFs).toString();
        if (entry.repeat === undefined) return { enabled, kind, timeFs, ...policy };
        if (kind === "relative" && entry.repeat === true && timeFs !== "0" && !once)
          return { enabled, kind, timeFs, repeat: true, ...policy };
      }
      if (
        kind === "signal" &&
        typeof entry.signal === "string" &&
        entry.signal.length <= 4096 &&
        /^[^\s\u0000-\u001f]+\.[^\s.\u0000-\u001f]+$/.test(entry.signal) &&
        ["change", "rising", "falling"].includes(entry.edge) &&
        (entry.bitOffset === undefined ||
          (Number.isSafeInteger(entry.bitOffset) && entry.bitOffset >= 0)) &&
        (entry.bitWidth === undefined || (entry.bitOffset !== undefined &&
          Number.isSafeInteger(entry.bitWidth) && entry.bitWidth > 1 &&
          Number.isSafeInteger(entry.bitOffset + entry.bitWidth))) &&
        (entry.partSelect === undefined || (entry.partSelect === true && entry.bitWidth !== undefined))
      )
        return {
          enabled,
          kind,
          signal: entry.signal,
          edge: entry.edge,
          ...(entry.bitOffset === undefined
            ? {}
            : { bitOffset: entry.bitOffset }),
          ...(entry.bitWidth === undefined ? {} : { bitWidth: entry.bitWidth }),
          ...(entry.partSelect ? { partSelect: true } : {}),
          ...policy,
        };
    }
    throw Error("Invalid simulation breakpoint in the wave project.");
  });
}

export function breakpointEdgeMatches(
  edge: BreakpointEdge,
  before: string | undefined,
  after: string | undefined,
) {
  if (edge === "change") return before !== undefined && after !== undefined && before !== after;
  before = before?.at(-1);
  after = after?.at(-1);
  if (before === undefined || after === undefined || before === after) return false;
  // SystemVerilog edges include transitions to or from X and Z.
  return edge === "rising"
    ? before === "0" || after === "1"
    : before === "1" || after === "0";
}

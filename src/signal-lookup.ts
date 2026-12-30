// SPDX-License-Identifier: MPL-2.0

import type { WaveTick } from "./shared/wave-tick";
import type { Backend } from "./backend";
import { FST_SV_ARRAY, type Signal } from "./shared/protocol";
import { project } from "./shared/signals";
import { splitHdlPath } from "./hdl-path";

function normalName(name: string, delimiter = "/") {
  if (name.includes("\\"))
    return splitHdlPath(name, delimiter).join(".").replace(/\s*\[\s*-?\d+\s*:\s*-?\d+\s*\]$/, "");
  return name
    .replace(
      new RegExp(
        "^" +
          (delimiter === "/"
            ? "/"
            : delimiter.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) +
          "+",
      ),
      "",
    )
    .split(delimiter)
    .join(".")
    .replace(/\s*\[\s*-?\d+\s*:\s*-?\d+\s*\]$/, "");
}
export function kdbGenerateScope(scope: string) {
  // VCS FSDB escapes negative generate indices that KDB spells directly.
  return scope.replace(
    /(^|\.)\\([a-zA-Z_][\w$]*) \[(-\d+)\](?=\.|$)/g,
    "$1$2[$3]",
  );
}

export function fsdbGenerateScope(scope: string) {
  return scope.replace(
    /(^|\.)([a-zA-Z_][\w$]*)\[(-\d+)\](?=\.|$)/g,
    "$1\\$2 [$3]",
  );
}

async function exactSignal(backend: Backend, fullname: string, noCase = false) {
  const path = splitHdlPath(fullname, ".");
  const alias = path.length < 2 ? fullname :
    fsdbGenerateScope(path.slice(0, -1).join(".")) + "." + path.at(-1);
  // FSDB readers can omit the whitespace terminating escaped identifiers.
  const unterminated = path.map(part => /^\\\S+\s+$/.test(part) ? part.trimEnd() : part).join(".");
  const folded = new Map<string, Signal>();
  for (const spelling of new Set([fullname, alias, unterminated])) {
    const query = spelling.toLowerCase();
    let offset = 0;
    for (;;) {
      const { signals, total } = await backend.request("search", noCase
        ? { query, offset, limit: 512, startsWith: true }
        : { query: spelling, startsWith: true });
      for (const signal of signals) {
        const name = normalName(signal.scope + "." + signal.name, ".");
        if (name === spelling) return signal;
        // FSDB includes the whitespace that terminates an escaped HDL name.
        // A quoted nCompare operand can omit that terminator.
        const escaped = /^\\\S+\s+$/.test(signal.name) ? name.trimEnd() : name;
        if (escaped === spelling || noCase && escaped.toLowerCase() === query) folded.set(name, signal);
      }
      offset += signals.length;
      if (!noCase || !signals.length || offset >= total) break;
    }
  }
  if (folded.size > 1) throw Error("Ambiguous dumped signal: " + fullname);
  return folded.values().next().value;
}

export function findExactSignal(backend: Backend, name: string, noCase = false) {
  return exactSignal(backend, normalName(name, "."), noCase);
}

async function lookupSignal(backend: Backend, normalized: string, noCase: boolean) {
  const exact = await exactSignal(backend, normalized, noCase);
  if (exact) return exact;
  const bit = /^(.*)\[(-?\d+)\]$/.exec(normalized);
  if (bit) {
    const s = await exactSignal(backend, bit[1], noCase);
    if (s && !s.text) {
      const range = /\[\s*(-?\d+)\s*:\s*(-?\d+)\s*\]$/.exec(s.name),
        right = range ? Number(range[2]) : 0,
        direction = range && Number(range[1]) < right ? -1 : 1,
        offset = (Number(bit[2]) - right) * direction;
      if (Number.isSafeInteger(offset) && offset >= 0 && offset < s.width)
        return { ...s, width: 1, sourceWidth: s.width, bitOffset: offset };
    }
  }
}

async function fstArrayScopes(backend: Backend) {
  const arrays = new Set<string>();
  for (let offset = 0; ; ) {
    const page = await backend.request("fstScopes", { offset, limit: 1024 });
    for (const scope of page.scopes)
      if (scope.kind === FST_SV_ARRAY) arrays.add(scope.path);
    offset += page.scopes.length;
    if (!page.scopes.length || offset >= page.total) return arrays;
  }
}

async function arrayScope(backend: Backend, scope: string) {
  const fst = backend.fst;
  if (!fst) return true;
  fst.arrayScopes ??= fstArrayScopes(backend).catch((error) => {
    fst.arrayScopes = undefined;
    throw error;
  });
  const scopes = await fst.arrayScopes;
  return fst === backend.fst && scopes.has(scope);
}

async function findArrayMember(backend: Backend, normalized: string, noCase: boolean) {
  // Verilator --trace-structs groups mem[addr] under an extra FST scope
  // named mem. A module of the same name must never act as an array.
  if (!backend.fst || normalized.includes("\\")) return;
  const start = normalized.lastIndexOf(".") + 1;
  const member = normalized.slice(start);
  const array = /^([a-zA-Z_][\w$]*)(?:\[-?\d+\])+$/.exec(member);
  if (!array) return;
  const physical = normalized.slice(0, start) + array[1] + "." + member;
  const signal = await lookupSignal(backend, physical, noCase);
  if (signal && await arrayScope(backend, signal.scope)) return signal;
}

async function findSignal(backend: Backend, name: string, delimiter = "/", noCase = false) {
  let signal: Signal | undefined;
  if (name.startsWith("@virtual:")) {
    [signal] = await backend.request("describe", { descriptors: [{ id: name }] });
  } else {
    const normalized = normalName(name, delimiter);
    signal = await lookupSignal(backend, normalized, noCase)
      ?? await findArrayMember(backend, normalized, noCase);
  }
  if (!signal) throw new Error(`Dumped signal not found: ${name}`);
  return signal;
}

async function findRtlSignals(backend: Backend, scope: string, name: string) {
  const aggregate = scope + "." + name.split("[", 1)[0];
  const signal = await lookupSignal(backend, scope + "." + name, false);
  if (signal)
    return { signals: signal.supported ? [signal] : [], partial: false };
  const grouped = await lookupSignal(backend, aggregate + "." + name, false);
  if (grouped && await arrayScope(backend, aggregate))
    return { signals: grouped.supported ? [grouped] : [], partial: false };

  // Array elements can be recorded directly or under an aggregate trace scope.
  const limit = 16;
  const prefix = scope + "." + name + "[";
  const direct = await backend.request("search", { query: prefix });
  const result = direct.total
    ? direct
    : await backend.request("search", { query: aggregate + "." + name + "[" });
  if (!direct.total && result.total && !(await arrayScope(backend, aggregate)))
    return { signals: [], partial: false };
  const members = result.signals
    .filter(
      (entry) =>
        entry.supported &&
        (entry.scope === scope || entry.scope === aggregate) &&
        entry.name.startsWith(name + "[") &&
        /^(?:\[\s*-?\d+\s*\])+$/.test(
          normalName(entry.name, ".").slice(name.length),
        ),
    )
    .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
  return {
    signals: members.slice(0, limit),
    partial: members.length > limit || result.total > result.signals.length,
  };
}

async function readSignalsAt(
  backend: Backend,
  signals: Signal[],
  time: WaveTick,
) {
  const tick = String(time);
  const result = await backend.request("query", {
    signals: [...new Set(signals.map((signal) => signal.id))],
    start: tick,
    end: tick,
    limit: 100000,
    sampleOnly: true,
  });
  return signals.map((signal) => {
    const block = result[signal.id];
    if (block?.truncated)
      throw Error("Value query has too many same-tick events");
    return project(block?.events.at(-1)?.[1], signal);
  });
}

async function readSignalAt(backend: Backend, signal: Signal, time: WaveTick) {
  const [value] = await readSignalsAt(backend, [signal], time);
  return value;
}

export { findRtlSignals, findSignal, normalName, readSignalAt, readSignalsAt };

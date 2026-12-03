// SPDX-License-Identifier: MPL-2.0

import { timeScaleRatio } from "./shared/time";
import type { analyzeFsm, FsmClock } from "./wave-fsm";

type Report = Awaited<ReturnType<typeof analyzeFsm>>;
type CountedState = { bits: string; label: string; count: string };
type CountedTransition = { from: string; to: string; count: string };
type VerdiOther = { count: string; transitions: CountedTransition[] };
type Counts = { states: CountedState[]; transitions: CountedTransition[]; runs: string; verdiReports: string; trapCount: string;
  verdiOther?: VerdiOther };
export type FsmAnalysisReport = Report & { accumulated?: Counts };

const encoding = /^[01xz]+$/;
const count = (value: unknown): value is string => typeof value === "string" && /^\d{1,80}$/.test(value);
const leaf = (signal: string) => signal.split(/[./]/).at(-1);
const withoutPackedRange = (signal: string | undefined) => signal?.replace(/\[-?\d+:-?\d+\]$/, "");
const other = "Others";
const maxReportBytes = 16 * 1024 * 1024;

function readVerdiReport(text: string, current: Report, width: number): Counts {
  const lines = text.trim().split(/\r?\n/).map(line => line.trim());
  const table = lines.indexOf("State Table:");
  const stateReport = lines.indexOf("State Report", table + 1);
  const transitionReport = lines.indexOf("Transition Report", stateReport + 1);
  if (!/^Finite State Machine \(.+\) Report$/.test(lines[0]) || table < 0 || stateReport < 0 || transitionReport < 0)
    throw Error("Expected an nState report exported by Verdi.");
  const field = (name: string) => lines.find(line => line.startsWith(name + ":"))?.slice(name.length + 1).trim();
  if (!current.clock || withoutPackedRange(field("State Signal")) !== withoutPackedRange(leaf(current.signal)) ||
      field("Clock Polarity")?.toLowerCase() !== current.clock.edge ||
      ![current.clock.signal, ...(current.rtl?.triggers.map(trigger => trigger.signal) ?? [])]
        .some(signal => field("Clock Signal") === leaf(signal)))
    throw Error("The Verdi report uses a different state signal or clock.");

  const codes = new Map<string, string>();
  let hasOther = false;
  for (const line of lines.slice(table + 1, stateReport)) {
    if (/^[=-]+$/.test(line)) break;
    if (line === "Others=Others") {
      hasOther = true;
      continue;
    }
    const match = /^(.+?)\s*=\s*(\d+)'([bodh])([0-9a-fxz_]+)$/i.exec(line);
    if (!match || Number(match[2]) !== width) throw Error("Unsupported Verdi state encoding: " + line);
    const [, label, , radix, raw] = match;
    const digits = raw.toLowerCase().replaceAll("_", "");
    const base = radix.toLowerCase();
    const group = base === "h" ? 4 : base === "o" ? 3 : 1;
    const valid = base === "b" ? /^[01xz]+$/ : base === "o" ? /^[0-7xz]+$/ :
      base === "h" ? /^[0-9a-fxz]+$/ : /^\d+$/;
    if (!valid.test(digits)) throw Error("Unsupported Verdi state encoding: " + line);
    const bits = base === "d" ? BigInt(digits).toString(2) :
      [...digits].map(digit => /[xz]/.test(digit) ? digit.repeat(group) :
        parseInt(digit, 16).toString(2).padStart(group, "0")).join("");
    if (codes.has(label)) throw Error("Duplicate Verdi state label: " + label);
    codes.set(label, bits.padStart(width, /^[xz]/.test(bits) ? bits[0] : "0").slice(-width));
  }
  if (!codes.size) throw Error("The Verdi report has no state encodings.");
  function rows(start: number, end: number) {
    const section = lines.slice(start, end);
    const notes = section.findIndex(line => /^=+$/.test(line));
    return section.slice(0, notes < 0 ? section.length : notes)
      .filter(line => line && !line.startsWith("//") && !/^-+$/.test(line));
  }
  let trapCount = "0";
  let otherCount = "0";
  const states = new Map([...codes].map(([label, bits]) => [label, { bits, label, count: "0" }]));
  for (const line of rows(stateReport + 1, transitionReport)) {
    const [label, total] = line.split(/:(?=\s*\d+$)/).map(value => value.trim());
    if (!count(total)) throw Error("Unsupported Verdi state count: " + line);
    if (label === "(Trap State)") trapCount = total;
    else if (label === other && hasOther) otherCount = total;
    else if (states.has(label)) states.get(label)!.count = total;
    else throw Error("Unknown Verdi state label: " + label);
  }
  const transitions: CountedTransition[] = [], otherTransitions: CountedTransition[] = [];
  const code = (label: string) => codes.get(label) ?? (hasOther && label === other ? other : undefined);
  for (const line of rows(transitionReport + 1, lines.length)) {
    const match = /^\((.+?)\s*->\s*(.+?)\):\s*(\d+)$/.exec(line);
    const from = match && code(match[1].trim()), to = match && code(match[2].trim());
    if (!from || !to || !count(match?.[3])) throw Error("Unsupported Verdi transition count: " + line);
    (from === other || to === other ? otherTransitions : transitions).push({ from, to, count: match![3] });
  }
  return { states: [...states.values()], transitions, runs: "1", verdiReports: "1", trapCount,
    ...(hasOther && { verdiOther: { count: otherCount, transitions: otherTransitions } }) };
}

function compatibleClock(current: Report, previous: Report) {
  const first: FsmClock | undefined = current.clock, second: FsmClock | undefined = previous.clock;
  if (!first || !second) return first === second;
  if (first.signal !== second.signal || first.edge !== second.edge || !count(second.delay ?? "0")) return false;
  const before = BigInt(second.delay ?? "0"), now = BigInt(first.delay ?? "0");
  if (before === 0n && now === 0n) return true;
  const [oldNumerator, oldDenominator] = timeScaleRatio(previous.scale);
  const [newNumerator, newDenominator] = timeScaleRatio(current.scale);
  return before * oldNumerator * newDenominator === now * newNumerator * oldDenominator;
}

export function accumulateFsmReports(current: Report, previousReports: unknown, width: number): FsmAnalysisReport {
  if (previousReports === undefined) return current;
  if (!Array.isArray(previousReports) || previousReports.length > 32 ||
      previousReports.some(text => typeof text !== "string" || Buffer.byteLength(text) > maxReportBytes))
    throw Error("Use up to 32 prior FSM report texts of at most 16 MiB each.");
  if (!previousReports.length) return current;
  if (current.mode === "rtl-only") throw Error("Accumulated statistics require a recorded FSM.");

  const states = new Map<string, CountedState>();
  const transitions = new Map<string, CountedTransition>();
  const otherTransitions = new Map<string, CountedTransition>();
  let otherCount: bigint | undefined;
  let runs = 0n, verdiReports = 0n, trapCount = 0n;
  function add(data: Counts) {
    const validBits = (bits: unknown): bits is string => typeof bits === "string" && bits.length === width && encoding.test(bits);
    if (!data || !count(data.runs) || BigInt(data.runs) === 0n || !count(data.verdiReports) ||
        BigInt(data.verdiReports) > BigInt(data.runs) || !count(data.trapCount) ||
        !Array.isArray(data.states) || !Array.isArray(data.transitions))
      throw Error("Invalid FSM report statistics.");
    for (const state of data.states) {
      if (!state || !validBits(state.bits) || typeof state.label !== "string" || !count(state.count))
        throw Error("Invalid FSM report state statistics.");
      const existing = states.get(state.bits);
      states.set(state.bits, { bits: state.bits, label: existing?.label ?? state.label,
        count: String(BigInt(existing?.count ?? "0") + BigInt(state.count)) });
    }
    function addTransition(edge: CountedTransition, destination: typeof transitions, allowOther: boolean) {
      if (!edge || !count(edge.count) || !(validBits(edge.from) || (allowOther && edge.from === other)) ||
          !(validBits(edge.to) || (allowOther && edge.to === other)) ||
          (allowOther && edge.from !== other && edge.to !== other))
        throw Error("Invalid FSM report transition statistics.");
      const key = edge.from + ">" + edge.to;
      destination.set(key, { from: edge.from, to: edge.to,
        count: String(BigInt(destination.get(key)?.count ?? "0") + BigInt(edge.count)) });
    }
    for (const edge of data.transitions) addTransition(edge, transitions, false);
    if (data.verdiOther) {
      if (!count(data.verdiOther.count) || !Array.isArray(data.verdiOther.transitions) || BigInt(data.verdiReports) === 0n)
        throw Error("Invalid Verdi Others statistics.");
      otherCount = (otherCount ?? 0n) + BigInt(data.verdiOther.count);
      for (const edge of data.verdiOther.transitions) addTransition(edge, otherTransitions, true);
    }
    runs += BigInt(data.runs);
    verdiReports += BigInt(data.verdiReports);
    trapCount += BigInt(data.trapCount);
  }
  function currentCounts(report: Report): Counts {
    if (!Array.isArray(report.states) || !Array.isArray(report.transitions)) throw Error("Invalid FSM report counts.");
    return {
      states: report.states as CountedState[],
      transitions: report.transitions.filter(edge => edge && !(edge.from === edge.to && report.mode === "changes" &&
        edge.count === undefined)) as CountedTransition[],
      runs: "1", verdiReports: "0", trapCount: "0",
    };
  }
  add(currentCounts(current));
  for (const [index, value] of previousReports.entries()) {
    const text = value.trim();
    try {
      if (text.startsWith("{")) {
        const previous = JSON.parse(text) as FsmAnalysisReport;
        if (previous.version !== current.version || previous.signal !== current.signal ||
            previous.mode !== current.mode || !compatibleClock(current, previous))
          throw Error("The Workbench report uses a different FSM or sampling configuration.");
        add(previous.accumulated ?? currentCounts(previous));
      } else {
        if (current.mode !== "clock") throw Error("Bind the FSM clock before importing a Verdi report.");
        add(readVerdiReport(text, current, width));
      }
    } catch (error) {
      throw Error("Prior FSM report " + (index + 1) + ": " + (error instanceof Error ? error.message : String(error)));
    }
  }
  return { ...current, accumulated: { states: [...states.values()], transitions: [...transitions.values()],
    runs: String(runs), verdiReports: String(verdiReports), trapCount: String(trapCount),
    ...(otherCount !== undefined && { verdiOther: { count: String(otherCount), transitions: [...otherTransitions.values()] } }) } };
}

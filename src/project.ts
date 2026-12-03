// SPDX-License-Identifier: MPL-2.0

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import type { WaveState } from "./shared/protocol";
import type { Viewer } from "./viewer";
import { readSimulationBreakpoints } from "./shared/simulation-breakpoints";
import { readUvmSequenceTracks } from "./shared/uvm-sequence-track";
import { readFsmClock, readFsmSequences, type FsmClock, type FsmSequence } from "./wave-fsm";
import { validProtocolVerificationLink } from "./decoder-runtime/types";
import {
  mapBindingPaths,
  readRtlProjectBinding,
  type RtlProjectBinding,
} from "./rtl-project-binding";

import { mapVirtualStreamPaths, readTrackLayouts, readVirtualStreams, type TransactionTrackLayout, type VirtualStreamDefinition } from "./wave-virtual-stream-project";

interface WaveProject {
  format: "wave-workbench-project";
  version: 1;
  waveform: string;
  kdb?: string;
  verilator?: string;
  designView?: DesignView;
  traceProject?: TraceProjectSelection | null;
  rtlBinding?: RtlProjectBinding;
  liveEvidence?: LiveEvidenceBinding;
  virtualStreams?: VirtualStreamDefinition[];
  transactionTrackLayouts?: TransactionTrackLayout[];
  fsmViews?: FsmView[];
  view: WaveState;
}

export interface LiveEvidenceBinding {
  scale: string;
  start: string;
  end: string;
  sampleStarts: Record<string, string>;
  simulatorWaveform?: string;
  executionRecording?: string;
  timing?: "ordered-vcs-changes";
  pass?: number;
  partial?: boolean;
  sourceObservations?: Record<string, { file: string; line: number }[]>;
  statementObservations?: Record<string, string>;
}

export type TraceProjectSelection =
  | { filelist: string; workingDirectory: string }
  | { videManifest: string };

export interface DesignView {
  selected: string;
  expanded: string[];
  includeOther: boolean;
}

export interface FsmPartialView {
  name: string;
  states: string[];
  rtl?: boolean;
}

export interface FsmView {
  signal: string;
  states: Record<string, string>;
  sequence: string[];
  clock?: FsmClock;
  sequences?: FsmSequence[];
  transitionLabels?: Record<string, string>;
  transitionConditions?: Record<string, string>;
  transitionActions?: Record<string, string>;
  stateActions?: Record<string, string>;
  partialViews?: FsmPartialView[];
}

export function designSnapshot(viewer: Viewer): DesignView | undefined {
  if (!viewer.kdb) return undefined;
  return {
    selected: viewer.selectedScope || "",
    expanded: [...viewer.treeExpanded].sort(),
    includeOther: !!viewer.includeOther,
  };
}

export async function saveWaveProject(
  filename: string,
  waveform: string,
  view: WaveState,
  kdb?: string,
  verilator?: string,
  designView?: DesignView,
  traceProject?: TraceProjectSelection | null,
  rtlBinding?: RtlProjectBinding,
  liveEvidence?: LiveEvidenceBinding,
  virtualStreams?: VirtualStreamDefinition[],
  transactionTrackLayouts?: TransactionTrackLayout[],
  fsmViews?: FsmView[],
) {
  const directory = path.dirname(filename);
  const document: WaveProject = {
    format: "wave-workbench-project",
    version: 1,
    waveform: path.relative(directory, waveform),
    kdb: kdb ? path.relative(directory, kdb) : undefined,
    verilator: verilator ? path.relative(directory, verilator) : undefined,
    designView,
    virtualStreams: virtualStreams?.length ? mapVirtualStreamPaths(virtualStreams, file => path.relative(directory, file)) : undefined,
    transactionTrackLayouts: transactionTrackLayouts?.length ? transactionTrackLayouts.map(layout => ({
      ...layout, recording: layout.recording && path.relative(directory, layout.recording),
    })) : undefined,
    fsmViews: readFsmViews(fsmViews),
    liveEvidence: mapEvidencePaths(liveEvidence, (file) =>
      path.relative(directory, file),
    ),
    rtlBinding:
      rtlBinding &&
      mapBindingPaths(
        rtlBinding,
        (file) => path.relative(directory, file) || ".",
      ),
    traceProject:
      traceProject &&
      ("videManifest" in traceProject
        ? { videManifest: path.relative(directory, traceProject.videManifest) }
        : {
            filelist: path.relative(directory, traceProject.filelist),
            workingDirectory: path.relative(
              directory,
              traceProject.workingDirectory,
            ),
          }),
    view: mapVerificationLinks(view, file => path.relative(directory, file)),
  };
  const temporary = path.join(directory, ".wave-project-" + randomUUID());
  try {
    await fs.writeFile(temporary, JSON.stringify(document, null, 2) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
    await fs.rename(temporary, filename);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

export async function readWaveProject(filename: string) {
  const info = await fs.stat(filename);
  if (!info.isFile() || info.size > 64 * 1024 * 1024)
    throw Error("Invalid waveform project file");
  const document = JSON.parse(
    await fs.readFile(filename, "utf8"),
  ) as WaveProject;
  if (
    document?.format !== "wave-workbench-project" ||
    document.version !== 1 ||
    typeof document.waveform !== "string" ||
    !document.waveform ||
    (document.kdb !== undefined && typeof document.kdb !== "string") ||
    (document.verilator !== undefined &&
      (typeof document.verilator !== "string" ||
        !/\.tree\.json$/i.test(document.verilator))) ||
    Boolean(document.kdb && document.verilator) ||
    (document.traceProject != null &&
      (typeof document.traceProject !== "object" ||
        ("videManifest" in document.traceProject
          ? typeof document.traceProject.videManifest !== "string" ||
            !document.traceProject.videManifest
          : typeof document.traceProject.filelist !== "string" ||
            !document.traceProject.filelist ||
            typeof document.traceProject.workingDirectory !== "string"))) ||
    (document.designView !== undefined &&
      (typeof document.designView?.selected !== "string" ||
        !Array.isArray(document.designView.expanded) ||
        document.designView.expanded.some(
          (scope) => typeof scope !== "string",
        ) ||
        typeof document.designView.includeOther !== "boolean")) ||
    !document.view ||
    !Array.isArray(document.view.chosen)
  )
    throw Error("Unsupported waveform project format");
  const directory = path.dirname(filename);
  const simulationBreakpoints = readSimulationBreakpoints(document.view.simulationBreakpoints);
  return {
    ...document,
    transactionTrackLayouts: readTrackLayouts(document.transactionTrackLayouts, file => path.resolve(directory, file)),
    fsmViews: readFsmViews(document.fsmViews),
    virtualStreams: mapVirtualStreamPaths(readVirtualStreams(document.virtualStreams), file => path.resolve(directory, file)),
    view: { ...mapVerificationLinks(document.view, file => path.resolve(directory, file)), simulationBreakpoints },
    rtlBinding: readRtlProjectBinding(document.rtlBinding, directory),
    liveEvidence: mapEvidencePaths(document.liveEvidence, (file) =>
      path.resolve(directory, file),
    ),
    waveform: path.resolve(directory, document.waveform),
    kdb: document.kdb ? path.resolve(directory, document.kdb) : undefined,
    verilator: document.verilator
      ? path.resolve(directory, document.verilator)
      : undefined,
    traceProject:
      document.traceProject &&
      ("videManifest" in document.traceProject
        ? {
            videManifest: path.resolve(
              directory,
              document.traceProject.videManifest,
            ),
          }
        : {
            filelist: path.resolve(directory, document.traceProject.filelist),
            workingDirectory: path.resolve(
              directory,
              document.traceProject.workingDirectory,
            ),
          }),
  };
}

export function readFsmPartialViews(value: unknown): FsmPartialView[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 64) throw Error("Invalid saved Partial FSM views.");
  const names = new Set<string>();
  return value.map(item => {
    if (!item || typeof item.name !== "string" || !item.name.trim() || item.name.length > 160 ||
        /[\x00-\x1f]/.test(item.name) || names.has(item.name) ||
        !Array.isArray(item.states) || !item.states.length || item.states.length > 16384 ||
        (item.rtl !== undefined && typeof item.rtl !== "boolean"))
      throw Error("Invalid saved Partial FSM view.");
    const states = new Set<string>();
    for (const bits of item.states) {
      if (typeof bits !== "string" || bits.length > 256 || !/^[01xz]+$/.test(bits) ||
          bits.length !== item.states[0].length || states.has(bits))
        throw Error("Invalid saved Partial FSM state encoding.");
      states.add(bits);
    }
    names.add(item.name);
    return {name: item.name, states: [...states], ...(item.rtl && {rtl: true})};
  });
}

function readFsmViews(value: unknown): FsmView[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 64)
    throw Error("Invalid FSM project state tables.");
  const result: FsmView[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object")
      throw Error("Invalid FSM project state table.");
    const item = entry as Partial<FsmView>;
    if (typeof item.signal !== "string" || !item.signal || item.signal.length > 1024 || seen.has(item.signal) ||
        !item.states || typeof item.states !== "object" || Array.isArray(item.states) ||
        !Array.isArray(item.sequence) || item.sequence.length > 64)
      throw Error("Invalid FSM project state table.");
    const states = Object.entries(item.states);
    if (states.length > 512 || states.some(([bits, label]) =>
      !/^[01xz]+$/i.test(bits) || bits.length > 256 || typeof label !== "string" || !label || label.length > 160))
      throw Error("Invalid FSM project state table.");
    if (item.sequence.some((state) => typeof state !== "string" || !state || state.length > 160))
      throw Error("Invalid FSM project state sequence.");
    const transitionLabels = item.transitionLabels;
    if (transitionLabels !== undefined &&
        (!transitionLabels || typeof transitionLabels !== "object" || Array.isArray(transitionLabels) ||
          Object.keys(transitionLabels).length > 512 ||
          Object.entries(transitionLabels).some(([key, label]) =>
            !/^[01xz]+>[01xz]+$/i.test(key) || typeof label !== "string" || !label || label.length > 256)))
      throw Error("Invalid FSM transition labels.");
    const transitionConditions = item.transitionConditions;
    if (transitionConditions !== undefined &&
        (!transitionConditions || typeof transitionConditions !== "object" || Array.isArray(transitionConditions) ||
          Object.keys(transitionConditions).length > 512 ||
          Object.entries(transitionConditions).some(([key, condition]) =>
            !/^[01xz]+>[01xz]+$/i.test(key) || typeof condition !== "string" || !condition ||
            condition.length > 4096 || /[\x00-\x1f]/.test(condition))))
      throw Error("Invalid FSM transition conditions.");
    const transitionActions = item.transitionActions;
    if (transitionActions !== undefined &&
        (!transitionActions || typeof transitionActions !== "object" || Array.isArray(transitionActions) ||
          Object.keys(transitionActions).length > 512 ||
          Object.entries(transitionActions).some(([key, action]) =>
            !/^[01xz]+>[01xz]+$/i.test(key) || typeof action !== "string" || !action ||
            action.length > 4096 || /[\x00-\x1f]/.test(action))))
      throw Error("Invalid FSM transition actions.");
    const stateActions = item.stateActions;
    if (stateActions !== undefined &&
        (!stateActions || typeof stateActions !== "object" || Array.isArray(stateActions) ||
          Object.keys(stateActions).length > 512 ||
          Object.entries(stateActions).some(([key, action]) =>
            !/^[01xz]+$/i.test(key) || typeof action !== "string" || !action ||
            action.length > 4096 || /[\x00-\x1f]/.test(action))))
      throw Error("Invalid FSM state actions.");
    const clock = readFsmClock(item.clock);
    const sequences = readFsmSequences(item.sequences);
    const partialViews = readFsmPartialViews(item.partialViews);
    result.push({ signal: item.signal, states: Object.fromEntries(states), sequence: [...item.sequence],
      ...(clock && { clock }), ...(sequences && { sequences }), ...(partialViews && { partialViews }),
      ...(transitionLabels && { transitionLabels: Object.fromEntries(Object.entries(transitionLabels)) }),
      ...(transitionConditions && { transitionConditions: Object.fromEntries(Object.entries(transitionConditions)) }),
      ...(transitionActions && { transitionActions: Object.fromEntries(Object.entries(transitionActions)) }),
      ...(stateActions && { stateActions: Object.fromEntries(Object.entries(stateActions)) }) });
    seen.add(item.signal);
  }
  return result;
}

function mapVerificationLinks(view: WaveState, map: (file: string) => string): WaveState {
  const tracks = readUvmSequenceTracks(view.uvmSequenceTracks);
  return {
    ...view,
    ...(tracks.length && { uvmSequenceTracks: tracks.map(track => ({ ...track, recording: map(track.recording) })) }),
    ...(Array.isArray(view.decoderInstances) && { decoderInstances: view.decoderInstances.map(instance => {
      if (!instance || instance.verificationLink === undefined) return instance;
      const link = instance.verificationLink;
      if (!validProtocolVerificationLink(link)) {
        const { verificationLink: _, ...decoder } = instance;
        return decoder;
      }
      return { ...instance, verificationLink: { ...link, path: map(link.path) } };
    }) }),
  };
}

function mapEvidencePaths(
  evidence: LiveEvidenceBinding | undefined,
  map: (file: string) => string,
) {
  if (evidence === undefined) return undefined;
  const tick = (value: unknown) =>
    typeof value === "string" && /^\d{1,20}$/.test(value);
  if (
    !evidence ||
    !tick(evidence.start) ||
    !tick(evidence.end) ||
    BigInt(evidence.start) > BigInt(evidence.end) ||
    typeof evidence.scale !== "string" ||
    !/^\d+(s|ms|us|ns|ps|fs)$/.test(evidence.scale) ||
    (evidence.timing !== undefined && evidence.timing !== "ordered-vcs-changes") ||
    (evidence.pass !== undefined && (!Number.isSafeInteger(evidence.pass) || evidence.pass < 1)) ||
    (evidence.partial !== undefined && typeof evidence.partial !== "boolean") ||
    !evidence.sampleStarts ||
    typeof evidence.sampleStarts !== "object" ||
    Array.isArray(evidence.sampleStarts) ||
    !Object.values(evidence.sampleStarts).every(tick)
  )
    throw Error("Invalid live evidence metadata.");
  function optionalPath(file?: string) {
    if (file === undefined) return undefined;
    if (typeof file !== "string" || !file || file.includes("\0"))
      throw Error("Invalid live evidence path.");
    return map(file);
  }
  const observations = evidence.sourceObservations;
  const statementObservations = evidence.statementObservations;
  if (statementObservations !== undefined && (!statementObservations ||
      typeof statementObservations !== "object" || Array.isArray(statementObservations) ||
      Object.keys(statementObservations).length > 128 ||
      Object.values(statementObservations).some(scope =>
        typeof scope !== "string" || scope.length > 512 || !/^[\w$.[\]-]+$/.test(scope))))
    throw Error("Invalid VCS statement observation metadata.");
  if (observations !== undefined && (!observations || typeof observations !== "object" ||
      Array.isArray(observations) || Object.keys(observations).length > 128 ||
      Object.values(observations).some(points => !Array.isArray(points) || !points.length || points.length > 16 ||
        points.some(point => typeof point?.file !== "string" ||
          !Number.isSafeInteger(point.line) || point.line <= 0))))
    throw Error("Invalid VCS collection observation metadata.");
  return {
    scale: evidence.scale,
    start: evidence.start,
    end: evidence.end,
    sampleStarts: evidence.sampleStarts,
    timing: evidence.timing,
    pass: evidence.pass,
    partial: evidence.partial,
    sourceObservations: observations && Object.fromEntries(Object.entries(observations)
      .map(([path, points]) => [path, points.map(({ file, line }) => ({ file: optionalPath(file)!, line }))])),
    statementObservations,
    simulatorWaveform: optionalPath(evidence.simulatorWaveform),
    executionRecording: optionalPath(evidence.executionRecording),
  };
}

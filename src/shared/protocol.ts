// SPDX-License-Identifier: MPL-2.0

import type { Annotation, DecoderProfile } from "./decoders";
import type { TagColors, TagStyle } from "./tags";
import type { WaveTick } from "./wave-tick";
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

export const WAVE_ROW_HEIGHT = { min: 24, max: 320 } as const;

export const signalTraceModes = [
  "drivers", "loads", "context", "recordedContext", "execution",
  "report", "recordedReport", "liveReport", "exportReport", "exportReachable", "vcsWatches",
] as const;
export type SignalTraceMode = (typeof signalTraceModes)[number];
export const xTraceModes = ["xCauses", "liveXCauses", "contentionRange"] as const;
export type XTraceMode = (typeof xTraceModes)[number];

export type Radix = "bin" | "oct" | "hex" | "unsigned" | "signed";
export type BusLabelMode = "auto" | "full";
export interface Operand {
  id: string;
  scope?: string;
  name?: string;
  bitOffset?: number | null;
}
export type Definition =
  | { op: "concat" | "and" | "or" | "xor" | "not"; inputs: Operand[] }
  | {
      op: "samples";
      inputs: [];
      width: number;
      real?: true;
      linear?: true;
      source: string;
      samples: [string, string][];
    };
export interface Signal {
  id: string;
  scope: string;
  name: string;
  width: number;
  supported: boolean;
  rowHeight?: number;
  real?: boolean;
  text?: boolean;
  objectReference?: boolean;
  vhdlAggregates?: string[];
  vhdlStdLogic?: boolean;
  unit?: string;
  analogScale?: AnalogScale;
  group?: string;
  rowId?: string;
  traceTick?: WaveTick;
  displayName?: string;
  displayRadix?: Radix;
  highlight?: string;
  notation?: string;
  bitOffset?: number;
  sourceWidth?: number;
  /** Least-significant bit of a traced HDL field in a flattened waveform record. */
  traceSliceOffset?: number;
  packedRange?: [number, number];
  parentBus?: string;
  definition?: Definition;
  decoder?: DecoderProfile;
  annotation?: Annotation;
}
export type AnalogScale =
  | { mode: "manual"; min: number; max: number }
  | { mode: "window"; start: WaveTick; end: WaveTick }
  | { mode: "cursors" };

export type OverviewBin = [
  start: string,
  end: string,
  min: string,
  max: string,
  samples?: [tick: string, value: number, segment: number][],
];
export interface Marker {
  name: string;
  time: WaveTick;
  color?: string;
}
export interface Block {
  events: [string, string][];
  truncated: boolean;
  /** Parameter stored only in the initial FST snapshot, separate from changes. */
  initial?: string;
  eventSequence?: (number | null)[];
}
export type QueryResult = Record<string, Block>;
export const FST_SV_ARRAY = 22;
export interface Metadata {
  signals: Signal[];
  total: number;
  start: string;
  end: string;
  scale: string;
  backend: string;
  warnings?: string[];
  supportsOrderedHistory?: boolean;
  supportsFstAnalysis?: boolean;
  supportsEventSequence?: boolean;
  axis?: "time" | "frequency" | "sweep";
  sweep?: { origin: number; step: number; name: string; unit?: string | null };
  title?: string;
  vide?: string;
}
export interface HdlLocation {
  fullname: string;
  waveName?: string;
  parent?: string | null;
  scope: boolean;
  generate?: boolean;
  module?: string;
  declaration?: { file: string; line: number } | null;
  instance?: { file: string; line: number } | null;
}

export interface ParameterValue {
  bits: string;
  signed: boolean;
  source?: "vcs-vpi";
  kdbValue?: { bits: string; signed: boolean };
}

export function isParameterKind(kind: string) {
  return kind === "npiParameter" || kind === "npiPackedArrayParameter";
}

export interface VcsVariableEvidence {
  width: number;
  outerRange?: [number, number];
  kdbRange?: [number, number];
  kind: "reg" | "net" | "enum" | "struct";
}

export interface Location {
  fullname: string;
  kind: string;
  file: string;
  line: number;
  module: string;
  definitionFile: string;
  definitionLine: number;
  instance: string;
  parameterValue?: ParameterValue;
  vcsVariable?: VcsVariableEvidence;
  vcsScopeWitness?: string;
  packedRange?: [number, number];
  packedSigned?: boolean;
  packedDimensions?: [number, number][];
  interfaceRange?: [number, number];
  interfaceWidth?: number;
  interfaceTwoState?: boolean;
  interfaceDeclaration?: { file: string; line: number };
  depth?: number;
  expanded?: boolean;
  selected?: boolean;
}

export interface DesignPortEndpoint {
  instance: string;
  signal: string;
  field?: string;
  bit?: number;
  range?: [number, number];
}
export interface IndexedPartSelect {
  fixedBounds?: true;
  width: number;
  ascendingIndices: boolean;
}
export type AssignmentValue =
  | { op: "typeShape"; args: [number, boolean] }
  | {
      op: "caseMatch";
      args: [
        AssignmentValue,
        [AssignmentValue, AssignmentValue?][],
        [number, number],
        "equal" | "wildcardZ" | "wildcardX" | "inside",
      ];
    }
  | { op: "signal"; args: number }
  | { op: "scopedSignal"; args: [number, number] }
  | { op: "scopedSelect"; args: [number, number, number, number] }
  | {
      op: "scopedComponent";
      args: [number, number, number, [number, number] | null];
    }
  | { op: "generateIndex"; args: string }
  | { op: "unsignedBit" | "fillBit"; args: boolean }
  | { op: "fillUnknown"; args: "x" | "z" }
  | { op: "literal"; args: [string, boolean] }
  | { op: "unsignedLookup"; args: [selector: number, first: number, values: number[]] }
  | { op: "select"; args: [number, number, number] }
  | { op: "packedCoordinateSelect"; args: [number, number[]] }
  | { op: "packedIndexedSelect"; args: [number, AssignmentValue[], [number, number][]?] }
  | {
      op: "packedPartSelect";
      args: [number, AssignmentValue[], [number, number][] | null | undefined, AssignmentValue, IndexedPartSelect];
    }
  | { op: "boundSelect"; args: [number, AssignmentValue, AssignmentValue] }
  | {
      op: "packedBoundSelect";
      args: [number, AssignmentValue[], [number, number][] | null | undefined, AssignmentValue, AssignmentValue];
    }
  | { op: "slice"; args: [AssignmentValue, number, number] }
  | { op: "bitSelect"; args: [number, AssignmentValue] }
  | {
      op: "indexedPartSelect";
      args: [number, AssignmentValue, IndexedPartSelect];
    }
  | { op: "concat"; args: AssignmentValue[] }
  | {
      op: "membership";
      args: [
        AssignmentValue,
        [AssignmentValue, AssignmentValue?][],
        [number, number],
      ];
    }
  | { op: "repeat"; args: [number, AssignmentValue] }
  | { op: "boundRepeat"; args: [AssignmentValue, AssignmentValue] }
  | { op: "cast"; args: [number | null, boolean, boolean, AssignmentValue] }
  | { op: "unary"; args: [ValueUnary, AssignmentValue] }
  | { op: "binary"; args: [ValueBinary, AssignmentValue, AssignmentValue] }
  | {
      op: "conditional";
      args: [AssignmentValue, AssignmentValue, AssignmentValue];
    };

type ValueUnary =
  | "bitNot"
  | "negate"
  | "clog2"
  | "not"
  | "reduceAnd"
  | "reduceOr"
  | "reduceXor";
type ValueBinary =
  | "bitAnd"
  | "bitOr"
  | "bitXor"
  | "and"
  | "or"
  | "equal"
  | "notEqual"
  | "caseEqual"
  | "caseNotEqual"
  | "caseItemEqual"
  | "caseItemZ"
  | "caseItemX"
  | "less"
  | "lessEqual"
  | "greater"
  | "greaterEqual"
  | "add"
  | "subtract"
  | "multiply"
  | "divide"
  | "modulo"
  | "shiftLeft"
  | "shiftRight"
  | "arithmeticShiftRight";

export type DesignPortLink = {
  to: DesignPortEndpoint;
  file: string;
  line: number;
  conversion?: { fromWidth: number; toWidth: number; twoState: boolean; signExtend?: boolean };
  targetSelectIndex?: {
    operands: DesignPortEndpoint[];
    value: AssignmentValue;
    part?: IndexedPartSelect;
  };
} & (
  | {
      from: DesignPortEndpoint;
      selectIndex?: Pick<DesignPortEndpoint, "instance" | "signal"> & {
        part?: IndexedPartSelect;
      };
      expression?: never;
    }
  | {
      from?: never;
      selectIndex?: never;
      expression: {
        operands: DesignPortEndpoint[];
        value: AssignmentValue;
        indexOperands?: number[];
      };
    }
);

export function portSources(link: DesignPortLink) {
  if (link.expression) return link.expression.operands;
  return [
    link.from,
    ...(link.selectIndex ? [link.selectIndex] : []),
    ...(link.targetSelectIndex?.operands ?? []),
  ];
}
export type SavedSignal = Pick<Signal, "id" | "scope" | "name"> &
  Partial<Signal>;
export type TaggedSignal = Pick<
  SavedSignal,
  "id" | "scope" | "name" | "displayName" | "bitOffset"
> & {
  instanceScope: string;
  tags: string[];
};
export interface TagState {
  taggedSignals: TaggedSignal[];
  tagColors: TagColors;
  tagStyle: TagStyle;
}
export interface WaveState {
  chosen: SavedSignal[];
  start: WaveTick;
  end: WaveTick;
  cursorA: WaveTick;
  cursorB: WaveTick | null;
  markers: Marker[];
  simulationBreakpoints?: import("./simulation-breakpoints").SimulationBreakpoint[];
  markersVisible?: boolean;
  tooltipEnabled?: boolean;
  showInlineTags?: boolean;
  tagColors?: TagColors;
  tagStyle?: TagStyle;
  showDecodedValues?: boolean;
  decoderInstances?: import("../decoder-runtime/types").DecoderInstance[];
  uvmSequenceTracks?: import("./uvm-sequence-track").UvmSequenceTrack[];
  busLabelMode?: BusLabelMode;
  rowHeight?: number;
  namesFraction?: number;
  valueFraction?: number;
  radix: Radix;
  displayScale: string | null;
  displayFactor: number;
  groupParents?: [string, string][];
  protocolLayout?: {
    explorer: boolean;
    inspector: boolean;
    explorerCollapsed?: boolean;
    inspectorCollapsed?: boolean;
    tracks: boolean;
    dock?: "left" | "right" | "bottom";
    separate?: boolean;
    allTop?: boolean;
  };
  groupOrder: string[];
  activeGroup: string;
  collapsedGroups: string[];
  expandedBuses: string[];
  signalFilter: string;
  virtualDefinitions: Signal[];
  scrollTop?: number;
  scope?: string;
}
export interface SearchResult {
  signals: Signal[];
  offset: number;
  total: number;
  scope?: string;
}
export interface CacheUsage {
  entries: number;
  bytes: number;
  budget: number;
  hits: number;
  misses: number;
  evictions: number;
}
export interface CacheStats extends CacheUsage {
  reads: number;
  containingHits: number;
  digital?: Omit<CacheUsage, "budget" | "evictions">;
  real?: Omit<CacheUsage, "budget" | "evictions">;
  psfxl?: CacheUsage & { memory?: CacheUsage };
}
export interface WaveCacheProjectUsage {
  name: string;
  path: string;
  active: boolean;
  sessions: number;
  pending: number;
  failed: number;
  decoded: number;
  samples: number;
  disk: number;
}
export interface FstColumn {
  id: string;
  offset: number;
  width: number;
}
export interface BackendProtocol {
  fsdbTransactions: {
    args: {
      path: string;
      limit?: number;
      transactionQuery?: {
        id?: string;
        ids?: string[];
        stream?: string;
        streamsOnly?: boolean;
        start?: string;
        end?: string;
        scaleFs?: string;
        buildIndex?: boolean;
        index?: unknown;
        overviewBins?: number;
        overviewMode?: "transaction-start" | "interval-occupancy";
        offset?: number;
        orderKey?: string;
      };
    };
    result: {
      scale: string;
      unreadable: number;
      truncated: boolean;
      finalized: boolean;
      transactions: {
        id: string;
        segment?: { index: number; path: string; nativeId: string };
        stream: string;
        label: string;
        category: string;
        start: string;
        end: string | null;
        attributes: { name: string; format: string; value: string }[];
        callStacks?: Partial<Record<"begin" | "end", { index: number; file: string; line: number }[]>>;
      }[];
      relations: { name: string; master: string; slave: string }[];
      relationNames?: string[] | null;
      streams: string[];
      visited: number;
      index?: unknown;
      indexUsed?: boolean;
      idBatchApplied?: boolean;
      transactionDetailsComplete?: boolean;
      overview?: number[] | null;
      overviewSemantics?: "transaction-start" | "interval-occupancy";
      offset?: number | null;
      orderKeys?: [id: string, value: [format: string, value: string] | null][] | null;
    };
  };
  fsdbAssertionExpressions: {
    args: { path: string; query: string; limit?: number; start?: string; end?: string };
    result: {
      scale: string; path: string; dependencies: string[];
      expressions: { path: string; dependencies: string[];
        attempts: (BackendProtocol["fsdbAssertions"]["result"]["attempts"][number] & {
          rootTimeCandidates?: { examples: { start: string; end: string; status: string | null }[]; more: boolean };
        })[] }[];
      finalized: boolean; truncated: boolean; unreadable: number;
      rootTimingComplete?: boolean;
      window: { startFs: string; endFs: string } | null;
    };
  };
  fsdbAssertions: {
    args: {
      path: string; limit?: number; offset?: number; keepAssertionCursor?: boolean;
      assertionQuery?: { path: string; startFs: string };
      assertionWindow?: { paths?: string[]; firstStartFs?: string; lastStartFs?: string; indexLimit?: number;
        buildSparseIndex?: boolean; sparseIndex?: { scale: string; blocks: unknown[]; kind?: "independent-v2" } };
      assertionRecords?: readonly number[];
      assertionSegments?: { mode: "stitch" | "switch"; paths: string[] };
    };
    result: {
      scale: string;
      unreadable: number;
      truncated: boolean;
      finalized: boolean;
      queryApplied?: boolean;
      windowApplied?: boolean;
      visited?: number;
      nextOffset?: number | null;
      cursorRetained?: boolean;
      recordOffset?: number;
      recordNumbers?: number[] | null;
      attempts: { path: string; status: string; start: string; end: string }[];
      assertionIndex?: [record: number, attempt: BackendProtocol["fsdbAssertions"]["result"]["attempts"][number]][];
      assertionIndexOverflow?: true;
      assertionSparseIndex?: NonNullable<BackendProtocol["fsdbAssertions"]["args"]["assertionWindow"]>["sparseIndex"];
      assertionSparseIndexUsed?: true;
      assertionRanges?: { startFs: string; endFs: string }[];
    };
  };
  decoderInit: {
    args: {
      source: string;
      context: import("../decoder-runtime/types").DecoderContext;
      measure?: boolean;
    };
    result: typeof import("../decoder-runtime/types").eventBatchVersion;
  };
  decoderBatch: {
    args: import("../decoder-runtime/types").EventBatchHeader;
    result: import("../decoder-runtime/types").DecodeResult;
  };
  decoderFlush: {
    args: Record<string, never>;
    result: import("../decoder-runtime/types").DecodeResult;
  };
  decoderSaveState: {
    args: Record<string, never>;
    result: import("../decoder-runtime/types").Json;
  };
  decoderRestoreState: {
    args: { state: import("../decoder-runtime/types").Json };
    result: null;
  };
  open: {
    args: { path: string; cadenceShm?: boolean; liveVcd?: boolean };
    result: Metadata;
  };
  addLiveSignal: {
    args: { path: string; live_width: number };
    result: { signal: Signal; total: number };
  };
  appendLiveSamples: {
    args: { samples: { tick: string; values: (string | null)[] }[] };
    result: { end: string; changed: boolean };
  };
  hdlLocations: { args: Record<string, never>; result: HdlLocation[] };
  hdlLanguages: {
    args: { descriptors: Pick<Signal, "id" | "scope" | "name">[] };
    result: ("verilog" | "vhdl" | null)[];
  };
  query: {
    args: {
      signals: string[];
      start: string;
      end: string;
      limit?: number;
      preserveSameTick?: boolean;
      includeEventSequence?: boolean;
      /** Preserve the recorded IEEE 1164 logic symbols in FSDB responses. */
      rawLogic?: boolean;
      /** Request only the stable value at start === end. Its tick can be the requested tick. */
      sampleOnly?: boolean;
    };
    result: QueryResult;
  };
  overview: {
    args: { name: string; start: string; end: string; bins: number };
    result: OverviewBin[];
  };
  describe: {
    args: { descriptors?: Operand[]; signals?: string[]; query?: string };
    result: Signal[];
  };
  search: {
    args: { query: string; offset?: number; limit?: number; startsWith?: boolean; wildcard?: boolean };
    result: SearchResult;
  };
  scopeSignals: {
    args: { query: string; offset: number; limit: number; includeVhdlMembers?: boolean; declarations?: boolean };
    result: SearchResult & { declarations?: [varType: number, direction: number, rawName?: string | null][] };
  };
  fstScopes: {
    args: { offset: number; limit: number };
    result: { total: number; scopes: { path: string; kind: number; component: string }[] };
  };
  fstAnalyze: {
    args: {
      analysis: { columns: FstColumn[]; start: string; end: string } & (
        | { kind: "clock"; clock: FstColumn; edge: "rising" | "falling" | "both"; limit: number }
        | { kind: "activity" }
        | { kind: "timelines" }
        | { kind: "edges"; clock: FstColumn }
      );
    };
    result:
      | { kind: "clock"; total: number; ticks: string[]; columns: (string | null)[][] }
      /** Each tick uses 16 hexadecimal digits. Each value occupies exactly the requested number of bits. */
      | { kind: "timelines"; columns: { ticks: string; bits: string }[]; truncatedAt: string | null }
      | { kind: "edges"; ticks: string; truncatedAt: string | null }
      | { kind: "activity"; columns: {
          first: string | null; last: string | null; x: string; z: string;
          initial: string; final: string; toggles: number; truncated: boolean;
        }[] };
  };
  matchNames: {
    args: { names: string[]; query: string };
    result: { matches: Record<string, Signal[]>; truncated: boolean };
  };
  defineVirtual: {
    args: { definition: Definition; name?: string };
    result: { signal: Signal; definitions: Signal[] };
  };
  cacheStats: { args: Record<string, never>; result: CacheStats };
  cacheConfigure: {
    args: { bytes: number; psfxl_bytes?: number; psfxl_memory_bytes?: number };
    result: CacheStats;
  };
  kdbOpen: {
    args: { path: string };
    result: {
      attached: boolean;
      backend: string;
      portLinks?: boolean;
      interfaceMembers?: boolean;
      genericInterfaceTypes?: boolean;
      packedStructs?: boolean;
    };
  };
  kdbPortLinks: {
    args: { query: string };
    result: {
      links: DesignPortLink[];
      ports?: {
        instance: string;
        signal: string;
        direction: "input" | "output" | "inout";
      }[];
      portsIncomplete?: boolean;
      truncated: boolean;
      constants?: {
        instance: string;
        signal: string;
        bits: string;
        signed: boolean;
        file: string;
        line: number;
      }[];
      gaps?: {
        instance: string;
        signal: string | null;
        direction: "drivers" | "loads";
      }[];
    };
  };
  kdbResolve: { args: { query: string }; result: Location[] };
  kdbPackedStruct: { args: { query: string }; result: [path: string, width: number][] | null };
  kdbInterfaceMember: { args: { query: string }; result: Location[] };
  kdbInterfaceUsers: { args: { query: string }; result: Location[] };
  kdbGenericInterfaceTypes: {
    args: { query: string };
    result: {
      formal: string;
      formalFile: string;
      formalLine: number;
      interface: string;
      interfaceFile: string;
      interfaceLine: number;
      modport?: string;
    }[];
  };
  kdbParent: { args: { query: string }; result: Location[] };
  kdbChildren: { args: { query: string }; result: Location[] };
  kdbScopes: { args: { query: string }; result: Location[] };
  kdbSignals: { args: { query: string }; result: string[] };
  kdbInstances: { args: { query: string }; result: Location[] };
  kdbModuleSources: { args: Record<string, never>; result: string[] };
}

export interface ClipContext {
  start: WaveTick;
  end: WaveTick;
  cursorA: WaveTick;
  cursorB: WaveTick | null;
  selected: Signal[];
  displayed: Signal[];
  markers: Marker[];
}

export interface WaveClip {
  waveform: string;
  timescale: string;
  start: string;
  end: string;
  traces: {
    path: string;
    label: string;
    group?: string;
    width: number;
    real?: boolean;
    linear?: boolean;
    unit?: string;
    decoder?: DecoderProfile;
    annotation?: Annotation;
    events: [string, string][];
    eventSequence?: (number | null)[];
    initialSample?: true;
    observation?: { tick: string; color?: string };
    truncated: boolean;
  }[];
  eventOrder?: "stable" | "perSignal" | "recordedSequence";
  eventLimitPerSignal: number;
  truncated: boolean;
  markers: Marker[];
  decoders?: {
    id: string;
    result: import("../decoder-runtime/types").DecodeResult;
  }[];
}

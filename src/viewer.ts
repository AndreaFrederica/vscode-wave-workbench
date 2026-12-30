// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { WaveTick } from "./shared/wave-tick";
import type * as vscode from "vscode";
import type { Backend } from "./backend";
import type { WaveBackend } from "./backend-selection";
import type { DesignSession } from "./kdb";
import type { TclRunner } from "./tcl";
import type { Metadata, Location, WaveState } from "./shared/protocol";
import type {
  DesignView,
  LiveEvidenceBinding,
  TraceProjectSelection,
  FsmView,
} from "./project";
import type { RtlProjectBinding } from "./rtl-project-binding";
import type { TransactionTrackLayout, VirtualStreamDefinition } from "./wave-virtual-stream-project";
import type { ProtocolSelection } from "./wave-transaction-selection";

export interface WaveDocument extends vscode.CustomDocument {
  view?: WaveState;
  savedView?: WaveState;
  editRevision?: number;
  savedEditRevision?: number;
  projectPath?: string;
  savedKdb?: string;
  savedDesignView?: DesignView;
  traceProject?: TraceProjectSelection | null;
  savedTraceProject?: TraceProjectSelection | null;
  rtlBinding?: RtlProjectBinding;
  liveEvidence?: LiveEvidenceBinding;
  savedRtlBinding?: RtlProjectBinding;
  virtualStreams?: VirtualStreamDefinition[];
  savedVirtualStreams?: VirtualStreamDefinition[];
  transactionTrackLayouts?: TransactionTrackLayout[];
  savedTransactionTrackLayouts?: TransactionTrackLayout[];
  fsmViews?: FsmView[];
  savedFsmViews?: FsmView[];
  backup?: {
    view: WaveState;
    kdb?: string;
    savedView?: WaveState;
    savedKdb?: string;
    designView?: DesignView;
    savedDesignView?: DesignView;
    traceProject?: TraceProjectSelection | null;
    savedTraceProject?: TraceProjectSelection | null;
    rtlBinding?: RtlProjectBinding;
    savedRtlBinding?: RtlProjectBinding;
    virtualStreams?: VirtualStreamDefinition[];
    savedVirtualStreams?: VirtualStreamDefinition[];
    transactionTrackLayouts?: TransactionTrackLayout[];
    savedTransactionTrackLayouts?: TransactionTrackLayout[];
    fsmViews?: FsmView[];
    savedFsmViews?: FsmView[];
    projectPath?: string;
  };
  dirty?: boolean;
}

export interface Viewer {
  protocolSelections?: Map<string, (selection: ProtocolSelection) => void>;
  transactionTimeListeners?: Set<() => void>;
  document: WaveDocument;
  panel: vscode.WebviewPanel;
  mountDock?: (view: vscode.WebviewView) => () => void;
  backend: Backend;
  backendKind: "independent" | "verdi" | "cadence" | "vcd" | "fst" | "analog";
  switchBackend: (choice: WaveBackend) => Promise<string>;
  refreshRecording?: () => Promise<void>;
  meta: Metadata;
  uri: vscode.Uri;
  kdb: DesignSession;
  treeCache: Map<string, Location[]>;
  treeExpanded: Set<string>;
  sourceInstances: Map<string, string>;
  selectedScope: string;
  rtlCursor?: {
    tick: WaveTick;
    displayFactor: number;
    displayScale: string | null;
  };
  scopeHistory: string[];
  scopeIndex: number;
  pendingUI: Map<
    number,
    {
      resolve: (value: any) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >;
  uiSequence: number;
  ready: Promise<Viewer>;
  openError?: string;
  resolveReady: (viewer: Viewer) => void;
  ui: (action: string, payload?: any) => Promise<any>;
  showHierarchy: (scope?: string) => Promise<void>;
  restoreDesignView: (view?: DesignView) => Promise<void>;
  attachKdb: (database?: string, edited?: boolean) => Promise<boolean>;
  disposed?: boolean;
  running?: boolean;
  closeAfterTcl?: () => Promise<void>;
  debugLayout?: boolean;
  syncedEditor?: string;
  revealScope?: string;
  revealId?: number;
  includeOther?: boolean;
  attaching?: Promise<boolean>;
  tcl?: TclRunner;
  scriptDirectory?: string;
}

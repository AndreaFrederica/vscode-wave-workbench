// SPDX-License-Identifier: MPL-2.0

import { waveMcpTools } from "./wave-mcp-schema";
import { clipProperties, McpArgumentError, tool, validateCall } from "./mcp-stdio";
import { mathActions } from "./wave-math-runtime";
import { digitalQueryTools } from "./wave-query-tools";
import { convertFstTool } from "./wave-convert-fst";
import { runDiffTools } from "./wave-run-diff";
import { staticTools } from "./wave-static-tools";
import { maxTraceJobBudgetMs } from "./wave-trace-jobs";
import { maxVcsWatches } from "./shared/live-wave";
import type { TclNode } from "./tcl";

const followAllContinuations = {
  type: "boolean",
  description:
    "Follow the reachable frontier automatically until it is exhausted or a continuation budget is reached. Defaults to paged graph output.",
};
const traceProperties = {
  followAllContinuations,
  waveform: {
    type: "string",
    description:
      "Absolute path of an open waveform. Defaults to the active view.",
  },
  signal: {
    type: "string",
    description: "Full dumped signal path with its instance. RTL tracing also accepts one packed coordinate, such as tb.dut.data@{(1,0)}.",
  },
  filelist: {
    type: "string",
    description:
      "Compile the trace against this simulator filelist in an isolated VIDE project.",
  },
  videManifest: {
    type: "string",
    description:
      "Analyze against an existing vide.toml and its project directory.",
  },
  buildManifest: {
    type: "string",
    description:
      "Build manifest with waveform and source hashes. Supplies the VIDE project when no filelist or vide.toml is selected.",
  },
  simulationDirectory: {
    type: "string",
    description:
      "Working directory for relative filelist paths. Defaults to the filelist directory.",
  },
  maxDepth: { type: "integer", minimum: 0, maximum: 256 },
  maxSignals: { type: "integer", minimum: 1, maximum: 4096 },
  maxAssignments: {
    type: "integer",
    minimum: 0,
    maximum: 8192,
    description: "Maximum static assignments in the connected trace.",
  },
  expandReachable: {
    type: "boolean",
    description:
      "Use expanded defaults for unspecified limits. The result reports any frontier that prevents complete coverage.",
  },
  format: {
    type: "string",
    enum: ["json", "mermaid"],
    description: "Include a Mermaid graph alongside the trace data.",
  },
  detail: {
    type: "string",
    enum: ["summary", "full"],
    description: "Include a detailed Markdown report with source locations.",
  },
};
const pagedTraceProperties = {
  ...traceProperties,
  allowUndumped: {
    type: "boolean",
    description: "Allow a static query from a verified RTL declaration missing from the waveform.",
  },
  signal: {
    type: "string",
    description:
      "Full dumped signal path. May end with a packed bit [index], a constant slice [left:right], or one coordinate such as @{(1,0)}.",
  },
  pageSize: { type: "integer", minimum: 1, maximum: 128 },
  output: {
    type: "string",
    enum: ["trace", "graph", "paged"],
    description:
      "Return the trace, the combined dependency graph, or a cursor for paged graph output. In graph mode, page bounds apply to the combined graph.",
  },
  followContinuations: {
    type: "integer",
    minimum: 0,
    maximum: 8,
    description:
      "Automatically query up to this many distinct signals from the static frontier. Use zero to inspect the frontier before querying it.",
  },
  pageCursor: {
    type: "string",
    description: "Continue a previous static trace using its next page cursor.",
  },
};
const temporalLimits = {
  changeOrder: {
    type: "integer",
    minimum: 1,
    description:
      "One-based order of the selected signal change at the requested tick.",
  },
  maxTemporalNodes: { type: "integer", minimum: 1, maximum: 4096 },
  maxTemporalEdges: { type: "integer", minimum: 1, maximum: 16384 },
  maxTemporalGaps: {
    type: "integer",
    minimum: 1,
    maximum: 65536,
    description:
      "Maximum gap records per time graph segment. Defaults to the edge budget and prioritizes distinct continuation requests.",
  },
  followContinuations: {
    type: "integer",
    minimum: 0,
    maximum: 8,
    description:
      "Automatically query up to this many upstream transitions. Use zero to inspect the temporal frontier before querying it.",
  },
  output: {
    type: "string",
    enum: ["trace", "report", "temporal", "paged"],
    description:
      "Return the full trace, its report, the time graph with source references, or a cursor for paged graph output.",
  },
} as const;
const driverProperties = {
  waveform: traceProperties.waveform,
  signal: traceProperties.signal,
  filelist: traceProperties.filelist,
  simulationDirectory: traceProperties.simulationDirectory,
  videManifest: traceProperties.videManifest,
  buildManifest: traceProperties.buildManifest,
  maxDepth: traceProperties.maxDepth,
  maxSignals: traceProperties.maxSignals,
  maxAssignments: traceProperties.maxAssignments,
  changeOrder: temporalLimits.changeOrder,
  maxTemporalNodes: temporalLimits.maxTemporalNodes,
  maxTemporalEdges: temporalLimits.maxTemporalEdges,
  maxTemporalGaps: temporalLimits.maxTemporalGaps,
  tick: { type: "string", description: "Observation tick in this waveform." },
  historyStart: { type: "string", description: "First history tick. Defaults to auto." },
  executionLog: { type: "string", description: "Execution recording matching this waveform." },
};
const presentationProperties = {
  apply: { type: "boolean", description: "Add traced signals, move cursor A and place an independent marker in the view." },
  show: { type: "boolean", description: "Open the schematic panel in the foreground. Headless mode returns the same graph as data." },
  maxNodes: { type: "integer", minimum: 1, maximum: 512 },
  maxViewSignals: { type: "integer", minimum: 1, maximum: 64 },
};
const observationSource = {
  type: "string",
  enum: ["waveform", "recording"],
  description: "Offline timing observations. The default uses the waveform. Use recording with a matching VCS executionLog, FSDB and KDB to replay only registered VPI watches at slot ends. Requires a probe with startup values.",
};

export const toolDefinitions = [
  ...waveMcpTools,
  tool(
    "wave_clock_domains",
    "Extract clock domains and structural crossings from the elaborated design and its simulation sources.",
    {
      waveform: traceProperties.waveform,
      instance: { type: "string", description: "Optional elaborated scope. Defaults to all design roots." },
      sdc: {
        type: "string",
        description: "SDC clock declarations and crossing constraints, relative to the project or an absolute path.",
      },
      sdcInstance: {
        type: "string",
        description: "Elaborated instance used to bind relative SDC object paths.",
      },
      liberty: {
        type: "array",
        maxItems: 16,
        items: { type: "string" },
        description: "Liberty files for cells without Verilog behavior, relative to the workspace or absolute.",
      },
      clockSources: {
        type: "array",
        maxItems: 128,
        items: { type: "string" },
        description: "Known clocks at exact elaborated paths, where clock-source tracing should stop.",
      },
      synchronizerStages: {
        type: "integer",
        minimum: 2,
        maximum: 8,
        description: "Required number of direct single-bit synchronizer stages. Defaults to two.",
      },
      observation: {
        type: "object",
        properties: {
          destination: { type: "string", description: "Exact destination register path." },
          source: { type: "string", description: "Optional exact source register path." },
          through: {
            type: "array", minItems: 1, maxItems: 16, items: { type: "string" },
            description: "Ordered intermediate signals or HDL bits that the observed path must traverse, from source to destination.",
          },
          tick: { type: "string", description: "Observation tick in the open recording." },
          bit: { type: "integer", description: "Optional declared HDL bit index of the destination register." },
          coordinates: {
            type: "array", minItems: 2, maxItems: 8, items: { type: "integer" },
            description: "Optional packed coordinates of the destination bit, from outermost to innermost. Use instead of bit.",
          },
          changeOrder: temporalLimits.changeOrder,
          commitOrdinal: {
            type: "integer", minimum: 0,
            description: "Select a destination write from recordedWrites by execution commit ordinal. Requires executionLog. Use in place of changeOrder.",
          },
          executionLog: { type: "string", description: "Optional matching execution recording." },
          buildManifest: { type: "string", description: "Optional verified build manifest for the execution recording." },
        },
        required: ["destination", "tick"],
      },
    },
    [],
  ),
  tool(
    "wave_math",
    "Calculate and attach a derived waveform, or analyze its FFT. ADC and DAC accept an optional trigger as the second signal.",
    {
      waveform: { type: "string" },
      operation: { type: "string", enum: mathActions },
      signals: {
        type: "array",
        items: { type: "string" },
        minItems: 1,
        maxItems: 4,
        description:
          "Full signal paths or derived signal IDs returned by wave_math.",
      },
      start: { type: "string" },
      end: { type: "string" },
      options: { type: "object" },
      open: {
        type: "boolean",
        description: "Open the exported FFT file in the current session.",
      },
    },
    ["operation", "signals"],
  ),
  tool(
    "wave_live_start",
    "Launch a local simulation harness or VCS with the Wave Workbench live shim.",
    {
      program: { type: "string" },
      cwd: { type: "string" },
      backend: { type: "string", enum: ["harness", "vcs"] },
      signals: { type: "array", items: { type: "string" }, maxItems: maxVcsWatches },
      statementScopes: {
        type: "array",
        items: { type: "string" },
        maxItems: 16,
      },
      plusargs: { type: "array", items: { type: "string" } },
      stimulusFiles: { type: "array", items: { type: "string" } },
      recording: { type: "string" },
    },
    ["program"],
  ),
  tool("wave_live_stop", "Stop the simulation and retain its history.", {}, []),
  tool(
    "wave_live_history",
    "Read retained live samples and an exact cursor sample.",
    {
      start: { type: "string" },
      end: { type: "string" },
      cursor: { type: "string" },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: 4096,
        description:
          "Page exact samples and return nextStart when more data is available.",
      },
    },
    [],
  ),
  tool(
    "wave_live_debug",
    "Attach or detach the live RTL debugger.",
    {
      action: { type: "string", enum: ["attach", "detach"] },
      configuration: { type: "object" },
      show: {
        type: "boolean",
        description: "Attach the VS Code debugger UI in the foreground.",
      },
    },
    ["action"],
  ),
  tool(
    "wave_debug_request",
    "Send a Debug Adapter Protocol request to the RTL debugger. Use events to read queued debug events.",
    {
      command: {
        type: "string",
        enum: [
          "initialize",
          "launch",
          "attach",
          "configurationDone",
          "setBreakpoints",
          "setFunctionBreakpoints",
          "setExceptionBreakpoints",
          "threads",
          "stackTrace",
          "scopes",
          "variables",
          "evaluate",
          "continue",
          "next",
          "stepIn",
          "stepBack",
          "reverseContinue",
          "waveSimulationPosition",
          "waveRunToTime",
          "waveReverseToTime",
          "waveReverseToSignal",
          "waveReverseToSource",
          "waveReverseToObjectCreation",
          "waveSetVcsRoutineBreakpoint",
          "waveSetVcsUvmFactoryCreationBreakpoint",
          "waveVcsUvmFactorySnapshot",
          "waveVcsUvmFactoryHistory",
          "waveVcsExportUvmFactoryHistory",
          "waveVcsRecordUvmFactoryCreations",
          "waveVcsUvmPhaseStates",
          "waveExportLiveOutput",
          "waveCheckpoint",
          "waveSaveCheckpoint",
          "waveCheckpoints",
          "waveRestoreCheckpoint",
          "pause",
          "disconnect",
          "terminate",
          "events",
        ],
      },
      arguments: { type: "object" },
    },
    ["command"],
  ),
  ...digitalQueryTools,
  convertFstTool,
  ...runDiffTools,
  ...staticTools,
  tool(
    "wave_present_trace",
    "Build a bounded upstream schematic with driver evidence and source links. Supply contentionCallback to display a specific recorded X cause or driver handoff.",
    {
      ...driverProperties, ...presentationProperties, markerName: { type: "string" },
      observationSource,
      contentionCallback: {
        type: "integer", minimum: 0,
        description: "Use the callbackOrdinal, exact signal bit and tick from an X cause or driver change. Supply executionLog or liveSessionId. For a transient onset also pass the bit's changeOrder.",
      },
      liveSessionId: { type: "string", description: "Draw the upstream graph from this paused or finished session's retained samples and callbacks. Add contentionCallback to focus on one driver handoff." },
    },
    ["signal", "tick"],
  ),
  tool(
    "wave_diff_trace",
    "Compare runs, open the reference and first differing run at their earliest observed divergence and trace their upstream RTL.",
    {
      ...runDiffTools[0].inputSchema.properties,
      ...presentationProperties,
      projects: {
        type: "array", minItems: 2, maxItems: 8,
        description: "Optional RTL configuration per input path, in the same order. Use {} for automatic discovery.",
        items: {
          type: "object",
          properties: {
            design: { type: "string", description: "Matching Verilator tree or KDB path." },
            filelist: driverProperties.filelist,
            videManifest: driverProperties.videManifest,
            simulationDirectory: driverProperties.simulationDirectory,
            buildManifest: driverProperties.buildManifest,
            executionLog: driverProperties.executionLog,
            historyStart: driverProperties.historyStart,
            maxDepth: traceProperties.maxDepth,
            maxSignals: traceProperties.maxSignals,
            maxAssignments: traceProperties.maxAssignments,
          },
        },
      },
    },
    ["paths"],
  ),
  tool(
    "wave_trace_active_drivers",
    "Inspect direct RTL drivers and obtain stable driver IDs. With a waveform tick, include settled values and guards alongside evidence about the selected or preceding transition.",
    {
      ...driverProperties,
      observationSource,
      maxDrivers: { type: "integer", minimum: 1, maximum: 4096 },
      sessionId: { type: "string", description: "Open static RTL session ID. Supply an elaborated path or source coordinates to list structural drivers." },
      path: { type: "string", description: "Elaborated signal path in a static RTL session." },
      file: { type: "string", description: "Source file in a static RTL session." },
      line: { type: "integer", minimum: 1 },
      column: { type: "integer", minimum: 1 },
    },
    [],
  ),
  tool(
    "wave_driver_contributors",
    "Inspect one driver assignment's data, control, trigger and index dependencies. Select an assignment from a matching driver trace.",
    {
      ...driverProperties,
      observationSource,
      signal: { type: "string", description: "Full waveform path, or the local identifier on the source line in a static session." },
      assignment: { type: "integer", minimum: 0, maximum: 8191,
        description: "Zero-based assignment index in the matching wave_trace_active_drivers, wave_trace_drivers or wave_static_trace result." },
      driverId: { type: "string", description: "Stable driver ID returned by wave_trace_active_drivers. Supply this or assignment." },
      sessionId: { type: "string", description: "Open static session ID. Supply a driver ID, an elaborated path, or valid source coordinates." },
      path: { type: "string", description: "Elaborated signal path in a static session." },
      file: { type: "string", description: "Source file relative to the static project's working directory or absolute." },
      line: { type: "integer", minimum: 1, description: "One-based source line in a static session." },
      column: { type: "integer", minimum: 1, description: "One-based UTF-16 source column in a static session." },
    },
    [],
  ),
  tool(
    "wave_find_event",
    "Find a digital value or transition beyond the visible window. Conditions are evaluated together at each change.",
    {
      waveform: { type: "string" },
      tick: { type: "string" },
      direction: { type: "string", enum: ["next", "previous"] },
      start: { type: "string" },
      end: { type: "string" },
      conditions: {
        type: "array",
        minItems: 1,
        maxItems: 16,
        items: {
          type: "object",
          properties: {
            signal: { type: "string" },
            value: { type: "string" },
            from: { type: "string" },
          },
          required: ["signal", "value"],
        },
      },
    },
    ["conditions"],
  ),
  tool(
    "wave_fsm",
    "Inspect observed transitions of a state signal and search state sequences, optionally sampled on clock edges.",
    {
      waveform: { type: "string" },
      signal: { type: "string" },
      start: { type: "string" },
      end: { type: "string" },
      tick: { type: "string" },
      rtl: { type: "boolean", description: "Extract transition candidates, control inputs and source locations from the linked RTL trace project." },
      filelist: { type: "string" },
      simulationDirectory: { type: "string" },
      videManifest: { type: "string" },
      states: {
        type: "object",
        description: "Four-state bit encodings mapped to state names.",
      },
      sequence: { type: "array", items: { type: "string" }, maxItems: 64,
        description: "State names or encodings. Add :N for an exact count or :* for one or more samples." },
      clock: { type: "object", properties: {
        signal: { type: "string" }, edge: { type: "string", enum: ["rising", "falling"] },
        delay: { type: "string", description: "Nonnegative sampling delay in waveform ticks." },
      }, required: ["signal", "edge"] },
      detectStateDelay: { type: "boolean", description: "Measure a consistent state-transition delay from the bound clock in the selected window." },
      analysisReport: { type: "boolean", description: "Count sampled states and transitions in the window, including unobserved RTL candidates when rtl is enabled." },
      priorReports: { type: "array", items: { type: "string" }, maxItems: 32,
        description: "Previous Workbench Analysis Report JSON or Verdi nState report contents to accumulate with this recording." },
      sequences: { type: "array", maxItems: 64, items: { type: "object", properties: {
        name: { type: "string" }, states: { type: "array", items: { type: "string" } },
      }, required: ["name", "states"] } },
      sequenceName: { type: "string", description: "Select a named sequence from the project or sequences argument." },
      transitionLabels: {
        type: "object",
        description: "Optional labels keyed by from>to four-state encodings.",
      },
      transitionConditions: {
        type: "object",
        description: "Optional condition annotations keyed by from>to four-state encodings.",
      },
      transitionActions: {
        type: "object",
        description: "Optional action annotations keyed by from>to four-state encodings.",
      },
      stateActions: {
        type: "object",
        description: "Optional action annotations keyed by four-state state encodings.",
      },
    },
    ["signal"],
  ),
  tool(
    "wave_regression_import_dvsim",
    "Import the current and archived runs of an OpenTitan DVsim configuration for regression triage.",
    {
      path: { type: "string", description: "DVsim configuration directory containing the run directories." },
      output: { type: "string", description: "Existing directory for the imported manifest and waveform projects." },
      reference: { type: "string", description: "Optional reference waveform project." },
      referenceDirectory: { type: "string", description: "Reference DVsim configuration. Match a unique passed run by test name and seed." },
      referenceSourceRoot: { type: "string", description: "Optional root for reference RTL source paths." },
      filelist: { type: "string", description: "Optional candidate simulator filelist for isolated RTL trace." },
      referenceFilelist: { type: "string", description: "Optional simulator filelist for RTL trace of the reference DVsim configuration." },
      comparison: {
        type: "object",
        description: "Saved waveform comparison options. Supply pairs or pairRules to compare paired runs.",
      },
      sourceRoot: { type: "string", description: "Optional root for source paths in the logs." },
      scale: { type: "string", description: "Optional timescale for interpreting logged timestamps." },
      rerunWaves: { type: "string", enum: ["fsdb"], description: "Enable FSDB on reruns using the OpenTitan VCS simulation script." },
      rebuildVcs: { type: "boolean", description: "Recompile from the recorded DVsim VCS build command before reruns." },
    },
    ["path", "output"],
  ),
  tool(
    "wave_regression_triage",
    "Group failures, trace a selected failure, or rank shared RTL changes across a selected failure group.",
    {
      path: { type: "string" },
      group: { type: "string", description: "Exact group key from the grouped report." },
      page: {
        type: "object",
        description: "List a page of group summaries, or failures in the given group.",
        properties: {
          group: { type: "string" },
          offset: { type: "integer", minimum: 0 },
          limit: { type: "integer", minimum: 1, maximum: 1000 },
        },
      },
      maxRuns: { type: "integer", minimum: 1, maximum: 32, description: "Representatives to trace for a group. Defaults to 8." },
      failure: {
        type: "object",
        description: "Select a failure record from the grouped report to compare and trace.",
        properties: {
          run: { type: "string" },
          record: { type: "integer", minimum: 1 },
        },
        required: ["run", "record"],
      },
    },
    ["path"],
  ),
  tool(
    "wave_regression_rerun",
    "Rerun a regression case or representatives from failure groups and collect their evidence.",
    {
      path: { type: "string" },
      run: { type: "string" },
      group: { type: "string", description: "Exact group key from the regression triage report." },
      groups: {
        type: "array", minItems: 1, items: { type: "string" },
        description: "Rerun representatives of these exact group keys.",
      },
      allGroups: { type: "boolean", description: "Rerun representatives of all failure groups." },
      checkpoints: { type: "boolean", description: "Save VCS checkpoints for group reruns where configured." },
      checkpointRecord: { type: "integer", minimum: 1, description: "Save a VCS checkpoint before this failure record." },
      assertionRecord: { type: "integer", minimum: 1, description: "Collect FSDB assertion evidence for this failure record." },
    },
    ["path"],
  ),
  tool(
    "wave_log_track",
    "Search backwards from a line in a simulator text log using literal keywords, or collect related messages by shared NAME(value) attributes.",
    {
      path: { type: "string" },
      related: { type: "boolean", description: "Collect lines sharing attributes with the anchor message." },
      startLine: { type: "integer", minimum: 1, description: "Inclusive line number. Defaults to the last line." },
      anchorLine: { type: "integer", minimum: 1, description: "Anchor line for related attribute collection." },
      lookback: { type: "integer", minimum: 1, maximum: 4096, description: "Lines to inspect before the anchor in related mode." },
      attributeKeys: { type: "array", maxItems: 64, items: { type: "string" }, description: "Optional attribute names to use in related mode." },
      attributeMode: { type: "string", enum: ["any", "all"], description: "Match any selected attribute or require every selected attribute in related mode." },
      include: { type: "array", maxItems: 64, items: { type: "string" } },
      exclude: { type: "array", maxItems: 64, items: { type: "string" } },
      includeMode: { type: "string", enum: ["any", "all"], description: "How to match include keywords. Defaults to any." },
      limit: { type: "integer", minimum: 1, maximum: 500 },
    },
    ["path"],
  ),
  tool(
    "wave_events",
    "Read native FSDB assertions or transactions with recorded relations, VPI assertions, structured verification events, or VCS/UVM text logs.",
    {
      path: { type: "string" },
      scale: {
        type: "string",
        description:
          "Waveform timescale such as 1ps, used to align native VPI attempts and physical timestamps in text logs.",
      },
      limit: { type: "integer", minimum: 1, maximum: 10000 },
      stream: { type: "string", description: "Exact native FSDB transaction stream, including its full hierarchy." },
      streamsOnly: { type: "boolean", description: "List native FSDB transaction streams without loading transaction records." },
      backend: { type: "string", enum: ["verdi", "independent"], description: "Select a reader for FSDB assertions or transactions. Defaults to Verdi." },
      transactionId: { type: "string", description: "Look up one FSDB transaction by its decimal ID or the segment-qualified ID returned by a virtual recording, such as 2:0." },
      transactionIds: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 512, description: "Look up FSDB transactions by returned IDs, with missing IDs reported separately." },
      assertionRecord: { type: "integer", minimum: 1, description: "Look up an assertion by its recording-local record number." },
      recordingIdentity: { type: "string", description: "Require the virtual FSDB snapshot returned in coverage before following a record number or transaction ID." },
      start: { type: "string", description: "FSDB transaction window start tick, inclusive. Uses scale when supplied." },
      end: { type: "string", description: "FSDB transaction window end tick, exclusive. Uses scale when supplied." },
      overviewBins: { type: "integer", minimum: 1, maximum: 512, description: "Return transaction density bins for the selected time window." },
      overviewMode: { type: "string", enum: ["transaction-start", "interval-occupancy"], description: "Count transaction starts or transactions overlapping each overview bin." },
      kind: {
        type: "string",
        enum: ["assertion", "log", "uvm", "transaction"],
      },
    },
    ["path"],
  ),
  tool(
    "wave_uvm_sequence_thread_history",
    "Read saved VCS UVM sequence thread events across execution passes.",
    {
      path: { type: "string" },
      pass: { type: "integer", minimum: 1 },
      object: { type: "string", description: "Exact UVM runtime object ID." },
      name: { type: "string" },
      thread: { type: "integer", minimum: 1 },
      phase: { type: "string", enum: ["start", "body", "end"] },
    },
    ["path"],
  ),
  tool(
    "wave_uvm_factory_history",
    "Read saved VCS UVM factory creation results, verify the associated FSDB, and filter by instance, type, outcome, pass, or physical time.",
    {
      path: { type: "string" },
      instancePath: { type: "string" },
      type: { type: "string" },
      requestedType: { type: "string", description: "Exact name requested by a recorded null return." },
      resolvedType: { type: "string", description: "Exact selected wrapper type for a recorded null return by type." },
      factory: { type: "string", description: "Exact factory class as scope::class." },
      outcome: { type: "string", enum: ["created", "null"] },
      pass: { type: "integer", minimum: 1 },
      sourcePathMappings: { type: "object", description: "Map absolute recorded source paths or directories to local paths. The saved file fingerprint is checked." },
      waveform: { type: "string", description: "Optional replacement path for one associated FSDB. Filter on pass when multiple recordings match. Its SHA-256 must match the archive." },
      startFs: { type: "string", description: "Inclusive start time in femtoseconds." },
      endFs: { type: "string", description: "Inclusive end time in femtoseconds." },
    },
    ["path"],
  ),
  tool(
    "wave_assertion_summary",
    "Summarize assertion attempts by property path and return each available attempt detail, including normalized and native result statuses, physical time range, subsequences, local variables, records, and native coverage.",
    {
      path: { type: "string" },
      backend: { type: "string", enum: ["verdi", "independent"], description: "Select a reader for FSDB assertions. Defaults to Verdi." },
      scale: { type: "string" },
      limit: { type: "integer", minimum: 1, maximum: 10000 },
      property: { type: "string", description: "Optional exact assertion property path to summarize." },
      result: { type: "string", enum: ["pass", "fail", "vacuous", "disabled", "accepted", "incomplete", "no-match", "unknown"], description: "Optional normalized assertion result filter." },
      nativeStatus: { type: "string", description: "Optional exact native FSDB assertion status filter." },
      recordedExpressions: { type: "boolean", description: "Read dependent expression attempts and recorded dependencies from a physical FSDB. Requires property." },
      expressionWindow: { type: "object", description: "With recordedExpressions, return expression attempts contained in this closed window.",
        properties: { startFs: { type: "string" }, endFs: { type: "string" } }, required: ["startFs", "endFs"] },
      stageLog: { type: "string", description: "Optional simulator log containing WW_SVA_STAGE records for this FSDB, including localVariables captured at individual stages." },
      analyzerReport: { type: "string", description: "Optional collected Verdi Assertion Analyzer result.json for one FSDB attempt." },
    },
    ["path"],
  ),
  tool(
    "wave_compare_assertions",
    "Compare recorded FSDB assertion attempts by hierarchical path and physical start time. Returns changed outcomes or ends, unmatched attempts, and ambiguous or unverified records with their original ticks.",
    {
      project: { type: "string", description: "Load a saved assertion comparison JSON project in place of inline settings." },
      backend: { type: "string", enum: ["verdi", "independent"], description: "Select the reader for both FSDB recordings. Defaults to Verdi." },
      reference: { type: "string" },
      candidate: { type: "string" },
      property: { type: "string", description: "Optional exact assertion property path in the reference hierarchy." },
      candidateOffsetFs: { type: "string", description: "Signed femtoseconds added to candidate times for alignment." },
      startToleranceFs: { type: "string", description: "Maximum difference in aligned start times for a unique pair." },
      startFs: { type: "string", description: "Inclusive lower bound for aligned attempt start times." },
      endFs: { type: "string", description: "Inclusive upper bound for aligned attempt start times." },
      scopePairs: { type: "array", maxItems: 32, items: {
        type: "object", properties: { reference: { type: "string" }, candidate: { type: "string" } },
        required: ["reference", "candidate"],
      }, description: "Map candidate assertion hierarchy prefixes to reference prefixes." },
      limit: { type: "integer", minimum: 1, maximum: 10000, description: "Maximum attempts read from each recording." },
    },
    [],
  ),
  tool(
    "wave_compare",
    "Run a comparison .waveproj or Verdi .ncr, or read a Verdi .nce report. Times are in femtoseconds and cursors in each original waveform's ticks.",
    {
      project: { type: "string" },
      limit: { type: "integer", minimum: 1, maximum: 1000 },
      format: { type: "string", enum: ["json", "text"] },
      waveformPair: { type: "integer", minimum: 0, description: "Select a zero-based waveform pair from a Verdi .nce report or .ncr rule. Omit to return all pairs." },
      engine: { type: "string", enum: ["workbench"], description: "Compute supported comparison rules in Workbench." },
    },
    ["project"],
  ),
  tool(
    "wave_trace_divergence",
    "Trace a difference from a comparison project, Verdi .ncr, or .nce report with its original rule into both waveform runs.",
    {
      project: { type: "string" },
      difference: { type: "integer", minimum: 0, maximum: 999, description: "Zero-based difference row. Defaults to the first difference." },
      waveformPair: { type: "integer", minimum: 0, description: "Zero-based waveform pair in a Verdi .nce report or .ncr rule. Required for multi-pair inputs." },
      rule: { type: "string", description: "Original .ncr path for a Verdi report, resolved relative to the report." },
      referenceProject: { type: "string", description: "Optional .waveproj for the report's reference waveform and its RTL bindings." },
      candidateProject: { type: "string", description: "Optional .waveproj for the report's candidate waveform and its RTL bindings." },
      referenceChangeOrder: { type: "integer", minimum: 0, description: "Select an ambiguous reference change from the report evidence. Zero selects the value entering the tick." },
      candidateChangeOrder: { type: "integer", minimum: 0, description: "Select an ambiguous candidate change from the report evidence. Zero selects the value entering the tick." },
      startFs: { type: "string", description: "Optional start of the divergence search in comparison femtoseconds." },
      dutScope: { type: "string", description: "Compare the elaborated ports of this DUT instance through the selected divergence." },
      referenceDutScope: { type: "string", description: "Reference DUT instance when its hierarchy differs from dutScope." },
      maxDepth: { type: "integer", minimum: 1, maximum: 64 },
      maxSignals: { type: "integer", minimum: 1, maximum: 512 },
    },
    ["project"],
  ),
  tool(
    "wave_view",
    "Read the view or edit its rows, selection, time window, cursor, or marker.",
    {
      waveform: { type: "string" },
      action: {
        type: "string",
        enum: [
          "snapshot",
          "add",
          "remove",
          "select",
          "window",
          "cursor",
          "marker",
          "fit",
        ],
      },
      signals: {
        type: "array",
        items: { type: "string" },
        minItems: 1,
        maxItems: 256,
      },
      tick: { type: "string" },
      start: { type: "string" },
      end: { type: "string" },
      name: { type: "string" },
      reveal: { type: "boolean" },
    },
    ["action"],
  ),
  tool(
    "wave_design_attach",
    "Attach an elaborated Verilator tree, VCS KDB or vendor HDL index.",
    {
      waveform: { type: "string" },
      path: { type: "string" },
    },
    ["path"],
  ),
  tool(
    "wave_source",
    "Resolve the RTL declaration, module definition, or instantiation of a signal.",
    {
      waveform: { type: "string" },
      signal: { type: "string" },
      target: {
        type: "string",
        enum: ["declaration", "definition", "instance"],
      },
      show: {
        type: "boolean",
        description: "Reveal the source in the foreground editor.",
      },
    },
    ["signal"],
  ),
  tool(
    "wave_module_schematic",
    "Read an elaborated module diagram, including its ports, child instances, and available internal logic.",
    {
      waveform: { type: "string" },
      instance: { type: "string" },
      signal: { type: "string" },
      show: {
        type: "boolean",
        description: "Open the schematic in the foreground editor.",
      },
    },
    [],
  ),
  tool(
    "wave_schematic",
    "Read a local RTL schematic with source locations and optional waveform values.",
    {
      waveform: { type: "string" },
      signal: { type: "string" },
      tick: { type: "string" },
      show: {
        type: "boolean",
        description: "Open the schematic in the foreground editor.",
      },
      direction: { type: "string", enum: ["drivers", "loads"] },
    },
    ["signal"],
  ),

  tool(
    "wave_decoder_list",
    "List installed waveform decoders.",
    {
      waveform: {
        type: "string",
        description: "Optional path of an open waveform.",
      },
    },
    [],
  ),
  tool(
    "wave_decoder_query",
    "Decode waveform transactions over a half-open tick window.",
    {
      waveform: {
        type: "string",
        description: "Optional path of an open waveform.",
      },
      decoderId: { type: "string" },
      bindings: {
        type: "object",
        description: "Map input IDs to waveform signal paths.",
      },
      options: {
        type: "object",
        description: "Optional JSON decoder parameters.",
      },
      start: { type: "string", description: "First tick, inclusive." },
      end: { type: "string", description: "Last tick, exclusive." },
      verificationPath: {
        type: "string",
        description: "Optional verification record file for this waveform.",
      },
      verificationFields: {
        type: "object",
        description:
          "Map verification attributes to decoded transaction fields.",
      },
      verificationToleranceTicks: {
        type: "string",
        description: "Optional correlation distance in waveform ticks.",
      },
    },
    ["decoderId", "bindings", "start", "end"],
  ),
  tool(
    "wave_decoder_compare",
    "Compare decoded transactions from two open waveforms, matching start-ordered transactions by their specified identity fields.",
    {
      reference: {
        type: "object",
        description:
          "waveform, decoderId, bindings, optional options, start and end (ticks).",
      },
      candidate: {
        type: "object",
        description:
          "waveform, decoderId, bindings, optional options, start and end (ticks).",
      },
      identity: {
        type: "array",
        items: { type: "string" },
        minItems: 1,
        maxItems: 16,
      },
      fields: { type: "array", items: { type: "string" }, maxItems: 64 },
      toleranceFs: { type: "string" },
      candidateOffsetFs: { type: "string" },
    },
    ["reference", "candidate", "identity"],
  ),
  tool(
    "wave_fsdb_transaction_compare",
    "Compare native FSDB transaction streams by recording order, recorded identity attributes, or related records.",
    {
      reference: { type: "object", description: "FSDB path, exact stream, and optional start, end and scale." },
      candidate: { type: "object", description: "FSDB path, exact stream, and optional start, end and scale." },
      identity: { type: "array", items: { type: "string" }, maxItems: 16 },
      associationMode: { type: "string", enum: ["identity", "recordingOrder"], description: "Recording order applies the begin-time window and compares identity attributes as ordinary fields. Identity mode matches by recorded attribute keys." },
      fields: { type: "array", items: { type: "string" }, maxItems: 64 },
      attributeMap: { type: "object", description: "Map reference attribute names to their names in the candidate." },
      relationIdentity: {
        type: "object",
        description: "Relation name, direction (master or slave of the selected transaction), referenceStream, candidateStream, attributes of the other endpoint and optional candidateAttributes.",
      },
      compareStart: { type: "boolean" },
      compareEnd: { type: "boolean" },
      caseSensitive: { type: "boolean", description: "Compare text values and labels case sensitively. Defaults to true for tool calls." },
      maxDifferences: { type: "integer", minimum: 1, description: "Stop after this many differing rows. Omit to compare all rows." },
      stopMode: { type: "string", enum: ["strict", "verdi"], description: "Strict stops at the limit. Verdi may finish the next paired row and returns the remaining records by side." },
      timingMode: { type: "string", enum: ["tolerance", "verdi"], description: "Tolerance mode suppresses time differences within tolerance. Verdi mode applies begin tolerance to pairing and reports all paired time differences." },
      startToleranceFs: { type: "string" },
      endToleranceFs: { type: "string" },
      candidateOffsetFs: { type: "string" },
      limit: { type: "integer", minimum: 1, maximum: 100000 },
    },
    ["reference", "candidate"],
  ),
  tool(
    "wave_decoder_attach",
    "Bind a decoder to the waveform transaction row.",
    {
      waveform: { type: "string" },
      decoderId: { type: "string" },
      bindings: { type: "object" },
      options: { type: "object" },
    },
    ["decoderId", "bindings"],
  ),
  tool(
    "wave_decoder_detach",
    "Remove a waveform transaction row.",
    { waveform: { type: "string" }, instanceId: { type: "string" } },
    [],
  ),
  tool(
    "wave_decoder_reload",
    "Reload the script and decode the current viewport.",
    { waveform: { type: "string" }, instanceId: { type: "string" } },
    [],
  ),
  tool(
    "wave_decoder_status",
    "Read the waveform transaction row configuration.",
    { waveform: { type: "string" } },
    [],
  ),
  tool(
    "wave_live_status",
    "Read the live simulation state and recent execution events.",
    {},
    [],
  ),
  tool(
    "wave_vcs_ucli",
    "Run an independent, controlled VCS UCLI session for native threads, variables, statement steps and checkpoints.",
    {
      action: {
        type: "string",
        enum: [
          "open",
          "openFailure",
          "close",
          "run",
          "atSource",
          "atTask",
          "step",
          "stepSolver",
          "atSolver",
          "atAssertion",
          "assertionReport",
          "solverLocation",
          "solverStats",
          "solverInconsistent",
          "solverVariables",
          "reverseStep",
          "reverseToObjectCreation",
          "threads",
          "thread",
          "stack",
          "variables",
          "get",
          "object",
          "save",
          "restore",
          "checkpoints",
          "checkpoint",
          "rewind",
        ],
      },
      program: { type: "string" },
      cwd: { type: "string" },
      plusargs: { type: "array", items: { type: "string" }, maxItems: 128 },
      reverse: { type: "boolean" },
      checkpointPath: { type: "string", description: "Restore a saved VCS state when opening the session." },
      path: { type: "string" },
      instance: { type: "string" },
      objectId: { type: "string", description: "For reverse object creation, supply the qualified VCS class and @number." },
      objectPath: { type: "string", description: "Class variable path for a native breakpoint or reverse object creation." },
      condition: { type: "string", description: "Native VCS expression for an atSource or atTask breakpoint." },
      hitCondition: { type: "string", description: "Native VCS hit count for atSource or atTask. Use N, >= N, or % N." },
      logMessage: { type: "string", description: "Continuing logpoint message for VCS atSource or atTask, with {signal}, {$tick}, and {$instance} placeholders." },
      serial: { type: "string", description: "Randomize call serial for a VCS solver breakpoint." },
      run: { type: "string", description: "Regression run name for openFailure. Use path for the manifest." },
      record: { type: "integer", minimum: 1, description: "Failure record for openFailure." },
      duration: { type: "string" },
      line: { type: "string" },
      frame: { type: "string" },
      thread: { type: "string" },
      label: { type: "string" },
      checkpoint: { type: "string" },
    },
    ["action"],
  ),
  tool(
    "wave_live_control",
    "Control the running simulation using the provider's declared capabilities.",
    {
      action: {
        type: "string",
        enum: [
          "pause",
          "resume",
          "stepClock",
          "addSampleSignal",
          "setBreakpoint",
          "setStatementBreakpoint",
          "clearBreakpoint",
        ],
      },
      signal: { type: "string" },
      cycles: { type: "integer", minimum: 1, maximum: 1000 },
      value: { type: "string" },
      instance: { type: "string" },
      statementId: { type: "string" },
      eventKind: {
        type: "string",
        enum: [
          "branch-taken",
          "assignment-entered",
          "assignment-evaluated",
          "assignment-committed",
          "assignment-superseded",
        ],
        description:
          "Statement event to match. Defaults to assignment evaluation.",
      },
      timing: {
        type: "string",
        enum: ["simulator-commit", "end-of-slot"],
        description:
          "Optional timing filter for an assignment-committed breakpoint.",
      },
    },
    ["action"],
  ),
  tool(
    "wave_live_trace",
    "Trace a selected RTL signal against retained live simulation samples. Attach the corresponding elaborated design to a reference waveform first.",
    {
      ...traceProperties,
      ...temporalLimits,
      tick: {
        type: "string",
        description:
          "Optional retained tick. Defaults to the latest end-of-slot snapshot. Between VCS snapshots, heldSample identifies values held under uninterrupted ordered callback coverage.",
      },
      liveSessionId: {
        type: "string",
        description: "Require the live session that supplied the continuation.",
      },
      historyStart: {
        type: "string",
        description: "Optional first tick of retained live history.",
      },
      executionLog: {
        type: "string",
        description:
          "Execution JSONL for this build. With a matching build manifest and live event sequence, it provides source mappings for exact writer attribution.",
      },
    },
    ["signal"],
  ),
  tool(
    "wave_trace_signal",
    "Trace one signal automatically. Return upstream drivers, downstream loads, time-specific write evidence, reachable boundaries and a Mermaid overview. For an X observation, inspect timing.summary.x and page xCauses, xDriverChanges or xGaps on the timing graph. Graph cursors support full paths, reports and continuation. Specify a static sessionId for RTL without a waveform.",
    {
      ...traceProperties,
      ...driverProperties,
      maxDepth: { ...traceProperties.maxDepth, description: "Depth per traversal segment. Defaults to 3, or 256 with expandReachable." },
      maxTemporalGaps: {
        ...temporalLimits.maxTemporalGaps,
        description: "Maximum gap records per timing segment. Defaults to 16384 for background jobs or the edge budget for synchronous requests.",
      },
      mode: { type: "string", enum: ["static", "waveform", "live"],
        description: "Defaults to waveform at its final tick, static with sessionId, or live with liveSessionId." },
      observationSource,
      sessionId: { type: "string", description: "Elaborated wave_static_open session for static-only tracing." },
      vcsWatch: {
        type: "object",
        description: "Plan VCS watches from the collected SystemVerilog drivers. Pass {} to include upstream candidates. The live launch list and missing inputs have priority. Returns vcsWatchPlan.signals and exports vcs-signals.json.",
        properties: {
          signals: { type: "array", items: { type: "string" }, maxItems: maxVcsWatches,
            description: "Retain these fully qualified signals, such as the simulation clock." },
          limit: { type: "integer", minimum: 1, maximum: maxVcsWatches,
            description: "Cap the list at the target probe capacity. A live plan also respects the current probe limit." },
        },
      },
      liveSessionId: { type: "string", description: "Require this live session. The latest retained snapshot is used by default. Missing VCS inputs can return vcsWatchPlan.signals for the next wave_live_start." },
      includeLoads: { type: "boolean", description: "Include downstream static connections. Defaults to true." },
      show: { type: "boolean", description: "Open the report and its trace in VS Code when using foreground MCP." },
      preview: { type: "boolean", description: "Open the rendered Markdown report in foreground VS Code. Implies show." },
      reportDirectory: {
        type: "string",
        description: "Export Markdown, Mermaid diagrams and all collected graph sections as JSON into a new wave-trace-* folder under this existing directory. Relative paths use the workspace. Returns reportFiles.index and reportFiles.summary, plus reportFiles.x for X evidence longer than the preview.",
      },
      background: {
        type: "boolean",
        description: "Run an extended traversal in this host. Returns jobId immediately. Keep this server open and use wave_trace_job for progress, cancellation and results.",
      },
      maxContinuations: {
        type: "integer", minimum: 1, maximum: 100000,
        description: "Background traversal limit per direction. Defaults to 16384. Read the final frontier and coverage for budget stops.",
      },
      maxStaticContinuations: {
        type: "integer", minimum: 0, maximum: 100000,
        description: "Optional lower cap per static direction in a background job, up to maxContinuations. Set 0 to keep local drivers and loads with resumable frontiers while following the full timing budget, e.g. to plan additional VCS watches.",
      },
      continuationBudgetMs: {
        type: "integer", minimum: 1, maximum: maxTraceJobBudgetMs,
        description: "Shared traversal time in milliseconds. Synchronous calls allow up to 100000 (default). Background jobs use waveWorkbench.traceBackgroundBudgetMs (default 3600000) and accept up to 86400000.",
      },
      followContinuations: temporalLimits.followContinuations,
      followAllContinuations: { ...followAllContinuations, description: "Follow all reachable branches within the continuation budget. On by default unless followContinuations is supplied." },
      allowUndumped: { type: "boolean", description: "Allow an undumped RTL signal in static mode." },
      format: { ...traceProperties.format, description: "Return an inline Mermaid overview by default. Choose json for just structured evidence." },
      detail: { ...traceProperties.detail, description: "Full includes Markdown. Long sections are available in wave_trace_graph_page with section report." },
    },
    ["signal"],
  ),
  tool(
    "wave_trace_drivers",
    "Trace upstream RTL assignments from a signal. VHDL FSDB members with an attached VCS KDB return Verdi static source locations.",
    pagedTraceProperties,
    ["signal"],
  ),
  tool(
    "wave_trace_loads",
    "Trace downstream RTL assignments from a signal. VHDL FSDB members with an attached VCS KDB return Verdi static source locations.",
    pagedTraceProperties,
    ["signal"],
  ),
  tool(
    "wave_trace_downstream",
    "Walk downstream RTL dependencies across hierarchy. With a tick, report the first change after the starting tick and time-correlated changes along each successive hop.",
    {
      waveform: traceProperties.waveform,
      signal: {
        type: "string",
        description: "Full signal path, or the local source identifier when file and line are supplied.",
      },
      filelist: traceProperties.filelist,
      videManifest: traceProperties.videManifest,
      simulationDirectory: traceProperties.simulationDirectory,
      buildManifest: traceProperties.buildManifest,
      maxSignals: traceProperties.maxSignals,
      maxAssignments: traceProperties.maxAssignments,
      maxDepth: { type: "integer", minimum: 1, maximum: 8 },
      limit: { type: "integer", minimum: 1, maximum: 4096, description: "Maximum downstream signals returned. Defaults to 500." },
      tick: { type: "string", description: "Starting waveform tick or aligned physical time such as 230ns. Omit for static reachability." },
      end: { type: "string", description: "Last tick or aligned physical time to search. Defaults to the end of the recording." },
      maxEvents: { type: "integer", minimum: 1, maximum: 1000000, description: "Maximum waveform events examined across all signals. Defaults to 100000." },
      sessionId: { type: "string", description: "Open static RTL session ID. Supply an elaborated path or source coordinates." },
      path: { type: "string", description: "Elaborated signal path in a static RTL session." },
      file: { type: "string", description: "Source file in a static RTL session." },
      line: { type: "integer", minimum: 1 },
      column: { type: "integer", minimum: 1 },
    },
    [],
  ),
  tool(
    "wave_execution_map",
    "Generate stable statement and process IDs for Verilator, VCS or Xcelium execution probes.",
    {
      waveform: traceProperties.waveform,
      filelist: traceProperties.filelist,
      simulationDirectory: traceProperties.simulationDirectory,
      videManifest: traceProperties.videManifest,
      taggedNba: {
        type: "boolean",
        description: "Use the modified VIDE to map tagged NBA probes for Xcelium from a Verilator JSON tree. This mapping is automatic for VCS KDB.",
      },
      captureNbaSchedule: {
        type: "boolean",
        description: "Request extra VCS tag callbacks and target readbacks for repeated fixed NBA destinations. Use generate-vcs-nba with this map.",
      },
      instance: {
        type: "string",
        description: "Elaborated RTL instance path.",
      },
      signal: {
        type: "string",
        description:
          "Signal name within the instance. VCS also accepts a concrete array word such as mem[36].",
      },
      captureOperands: {
        type: "boolean",
        description:
          "For tagged probes, capture operands at eligible fixed-target blocking and nonblocking assignments.",
      },
      captureGuards: {
        type: "boolean",
        description:
          "For tagged probes, sample eligible local guard operands at fixed-target or array-word NBA evaluations.",
      },
      captureGuardEntry: {
        type: "boolean",
        description:
          "Capture local operands at eligible if, else and case entries for tagged blocking and nonblocking writes. Also supports wait resumptions for fixed-target and array-word NBAs. Read guardEntries in the generated map to check coverage.",
      },
      captureProcessEntries: {
        type: "boolean",
        description: "For VCS, record activation ordinals for eligible edge-triggered procedural blocks.",
      },
      captureCalls: {
        type: "boolean",
        description: "For Verilator, map eligible synchronous task and function calls reaching the selected assignments.",
      },
      captureLocals: {
        type: "boolean",
        description: "For Verilator, capture visible packed integral locals and arguments at selected task and function assignment entries.",
      },
    },
    ["instance", "signal"],
  ),
  tool(
    "wave_execution_trace",
    "Replay recorded execution for an instance signal, optionally verified against an open waveform.",
    {
      waveform: traceProperties.waveform,
      recordingOnly: {
        type: "boolean",
        description: "Read the recording independently of the active waveform.",
      },
      instance: {
        type: "string",
        description: "Exact recorded RTL instance path.",
      },
      signal: {
        type: "string",
        description: "Signal name within the recorded instance.",
      },
      executionLog: {
        type: "string",
        description: "Path to the execution JSONL recording.",
      },
      tick: {
        type: "string",
        description: "Final tick of the requested execution window.",
      },
      historyStart: {
        type: "string",
        description: "First tick of the requested window. Defaults to tick.",
      },
      detail: traceProperties.detail,
      format: traceProperties.format,
    },
    ["instance", "signal", "executionLog", "tick"],
  ),
  tool(
    "wave_trace_context",
    "Sample waveform values and bounded history for an upstream RTL trace.",
    {
      ...traceProperties,
      ...temporalLimits,
      observationSource,
      continueFrom: {
        type: "object",
        description:
          "Trace upstream from an exact transition in the first graph and join the two graphs. Set signal and tick. Optional changeOrder selects a same-tick transition, and optional historyStart applies only to the selected signal.",
      },
      tick: {
        type: "string",
        description: "Observation tick as a decimal string.",
      },
      historyStart: {
        type: "string",
        description:
          "First tick for waveform history or 'auto' for history near the latest observed change.",
      },
      executionLog: {
        type: "string",
        description: "Optional execution recording matching the open waveform.",
      },
    },
    ["signal", "tick"],
  ),
  tool(
    "wave_trace_x",
    "Find the first observed entrance into X, trace upstream four-state causes, and report possible X pessimism when the sampled expression supports binary completion.",
    {
      ...traceProperties,
      tick: {
        type: "string",
        description: "Last tick to search in the waveform.",
      },
      from: {
        type: "string",
        description: "First tick to search in the waveform.",
      },
      historyStart: { type: "string" },
      executionLog: { type: "string" },
    },
    ["signal", "tick"],
  ),
  tool(
    "wave_trace_x_causes",
    "Trace X at a waveform transition, end of tick or retained live snapshot. Supply signal and tick to start, or continuationCursor for the next page. Each page includes up to maxCauses sources and maxCauses driver changes while X persisted. driverDelta compares recorded drives. driverInputs and switchInputs link matching input transitions, fixed drive or switch delays and possible RTL writes.",
    {
      ...traceProperties,
      observationSource,
      liveSessionId: { type: "string", description: "Use this live session's sampled values and VPI callbacks. Repeat the ID when paging." },
      tick: { type: "string" },
      changeOrder: temporalLimits.changeOrder,
      historyStart: { type: "string" },
      executionLog: { type: "string" },
      maxCauses: { type: "integer", minimum: 1, maximum: 32 },
      continuationCursor: { type: "string" },
      sampling: {
        type: "string",
        enum: ["transition", "endOfTick"],
        description: "Transition sampling uses the selected change or the available X entry. End-of-tick sampling evaluates the final recorded values and uses the tick alone.",
      },
      presentation: {
        type: "string",
        enum: ["bit", "declaration"],
        description: "Use source bit X-entry times or show declaration changes with the source bit events attached.",
      },
    },
    [],
  ),
  tool(
    "wave_trace_contention_range",
    "Find contention at the range start, new X onsets and recorded driver changes during X. driverDelta, driverInputs and switchInputs identify changed drivers, matching transitions and fixed drive or switch delays when available. Pass nextOnset back as resumeFrom to continue.",
    {
      ...traceProperties,
      observationSource,
      from: { type: "string", description: "First tick of the inclusive range. An X from earlier contention is marked with carriedIntoRangeAt." },
      to: { type: "string", description: "Last tick to scan." },
      liveSessionId: { type: "string", description: "Scan retained live samples and callbacks of a paused or finished simulation. Repeat the ID when paging. Supply executionLog to verify replay." },
      executionLog: { type: "string" },
      maxOnsets: { type: "integer", minimum: 1, maximum: 32 },
      resumeFrom: {
        type: "object", description: "The previous page's nextOnset.",
        properties: { tick: { type: "string" }, changeOrder: temporalLimits.changeOrder, driverSample: { type: "boolean" } },
        required: ["tick"],
      },
    },
    ["signal", "from", "to"],
  ),
  tool(
    "wave_trace_x_fanin",
    "List waveform bindings for the static or observed upstream fan-in of a selected X trace point.",
    {
      ...traceProperties,
      tick: { type: "string", description: "Selected observation tick." },
      liveSessionId: { type: "string", description: "Use the retained samples of this live simulation session." },
      mode: { type: "string", enum: ["all", "active"] },
      faninDepth: {
        type: "string", enum: ["direct", "transitive"],
        description: "Direct includes the selected root and its immediate inputs. Defaults to transitive.",
      },
      historyStart: { type: "string" },
      executionLog: { type: "string" },
      changeOrder: temporalLimits.changeOrder,
    },
    ["signal", "tick", "mode"],
  ),
  tool(
    "wave_trace_x_summary",
    "Trace observed X onsets in dumped signals and group shared upstream evidence. By default, traces the first onset per signal.",
    {
      ...traceProperties,
      signals: {
        type: "array",
        minItems: 1,
        maxItems: 32,
        items: { type: "string" },
      },
      maxOnsetsPerSignal: {
        type: "integer",
        minimum: 1,
        maximum: 32,
        description: "Trace up to this many onsets per signal and group repeated causes. Reports confirmed truncation.",
      },
      onsetMode: { type: "string", enum: ["signal", "bits"], description: "Trace each newly unknown bit, including packed declarations stored as separate waveform fragments." },
      resumeFrom: {
        type: "array",
        minItems: 1,
        maxItems: 32,
        description: "Pass the previous page's nextOnsets to continue only those signals.",
        items: {
          type: "object",
          properties: {
            signal: { type: "string" },
            tick: { type: "string" },
            changeOrder: temporalLimits.changeOrder,
          },
          required: ["signal", "tick"],
        },
      },
      tick: {
        type: "string",
        description: "Last tick to search in the waveform.",
      },
      from: {
        type: "string",
        description: "First tick to search in the waveform.",
      },
      historyStart: { type: "string" },
      executionLog: { type: "string" },
    },
    ["signals", "tick"],
  ),
  tool(
    "wave_trace_job",
    "Check an extended wave_trace_signal traversal. Completed jobs expose coverage and saved report paths. Request result to include the signal report, graph cursors and resumable frontiers.",
    {
      jobId: { type: "string", description: "Job ID returned by wave_trace_signal with background enabled." },
      action: { type: "string", enum: ["status", "result", "cancel"], description: "Defaults to status. Cancellation removes unfinished report files." },
    },
    ["jobId"],
  ),
  tool(
    "wave_trace_resume",
    "Follow another batch of dependencies and extend the combined graph from an earlier trace.",
    {
      continuationCursor: {
        type: "string",
        description:
          "Continuation cursor returned by a static, waveform, or live trace.",
      },
      reportDirectory: {
        type: "string",
        description: "Save the accumulated graph for this direction, Markdown with source links and Mermaid pages under an existing directory. Implies paged output. Returns reportFiles and the next cursor if available.",
      },
      followContinuations: {
        ...temporalLimits.followContinuations,
        minimum: 1,
        description:
          "Automatically query up to this many remaining dependencies.",
      },
      followAllContinuations,
      frontierIndices: {
        type: "array",
        minItems: 1,
        maxItems: 8,
        items: { type: "integer", minimum: 0 },
        description:
          "Run these zero-based entries of the current trace frontier in the specified order. Use instead of an automatic continuation budget.",
      },
      format: traceProperties.format,
      detail: traceProperties.detail,
      output: {
        type: "string",
        enum: ["graph", "temporal", "report", "paged"],
        description:
          "Return the matching dependency graph, its detailed Markdown report, or a cursor for paged graph output.",
      },
    },
    ["continuationCursor"],
  ),
  tool(
    "wave_trace_graph_page",
    "Read a graph page, Mermaid or Markdown. Select a nodeId for inputs, consumers or gaps. Both static directions show RTL data flow. In timing graphs evidencePaths follows endpoints in order and includes recordedWrites with evaluation, commit and callback ordinals when available. For wave_trace_signal, staticSignals points to matching upstream and downstream signal IDs. Filtered timing gaps include references to the original records and RTL sites.",
    {
      graphCursor: {
        type: "string",
        description: "Graph cursor returned by paged trace output.",
      },
      section: {
        type: "string",
        enum: [
          "signals",
          "assignments",
          "feedbackEdges",
          "bitEdges",
          "nodes",
          "edges",
          "inputs",
          "consumers",
          "endpoints",
          "pathCandidates",
          "evidencePaths",
          "gaps",
          "openGaps",
          "xCauses",
          "xGaps",
          "xDriverChanges",
          "assignmentSources",
          "frontier",
          "queryFailures",
          "mermaid",
          "report",
        ],
      },
      nodeId: {
        type: "integer", minimum: 0,
        description: "Use signals[].id in a static graph or the node index in a timing graph. Required on inputs and consumers. Optional on gaps to keep only records for this node.",
      },
      stepOffset: {
        type: "integer", minimum: 0,
        description: "For evidencePaths, start this many hops from each endpoint. Use nextStepOffset with the same offset and limit 1 to follow a long path.",
      },
      signalFilter: {
        type: "string",
        description: "Match a case-insensitive substring of the RTL or waveform path in pathCandidates, or the missing input or static signal in openGaps.",
      },
      tick: {
        type: "string",
        description: "Exact event tick in pathCandidates, or the input evidence tick in openGaps. Timing graphs only.",
      },
      gapReason: {
        type: "string",
        description: "Filter openGaps by a reason from graphSnapshot.openGapCounts. Each row points to the original gaps section via gapOffset. Joined continuations are excluded.",
      },
      endpointsOnly: {
        type: "boolean",
        description: "For pathCandidates in a timing graph, search endpoints in report order. Use evidenceOffset as the offset in evidencePaths.",
      },
      offset: { type: "integer", minimum: 0 },
      limit: { type: "integer", minimum: 1, maximum: 128 },
    },
    ["graphCursor", "section"],
  ),
  tool(
    "wave_trace_graph_path",
    "Extract paths from selected signals, time nodes or an open evidence gap to traced roots. Reuse a snapshot to get a schematic, Mermaid or Markdown without tracing the waveform again.",
    {
      graphCursor: {
        type: "string",
        description:
          "Cursor of a paged RTL trace graph or a previously selected time path.",
      },
      gapOffset: {
        type: "integer",
        minimum: 0,
        description: "Use a gapOffset from openGaps alone to follow the attached node. The schematic marks the selected evidence gap.",
      },
      nodeIds: {
        type: "array",
        items: { type: "integer", minimum: 0 },
        minItems: 1,
        maxItems: 16,
        description:
          "Signal IDs from the static signals section or zero-based indices from the temporal nodes section.",
      },
      nodeSelectors: {
        type: "array",
        items: { type: "object" },
        minItems: 1,
        maxItems: 16,
        description:
          "Match a static declaration by full signal path. Add an integer bit to each selector for recorded bit dependencies. For a time graph, supply a decimal tick and optionally changeOrder or callbackOrdinal.",
      },
      mode: {
        type: "string",
        enum: ["shortest", "all"],
        description:
          "Return one shortest path per selected node by default, or every existing branch to a traced root.",
      },
      schematic: {
        type: "boolean",
        description: "Return the selected path as a schematic with RTL source locations. Larger paths return schematicOmitted and keep the paged graph.",
      },
      show: {
        type: "boolean",
        description: "Open the selected path in foreground VS Code. Implies schematic. Headless hosts return the same diagram data.",
      },
      format: traceProperties.format,
      detail: traceProperties.detail,
    },
    ["graphCursor"],
  ),
  tool(
    "wave_clip",
    "Read a clipped segment from open waveform signals. Returns initial values, transitions, tick scale, markers and truncation flags.",
    clipProperties,
    [],
  ),
  tool(
    "wave_export",
    "Export a waveform segment as PNG, CSV, JSON or VCD. PNG may be returned directly as an image. Data formats require a destination path.",
    {
      ...clipProperties,
      format: { type: "string", enum: ["png", "csv", "json", "vcd"] },
      path: {
        type: "string",
        description:
          "A new destination file. Relative paths are resolved against the workspace.",
      },
    },
    ["format"],
  ),
  tool(
    "wave_tcl",
    "Run a Tcl script in the selected Wave Workbench session and return its result and puts output.",
    {
      script: { type: "string" },
      waveform: { type: "string" },
    },
    ["script"],
  ),
  tool(
    "wave_close",
    "Close an open waveform.",
    { waveform: { type: "string" } },
    [],
  ),
  tool(
    "wave_search",
    "Search the full waveform signal catalogue.",
    {
      waveform: { type: "string" },
      query: { type: "string" },
      offset: { type: "integer", minimum: 0 },
      limit: { type: "integer", minimum: 1, maximum: 1000 },
      wildcard: { type: "boolean", description: "Treat * as any sequence and ? as one character in the full signal path." },
    },
    [],
  ),
  tool("wave_list", "List open waveform files and the selected view.", {}, []),
  tool(
    "wave_open",
    "Open an FSDB, virtual FSDB (.vf), FST or VCD file or restore a .waveproj project. Reopen a virtual FSDB to refresh it in headless mode.",
    {
      path: { type: "string" },
      backend: {
        type: "string",
        enum: ["auto", "independent", "verdi", "cadence"],
      },
    },
    ["path"],
  ),
  tool(
    "wave_save_project",
    "Save a waveform project without opening a dialog. With no path, use the current project or save beside the waveform.",
    {
      path: {
        type: "string",
        description:
          "Destination .waveproj path. Relative paths use the workspace root.",
      },
      waveform: {
        type: "string",
        description:
          "Absolute path of an open waveform. Defaults to the active view.",
      },
    },
    [],
  ),
];

export type WaveToolHandler = (
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
) => Promise<unknown>;

export function tclWaveTool(
  handler: WaveToolHandler,
  nodes: TclNode[],
  names = toolDefinitions,
  waveform?: string,
  signal = AbortSignal.timeout(120_000),
): Promise<string> | string {
  const [name, input] = nodes.map(({ value }) => value);
  if (!name || nodes.length > 2)
    throw Error("Usage: waveTool toolName ?JSON arguments?");
  if (name === "list") return JSON.stringify(names);
  if (name === "wave_tcl")
    throw Error("A Tcl script cannot invoke wave_tcl recursively.");
  const args = JSON.parse(input ?? "{}");
  try {
    validateCall(names, name, args);
  } catch (error) {
    if (error instanceof McpArgumentError) return JSON.stringify(error.reply());
    throw error;
  }
  const definition = names.find((entry) => entry.name === name);
  if (
    waveform &&
    definition &&
    !(name === "wave_trace_signal" && args.sessionId !== undefined) &&
    Object.hasOwn(definition.inputSchema.properties, "waveform") &&
    !Object.hasOwn(args, "waveform")
  )
    args.waveform = waveform;
  return handler(name, args, signal).then((value) =>
    JSON.stringify(value ?? null),
  );
}

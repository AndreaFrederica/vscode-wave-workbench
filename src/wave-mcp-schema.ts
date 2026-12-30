// SPDX-License-Identifier: MPL-2.0

import {
  parallelQuery,
  tool,
  validateInHandler,
  type InputProperty,
} from "./mcp-stdio";
import { managedViewTools } from "./wave-managed-views";

const text = { type: "string" };
const optionalText = { type: "string", minLength: 0 };
const strings = { type: "array", items: text };
const paths = {
  anyOf: [optionalText, { ...strings, items: optionalText, maxItems: 4096 }],
};
const integer = { type: "integer" };
const flag = { type: "boolean", default: false };
const session = {
  session_id: {
    ...text,
    description:
      "Session returned by open_session or prepare_session. Optional with one open session.",
  },
};
const revision = { ...session, defaults_revision: { ...integer, minimum: 0 } };
const windowArgs = { start: optionalText, end: optionalText };
const rtl = {
  ...session,
  out_dir: text,
  top: { ...optionalText, default: "" },
  filelist: { ...strings, maxItems: 4096 },
  filelist_path: text,
  incdirs: strings,
  defines: strings,
};
const conversion = {
  pack: { ...text, enum: ["lz4", "fastlz", "zlib"] },
  timeout: { type: "number", minimum: 0, maximum: 86400 },
};
const selection = { scopes: strings, signals_file: text };
const byName = { name_contains: optionalText };
const depth = {
  max_depth: { ...integer, default: 1 },
  limit: { ...integer, default: 500 },
};
const listLimit = { ...integer, default: 2000 };
const traceDepth = { ...integer, default: 12 };
const point = { path: text, time: optionalText };

// Preserve explicit defaults in tools/list. Generated clients distinguish
// an omitted value with a concrete default from a nullable argument.
function definition(
  name: string,
  description: string,
  properties: Record<string, InputProperty>,
  required: string[] = [],
) {
  const schema = Object.fromEntries(
    Object.entries(properties).map(([key, property]) => [
      key,
      required.includes(key) || property.default !== undefined
        ? property
        : {
            anyOf: [...(property.anyOf ?? [property]), { type: "null" }],
            default: null,
          },
    ]),
  );
  return {
    ...tool(name, description, schema, required),
    outputSchema: { type: "object", additionalProperties: true },
  };
}
function query(
  name: string,
  description: string,
  properties: Record<string, InputProperty>,
  required?: string[],
) {
  return {
    ...definition(name, description, { ...properties, ...revision }, required),
    [parallelQuery]: true,
  };
}

export const waveMcpTools = [
  definition(
    "open_session",
    "Open a wave-mcp session directory or session.json. Supply session_id to resume the same inputs.",
    { session_path: text, ...session },
    ["session_path"],
  ),
  definition(
    "close_session",
    "Release one analysis session and its query defaults.",
    session,
  ),
  definition(
    "session_info",
    "Inspect the selected dataset and defaults, or list this server's sessions.",
    { ...session, list_sessions: flag },
  ),
  definition(
    "query_defaults_set",
    "Set default signal paths and physical times, e.g. 5ns. Empty fields clear one coordinate.",
    { ...revision, paths, ...windowArgs },
  ),
  definition(
    "query_defaults_get",
    "Read the session's default signal paths, interval and revision.",
    session,
  ),
  definition(
    "query_defaults_clear",
    "Clear the session's default signal paths and interval.",
    revision,
  ),
  definition(
    "prepare_session",
    "Create a reusable session.json from a FST, VCD or FSDB and optional RTL sources or .f filelist, then open it.",
    { wave_path: text, ...rtl, ...conversion, ...selection },
    ["wave_path"],
  ),
  definition(
    "open_static_session",
    "Elaborate a Verilog or SystemVerilog design and open it without a waveform.",
    rtl,
  ),
  definition(
    "convert_vcd_to_fst",
    "Convert VCD to FST with vcd2fst.",
    {
      vcd_path: text,
      out_path: text,
      ...conversion,
      pack: { ...conversion.pack, default: "fastlz" },
    },
    ["vcd_path"],
  ),
  definition(
    "convert_fsdb_to_fst",
    "Inspect an FSDB or convert all or selected signals to FST.",
    {
      fsdb_path: text,
      out_path: text,
      ...conversion,
      pack: { ...conversion.pack, default: "lz4" },
      ...selection,
      info_only: flag,
    },
    ["fsdb_path"],
  ),
  query(
    "find_instances",
    'Find instances by module, parent scope or leaf substring. Use under="" for roots.',
    {
      module: optionalText,
      under: optionalText,
      ...byName,
      max_depth: depth.max_depth,
      limit: listLimit,
      filter_noise: flag,
    },
  ),
  query(
    "list_modules",
    "List module definitions, optionally filtered by name.",
    byName,
  ),
  query(
    "scope_info",
    "Inspect an instance, its definition, children and declaration.",
    { path: optionalText },
    ["path"],
  ),
  query(
    "list_signals",
    "List a scope's ports, registers, wires and parameters. Merge split array elements by default.",
    {
      path: optionalText,
      ...byName,
      signal_type: optionalText,
      limit: listLimit,
      aggregate_buses: { ...flag, default: true },
      underscore_style: flag,
    },
    ["path"],
  ),
  query(
    "signal_info",
    "Inspect a signal's declared range, direction and source location.",
    { path: text },
  ),
  query(
    "signal_values",
    "Read held values at time or changes within an inclusive window. Use explicit units, e.g. 20ns. Bare times are seconds. Limit uniformly samples the timeline.",
    {
      paths,
      time: { anyOf: [optionalText, { ...integer, minimum: 0 }] },
      ...windowArgs,
      limit: integer,
    },
  ),
  query(
    "signal_activity",
    "Count toggles, unknown durations and endpoint levels in a window.",
    { paths, ...windowArgs },
  ),
  query(
    "find_time_windows",
    "Find intervals matching a four-state predicate, e.g. {k:'sig',name:'top.ready'}.",
    {
      predicate: { type: "object" },
      ...windowArgs,
      min_duration: optionalText,
    },
    ["predicate"],
  ),
  query(
    "signal_connectivity",
    "List a signal's connected nets in the elaborated RTL.",
    { path: text },
  ),
  query(
    "signal_drivers",
    "Inspect RTL assignments and their data and control inputs.",
    { path: text },
  ),
  query("signal_loads", "List RTL loads of a signal.", { path: text }),
  query(
    "signal_fanin",
    "Walk upstream logic through a bounded number of levels.",
    { path: text, ...depth },
  ),
  query(
    "active_drivers",
    "Evaluate candidate drivers at a waveform time.",
    point,
  ),
  query(
    "driver_contributors",
    "Read data and control inputs for a driver_unique_id returned by active_drivers.",
    { driver_unique_id: optionalText },
    ["driver_unique_id"],
  ),
  query(
    "trace_value",
    "Trace the observed signal value through its drivers at a physical time.",
    { ...point, max_depth: traceDepth },
  ),
  query(
    "trace_x",
    "Trace unknown or high-impedance inputs at a physical time.",
    { ...point, max_depth: traceDepth },
  ),
  query(
    "files",
    "Find design source files by basename or list modules defined in a file.",
    { name: optionalText, exact: flag, modules_of: optionalText },
  ),
  query(
    "sample_at_clock",
    "Sample stable values on rising, falling or both clock edges.",
    {
      paths,
      clock: { ...optionalText, default: "" },
      edge: { ...optionalText, default: "rising" },
      ...windowArgs,
      limit: integer,
    },
  ),
  query(
    "fsm_transitions",
    "Summarize state transitions, first occurrence, counts and observable branch guards.",
    { path: text, ...windowArgs },
  ),
  query(
    "signal_downstream",
    "List reachable loads and optionally their first changes after time.",
    { ...point, ...depth },
  ),
  query(
    "fold_transactions",
    "Pair start and end predicate edges by FIFO or id_field, retaining incomplete records.",
    {
      start_cond: { type: "object" },
      end_cond: { type: "object" },
      id_field: optionalText,
      fields: { ...strings, items: optionalText },
      ...windowArgs,
      limit: integer,
    },
    ["start_cond", "end_cond"],
  ),
  definition(
    "diff_waveforms",
    "Locate the first divergence in two or more waveforms, optionally sampled at clock edges.",
    {
      fst_paths: { ...strings, minItems: 2, maxItems: 32 },
      scope: optionalText,
      signals: { ...strings, items: optionalText },
      clock: optionalText,
      after: optionalText,
    },
    ["fst_paths"],
  ),
  ...managedViewTools.map(({ name, description, inputSchema }) => ({
    ...definition(
      name,
      description,
      inputSchema.properties,
      inputSchema.required,
    ),
    [validateInHandler]: true,
  })),
];

const names = new Set(waveMcpTools.map(({ name }) => name));
export const isWaveMcpTool = (name: string) => names.has(name);

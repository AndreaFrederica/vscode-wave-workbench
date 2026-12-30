// SPDX-License-Identifier: MPL-2.0

// Migration hints for clients that still send the pre-1.0 wave-mcp names.
// Several result shapes also changed, so these calls require an explicit edit.
const tools: Record<string, string> = {
  signal_values_in_range: "signal_values(paths, start, end)",
  signal_value_at: "signal_values(paths, time)",
  instances_of_module: "find_instances(module)",
  instances_of_module_matching: "find_instances(module, name_contains)",
  list_child_instances: "find_instances(under)",
  list_files: "files()",
  find_files: "files(name)",
  modules_in_file: "files(modules_of)",
};

const parameters: Record<string, string> = {
  full_path: "path",
  signal_path: "path",
  signal_full_path: "path",
  instance_full_path: "path",
  scope_full_path: "path",
  full_file_path: "files(modules_of=source_file)",
  time_as_string: "time",
  time_point: "time",
  start_time_as_string: "start",
  end_time_as_string: "end",
  max_number_of_values: "limit",
  number_of_levels: "max_depth",
  string_in_instance_name: "name_contains",
  file_short_name: "name",
  return_exact_names: "exact",
  fst_a: "fst_paths=[a, b]",
  fst_b: "fst_paths=[a, b]",
  expected_revision: "defaults_revision",
  fsdb_scopes: "scopes",
  fsdb_signals_file: "signals_file",
  max_signals: "limit",
  max_scopes: "limit",
  levels: "max_depth",
  transitive: "max_depth",
  filter_by_name: "name_contains",
  filter_by_type: "signal_type",
  parallel: "automatic converter parallelism",
  mode: "pack",
  fst_path: "out_path for conversion, automatic caching for prepare_session",
};

export function unknownTool(name: string) {
  if (Object.hasOwn(tools, name))
    return Error(`Retired wave-mcp tool '${name}'. Use ${tools[name]}.`);
  return Error(`Unknown tool '${name}'`);
}

export function checkMcpParameterNames(
  name: string,
  args: object,
  fields: object,
) {
  const extra = Object.keys(args).filter((key) => !Object.hasOwn(fields, key));
  if (extra.length === 0) return;
  const hints = extra.sort().map((key) => {
    if (!Object.hasOwn(parameters, key)) return `'${key}'`;
    const target = parameters[key];
    const replacement =
      target === "path" && Object.hasOwn(fields, "paths") ? "paths" : target;
    return `'${key}' (renamed in wave-mcp 1.0, use ${replacement})`;
  });
  throw Error(`Unknown parameter(s) for ${name}: ${hints.join(", ")}`);
}

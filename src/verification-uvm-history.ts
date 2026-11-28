// SPDX-License-Identifier: MPL-2.0

export interface UvmHistoryStream {
  kind: "phase" | "objection" | "factory" | "component";
  subject: string;
  phaseId?: string;
}

export const uvmCommonPhases = [
  "build", "connect", "end_of_elaboration", "start_of_simulation",
  "run", "extract", "check", "report", "final",
] as const;

const uvmRuntimePhases = [
  "pre_reset", "reset", "post_reset", "pre_configure", "configure", "post_configure",
  "pre_main", "main", "post_main", "pre_shutdown", "shutdown", "post_shutdown",
] as const;

export const uvmPhaseStates = new Map([
  [0, "Uninitialized"],
  [1, "Dormant"], [2, "Scheduled"], [4, "Syncing"], [8, "Started"],
  [16, "Executing"], [32, "Ready to end"], [64, "Ended"],
  [128, "Cleanup"], [256, "Done"], [512, "Jumping"],
]);

export interface UvmLivePhase {
  phase: string;
  state: string;
  id?: string;
  domain?: string;
  schedule?: string;
  schedulePath?: string[];
  objection?: { name: string; id: string; total?: number };
}

export function uvmHistoryStream(path: string): UvmHistoryStream | undefined {
  const phaseId = /^\$trans_root\.WaveWorkbench\.UVM\.OBJECTION\[(\d+)\]$/.exec(path)?.[1];
  if (phaseId) return { kind: "objection", subject: "Phase instance " + phaseId, phaseId };
  const match = /^\$trans_root\.UVM\.(PHASE_TRACE\.PH_TRC_|OBJ_TRACE\.OBJ_TRC_|FAC_TRACE\.Factory_)\[(.*)\]$/.exec(path);
  if (match) {
    const kind = match[1] === "PHASE_TRACE.PH_TRC_" ? "phase"
      : match[1] === "OBJ_TRACE.OBJ_TRC_" ? "objection" : "factory";
    return { kind, subject: match[2] };
  }
  if (path === "$trans_root.UVM.HIER_TRACE.SNPS_COMP_TRACE")
    return { kind: "component", subject: "Creation" };
  if (path === "$trans_root.UVM.HIER_TRACE.COMP_OBJID")
    return { kind: "component", subject: "Object IDs" };
}

function uvmPhaseTarget(attributes: Record<string, unknown> | undefined) {
  const { domain, schedule, schedulePath, inst_id } = attributes ?? {};
  const recordedPath = inst_id !== undefined && typeof attributes?.phase === "string"
    ? attributes.phase.split(".") : undefined;
  const phase = recordedPath?.at(-1) ?? attributes?.phase;
  const ancestors: unknown[] = Array.isArray(schedulePath) ? schedulePath : [
    ...(typeof schedule === "string" && schedule ? schedule.split(".") : []),
    ...(recordedPath?.slice(0, -1) ?? []),
  ];
  if (typeof domain !== "string" || typeof phase !== "string" ||
      !ancestors.every(part => typeof part === "string")) return;
  return { domain, phase, ancestors };
}

export function uvmPhaseBreakpoint(attributes: Record<string, unknown> | undefined, liveId?: string) {
  const target = uvmPhaseTarget(attributes);
  if (!target) return;
  const { domain, phase, ancestors } = target;
  if (liveId !== undefined && !/^\d+$/.test(liveId)) return;
  const instanceCondition = liveId === undefined ? undefined : "phase.m_inst_id == " + liveId;
  if (domain === "common" && uvmCommonPhases.some(name => name === phase)) {
    const entry = phase === "run" ? "exec_task" : "exec_func";
    return { path: "uvm_pkg.\\uvm_" + phase + "_phase::" + entry + " ", condition: instanceCondition };
  }
  if (typeof domain === "string" && /^[\w$.-]{1,128}$/.test(domain) &&
      ancestors.length === 1 && ancestors[0] === "uvm_sched" && uvmRuntimePhases.some(name => name === phase)) {
    return {
      path: "uvm_pkg.\\uvm_" + phase + "_phase::exec_task ",
      condition: ['phase.m_parent.m_leaf_name == "uvm_sched"',
        'phase.m_parent.m_parent.m_leaf_name == "' + domain + '"', instanceCondition].filter(Boolean).join(" && "),
    };
  }
  const name = /^[\w$.-]{1,128}$/;
  if (typeof domain !== "string" || !name.test(domain) ||
      typeof phase !== "string" || !name.test(phase) || ancestors.length > 7 ||
      !ancestors.every(part => typeof part === "string" && name.test(part))) return;
  const conditions = ['this.m_phase_type == 1', 'this.m_leaf_name == "' + phase + '"'];
  if (liveId !== undefined) conditions.push("this.m_inst_id == " + liveId);
  for (const [index, part] of [...ancestors].reverse().entries()) {
    const parent = "this" + ".m_parent".repeat(index + 1);
    conditions.push(parent + '.m_phase_type == 3', parent + '.m_leaf_name == "' + part + '"');
  }
  const parent = "this" + ".m_parent".repeat(ancestors.length + 1);
  conditions.push(parent + '.m_phase_type == 4', parent + '.m_leaf_name == "' + domain + '"');
  return { path: "uvm_pkg.\\uvm_phase::execute_phase ", condition: conditions.join(" && ") };
}

export function uvmPhaseIdentity(attributes: Record<string, unknown> | undefined) {
  const target = uvmPhaseTarget(attributes);
  const instance = attributes?.inst_id ?? attributes?.phase_id;
  if (target && (typeof instance === "string" || typeof instance === "number") && /^\d+$/.test(String(instance)))
    return JSON.stringify([target.domain, target.ancestors, target.phase, String(instance)]);
}

export function uvmObjectionStreams(streams: readonly string[], attributes: Record<string, unknown> | undefined) {
  const target = uvmPhaseTarget(attributes);
  if (!target) return [];
  const instance = attributes?.inst_id;
  return streams.flatMap(stream => {
    const history = uvmHistoryStream(stream);
    if (history?.kind !== "objection") return [];
    if (history.phaseId !== undefined) {
      return history.phaseId === String(instance) ? [{ stream, exact: true }] : [];
    }
    return history.subject === target.phase || history.subject === target.phase + "_objection"
      ? [{ stream, exact: false }] : [];
  });
}

export function uvmFactoryTypePair(attributes: Record<string, unknown> | undefined) {
  const { original_type: original, override_type: override } = attributes ?? {};
  if (typeof original === "string" && original && typeof override === "string" && override)
    return JSON.stringify([original, override]);
}

export interface UvmFactorySnapshot {
  registeredTypeCount?: number;
  namedTypes: string[];
  overrides: { originalType: string; overrideType: string; instance?: string }[];
}

export function parseUvmFactorySnapshot(lines: readonly string[]): UvmFactorySnapshot | undefined {
  if (!lines.some(line => /^#### Factory Configuration(?: \(\*\))?$/.test(line.trim()))) return;
  const snapshot: UvmFactorySnapshot = { namedTypes: [], overrides: [] };
  let section: "instance" | "type" | "registered" | undefined;
  for (const raw of lines) {
    const line = raw.trim();
    if (line === "Instance Overrides:") section = "instance";
    else if (line === "Type Overrides:") section = "type";
    else if (/^No (instance|type) overrides are registered /.test(line)) section = undefined;
    else if (line.startsWith("All types registered with the factory:")) {
      const count = /: (\d+) total$/.exec(line)?.[1];
      if (count && Number.isSafeInteger(Number(count))) snapshot.registeredTypeCount = Number(count);
      section = "registered";
    } else if (line && /^\s{2}/.test(raw) &&
        !/^(?:Requested Type\b|Type Name$|[- ]+$)/.test(line)) {
      if (section === "registered") snapshot.namedTypes.push(line);
      else {
        const columns = line.split(/\s{2,}/);
        if (section === "instance" && columns.length === 3)
          snapshot.overrides.push({ originalType: columns[0], instance: columns[1], overrideType: columns[2] });
        else if (section === "type" && columns.length === 2)
          snapshot.overrides.push({ originalType: columns[0], overrideType: columns[1] });
      }
    }
  }
  return snapshot;
}

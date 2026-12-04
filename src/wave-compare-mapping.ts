// SPDX-License-Identifier: MPL-2.0

import type { Backend } from "./backend";
import type { Signal } from "./shared/protocol";
import { normalName } from "./signal-lookup";
import { compileNamePattern } from "./wave-compare-name-pattern";
import { comparisonArrayDeclarations, vhdlComparisonAggregate, type ComparisonArray } from "./wave-compare-array";
import {
  comparisonSelection,
  expandCoordinatePair,
  type ComparisonOptions,
  type ComparisonScopeRule,
} from "./wave-compare-project";

type Pair = ComparisonOptions["pairs"][number];
type ResolvedPair = { reference: Signal | ComparisonArray; candidate: Signal | ComparisonArray };
type MappingIssue = {
  rule: number;
  reason:
    | "catalogLimit"
    | "pairLimit"
    | "emptyScope"
    | "missingSignal"
    | "ambiguousSignal"
    | "unsupportedArrayDeclaration";
  side?: "reference" | "candidate";
  signal?: string;
};

const catalogLimit = 50000;
const pairLimit = 10000;
const issueLimit = 1000;

function fullname(signal: Signal) {
  return normalName(signal.scope + "." + signal.name, ".");
}

async function catalog(
  backend: Backend,
  scope: string,
  recursive: boolean,
  noCase: boolean,
  operation: AbortSignal,
  wholeAggregates: boolean,
) {
  const scopes = new Map<string, Map<string, Signal[]>>();
  const prefix = scope ? scope + "." : "";
  const query = prefix.toLowerCase();
  const limit = 512;
  let offset = 0;
  let limited = true;
  while (offset < catalogLimit) {
    operation.throwIfAborted();
    const bounds = { offset, limit: Math.min(limit, catalogLimit - offset) };
    const page = recursive || noCase
      ? await backend.request("search", {
          query,
          ...bounds,
        })
      : await backend.request("scopeSignals", { query: scope, ...bounds, includeVhdlMembers: wholeAggregates });
    operation.throwIfAborted();
    for (const signal of page.signals) {
      const aggregate = wholeAggregates ? signal.vhdlAggregates?.[0] : undefined;
      const owner = aggregate?.slice(0, aggregate.lastIndexOf(".")) ?? signal.scope;
      const root = owner.slice(0, scope.length);
      const matchesScope = noCase ? root.toLowerCase() === scope.toLowerCase() : root === scope;
      if (scope && (!matchesScope || (owner !== root &&
          (!recursive || owner[scope.length] !== "."))))
        continue;
      const name = fullname(signal).slice(prefix.length);
      const entries = scopes.get(root) ?? new Map<string, Signal[]>();
      scopes.set(root, entries);
      const matches = entries.get(name) ?? [];
      if (!matches.some((match) => match.id === signal.id))
        matches.push(signal);
      entries.set(name, matches);
    }
    offset += page.signals.length;
    if (offset >= page.total) {
      limited = false;
      break;
    }
    if (!page.signals.length) break;
  }
  const actual = scopes.has(scope) ? scope : scopes.size === 1 ? scopes.keys().next().value! : scope;
  const entries = scopes.get(actual) ?? new Map<string, Signal[]>();
  if (wholeAggregates && !limited) {
    const aggregates = new Map<string, Signal[]>();
    for (const [name, matches] of entries) {
      const member = matches.length === 1 ? matches[0] : undefined;
      const declaration = member?.vhdlAggregates?.[0];
      if (!declaration) continue;
      const group = aggregates.get(declaration) ?? [];
      group.push(member!);
      aggregates.set(declaration, group);
      entries.delete(name);
    }
    for (const [declaration, members] of aggregates) {
      const aggregate = vhdlComparisonAggregate(declaration, members);
      if (aggregate) {
        const key = normalName(declaration, ".").slice(prefix.length);
        const matches = entries.get(key) ?? [];
        entries.set(key, [...matches, aggregate]);
      } else for (const member of members) {
        entries.set(fullname(member).slice(prefix.length), [member]);
      }
    }
  }
  return {
    scope: actual,
    entries,
    ambiguous: !scopes.has(scope) && scopes.size > 1,
    limited,
  };
}

function nameMappings(rule: ComparisonScopeRule) {
  return (rule.nameMaps ?? []).map(map => {
    const noCase = map.noCase === true;
    if ("referencePattern" in map)
      return {
        noCase,
        apply: compileNamePattern(map.referencePattern, map.candidatePattern, rule.typeVariables, noCase),
      };
    const prefix = map.referencePrefix ?? "";
    const suffix = map.referenceSuffix ?? "";
    return {
      noCase,
      apply(reference: string) {
        const start = reference.slice(0, prefix.length);
        const end = reference.slice(reference.length - suffix.length);
        if (reference.length < prefix.length + suffix.length ||
            (noCase ? start.toLowerCase() !== prefix.toLowerCase() ||
              end.toLowerCase() !== suffix.toLowerCase() : start !== prefix || end !== suffix)) return;
        return (map.candidatePrefix ?? "") +
          reference.slice(prefix.length, reference.length - suffix.length) +
          (map.candidateSuffix ?? "");
      },
    };
  });
}

export async function resolveComparisonPairs(
  reference: Backend,
  candidate: Backend,
  options: ComparisonOptions,
  operation: AbortSignal,
) {
  const pairs = options.pairs.flatMap(pair => expandCoordinatePair({ ...pair }));
  const resolved = new Map<number, ResolvedPair>();
  const issues: MappingIssue[] = [];
  let omittedIssues = 0;
  const issue = (value: MappingIssue) => {
    if (issues.length < issueLimit) issues.push(value);
    else omittedIssues++;
  };
  const seenReference = new Set<string>();
  const seenCandidate = new Set<string>();
  const explicitName = (name: string) => {
    const selection = comparisonSelection(name);
    return normalName(selection.bits || selection.coordinates ? selection.name : name, ".");
  };
  for (const pair of pairs) {
    seenReference.add(explicitName(pair.reference));
    seenCandidate.add(explicitName(pair.candidate));
  }
  for (const [index, rule] of (options.pairRules ?? []).entries()) {
    if (pairs.length >= pairLimit) {
      issue({ rule: index, reason: "pairLimit" });
      break;
    }
    const [left, right] = await Promise.all([
      catalog(
        reference,
        rule.referenceScope,
        rule.recursive !== false,
        rule.noCase === true,
        operation,
        !rule.signalPattern,
      ),
      catalog(
        candidate,
        rule.candidateScope,
        rule.recursive !== false,
        rule.noCase === true,
        operation,
        !rule.signalPattern,
      ),
    ]);
    for (const [side, result] of [
      ["reference", left],
      ["candidate", right],
    ] as const)
      if (result.ambiguous) issue({ rule: index, side, signal: result.scope, reason: "ambiguousSignal" });
      else if (result.limited) issue({ rule: index, side, reason: "catalogLimit" });
      else if (!result.entries.size)
        issue({ rule: index, side, reason: "emptyScope" });
    if (left.ambiguous || right.ambiguous) continue;

    const maps = nameMappings(rule);
    const direct = rule.signalPattern;
    const qualify = (scope: string, name: string) => scope ? scope + "." + name : name;
    const select = direct && compileNamePattern(direct.reference, direct.candidate ?? "", rule.typeVariables, rule.noCase);
    const declaredName = (signal: Signal) => {
      const name = qualify(signal.scope, signal.name);
      const range = signal.packedRange;
      return range && normalName(name, ".") === name ? name + "[" + range.join(":") + "]" : name;
    };
    const folded = new Map<string, string[]>();
    if (rule.noCase || maps.some(map => map.noCase))
      for (const name of right.entries.keys()) {
        const key = name.toLowerCase();
        const names = folded.get(key) ?? [];
        names.push(name);
        folded.set(key, names);
      }
    const targetNames = (target: string, noCase: boolean) => {
      if (right.entries.has(target)) return [target];
      if (noCase) return folded.get(target.toLowerCase());
    };
    const ambiguousTargets = new Set<string>();
    const selectedCandidates = new Map<string, string[]>();
    let matchedReferencePattern = false;
    let covered = new Set<Signal>();
    const rangePattern = direct && /^[^\[\]]+\[[^\[\]]*:[^\[\]]*\]$/.test(direct.reference);
    const barePattern = direct && !/[\[\]]/.test(direct.reference);
    if (direct && select && (rangePattern || barePattern)) {
      const descendSigned = direct.reference.endsWith("[%d:%d]");
      const source = comparisonArrayDeclarations([...left.entries.values()].flat(), descendSigned);
      const target = comparisonArrayDeclarations([...right.entries.values()].flat(), descendSigned);
      covered = source.covered;
      const fold = (name: string) => rule.noCase ? name.toLowerCase() : name;
      const patternName = (array: ComparisonArray) => barePattern
        ? qualify(array.scope, array.name) : array.declaration;
      const declarations = new Map<string, ComparisonArray[]>();
      for (const array of target.declarations) {
        const key = fold(patternName(array));
        const matches = declarations.get(key) ?? [];
        matches.push(array);
        declarations.set(key, matches);
      }
      for (const array of source.declarations) {
        operation.throwIfAborted();
        const referenceName = patternName(array);
        const replacement = select(referenceName);
        if (replacement === undefined) continue;
        matchedReferencePattern = true;
        if (seenReference.has(array.declaration)) continue;
        const name = direct.candidate ? replacement :
          qualify(right.scope, referenceName.slice(left.scope ? left.scope.length + 1 : 0));
        const matches = declarations.get(fold(name)) ?? [];
        const selected = matches.find(candidate => patternName(candidate) === name) ??
          (matches.length === 1 ? matches[0] : undefined);
        if (!selected || seenCandidate.has(selected.declaration)) {
          issue({ rule: index, side: "candidate", signal: name,
            reason: matches.length ? "ambiguousSignal" : "missingSignal" });
          continue;
        }
        if (pairs.length >= pairLimit) {
          issue({ rule: index, reason: "pairLimit" });
          break;
        }
        resolved.set(pairs.length, { reference: array, candidate: selected });
        pairs.push({ reference: array.declaration, candidate: selected.declaration, noCase: rule.noCase });
        seenReference.add(array.declaration);
        seenCandidate.add(selected.declaration);
      }
    }
    for (const name of left.entries.keys()) {
      operation.throwIfAborted();
      const source = qualify(left.scope, name);
      if (!direct && seenReference.has(source)) continue;
      let mapped = name;
      let targets: string[] | undefined;
      if (direct && select) {
        const declarations = left.entries.get(name)!;
        if (declarations.every(signal => covered.has(signal))) continue;
        let replacement = select(source);
        if (replacement === undefined) {
          replacement = select(declaredName(declarations[0]));
          if (replacement === undefined) continue;
          matchedReferencePattern = true;
          if (seenReference.has(source)) continue;
          if (name.endsWith("]")) {
            issue({ rule: index, side: "reference", signal: source, reason: "unsupportedArrayDeclaration" });
            continue;
          }
        }
        matchedReferencePattern = true;
        if (seenReference.has(source)) continue;
        // Catalog names omit the packed declaration range. The original
        // spelling is still accepted by patterns that capture that range.
        if (direct.candidate) {
          const target = normalName(replacement, ".");
          const prefix = right.scope ? right.scope + "." : "";
          const inside = rule.noCase ? target.toLowerCase().startsWith(prefix.toLowerCase()) : target.startsWith(prefix);
          if (!inside) {
            issue({ rule: index, side: "candidate", signal: target, reason: "missingSignal" });
            continue;
          }
          mapped = target.slice(prefix.length);
          if (replacement !== target) {
            const matches = targetNames(mapped, rule.noCase === true);
            const expected = rule.noCase ? replacement.toLowerCase() : replacement;
            if (!matches?.some(key => right.entries.get(key)!.some(signal => {
              const declared = declaredName(signal);
              return (rule.noCase ? declared.toLowerCase() : declared) === expected;
            }))) {
              issue({ rule: index, side: "candidate", signal: replacement, reason: "missingSignal" });
              continue;
            }
          }
        }
        targets = targetNames(mapped, rule.noCase === true);
      } else for (const map of maps) {
        let target = map.apply(rule.absoluteNameMaps ? left.scope + "." + name : name);
        if (target !== undefined && rule.absoluteNameMaps) {
          const prefix = target.slice(0, right.scope.length + 1);
          const expected = right.scope + ".";
          if ((map.noCase ? prefix.toLowerCase() !== expected.toLowerCase() : prefix !== expected))
            continue;
          target = target.slice(prefix.length);
        }
        if (target !== undefined && (targets = targetNames(target, map.noCase))) {
          mapped = target;
          break;
        }
      }
      if (!direct) targets ??= targetNames(name, rule.noCase === true);
      if (targets && targets.length > 1) {
        for (const target of targets) ambiguousTargets.add(target);
        issue({ rule: index, side: "candidate", signal: qualify(right.scope, mapped), reason: "ambiguousSignal" });
        continue;
      }
      mapped = targets?.[0] ?? mapped;
      const sources = selectedCandidates.get(mapped) ?? [];
      sources.push(name);
      selectedCandidates.set(mapped, sources);
    }
    for (const [name, sources] of selectedCandidates) {
      operation.throwIfAborted();
      const targets = right.entries.get(name);
      const target = qualify(right.scope, name);
      if (
        sources.length > 1 ||
        (targets?.length ?? 0) > 1 ||
        seenCandidate.has(target)
      ) {
        issue({
          rule: index,
          side: "candidate",
          signal: target,
          reason: "ambiguousSignal",
        });
        continue;
      }
      const source = qualify(left.scope, sources[0]);
      const descriptors = left.entries.get(sources[0])!;
      if (descriptors.length > 1) {
        issue({
          rule: index,
          side: "reference",
          signal: source,
          reason: "ambiguousSignal",
        });
        continue;
      }
      if (!targets?.length) {
        issue({
          rule: index,
          side: "reference",
          signal: source,
          reason: "missingSignal",
        });
        continue;
      }
      if (pairs.length >= pairLimit) {
        issue({ rule: index, reason: "pairLimit" });
        break;
      }
      seenReference.add(source);
      seenCandidate.add(target);
      resolved.set(pairs.length, {
        reference: descriptors[0],
        candidate: targets[0],
      });
      pairs.push({ reference: source, candidate: target });
    }
    if (direct && !matchedReferencePattern && left.entries.size && right.entries.size)
      issue({ rule: index, side: "reference", signal: direct.reference, reason: "missingSignal" });
    if (direct) continue;
    for (const name of right.entries.keys()) {
      const target = right.scope + "." + name;
      if (!selectedCandidates.has(name) && !ambiguousTargets.has(name) && !seenCandidate.has(target))
        issue({
          rule: index,
          side: "candidate",
          signal: target,
          reason: "missingSignal",
        });
    }
  }
  return { pairs, resolved, issues, omittedIssues };
}

// The run-boundary side of the role `evaluation`: the scope its inputs name (A-122, A-123) and
// the Findings it hands on, each with the `source` the SDK sets (A-121) and inside the scope (A-124).

import { isPlainObject } from "../valueobjects/schema-model.ts";
import { globMatcher } from "./glob-match.ts";

/** Whether a workspace-relative path is in the scope. */
export type InScope = (path: string) => boolean;

function globsOf(record: { [key: string]: unknown }, name: string): Array<(path: string) => boolean> | string | undefined {
  const value = Object.hasOwn(record, name) ? record[name] : undefined;
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
    return `invalid input: ${name} must be an array of strings`;
  }
  return value.map(globMatcher);
}

/**
 * The scope `include` less `exclude` names, or no scope when neither is given. A problem names the
 * scope input that is not an array of strings.
 */
export function scopeOf(input: unknown): { readonly inScope?: InScope } | { readonly problem: string } {
  const record = isPlainObject(input) ? input : {};
  const include = globsOf(record, "include");
  if (typeof include === "string") return { problem: include };
  const exclude = globsOf(record, "exclude");
  if (typeof exclude === "string") return { problem: exclude };
  if (include === undefined && exclude === undefined) return {};
  return {
    inScope: (path) => (include === undefined || include.some((matches) => matches(path))) && !(exclude ?? []).some((matches) => matches(path)),
  };
}

type Finding = { [key: string]: unknown };

// Equality of two JSON values, as findings are. Local rather than platform/deep-equal.ts, whose
// Object.is the runner closure does not admit (Constraint 4).
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, i) => sameJson(item, b[i]));
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && sameJson(a[key], b[key]));
}

/**
 * A-121: the sourced findings in what an invoked child returned — an evaluation child's Findings.
 * A parent may hand them on, and each keeps the `source` of the child that produced it. They are
 * snapshots, so a finding the parent changes in place no longer matches. The SDK cannot see the
 * child's role over the wire, so any child's sourced items count.
 */
export function receivedFindings(result: unknown): Finding[] {
  if (!isPlainObject(result) || !Array.isArray(result.items)) return [];
  const sourced = result.items.filter((item): item is Finding => isPlainObject(item) && typeof item.source === "string");
  return JSON.parse(JSON.stringify(sourced)) as Finding[];
}

/**
 * The Findings a factory returned, already checked against SOURCED_FINDINGS: each kept finding
 * gets `source`, and one whose `path` falls outside the scope is dropped. A finding that already
 * has a `source` keeps it only when it equals a finding a child returned to this factory
 * (`received`), so a parent passes a child's finding on but never rewrites it; a problem names
 * the first other finding whose author set `source`.
 */
export function handedOnFindings(
  findings: { readonly items: readonly Finding[] },
  source: string,
  inScope: InScope | undefined,
  received: readonly Finding[] = []
): { readonly result: { items: Finding[] } } | { readonly problem: string } {
  const passedOn = (finding: Finding): boolean => received.some((each) => sameJson(each, finding));
  const sourced = findings.items.findIndex((finding) => Object.hasOwn(finding, "source") && !passedOn(finding));
  if (sourced !== -1) return { problem: `Result.items[${sourced}].source is set by the SDK, and a finding may not set it` };
  const kept = findings.items.filter((finding) => inScope === undefined || typeof finding.path !== "string" || inScope(finding.path));
  return { result: { items: kept.map((finding) => (Object.hasOwn(finding, "source") ? { ...finding } : { ...finding, source })) } };
}

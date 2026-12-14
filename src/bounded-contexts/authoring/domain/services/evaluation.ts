// The run-boundary side of the role `evaluation`: the scope its inputs name (A-122, A-123) and
// the Findings it hands on, each with the `source` the SDK sets (A-121) and inside the scope (A-124).

import { isPlainObject } from "../valueobjects/schema-model.ts";
import type { UncheckedFile } from "../valueobjects/unchecked.ts";
import { globMatcher } from "./glob-match.ts";
import { RESULT_CEILING_BYTES } from "./schema/schema-validate.ts";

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

/**
 * E-47: a factory that throws returns nothing, so a test harness hands the run boundary the findings
 * the evaluation had reported by setting this property on the refusal that ended it. No author
 * surface sets it.
 */
const REPORTED_BEFORE_REFUSAL = "@pbuilder/sdk:reported-before-refusal";

/** The findings reported before `refusal` ended the factory, none when it carries none. */
export function reportedBefore(refusal: object): Finding[] {
  const items = (refusal as { [key: string]: unknown })[REPORTED_BEFORE_REFUSAL];
  return Array.isArray(items) ? (items as Finding[]) : [];
}

/** E-47: the unchecked entries in what an invoked child returned, to be carried into the parent's list. */
export function receivedUnchecked(result: unknown): UncheckedFile[] {
  if (!isPlainObject(result) || !Array.isArray(result.unchecked)) return [];
  const entries = result.unchecked.filter(
    (entry): entry is UncheckedFile => isPlainObject(entry) && typeof entry.path === "string" && typeof entry.cause === "string" && typeof entry.message === "string"
  );
  return JSON.parse(JSON.stringify(entries)) as UncheckedFile[];
}

/**
 * E-47: what the evaluation could not check. `refused` holds every file the Session was refused
 * and `carried` the entries of invoked children; a file is handled when `items` holds a finding
 * on that path, and the refusal that ended the factory is marked `stopped`. One entry per path,
 * sorted by path.
 */
export function uncheckedFiles(
  refused: readonly UncheckedFile[],
  carried: readonly UncheckedFile[],
  items: readonly Finding[],
  stoppedAt?: string
): UncheckedFile[] {
  const handled = new Set(items.map((finding) => finding.path).filter((path): path is string => typeof path === "string"));
  const byPath = new Map<string, UncheckedFile>();
  for (const entry of [...refused, ...carried]) {
    const known = byPath.get(entry.path);
    byPath.set(entry.path, known === undefined ? entry : known.stopped === true || entry.stopped !== true ? known : { ...known, stopped: true });
  }
  const stopped = stoppedAt === undefined ? undefined : byPath.get(stoppedAt);
  if (stopped !== undefined) byPath.set(stopped.path, { path: stopped.path, cause: stopped.cause, message: stopped.message, stopped: true });
  return [...byPath.values()].filter((entry) => !handled.has(entry.path)).sort((a, b) => compareText(a.path, b.path));
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// The numbers of a range's start and end, so an absent range sorts before any range.
function rangeOf(finding: Finding): number[] {
  const range = finding.range;
  if (!isPlainObject(range)) return [];
  const point = (value: unknown): number[] => (isPlainObject(value) ? [Number(value.line), Number(value.column)] : []);
  return [...point(range.start), ...point(range.end)];
}

// L-10: the path first, with the findings that have none before every finding that has one, then the range.
function byPathThenRange(a: Finding, b: Finding): number {
  const pathA = typeof a.path === "string" ? a.path : undefined;
  const pathB = typeof b.path === "string" ? b.path : undefined;
  if (pathA !== pathB) return pathA === undefined ? -1 : pathB === undefined ? 1 : compareText(pathA, pathB);
  const rangeA = rangeOf(a);
  const rangeB = rangeOf(b);
  for (let i = 0; i < rangeA.length || i < rangeB.length; i++) {
    const [x, y] = [rangeA[i], rangeB[i]];
    if (x !== y) return x === undefined ? -1 : y === undefined ? 1 : x - y;
  }
  return 0;
}

const byL10 = (a: Finding, b: Finding): number => byPathThenRange(a, b) || compareText(String(a.rule), String(b.rule));

const severityRank = (finding: Finding): number => (finding.severity === "error" ? 0 : 1);

const encodedBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), "utf8");

/** A Findings Result as the SDK sends it: `unchecked` and `truncated` are present only when they say something. */
export interface RepliedFindings {
  items: Finding[];
  unchecked?: UncheckedFile[];
  truncated?: { findingsTotal: number; findingsReported: number; uncheckedTotal?: number; uncheckedReported?: number };
}

/**
 * E-48: the Findings Result that leaves the factory. The findings are sorted by path and range, ties
 * in the order reported. When the JSON encoding goes past the ceiling of E-40, the findings are cut
 * to the longest prefix of this order that fits: `error` before `warning`, then L-10 (path, range,
 * rule), ties in the order reported; the kept ones are sent in the order of L-10. `unchecked` is cut
 * last, in path order, and only when the Result does not fit with no finding at all.
 */
export function fitFindings(items: readonly Finding[], unchecked: readonly UncheckedFile[]): RepliedFindings {
  const reply = (kept: Finding[], listed: readonly UncheckedFile[], counts?: NonNullable<RepliedFindings["truncated"]>): RepliedFindings => ({
    items: kept,
    ...(listed.length === 0 ? {} : { unchecked: [...listed] }),
    ...(counts === undefined ? {} : { truncated: counts }),
  });
  const reported = items.map((finding, index) => ({ finding, index }));
  const whole = reply(reported.map((entry) => entry.finding).sort(byPathThenRange), unchecked);
  if (encodedBytes(whole) <= RESULT_CEILING_BYTES) return whole;

  const selection = [...reported].sort(
    (a, b) => severityRank(a.finding) - severityRank(b.finding) || byL10(a.finding, b.finding) || a.index - b.index
  );
  const keep = (count: number): Finding[] =>
    selection
      .slice(0, count)
      .sort((a, b) => byL10(a.finding, b.finding) || a.index - b.index)
      .map((entry) => entry.finding);
  const cutFindings = (count: number): RepliedFindings =>
    reply(keep(count), unchecked, { findingsTotal: items.length, findingsReported: count });
  const cutUnchecked = (count: number): RepliedFindings =>
    reply([], unchecked.slice(0, count), {
      findingsTotal: items.length,
      findingsReported: 0,
      uncheckedTotal: unchecked.length,
      uncheckedReported: count,
    });
  const largest = (count: number, fits: (n: number) => boolean): number => {
    let [low, high] = [0, count];
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (fits(middle)) low = middle;
      else high = middle - 1;
    }
    return low;
  };

  if (encodedBytes(cutFindings(0)) <= RESULT_CEILING_BYTES) {
    return cutFindings(largest(items.length - 1, (count) => encodedBytes(cutFindings(count)) <= RESULT_CEILING_BYTES));
  }
  return cutUnchecked(largest(unchecked.length, (count) => encodedBytes(cutUnchecked(count)) <= RESULT_CEILING_BYTES));
}

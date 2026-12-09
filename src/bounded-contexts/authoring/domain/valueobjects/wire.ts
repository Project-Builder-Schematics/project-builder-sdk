// ADR-0001 / ADR-0013: SDK↔engine wire contract (adopts engine ADR-0028 directive shapes).
// The SDK emits these shapes over JSON; the engine deserialises them. Types are opaque to
// the template DSL — SDK treats template/pathTemplate as uninterpreted strings.

import { EMIT_FRAME_ENVELOPE_ALLOWANCE_BYTES, exceedsBatchCap as exceedsCapBytes } from "../../../../shared-kernel/batch-cap.ts";

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [k: string]: JsonValue };

/**
 * What an Instruction does when its destination already exists in the workspace (E-4):
 * `error` fails the run and is the default, `overwrite` replaces the destination and
 * `keep-existing` skips the Instruction. It belongs to one Instruction, never to a batch.
 *
 * @example
 * copyIn("assets/logo.svg", "src/logo.svg", { conflict: "keep-existing" });
 */
export type ConflictStrategy = "error" | "overwrite" | "keep-existing";

/**
 * The wire-level mutation instruction the SDK emits and the engine applies (ADR-0001,
 * ADR-0013). Opaque to the template DSL — `template`/`pathTemplate` are uninterpreted
 * strings from the SDK's perspective; rendering (if any) is the engine's job.
 *
 * @example
 * const directive: Directive = {
 *   op: "create",
 *   create: {
 *     pathTemplate: "src/greeting.ts",
 *     template: "export const greeting = '{= .name =}';",
 *     options: { name: "world" },
 *   },
 * };
 */
export type Directive =
  | { op: "create"; create: { pathTemplate: string; template: string; options: JsonValue; conflict?: ConflictStrategy } }
  | { op: "modify"; modify: { path: string; content: string } }
  | { op: "delete"; delete: { path: string } }
  | { op: "rename"; rename: { path: string; newName: string; conflict?: ConflictStrategy } }
  | { op: "move"; move: { path: string; toDir: string; conflict?: ConflictStrategy } }
  | { op: "copy"; copy: { from: string; to: string; conflict?: ConflictStrategy } }
  // ADR-0043: by-reference package-local copy — additive 7th op. `from` is relative to the
  // RESOLUTION anchor (packageDir), never absolute (REQ-BRC-07); no content field — the
  // engine reads and copies the source at apply time, text-only invariant preserved
  // (ADR-0019 amendment).
  | { op: "copyIn"; copyIn: { from: string; to: string; conflict?: ConflictStrategy } };

/**
 * The all-or-nothing wire envelope the SDK emits per `emit()` call — a fixed-order set of
 * `Directive`s plus the flags the engine checks before applying anything. Envelope field
 * order is fixed: `protocolVersion`, `instructions`.
 *
 * @example
 * const batch: Batch = { protocolVersion: 1, instructions: [] };
 */
export type Batch = { protocolVersion: 1; instructions: Directive[] };

// REQ-WPS-04 / fit-32 (cap-single-source, stdio-engine-client change): the UTF-8 serialized
// byte length of a full Batch envelope — the one measurer both `serializedBatchSize` (below)
// and `exceedsBatchCap`'s outbound leg consume, so the envelope shape can never drift.
export function serializedBatchBytes(batch: Batch): number {
  return Buffer.byteLength(JSON.stringify(batch), "utf8");
}

// The one shared measurer of what `instructions` serialize to inside the wire envelope —
// the SAME shape `Session.flush` emits and the fake's `emit` cap check measures
// (ADR-0018/0019). The expander's chunk heuristic and the batch-cap tests both consume
// this so the envelope shape can never drift between them.
export function serializedBatchSize(instructions: readonly Directive[]): number {
  const batch: Batch = { protocolVersion: 1, instructions: [...instructions] };
  return serializedBatchBytes(batch);
}

// The Batch form measures the serialized envelope and delegates the comparison to the shared
// kernel; the number form passes a byte count straight through (REQ-WPS-04, fit-32).
export function exceedsBatchCap(subject: Batch): boolean;
export function exceedsBatchCap(subject: number): boolean;
export function exceedsBatchCap(subject: Batch | number): boolean {
  return exceedsCapBytes(typeof subject === "number" ? subject : serializedBatchBytes(subject));
}

// The ONE outbound-leg measurer (fit-32 cap-single-source): both `ContractFake.emit` (the
// engine stand-in) and `StdioEngineClient.emit` (the real transport) route through this,
// so the two can never diverge on an accept/reject verdict for the same batch. `>` via
// `exceedsBatchCap`, never a re-derived comparison: exactly-at-budget is WITHIN the budget.
export function exceedsEmitBatchBudget(batch: Batch): boolean {
  return exceedsCapBytes(serializedBatchBytes(batch) + EMIT_FRAME_ENVELOPE_ALLOWANCE_BYTES);
}

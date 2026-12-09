// S-004 — the conformance kit's run vehicle (ADR-0012 amendment, "Run vehicle", rev 4).
//
// `testDialect`/`testOpPack`'s DC-02..05 assertions need to observe an EMITTED, coalesced
// batch — which requires driving a REAL run through `defineFactory` (ADR-0012 forbids a
// mock/bypass of the emit seam). This module is a MINIMAL, kit-internal, in-memory transport
// implementing only the semantics those assertions need: stage a batch, apply it to an
// in-memory tree, read it back, commit/discard. It is NOT exported from `./conformance`
// (internal port use only — re-export is not, FIT-08). It does NOT replace `test/`'s
// `ContractFake`: that stays the normative, full-fidelity fake for the SDK's own test suite;
// this is a deliberately thin, SEPARATE implementation whose own fidelity is pinned by the
// kit's assertions running the REAL dialect through it (a divergence would fail DC-01..05,
// not hide).
//
// Deliberately does not name the SDK's transport-port TYPE anywhere in this file, in
// comments included (REQ-FIT-09 / fit-10's structural guard scans ALL text, not just code —
// its allow-list is exactly one path, and this is not it). The port shape is satisfied via a
// LOCAL structural type instead — the same sanctioned pattern `src/testing/index.ts`'s facade
// uses for its own spy-wrapping.

import { posix } from "node:path";
import type { Batch, ConflictStrategy, Directive } from "../domain/valueobjects/wire.ts";
import type { InvokeInputs } from "../domain/ports/engine-client.ts";
import { InvokeUnavailableError } from "../domain/valueobjects/invoke-error.ts";
import { listMatching } from "./glob-pattern.ts";
import { DECLARE_CONFLICT_OVERWRITE } from "./rejection-messages.ts";

/** Local structural mirror of the transport port — never names the port type (see header). */
interface RunVehicleClient {
  emit(batch: Batch): Promise<void>;
  read(path: string): Promise<string | undefined>;
  list(pattern: string, ignore?: readonly string[]): Promise<readonly string[]>;
  commit(): Promise<void>;
  discard(): Promise<void>;
  invoke(name: string, inputs?: InvokeInputs): Promise<unknown>;
}

// E-4: a destination the workspace already holds is in conflict and the Instruction's strategy
// decides; a path the Run created is free, and the later claim wins. `runPaths` holds the paths
// the Run created, so everything else present in the tree came from the workspace.
interface VehicleTree {
  readonly files: Map<string, string>;
  readonly runPaths: Set<string>;
}

// True when the Instruction goes on, false when `keep-existing` skips it.
function proceedPastConflict(
  { files, runPaths }: VehicleTree,
  to: string,
  conflict: ConflictStrategy | undefined,
  label: string
): boolean {
  if (!files.has(to) || runPaths.has(to) || conflict === "overwrite") return true;
  if (conflict === "keep-existing") return false;
  throw new Error(`${label} collision — destination "${to}" already exists (${DECLARE_CONFLICT_OVERWRITE})`);
}

// What lands over a path the workspace holds keeps the workspace as its origin.
function land({ files, runPaths }: VehicleTree, to: string, content: string): void {
  if (!files.has(to)) runPaths.add(to);
  files.set(to, content);
}

function vacate({ files, runPaths }: VehicleTree, path: string): void {
  files.delete(path);
  runPaths.delete(path);
}

function applyDirective(tree: VehicleTree, directive: Directive): void {
  const { files } = tree;
  if (directive.op === "create") {
    const { pathTemplate, template, conflict } = directive.create;
    if (proceedPastConflict(tree, pathTemplate, conflict, "create")) land(tree, pathTemplate, template);
    return;
  }
  if (directive.op === "modify") {
    files.set(directive.modify.path, directive.modify.content);
    return;
  }
  if (directive.op === "delete") {
    vacate(tree, directive.delete.path);
    return;
  }
  if (directive.op === "rename") {
    const { path, newName, conflict } = directive.rename;
    const content = files.get(path);
    const to = posix.join(posix.dirname(path), newName);
    if (content !== undefined && proceedPastConflict(tree, to, conflict, "rename")) {
      vacate(tree, path);
      land(tree, to, content);
    }
    return;
  }
  if (directive.op === "move") {
    const { path, toDir, conflict } = directive.move;
    const content = files.get(path);
    if (content !== undefined) {
      const to = posix.join(toDir, posix.basename(path));
      if (proceedPastConflict(tree, to, conflict, "move")) {
        vacate(tree, path);
        land(tree, to, content);
      }
    }
    return;
  }
  if (directive.op === "copy") {
    const { from, to, conflict } = directive.copy;
    const content = files.get(from);
    if (content !== undefined && proceedPastConflict(tree, to, conflict, "copy")) land(tree, to, content);
    return;
  }
  // S-003 (ATH-16): `copyIn`'s source is package-local, not a tree entry (ADR-0045: SDK-side
  // containment is the legitimate source-existence check, this vehicle never re-checks it) —
  // collision-only, and NEVER writes `to` into `tree` on success (emit-only,
  // REQ-ATH-15.1/BRC-04 — no simulation surface ever materializes by-reference bytes).
  if (directive.op === "copyIn") {
    proceedPastConflict(tree, directive.copyIn.to, directive.copyIn.conflict, "copyIn");
    return;
  }
  // Exhaustiveness guard (final-verify remediation): an 8th wire op would otherwise
  // compile through this if-chain and silently no-op — mirrors the `_exhaustive: never`
  // idiom `authoring-error.ts`'s `messageFor`/`originFor` switches already use.
  const _exhaustive: never = directive;
  throw new Error(`unhandled directive op: ${(_exhaustive as Directive).op}`);
}

/**
 * Builds a fresh, single-run in-memory transport seeded with the paths an `OpExercise` needs.
 * Every exercise runs its OWN isolated vehicle instance (§4.4c) — no shared state across
 * exercises. `emitted` collects every batch this vehicle's `emit` observed, in order, for the
 * kit's own directive-content assertions.
 */
export function createRunVehicle(seed: Record<string, string>): { client: RunVehicleClient; emitted: Batch[] } {
  const files = new Map<string, string>(Object.entries(seed));
  const tree: VehicleTree = { files, runPaths: new Set() };
  const emitted: Batch[] = [];

  const client: RunVehicleClient = {
    async emit(batch: Batch): Promise<void> {
      emitted.push(batch);
      for (const directive of batch.instructions) {
        applyDirective(tree, directive);
      }
    },
    async read(path: string): Promise<string | undefined> {
      return files.get(path);
    },
    async list(pattern: string, ignore?: readonly string[]): Promise<readonly string[]> {
      return listMatching(files.keys(), pattern, ignore);
    },
    async commit(): Promise<void> {
      // Nothing to promote — this vehicle applies eagerly on emit (no staging/committed
      // distinction; each exercise is a fresh, single-purpose, single-run instance whose
      // only consumer is the kit's own `emitted` inspection, never a "final tree" read).
    },
    async discard(): Promise<void> {
      files.clear();
    },
    // A dialect exercise runs one factory and hosts no child schematic.
    async invoke(): Promise<unknown> {
      throw new InvokeUnavailableError();
    },
  };

  return { client, emitted };
}

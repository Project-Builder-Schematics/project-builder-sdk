# Conformance Corpus — SDK-side Handoff

**From**: `project-builder-engine`, change `sdk-live-conformance` (PC-PROTO-02, live SDK↔engine
conformance). **What the engine needs**: a fixture corpus under `conformance/` at the SDK repo
ROOT, landed on SDK `main`. The engine consumes it via a pinned git submodule and drives each
fixture through the REAL runner (`dist/bin/pbuilder-runner.js`) — the Go harness reads only plain
files (`corpus.json`, `manifest.json`, `seed/`, `expected/`, `schematic/`); it never executes TS.
The factory is executed by the runner itself.

**Priority**: `m1-vehicle` FIRST — it alone unblocks the engine's M1 milestone (handshake + round
trip). The four `m2-*` fixtures can land in a later PR.

**Already landed** (nothing to do): `package.json#engines.bun = "1.3.14"` exact.

---

## On-disk layout

```
conformance/
  corpus.json                # fixture registry (authoritative set)
  <fixture-id>/
    manifest.json            # machine-readable per-fixture contract (schema below)
    factory.ts               # the runner's --factory target — export default, Bun-native TS
    seed/                    # OPTIONAL: files copied into the workspace before the run
    expected/                # OPTIONAL: byte-exact post-run workspace snapshot (positive cases)
    schematic/               # OPTIONAL: producer-format schematic (m1-vehicle + composition only)
      schema.json
      files/<template…>
```

`corpus.json`:

```json
{ "wireSpecVersion": 1, "fixtures": ["m1-vehicle", "m2-modify", "m2-delete", "m2-rename-move", "m2-create-composition"] }
```

List ONLY fixtures that exist — the engine loader is fail-closed: a listed id without a
`manifest.json`, a fixture dir with a `factory.ts` but no manifest, or a manifest whose `id` differs
from its dir name are all HARD failures engine-side, not skips.

## Factory conventions

- `export default` the factory function; the engine builds the pointer
  `file://<abs>/conformance/<id>/factory.ts` with NO `#fragment` (default export). A named export
  needs `"factory": {"module": "factory.ts", "export": "name"}` in the manifest — avoid unless
  necessary.
- Import the SDK via relative source path (e.g. `../../src/index.ts`) — same convention as
  `test/bounded-contexts/authoring/testing/conformance-corpus.ts`. The factory is loaded from SOURCE by Bun; it is NOT part of
  `bun run build` output.
- Factories author REPRESENTABLE ops only: `modify`, `delete`, `rename`, `move`. A wire `create`
  appears exactly once in the whole corpus — as `m2-create-composition`'s deliberate reject probe.
- Exit-code taxonomy (already in `docs/contracts/engine-sdk-wire-spec.md`, EXC-01): `0` success, `1`
  greeting/validation failure, `2` host refusal (`IntentRejectedError`).

## `manifest.json` schema (per fixture)

```json
{
  "id": "<fixture-id>",
  "wireSpecVersion": 1,
  "class": "wire-mutation",                      // handshake | wire-mutation | composition
  "factory": { "module": "factory.ts", "export": null },
  "input": {},                                   // JSON passed as --input to the runner
  "lowering": { "mode": "none" },                // none | schematic (schematicRoot defaults "schematic")
  "cases": [
    {
      "name": "positive",
      "greetingVersion": 1,                      // 1 normal; 2 = engine's greeting-mismatch twin
      "seed": "seed",                            // dir copied into workspace pre-run; null = empty
      "expected": "expected",                    // dir | "zero-effect" | "empty"
      "outcome": { "exitCode": 0, "emitRejectionCode": null, "failedIndex": null, "writtenPaths": [] },
      "transcript": { "callbacks": ["tree.read", "ir.emit", "ir.commit"], "singleCommit": true, "forbidDiscard": true, "emitBeforeCommit": true }
    }
  ]
}
```

The `callbacks` shown above are illustrative only — the real sequence is per-fixture (e.g.
`m2-modify` never does `tree.read`; only `m1-vehicle` reads before writing). Each fixture's own
`manifest.json` is the normative source for its `transcript`.

Notes: negative twins are extra `cases[]` on the SAME fixture, never separate fixtures.
`emitRejectionCode` non-null requires `exitCode: 2`; `failedIndex` is an int only for
directive-level codes (`not-found`, `collision`) and `null` for batch-level ones
(`unrepresentable`).

**ACCEPTED (engine sign-off 2026-07-18, loader support landed engine-side on branch
`sdk-live-conformance/build` @ `17a49ab` — `m2-create-composition/manifest.json` may now be
authored against this schema)**: a `cases[]` entry MAY carry its own
`"factory": { "module": "factory.ts", "export": "<name>" }`, overriding the fixture-level
`factory` for THAT case only. `m2-create-composition` needs this: its `positive` case authors a
`modify` via the DEFAULT export, while `wire-create-reject-twin` must author the raw wire `create`
from a SEPARATE named export (`createRejectProbe`) so both behaviours live in ONE fixture — twins
are cases on the same fixture (never separate fixtures), and branching a single default factory
would pull a `create` path into the positive authoring, muddying the representable-ops-only
quarantine. The engine's Go loader would need to resolve a case-level `factory.export` to a
`file://…/conformance/<id>/factory.ts#<name>` pointer for that case (default export otherwise).
(Origin: SDK-side `conformance-corpus` change, design ADR-0065. The earlier authoring hold is
LIFTED by the acceptance above.)

**Engine loader strictness (effective with the same commit)**: the engine's manifest/corpus
decoding is now STRICT (`DisallowUnknownFields`) — any unknown key at any level (top-level,
`factory`, `lowering`, `cases[]`, `outcome`, `transcript`, `corpus.json`) is a hard failure
engine-side, not ignored. Schema evolution must go through this doc BEFORE a fixture ships a new
key. The corpus-root ambiguity guard is also live: an undeclared directory containing `factory.ts`
or `manifest.json` is fatal; non-fixture stray files (e.g. `collection.json`) and non-fixture dirs
are inert. The same inertness holds one level down, INSIDE a registered fixture's own directory:
`m2-copyin` introduces `assets/`, a package-local in-fixture source directory holding raw bytes
that its factory's `copyIn(from, …)` call reads by path, resolved against the fixture's own
`packageDir` — a NEW fixture-subdir kind alongside `seed/`/`expected/`/`schematic/`. The Go loader
treats unknown files/dirs inside a fixture directory as inert too (owner-confirmed fact 3(c)), so
`assets/` needs ZERO schema changes and is safe for the loader to encounter. Flagged here
explicitly for engine-team awareness. (Origin: design ADR-0073.)

---

## The five fixtures

### 1. `m1-vehicle` — `class: handshake`, `lowering: schematic` ← BUILD THIS FIRST

- **Seed**: none (empty pre-run workspace — required).
- **Schematic**: `schema.json` = `{"schema_version":"1","name":"m1","variables":[]}`;
  `files/out.txt` = `v1`. (The engine's lowering pre-stages this create before spawn.)
- **Factory**: `find("out.txt").read()`, then author a `modify` of `out.txt` with exact content
  `v2`.
- **Cases**:
  - `positive` (greetingVersion 1): exit 0; `expected/out.txt` = `v2`;
    `writtenPaths: ["out.txt"]`; transcript `[tree.read, ir.emit, ir.commit]`.
  - `greeting-mismatch-twin` (greetingVersion 2): exit 1; `expected: "empty"` (zero files);
    empty transcript (zero callbacks). No factory change — the engine flips the greeting.

### 2. `m2-modify` — `class: wire-mutation`, `lowering: none`

- **Seed**: `target.txt` = `orig`, `sibling.txt` = `keep`.
- **Factory**: `modify` of `target.txt`, content `replaced`.
- **Cases**: `positive` (exit 0; `expected/` = `{target.txt: "replaced", sibling.txt: "keep"}`;
  `writtenPaths: ["target.txt"]`); `not-found-twin` (`modify` of `missing.txt` → `not-found`, `failedIndex: 0`,
  exit 2, `zero-effect`).

### 3. `m2-delete` — `class: wire-mutation`, `lowering: none`

- **Seed**: `target.txt` = `gone`, `sibling.txt` = `keep`, `adir/child.txt` = `x`.
- **Factory**: `delete` of `target.txt`.
- **Cases**: `positive` (exit 0; expected = `{sibling.txt, adir/child.txt}`, target absent);
  `not-found-twin` (`missing.txt` → `not-found`, `failedIndex: 0`, exit 2, `zero-effect`);
  `dir-target-twin` (`delete` of `adir` → `unrepresentable`, batch-level / no `failedIndex`,
  exit 2, `zero-effect`).

### 4. `m2-rename-move` — `class: wire-mutation`, `lowering: none`

- **Seed**: `src.txt` = `payload`, `occupied.txt` = `taken`, `adir/child.txt` = `x`.
- **Factory**: `rename` of `src.txt` → `dst.txt` (or the `move` equivalent).
- **Cases**: `positive` (exit 0; expected = `{dst.txt: "payload", occupied.txt: "taken",
  adir/child.txt: "x"}` — src absent AND dst carries src's exact bytes);
  `collision-twin` (destination = existing `occupied.txt`, no conflict strategy → `collision`,
  `failedIndex` present, exit 2, `zero-effect`); `dir-source-twin` (source = `adir` →
  `unrepresentable`, batch-level, exit 2, `zero-effect`).

### 5. `m2-create-composition` — `class: composition`, `lowering: schematic`

- **Seed**: `existing.txt` = `orig`.
- **Schematic**: `schema.json` = `{"schema_version":"1","name":"compose","variables":[]}`;
  `files/generated.txt` = `generated`. (The CREATE half comes from the engine's lowering — the
  factory must NOT author it.)
- **Factory**: `modify` of `existing.txt`, content `composed`.
- **Cases**:
  - `positive`: exit 0; single `ir.commit` flushes both halves; `expected/` =
    `{generated.txt: "generated", existing.txt: "composed"}`; `writtenPaths: ["existing.txt", "generated.txt"]`
    exactly.
  - `wire-create-reject-twin`: the factory emits a RAW `{op: "create", …}` batch entry — authored
    SDK-side (via normal create authoring or `currentContext().session.buffer`; the engine will
    never fabricate this batch) → `unrepresentable`, batch-level / no `failedIndex`, exit 2,
    `zero-effect`.

---

## Delivery checklist

1. `conformance/` at repo root with `corpus.json` + fixture dirs as above (start with
   `corpus.json` listing only `m1-vehicle`; extend the list as each `m2-*` lands).
2. Factories run under the pinned Bun (`engines.bun 1.3.14`); `bun install --frozen-lockfile &&
   bun run build` must stay green — the engine's CI builds the runner from this tree.
3. Land on SDK `main` (normal PR flow). Then tell the engine side: it advances the submodule pin
   (gitlink) to the new SHA and the conformance suite starts exercising the fixtures live.

---

## Addendum 3 — package-local read containment removed (ADR-0077), NOTIFICATION only

**From**: `project-builder-sdk` (2026-07-28). **To**: the engine.
**Re**: `AuthoringReason`/`source-*` reason family, package-local read resolution.
**Status**: NOTIFICATION, non-blocking (owner ruling 10) — the corpus is consumed via a
pinned git submodule; the existing pin stays valid until the engine side chooses to bump
it. No lockstep coordination gate.

The SDK stops deriving and enforcing a package-local containment ceiling
(`package-root-containment`, retired — see
[ADR-0077](../adr/0077-relocate-containment-boundary-out-of-sdk.md)).
`AuthoringReason` narrows from twelve members to eleven: `source-outside-package` is
removed. Every corpus fixture already declares its outcomes without depending on that
reason (verified: `rg -n "source-outside-package" conformance/` returns zero hits), so no
fixture artefact changes as a result of this addendum.

> The SDK no longer disk-canonicalizes or case-folds package-local sources at all — if your
> ceiling re-derivation assumes a case-folded or canonicalized SDK-side value to compare
> against, that assumption no longer holds; and if your re-derivation is itself lexical
> rather than canonicalization-based, in-package symlinks now reach you completely
> unfiltered.
> **Windows forms**: root-relative (`\foo`), UNC (`\\server\share`) and drive-relative
> (`C:foo`) source paths are **not** screened SDK-side — the ruling-5 predicate covers a
> leading `/` and a `C:\`/`C:/` drive-letter form only — and reach you unfiltered.
> `by-reference-copy-wire` REQ-BRC-08's canonical-form hardening must handle them.

**Correction (2026-07-29, owner-attested at reckoning)**: the blockquote above left open
whether an in-package symlink reaching the engine unfiltered is rejected there. It is:
the owner attested first-hand that the engine errors when an apply-time modification is
attempted through a symlink — this is no longer an open question for corpus fixtures
touching the symlink-adjacent path.

No engine-side action is required by this addendum; it is a heads-up ahead of the next
submodule pin bump.

## Addendum 4 — `invoke` in transcripts, and `m3-invoke-unavailable` (A-9, engine #220)

`transcript.callbacks` may now name every reverse-callback method of the wire spec, including
`invoke` (and `tree.list`); the SDK's self-check reads the closed set from
`REVERSE_CALLBACK_METHODS` instead of a list of its own.

`m3-invoke-unavailable` (`class: composition`, `lowering: none`) has one case, `positive`. Its
factory invokes `lib:child` with the inputs `{"mode": "fast"}` and, when the engine answers
`-32004` `invoke not available`, catches the `InvokeUnavailableError` and replaces the seeded
`status.txt` (`pending`) with `invoke not available`. The declared transcript is
`invoke`, `ir.emit`, `ir.commit`, exit 0. Any other reply to the invoke fails the run: a success
would write `invoked`, and every other error is rethrown. It pins the invoke request shape and
the `-32004` mapping until the engine can launch a child (#225); when it can, this case changes
with it.

Engine-side action: the harness must accept `invoke` in a transcript and answer it from the
production seam, which answers `-32004` today.

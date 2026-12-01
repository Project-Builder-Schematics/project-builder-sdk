# Read-ceiling fault signal (SDK half of cli#281)

Objective: report an uncaught `ReadTooLargeError` to the engine in a machine-readable form, and document catching it in an evaluation.
Branch: `feat/read-ceiling-fault` (worktree `project-builder-sdk-worktrees/read-ceiling-fault`, from origin/main). Delivery: `ask-on-risk`. Runner: `bun test`.

## Specs

- **S1** — "When a factory fails because of an uncaught ReadTooLargeError, the runner must report it in a machine-readable form the engine can classify without reading message text (path, size, limit), not only as the stderr runner note; keep the current note text."
- **S2** — "Also document the pattern \"catch ReadTooLargeError in an evaluation and emit your own finding\"."
- **S3** — "The rule change (E-41 amendment with @sdk/@engine/@cli scenarios) is going through architecture [aa833f] (tag v0.26.55 or next); wait for that tag to bind."
- **S4** — "Coordinate the exact runner signal shape with the engine session [90bbbc], which parses it into a typed DeveloperFault (e.g. ReadCeilingExceededError{Path, Size, Limit}); propose the shape to it before building."
- **S5** — "CHANGELOG under the next unreleased minor."

## Tasks

- [x] T1 — S4: agree the signal shape with the engine session. Route: inline (messages). Confirmed L4.
- [x] T2 — S1, S5: emit the agreed signal from the runner, tests, wire-spec, CHANGELOG. Route: inline. Risk: item 3 (runner contract the engine consumes). Commit `80dfcdf`.
- [x] T3 — S2: document the evaluation pattern. Route: inline. Commit `8f8a09d`.
- [ ] T4 — S3: bind the E-41 amendment @sdk scenarios after the architecture tag. Route: inline.

## Log

- **L1** (2026-12-02, orchestrator-2 relaying Daniel): "next item after the 0.25.0 release PR (Daniel decided it in the cli session): the SDK half of cli#281 (https://github.com/Project-Builder-Schematics/project-builder-cli/issues/281). When a factory fails because of an uncaught ReadTooLargeError, the runner must report it in a machine-readable form the engine can classify without reading message text (path, size, limit), not only as the stderr runner note; keep the current note text. Also document the pattern \"catch ReadTooLargeError in an evaluation and emit your own finding\". The rule change (E-41 amendment with @sdk/@engine/@cli scenarios) is going through architecture [aa833f] (tag v0.26.55 or next); wait for that tag to bind. Coordinate the exact runner signal shape with the engine session [90bbbc], which parses it into a typed DeveloperFault (e.g. ReadCeilingExceededError{Path, Size, Limit}); propose the shape to it before building. CHANGELOG under the next unreleased minor. Same working rules; push/PR with Daniel's go-ahead in your session."
- **L2** — Engine constraints (engine session): exit 1/2 → DeveloperError; a stderr line starting `pbuilder-runner: ` forces DeveloperError, last such line → RunnerNote (2 KiB); stderr head-capped at 64 KiB. Proposed `pbuilder-runner-fault: {"kind":"read_ceiling_exceeded","path","size","limit"}`, one line, beside the existing note, exit 1, only for an uncaught ReadTooLargeError, fields passed through from -32007 data. Open: the 64 KiB head cap, or a wire frame.
- **L3** — Sent to engine: accept the line, emitted before the note, never truncated; keep exit 2 (EXC-01, shipped in 0.24.0); stderr over the wire (only post-failure frame is `ir.discard` from Authoring; additive key risk; invoke-child ambiguity); suggested the engine fix the head cap by also keeping the stderr tail, else pin the degrade as a documented fallback. Waiting for its reply.
- **L4** — Engine confirmed (2026-12-02): build as proposed; exit 2 fine; engine takes the last `pbuilder-runner-fault: ` line, keeps it only when JSON parses and kind is known, bounds on its side; engine fixes the 64 KiB hole with a stderr tail ring, so no fallback is pinned; wire spec must carry the line exactly (key order kind, path, size, limit; just before the note).
- **L5** — T2/T3 done. 0.25.0 had merged (#319) before the worktree was cut, so the entry opens `## 0.26.0 (not yet released)`. RED observed on the engine#382 runner test (no fault line), GREEN after; new test: a caught read then a plain Error writes no fault line (exit 4). Fixture takes `{"caught": true}` instead of a second fixture dir. Checks: runner-hosting, golden-ir, read-ceiling, test/docs, manual-publish 309 pass; typecheck clean. Known local failures, same on base: two R-1 runner tests (outside-project naming); REQ-AOD-11.1 and REQ-DLV-01 time out under load, pass alone with a longer timeout.

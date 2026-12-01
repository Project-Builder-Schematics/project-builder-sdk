# Read ceiling (SDK half of engine#382)

Objective: map the engine's `-32007` read-ceiling error to a typed, catchable error and raise the mirrored frame cap to 64 MiB.
Branch: `feat/read-ceiling` (worktree `project-builder-sdk-worktrees/read-ceiling`, from origin/main 6104338). Delivery: `ask-on-risk`. Runner: `bun test`.

## Specs

- **S1** — "Map the new engine wire code -32007 on tree.read (message `read of \"<path>\" exceeds MaxSourceReadBytes (8 MiB): <size> bytes`, data {path, size, limit}) to a typed, exported, catchable error (e.g. ReadTooLargeError {path, size, limit}) in src/acl/irwire/stdio-engine-client.ts read()."
- **S2** — "It must NOT fail the Session (A-10): a factory that catches it continues and its other writes commit; uncaught, the factory fails naming the path and the limit, and nothing is written. Applies to commons and dialect handles (read/inspect/modify)."
- **S3** — "Raise the mirrored wire frame cap BATCH_CAP_BYTES in src/shared-kernel/batch-cap.ts from 4 MiB to 64 MiB (the engine raises MaxMessageBytes to 64 MiB and the per-read cap to 8 MiB in the same change); check everything derived from it (EMIT_BATCH_BUDGET_BYTES, framing, scaffold classify-transport messages, tests/goldens) and docs that state 4 MiB or 1 MiB for reads."
- **S4** — E-41 acceptance (architecture drafting `resource-ceiling.feature`, @sdk scenarios): "a caught read-ceiling error lets the factory create \"report.txt\"; uncaught it fails naming path \"big.txt\" and limit \"8388608\" bytes and \"report.txt\" does not exist". Final step phrases pending from orchestrator-2.
- **S5** — "CHANGELOG under 0.24.0 (not yet released)."
- Constraint — "The engine half is being built by the engine session [90bbbc]; wait for its branch to confirm the wire shape before binding."
- Assumption — uncaught, the typed error keeps today's runner treatment of a refused read: exit code 2 and the engine's message shown unscrubbed (today it arrives as `IntentRejectedError`).
- Assumption — the `ContractFake` (`runFactoryForTest`) enforces the same 8 MiB read limit, as it already mirrors the emit cap.

## Tasks

- [ ] T1 — S3, S5: raise `BATCH_CAP_BYTES` to 64 MiB, its derivations, fitness pins, goldens and docs. Route: inline (shares files with T2). Risk: item 3 (wire contract the engine mirrors).
- [ ] T2 — S1, S2, S5: `ReadTooLargeError`, the `-32007` mapping, the fake's read limit, the dialect `#chain` exemption from A-10, runner classification, docs. Route: inline. Risk: item 3 (public error type, wire code).
- [ ] T3 — S4: bind the E-41 @sdk scenarios after the architecture submodule bump. Route: inline. Blocked: step phrases and engine branch.

## Log

- **L1** (2026-12-01, orchestrator-2 relaying Daniel): "after sdk#311, Daniel's next item for you is the SDK half of engine#382 (https://github.com/Project-Builder-Schematics/project-builder-engine/issues/382), decided today: 1) Map the new engine wire code -32007 on tree.read (message `read of \"<path>\" exceeds MaxSourceReadBytes (8 MiB): <size> bytes`, data {path, size, limit}) to a typed, exported, catchable error (e.g. ReadTooLargeError {path, size, limit}) in src/acl/irwire/stdio-engine-client.ts read(). It must NOT fail the Session (A-10): a factory that catches it continues and its other writes commit; uncaught, the factory fails naming the path and the limit, and nothing is written. Applies to commons and dialect handles (read/inspect/modify). 2) Raise the mirrored wire frame cap BATCH_CAP_BYTES in src/shared-kernel/batch-cap.ts from 4 MiB to 64 MiB (the engine raises MaxMessageBytes to 64 MiB and the per-read cap to 8 MiB in the same change); check everything derived from it (EMIT_BATCH_BUDGET_BYTES, framing, scaffold classify-transport messages, tests/goldens) and docs that state 4 MiB or 1 MiB for reads. Rules: architecture is drafting E-41 (resource-ceiling.feature, @sdk scenarios: a caught read-ceiling error lets the factory create \"report.txt\"; uncaught it fails naming path \"big.txt\" and limit \"8388608\" bytes and \"report.txt\" does not exist). I'll send the final step phrases. The engine half is being built by the engine session [90bbbc]; wait for its branch to confirm the wire shape before binding. CHANGELOG under 0.24.0 (not yet released). Same working rules; push/PR with Daniel's go-ahead in your session."
- **L2** — Map (explorer, origin/main): `read()` throws `IntentRejectedError` for every error code (`stdio-engine-client.ts:305-314`). Dialect `#chain` (`dialect-handle.ts:187-210`) sets `ctx.sessionFailure` on any throw, so a dialect read needs an explicit exemption to satisfy S2. The runner shows an `IntentRejectedError` unscrubbed with exit 2; invoke errors (#302) fall to the scrubbed branch with exit 4. The `ContractFake.read` has no cap. `BATCH_CAP_BYTES` is pinned by fit-34 (literal 4194304 plus the wire-spec doc), fit-32 (forbidden literals), and the cap-boundary goldens (m-11, frame-runner cap-boundary). The text "4 MiB" inline-render limit (`classify-transport.ts:126` and 6 others) may or may not derive from the cap; to check. The 1 MiB Result cap is separate and unchanged; no doc states a 1 MiB read cap.
- **L3** — Engine repo has no branch or PR for #382 yet (checked 2026-12-01).

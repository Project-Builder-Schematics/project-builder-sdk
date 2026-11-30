# Feature: align ContractFake with engine#227 netting

Objective: `runFactoryForTest`'s ContractFake accepts and rejects the same recipes as the engine after engine#227 (PR #363, `feat/net-run-created-destinations`). Branch `feat/fake-netting` from origin/main 59660dc+ (after #293). Delivery: one PR, not merged until a CLI ships engine#363. Runner: `bun test`.

## Specs

- S1 (accepted, last claim wins): "create onto a path the Run created; move or copy onto a path the Run created or deleted; two modifies on one path (so PB-35 is gone); create→delete leaves nothing; move then delete the destination."
- S2 (origin, E-4): "a path has origin `workspace` while it is present and the Run didn't create it, including after a modify or a forced copy/copyIn over it. A default-strategy create, copy or move onto it is still `collision` (E1 / COPY-DST-COLLISION / MOV-DST-DEL). A claim on a path the Run deleted or moved away gives it origin `run`, so delete→create→create is accepted and the last one wins."
- S3 (`not-found`, directive-level): "modify, delete or move of an absent path (never existed, deleted, or moved away); a double delete; a copy whose source is deleted, moved away or absent. COPY-SRC-DIR (directory source) and COPY-SRC-MOVE-DST stay collisions."
- S4 (swap cycle): "a swap cycle between two files, through moves or copies, is refused on the Instruction that closes it (MOV-DST-DEL / COPY-DST-COLLISION), and nothing is written."
- S5: existing behaviour the list does not change stays as is: force (envelope or op) still overwrites; copyIn never materializes bytes; the fake's fork/absorb for invoke children keep working.

Source of truth for details: engine `internal/boundedcontexts/execution/domain/services/stage/executor.go` on `feat/net-run-created-destinations` (claim, land, workspaceOwned, overwriteCycle, readPayload).

## Tasks

- T1 S1-S5 — RED tests in test/bounded-contexts/authoring/testing/netting.test.ts; FAKE-05 idempotent-delete tests rewritten to not-found — inline — done (19 tests; 10 RED on the old fake, 9 pinning kept behaviour)
- T2 S1-S5 — ContractFake: origin tracking, not-found delete, by-reference copies for COPY-SRC-MOVE-DST and the overwrite cycle; header comment; docs/CHANGELOG — inline — done (netting 19/19; testing/application/skeleton/conformance/acl 986 pass, only WPS-07 env; rules:implemented 555/555)

## Log

- L1 (2026-11-30, user via AskUserQuestion): "Ahora, PR sin merge (Recommended)" — implement test-first and open the PR; merge once a CLI ships engine#363.
- L2 (orchestrator-2, final list for engine PR #363): S1–S4 quoted verbatim above. Earlier answers: a delete of a path that never existed is `not-found` (E-3, "absent" = absent from the Staging Tree as it is now); PB-35 does not survive (MOD-TWICE and kin retired).
- L3 (T2): the fake keeps `#tree`/`#deleted` for content and adds `#workspace` (the seed's files, inherited by forks) and `#meta` (per staged path: origin `run`, plus `ref` for a by-reference copy of a workspace file or `movedFrom` for a move of an untouched one), mirroring the engine's claim/land/workspaceOwned/overwriteCycle. Every check runs before any mutation, so a rejected directive changes nothing. fork copies `#workspace` and `#meta`; absorb takes the child's meta. Kept as is: force bypass, copyIn never materializes, self-move success (the engine answers E8 there, a pre-existing difference).
- L4: knock-ons. The `collide` fixture now creates onto a workspace file (two creates of one path net out); its P-IR golden rewritten. REQ-04.2 seeds X before deleting it. FAKE-05 tests now expect `not-found`. `remove`'s JSDoc, the guide and the README said an absent path is not an error; rules E-3 (integrity-and-netting.feature:107, already @status:implemented) reject it, so the docs were already wrong. README's PB-35 gap note rewritten. Bundle `./testing` baseline estimated from the local 1.4.4 delta; CI's 1.3.14 decides.
- L5: full suite 4802 pass / 9 fail; new failure REQ-AEC-04.4 pinned remove() as the non-rejecting verb ("Idempotent"); remove now joins the rejecting verbs and its JSDoc names AuthoringError. Remaining failures are the known environmental ones (FIT-40, FIT-42N x3, fit-52 local Bun, WPS-07 x3).
- L6 (native review, lineage review-aff1f6a1bbd826c2, granted): R3-001 CRITICAL — in a fork, the copy-back restore deleted the staged entry and relied on the seed, which a fork built from the parent view no longer holds, so absorb lost the file. Fixed by staging the restored bytes with `ref` = the path itself; the cycle walk stops there. Two fork/absorb regression tests (RED, then GREEN).
- L7: review approved and acknowledged (authority burned). Advisories taken: the collide golden had lost its error because the golden harness ran the fixture without a seed (R2-005, R3-003), now seeded and regenerated; origin expression extracted to #isRun (R2-001); the nested ternary named (R2-002); #meta documented (R2-003).

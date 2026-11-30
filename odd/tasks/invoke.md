# Invoke (A-9) — SDK side of sdk#94

Objective: a composite schematic's factory invokes a child schematic through the `invoke` reverse callback, per the engine contract on sdk#94 (issuecomment-7265953337, engine #355). Branch `feat/invoke` (worktree `project-builder-sdk-worktrees/invoke`), off origin/main f64a6f1. Delivery: ask-on-risk. Runner: `bun test`.

## Specs

- S1 (rules v0.26.27, A-9): "Before Invoke, the parent Session becomes quiescent: everything pending is flushed, so the child's view of the workspace includes the parent's edits and the parent's later full-content write can never overwrite the child's work. After Invoke returns, the parent Session starts a new epoch: on its next op each handle from an older epoch re-reads its file, compares it with the content it last knew and re-parses only if it changed. Only handles used again pay a read."
- S2 (A-9): "A child fails for one of six causes, and for no other: an exception from its factory (`exception`), an invalid input (`invalid input`), an invalid Result (`invalid Result`, A-14), a runner guard (`runner guard`), an Instruction rejection its factory did not handle (`Instruction rejected`, E-3), or returning while an invoke it made is still running (`invoke still running`). A failed child's Frame and its edits are discarded (#1 Decision 7), and the parent receives a typed child-failed error naming the child and the cause instead of a Result, never both."
- S3 (A-9): "The runner sets no time limit on a running child: a child runs until it ends, inside the same Run as its parent. Unhandled, it fails the parent; recovered with `try`/`catch`, the parent's Session is not poisoned." Contract: "The runner must not time out an invoke: it waits for the reply however long the child runs."
- S4 (contract, wire): request params `{name, inputs}`: "`name` yes, the child's qualified name, `collection:schematic`"; "`inputs` no, the child's input values, a JSON object passed on opaque; `{}` when absent". Keys match exactly. Reply: `{"result": <the Result>}` for a Result, `{"result": null}` for a declared null, `{}` for no Result; "only the presence of the `result` key tells a declared `null` from no Result at all."
- S5 (contract, errors): `-32602` invalid params; `-32002` `undeclared collection` `{"collection": "<name>"}` ("the parent's own error"); `-32003` `child failed` `{"child", "cause", "message"}` with cause one of `exception`, `invalid-input`, `invalid-result`, `runner-guard`, `instruction-rejected`, `invoke-still-running`; `-32004` `invoke not available` (also an older engine's `-32601`); `-32000` `invoke failed` / `composition not wired`.
- S6 (contract): "While a child runs, its parent is suspended ... The parent's `ir.emit` is refused with `-32001` `"child running"` and `data` `{"emitRejectionCode": "child-running", "appliedCount": 0}`, with no `failedIndex`".
- S7 (CA-5, rules v0.26.27): "an invoke of an undeclared collection is its own typed error, never child-failed; the parent can catch it" — scenario "An invoke of an undeclared collection is an error the parent can recover from" (@engine only); the SDK side is the typed error.
- S8 (rules): the @sdk scenarios of bounded-contexts/authoring/rules/invoke.feature (rule A-9) pass in `rules:designed`.
- S9 (orchestrator-2, relayed): "A conformance corpus case for invoke from your side would let the engine close #220's conformance criterion once the engine bumps its submodule."
- S10: bump the rules submodule to v0.26.27; `rules:implemented` stays green.

## Tasks

- T1 S10 — rules pin v0.26.27, keep rules:implemented green — inline — done (rules:implemented 555/555)
- T2 S3,S4,S5,S6 — wire: `invoke` in StdioEngineClient and the closed method set, no timeout, error taxonomy, `child-running` emit code; wire spec doc — inline — done (stdio client 52/52, RED first: the error module did not exist)
- T3 S1,S2,S3,S7 — authoring: `invoke(name, inputs?)` verb, EngineClient port member, Session flush + epoch re-read, typed errors; docs — inline — pending
- T4 S2,S8 — testing: `runFactoryForTest` hosts child schematics (fork, fast-forward, discard, causes) — inline — pending
- T5 S8 — acceptance steps for invoke.feature's @sdk scenarios — inline — pending
- T6 S9 — conformance corpus case for invoke, option (a): the parent invokes, catches invoke-not-available, creates a file; transcript invoke → ir.emit → ir.commit, exit 0 — inline — pending

## Log

- L1 (2026-11-30, user via AskUserQuestion): "Sí, arrancá" — implement the SDK side of invoke test-first and add the corpus case; open a PR, no merge.
- L2 (orchestrator-2): "Daniel gave the go-ahead, so you can start the SDK side of invoke (sdk#94) against the contract on sdk#94 (issuecomment-7265953337), which shipped in engine #355 (merged as 225dd32). Production engines still answer every invoke with -32004 until #225; the real child launch is engine D3 (in progress on feat/invoke-launch). A conformance corpus case for invoke from your side would let the engine close #220's conformance criterion once the engine bumps its submodule. Push, PR and merge stay Daniel's decisions."
- L3 (map): no `invoke` exists in src/. Template is glob/`tree.list` (b0b6ad2). There is no epoch concept: freshness is `Session.versionOf(path)` bumped only by `buffer()`; `#reparse()` never compares content. `runFactoryForTest` cannot host children. No invoke steps are bound; PENDING_FEATURES is empty.
- Risk: item 3, a new required `EngineClient` member is breaking for implementers (as `list` was in 0.20.0).
- Forecast: about 1000-1400 authored changed lines; over 400, so a chain strategy is asked at publish time.
- Route: all tasks inline; no writer trigger (one sequential feature, each task depends on the previous).
- L4 (orchestrator-2): "ship (a) now. It closes #220's criterion ("invoke is part of the wire contract and covered by the conformance harness"), because it pins the request shape and an error mapping end to end through the real engine." Case (b), a real child round trip, waits for engine #225 or a conformance-seam resolver (engine D4). Orchestrator-2 teaches the engine harness about invoke when it bumps the submodule, and wants the corpus commit once merged.
- L5 (T2): the typed errors live in domain/valueobjects/invoke-error.ts; the child-failure field is `reason`, not `cause`, so it does not shadow `Error.cause` and matches `AuthoringError.reason`. `child-running` is not added to the SDK's emit allowlist: the serial chain never emits while an invoke is pending, and an unknown code already degrades to `unknown` (pinned by a test). Fakes without children (ContractFake, the run vehicle) reject invoke with InvokeUnavailableError until T4. run-context.test.ts times out at bun's 5 s default locally and passes with a longer timeout.

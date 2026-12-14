# Go dialect round 3, batch P2: argument kinds, addStatement, composite literals, more declarations

Objective: widen `@pbuilder/sdk/go` with batch P2. Rules first in architecture (A-249..A-257, each push to main after Daniel's OK), then SDK branch `feat/go-dialect-p2` from SDK main (rebased onto 218a4e8e, 0.46.0). Delivery: an SDK PR and a docs PR (EN+ES), with the version by merge order after PHP's 0.44.0. Retag only when every earlier SDK PR is merged, coordinating the order with arch-1. Merging and the npm publish are Daniel's; the publish waits for P3. Test runner: `bun test`, `rules:designed`, `rules:implemented`.

## Specs

- S1 (#4, shared contract) "every element of `calls()` `args` (today a ReadValue) gains `kind`, using the same enum and the same syntax-based rules as getAssignments' value.kind. Every existing field stays. Calls scenarios pinned to exact JSON follow option A: amend them, move them to designed, retag them at landing."
- S2 (#18) "op `addStatement(funcOrMethod, source, { position: "start" | "end" | "beforeReturn" })`. The source must parse as statements, and the output stays gofmt-clean. Idempotent when an identical statement already sits at that position."
- S3 (#19) "query for composite literals: type, the keyed fields with their values, and line. This covers `http.Client{}` without Timeout, so it is separate from getAssignments."
- S4 (#20) "getDeclarations covers types declared inside functions, defined types like `type ID int`, and aliases, all additive."
- S5 (#21) "grammar: check whether a tree-sitter-go release supports generic methods and `new(value)` and loads under web-tree-sitter 0.27.2. If none does, report that and stop on this item."
- S6 Process: "Process as in P1: rules first (ask Daniel before each push to main), then the SDK branch from main, RED→GREEN, and the guides. Versions follow merge order after PHP's 0.44.0. Retag only when you're about to open your SDK PR and every earlier SDK PR is merged; coordinate the order with arch-1 directly if you're both ready. When the P2 PRs are open with green CI, report and STOP until I send the next order."

## Tasks

| ID | Specs | Route | Status | Evidence |
|---|---|---|---|---|
| T0 | S5 | parent, inline | done: stopped, no release supports it (see L2) | |
| T1 | S1-S4 rules | delegated writer (context backstop) | done: A-249..A-252 designed; A-212/A-213/A-247/A-248 calls scenarios moved back to designed; rules:check, narrative:check, bun test 101/0, gofmt clean; pushed with Daniel's OK | architecture cd194d8 |
| T2 | S1-S4 SDK, guides | delegated writer (context backstop) | done: rules:implemented 1113/0 against the local retag, Go unit tests 249/0, typecheck 0, full suite with only the known failures | a83d4f69, ec4919bf, 35de9249 |
| T3 | S6 retag, version, PRs, docs EN+ES | parent; docs writer delegated | done: architecture a75697f (v0.26.148); SDK #388 merged d3c8230a (0.47.0); docs #102 merged ea65d966 | e1fb4e96 |

## Log

- L1 (2026-12-14, peer relaying Daniel): "Daniel's order: start Go P2 now. Scope is exactly #4, #18, #19, #20 and #21 from my earlier P2 list. Rule IDs: the rest of your block, A-249..A-257. If you need more, ask me." (Items quoted in S1-S6.)
- L2 (2026-12-14): S5 was checked and the item is stopped. tree-sitter-go's latest release is v0.25.0 (2025-08-29), the one the SDK already ships; master has only CI commits after it. Support exists only in open pull requests: #198 (type parameters on methods, Go 1.27), #193 and #202 (`new(expr)`, Go 1.26). Issue #200 is open as well. A probe with the shipped grammar: `new(int)` parses; `new(42)`, `new(f())`, `new(x + 1)`, `new("s")` and `func (s *S) Map[U any](...)` all parse with ERROR nodes, so the dialect rejects those files. No release supports either feature, so nothing changes.
- L3 (2026-12-14): the T1 writer's decisions, all stated in the rules:
  - Args: a spread argument takes the kind of its expression.
  - addStatement: `Name` names a function and `Type.Name` a method. The default position is `end`. `beforeReturn` targets only a final top-level return and rejects when there is none. A comment above the target stays with it.
  - getCompositeLiterals: returns `{ type, qualified, fields, positional, line, column }`. `qualified` resolves as A-247 does. `&T{}` reads as `T`. An elided type takes the element type. Positional elements are counted.
  - getDeclarations: gains kinds `type` and `alias` with a `type` field. Local types carry `local: true` and `function`.
  The first push was rejected because Python P2 (48f669d) had landed. After a rebase, the spread rule was aligned with Python on the peer's request: a spread argument is `other`. Daniel approved the push again; architecture main is cd194d8.
- L4 (2026-12-15): the T2 writer was cut off by a network error and resumed with its context. The branch was rebased onto SDK main d801b459 (0.43.0 Python, 0.44.0 PHP), and the gitlink resolved to cd194d8, which contains main's e403acf. The 34 rules:implemented failures came from the old base; on the new base rules:implemented is 985/0, no Go scenario fails in rules:designed, Go unit tests 247/0 and typecheck 0. fit-14 got the two statements.ts dist entries, and the fit-52 `./go` entry is 47687 B, measured under Bun 1.3.14. arch-2 retagged PHP P2 as v0.26.146 (f4dd072), so its SDK PR lands first as 0.45.0, and Go takes the next version after it merges.
- L5 (2026-12-15): full bun test on the rebased branch is 6416 pass, 9 fail, all known: the 7 environmental failures, fit-52 under Bun 1.4.4, and the pin test, which waits for the retag tag.
- L6 (2026-12-15, peer relaying Daniel): "Daniel now authorizes the sessions to merge their own P2 PRs to main, in this order: PHP (0.45.0), then Python (0.46.0), then Go (0.47.0). Finish your SDK work, then wait for arch-1's merge report. After that, retag on top of Python's tag (ask Daniel before that architecture push, as usual), rebase onto SDK main, bump to 0.47.0, and open the SDK and docs PRs. Once the SDK CI is fully green, merge both yourself and tell me the merge commit. #21 stays out of scope. Don't publish to npm; that waits for P3. After merging, stop and wait for the next order." The merge authorization came through a peer, so I confirm it with Daniel directly before merging.
- L7 (2026-12-15): Daniel granted the native review of 218a4e8e..HEAD (reliability and readability lenses) and approved push, PRs and the merge of both PRs once the SDK CI is green.
  - R3-001 (CRITICAL): addStatement indented twice when a line opened `(` and `{` together (`mux.HandleFunc("/x", func(...) {`) and left `})` one level deep. Fixed with RED first: gofmt indents once per row of open brackets, and a closer at the start of a line drops its whole row. Seven layouts were checked against real gofmt, all clean. Commit 35de9249; the targeted validator APPROVED it and the authority was acknowledged.
  - Also fixed: the getCompositeLiterals example now imports `time` (R2-004, guide and docs site, with lines re-run through the SDK); the guide no longer names `interpolated` for argument kinds (R2-003); this tracker was refreshed (R2-001).
  - R3-004: generic and array literals (`pkg.List[int]{}`, `Set[T]{}`, `[3]int{...}`, `[...]int{...}`) were probed and read without a throw.
  - Follow-ups: R3-002 (`a(); return nil` on one line puts a beforeReturn insertion before `a()` and breaks idempotence) and R3-003 (a block comment on the row of the closing brace makes `end` write after the brace). Both inputs are outside gofmt's layout, which A-207 assumes. R2-002 (`readers` naming) was skipped as a suggestion.
- L8 (2026-12-15): SDK #388 CI was all green (Test/typecheck/build, Architecture rules, CodeQL, Analyze). Merged as d3c8230a, and docs #102 as ea65d966, with Daniel's direct confirmation. No npm publish. P2 is closed; waiting for the next order.

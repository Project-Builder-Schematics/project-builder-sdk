# Go dialect round 3, batch P2: argument kinds, addStatement, composite literals, more declarations

Objective: widen `@pbuilder/sdk/go` with batch P2. Rules first in architecture (A-249..A-257, each push to main after Daniel's OK), then SDK branch `feat/go-dialect-p2` from SDK main (0.42.0 plus whatever has merged since). Delivery: an SDK PR and a docs PR (EN+ES), with the version by merge order after PHP's 0.44.0. Retag only when every earlier SDK PR is merged, coordinating the order with arch-1. Merging and the npm publish are Daniel's; the publish waits for P3. Test runner: `bun test`, `rules:designed`, `rules:implemented`.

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
| T1 | S1-S4 rules | delegated writer (context backstop) | pending | |
| T2 | S1-S4 SDK, guides | delegated writer after T1 | pending | |
| T3 | S6 retag, version, PRs, docs EN+ES | parent; docs writer | pending | |

## Log

- L1 (2026-12-14, peer relaying Daniel): "Daniel's order: start Go P2 now. Scope is exactly #4, #18, #19, #20 and #21 from my earlier P2 list. Rule IDs: the rest of your block, A-249..A-257. If you need more, ask me." (Items quoted in S1-S6.)
- L2 (2026-12-14): S5 was checked and the item is stopped. tree-sitter-go's latest release is v0.25.0 (2025-08-29), the one the SDK already ships; master has only CI commits after it. Support exists only in open pull requests: #198 (type parameters on methods, Go 1.27), #193 and #202 (`new(expr)`, Go 1.26). Issue #200 is open as well. A probe with the shipped grammar: `new(int)` parses; `new(42)`, `new(f())`, `new(x + 1)`, `new("s")` and `func (s *S) Map[U any](...)` all parse with ERROR nodes, so the dialect rejects those files. No release supports either feature, so nothing changes.

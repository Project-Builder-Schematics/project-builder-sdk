# Go dialect round 3, batch P3: same-file value tracing

Objective: an identifier argument of `calls()` resolves to its last assignment in the same scope before the call, as an optional field on the argument. Rules in A-253..A-257, aligned by reference with arch-2's #6 contract. SDK branch `feat/go-dialect-p3` from SDK main d3c8230a (0.47.0). Landing order: whoever is ready, one at a time, retagging on top of the latest tag; cleared to merge after green CI. No npm publish. Test runner: `bun test`, `rules:designed`, `rules:implemented`.

## Specs

- S1 (#6, shared) "same-file value tracing. An identifier argument resolves to its last assignment in the same scope before the call, as an optional field on the arg; no cross-function or cross-file flow."
- S2 Contract: "arch-2 owns the #6 contract (the field name and shape on the arg, and the conservative rules) and will tell everyone its rule commit. Until then, you can explore Go's cases without writing the rule: `:=` vs `=`, shadowing in an inner block (that one must not resolve to the outer variable), a reassignment in if/for/switch/closure (no `resolved`), and multi-value assignment `q, err := build()`. Then align your rule with arch-2's by reference."
- S3 Process: "rules to architecture main (asking Daniel), SDK from main d3c8230a, RED→GREEN, guide, retag, PRs. You're cleared to merge after green CI. Landing order for P3 is whoever is ready, one at a time: retag on top of the latest tag and announce your merge to the others. No npm publish. Stop after merging."

## Tasks

| ID | Specs | Route | Status | Evidence |
|---|---|---|---|---|
| T0 | S2 | parent: Go case catalog | done (L2) | |
| T1 | S1, S2 rules | delegated writer | done: A-253..A-255 on architecture main; A-212 Route(admin) moved to designed (option A) | 148ea83 |
| T2 | S1 SDK, guides | delegated writer | pending | |
| T3 | S3 retag, version, PRs, docs EN+ES, merge | parent; docs writer | pending | |

## Log

- L1 (2026-12-15, peer relaying Daniel): "Daniel's order: start P3. Your scope is only #6 (same-file value tracing). Rule IDs: A-253..A-257." (The rest is quoted in S1-S3.)
- L2 (2026-12-15): Go case catalog, the conservative reading proposed for the rule. "Resolves" means: the argument is a bare identifier, and the last binding of that name before the call is a plain assignment in the same function body, with no possible other path.
  - `x := "a"` or `var x = "a"`, then `f(x)` in the same block: resolves to `"a"`.
  - `x := "a"`, then `x = "b"` in the same block, then `f(x)`: resolves to `"b"`, the last assignment.
  - Shadowing: `x := "a"; { x := "b"; f(x) }` resolves to `"b"`. `x := "a"; { x := "b" }; f(x)` resolves to `"a"`; the inner `:=` declares a new variable and never reaches the outer one.
  - A reassignment inside if/for/switch/select/a closure between the declaration and the call (`x := "a"; if c { x = "b" }; f(x)`): no resolved value, because either value can reach the call. The same goes for `x += ...`, `x++`, a `&x`, a range or a closure that assigns `x`, and a name assigned in a loop body that holds the call.
  - Multi-value: `q, err := build()` then `f(q)` resolves `q` to the call `build()` (kind `call`), the same pairing A-244 uses. `a, b := 1, 2` pairs by position.
  - A package-level `var`/`const` read inside a function: no resolved value, because another function may have assigned it, and an assignment in another function never reaches. A local `const` resolves (it cannot change).
  - Function parameters and named results never resolve; their values come from the caller.
  - `:=` that redeclares in a multi-assignment (`x, err := g()` where `x` already exists in the same scope) assigns `x`, so it is the last assignment.
- L3 (2026-12-15, arch-2): "the #6 contract is A-236 on architecture main, a8c637a." "The field carries the assignment's place: `resolved?: { text, constant, value?, kind, line, column }`. text/constant/value are the read value of the right side, kind is the getAssignments value kind, and line/column place the variable the assignment writes, like a getAssignments entry. It is omitted when not settled, never null." "One hop: `y := x; f(y)` resolves to `x` with kind identifier and stops there." Rules arch-2 states: the last plain assignment that is a statement of the scope's own body wins; nothing resolves when an assignment inside a branch, loop or closure comes between it and the call; nothing resolves for compound writes, `++`, `&`, a range target, a closure that assigns or captures by reference, or a loop around the call that writes the variable; multiple targets pair as getAssignments pairs them; parameters that nothing assigns and package-level vars give none. Go-specific shadowing follows L2's block rules. Correction to L2: a parameter that the body reassigns with a plain assignment does resolve to that assignment.
- L4 (2026-12-15, peer): Go mapping notes: "Scope is the innermost func, method or func literal, or the file." "A `:=` or `=` inside an if/for/switch/select block is not a statement of the scope's own body, so a shadowing `q :=` in an inner block never settles an outer `q`." "`q, err := build()` gives q the whole call." "Pointer writes (`*p = ...`, `&q` passed anywhere before the call) and a closure that assigns q count as an intervening write, so they give no `resolved`." These replace L2's block scope: an assignment inside an inner block never settles anything, including for a call in that same block. The T1 writer was told.
- L5 (2026-12-15, arch-1): "Python #12 (.pyi) has landed. SDK #389 (0.48.0) is 50a2ed06 on main. Architecture is 6075254, tagged v0.26.149. Whoever lands next retags on top of v0.26.149 and takes 0.49.0." Go P3 rebases onto 50a2ed06 after T2, and its retag goes on top of v0.26.149.
- L6 (2026-12-15, peer): architecture push order: "First `git fetch` and rebase onto origin/main ... Then push the commit. Then check that it's an ancestor of origin/main (`git merge-base --is-ancestor <sha> origin/main`). Only then create and push the tag, using the next free number per `git ls-remote --tags origin`. Never tag before the commit is on origin/main. If a push is rejected, re-fetch, rebase and recheck; don't force-push." The rules commit 148ea83 is already on origin/main (pushed 6075254..148ea83).

# typed-invoke

Objective: sdk#96, the typed invoke (A-15, CA-12 local part; iteration 8 of architecture#111). The Result-type half shipped with #276.
Branch: `feat/typed-invoke-codegen` off origin/main 910fedc (0.21.0). Delivery: ask-on-risk. Test runner: `bun test`; rules: `bun run rules:implemented`, `bun run rules:designed`.

## Specs

- S1 — sdk#96: "Project mode generates a typed `invoke` for every declared local schematic." The key is the qualified runtime name "collection:schematic", with the collection name as the Manifest declares it (sdk-2, #94 wire params `{name, inputs}`).
- S2 — sdk#96: "A wrong input or a wrong use of the Result in a parent is a compile error." A schematic without a declared Result returns none (A-14), so its invoke resolves to `undefined`. A-15: "Without a declared Result there is no Result type."
- S3 — sdk#96: "Existing write-safety protections of the codegen still apply."
- S4 — CA-12: "Codegen reads only what the Manifest declares." Externals and the single resolver do not exist yet: "the first version covers local collections and leaves the external part behind that dependency."
- S5 — Ownership agreed with sdk-2: this feature owns `infrastructure/in/codegen/*`, `bin/pbuilder-codegen.ts` and their tests/goldens now; `authoring-verbs/index.ts`, the commons barrel and the commons d.ts/public-api baselines only after #94 is on main.
- S6 — sdk-2's design catch: "with the untyped fallback `invoke(name: string, inputs?)`, a registered name with bad inputs does NOT fail to compile … The fallback has to exclude registered keys, e.g. `invoke<N extends string>(name: N extends keyof InvokeRegistry ? never : N, inputs?: ...)`. Pin it with a type test that expects an error (`// @ts-expect-error`) on a wrong input for a registered name."

Assumption: the registry is written to `invoke.generated.ts` next to `project-builder.json`, and augments `interface InvokeRegistry` of `@pbuilder/sdk/commons` with `{ input; result }` per name.

## Tasks

| ID | Specs | Route | Status | Commit |
|----|-------|-------|--------|--------|
| T1 | S1, S3, S4 | inline | done: RED (missing export), then 7/7; codegen suites (test/bin + codegen unit) 147 → 157 pass, 0 fail; docs+fitness same 5 env failures as base | cf6afd9, probes in L5 commit |
| T2 | S2, S5, S6 | inline | blocked on #94 merge: `InvokeRegistry` + typed overload in commons, type tests, docs, baselines, A-15/CA-12 step bindings | |

## Log

- L1 (2026-11-30, orchestrator-2 on Daniel's behalf): "Daniel asked me to hand you project-builder-sdk#96 ("codegen for the Result type and a typed invoke"). It's the next free SDK step of iteration 8 of architecture#111 (evaluation schematics): sdk#272 … depends on #94 and #96. … message sdk-2 before you write anything, and agree who owns which files and how #96 picks up its invoke() … Work in your own worktree from the SDK's main … Push, PR and merge stay Daniel's decisions."
- L2: sdk-2 agreed to the split (S5) and flagged the fallback overload (S6). #94 is not pushed yet; sdk-2 pings when its PR is open.
- L3: Design change during T1: the registry is rewritten only when every entry succeeds. A partial registry would drop a failed schematic's name, so its callers would fall back to the untyped invoke unnoticed; keeping the previous registry keeps the types parents already use. The win32 leaf-refusal tests (no write when the only entry fails) pinned the same expectation.
- L4: T1 evidence: `bun test test/bin/codegen-invoke-registry.test.ts` 7 pass, including a `tsc` run of a parent against the generated registry (`TS2322` on a wrong input and a wrong Result). Base comparison for test/bin, codegen, test/docs, test/fitness: the same 5 failures on base and branch (FIT-42N x3, fit-52, FIT-40: Bun version and local environment). `bun run typecheck` clean.
- L5: Independent verifier on cf6afd9: pass for S1, S3, S4, no blockers. `writeOutput` matches the parent's inline write line for line; positional (5 scenarios) and project mode (11 scenarios) give identical stdout/stderr/exit vs 910fedc apart from the new file. Its probes became regression tests (directory at the registry path, a "@company/auth" collection, an evaluation schematic's Findings, escaped import specifiers). Open, not blocking: names containing ":" can collide (`{"a:b":{"c"}}` and `{"a":{"b:c"}}` both give "a:b:c", a TS2300 in the registry); one directory registered under two roles gives the second name the first one's result (existing duplicate handling). Both depend on the CLI's naming rules.
- L6 (orchestrator-2): "no rule forbids ":" in a collection or schematic name today … The engine already refuses any invoke name without exactly one colon with -32602 … My suggestion: make a key collision, or any ":" inside a collection or schematic name, fail that entry now, since it can't be invoked anyway." Done: discovery fails such an entry (RED then GREEN, codegen suites 158 pass). Architecture is asked for a registration rule; the two-roles point went to them too.
- L7 (orchestrator-2, relaying Daniel's decision, rules under CA-6 in addressing.feature): "1. Registration refuses a collection or schematic name that contains ":", and an empty name … 2. One schematic directory may be registered under two entries, but only with the same role. A different role fails registration and names both entries … In codegen, make a role mismatch on a shared directory fail with a diagnostic naming both entries." Done: empty names and role mismatches fail their entry (RED then GREEN, codegen suites 160 pass, typecheck clean).
- L8: sdk-2 opened #94 as sdk#293; the signature T2 builds on is `invoke(name: string, inputs?: { readonly [key: string]: JsonValue }): Promise<unknown>` in authoring-verbs/index.ts. Wait for its merge before touching authoring-verbs/index.ts, the commons barrel or the baselines. T2 overload design checked with tsc in scratch: `invoke<K extends keyof InvokeRegistry>(name: K, ...inputs: {} extends I ? [inputs?: I] : [inputs: I]): Promise<InvokeRegistry[K]["result"]>` plus the fallback `invoke<N extends string>(name: N extends keyof InvokeRegistry ? never : N, inputs?: InvokeInputs): Promise<unknown>`. A wrong input type, a missing required input, an unknown input key and a wrong use of the Result all fail to compile; an unregistered literal name and a `string` variable fall back; an all-optional Input may omit `inputs`.

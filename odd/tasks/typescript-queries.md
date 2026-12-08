# TypeScript and React queries (architecture v0.26.100, batch 1 of Discussion #258)

Objective: implement A-54 and A-139 to A-144 and bind their scenarios. Branch `feat/typescript-queries`. Delivery: ask-on-risk. Runner: `bun test <path>`, `bun run rules:implemented`, `bun run rules:designed`.

## Specs

- S1 (A-54) The TypeScript dialect opens `.ts`, `.mts`, `.cts`, `.js`, `.mjs` and `.cjs` and rejects `.tsx` and `.jsx`. `.js/.mjs/.cjs` parse as JavaScript. Assumption, to be written into A-54: they refuse the ops that write type syntax, as `.jsx` does under A-73.
- S2 (A-139, A-140) Queries return plain JSON data with 1-based `line`/`column`, in walk order (enclosing first), `[]` on no match. Read value `{ text, constant, value?, properties?, spread? }`, properties one level deep. Constant and resolution as A-140 defines them (the asvs-pack `resolve`/`fixed` definition).
- S3 (A-141) `calls(callee?)`: call and `new` expressions whose callee text equals `callee`; with no argument, every one.
- S4 (A-142) `assignments(property)`: assignments whose left side is a property access of that name, any assignment operator; `{ target, operator, line, column, value }`.
- S5 (A-143) `getImports()`: `{ from, typeOnly, line, column, bindings: [{ kind, name, local }] }`.
- S6 (A-144) React `jsxAttributes(name)`: `{ element, line, column, value? }`; spread attributes not returned.
- S7 Steps: `the query returned the JSON:` and `the query returned "{value}" at the path "{path}"`; architecture pin moves to `v0.26.100`.
- S8 Surface: ops-exact-set tests, public API snapshot, d.ts baselines, README and guides list the new queries.

## Tasks

| ID | Specs | Route | Status | Commit |
|---|---|---|---|---|
| T1 | S1, S7 | inline | done: TS dialect tests 547 pass | 53888cd |
| T2 | S2-S6 | delegated writer (context backstop) | done: dialect tests 1034 pass; rules:implemented 614/614 with T4 retags copied in | cfae452 |
| T3 | S8 | delegated writer (context backstop) | done: fitness+docs only env failures (FIT-42N x3, FIT-40, fit-52 local Bun); fit-03 budget 32768->40960 | (T3 commit) |
| T4 | all | architecture PR: A-54 text for `.js` type-syntax ops, retag implemented, SDK floor | done: architecture #262 merged, tag v0.26.101, pin moved, floor 614, rules:implemented 614/614 | (pin commit) |

## Log

- L1 (2026-12-08): "si dale, tag y arrancá con el SDK"
- L2: A-54 as merged says every op acts the same on every extension; `addTypeImport` on `.js` would write type syntax. Following A-73, the JS family refuses those ops; A-54's text is fixed in T4.

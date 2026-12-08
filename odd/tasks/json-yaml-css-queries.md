# JSON, YAML and CSS queries (architecture v0.26.106, batch 4 of Discussion #258)

Objective: implement A-158 to A-160 and bind their scenarios. Branch `feat/json-yaml-css-queries`. Delivery: ask-on-risk; one SDK release after this batch. Runner: `bun test <path>`, `bun run rules:implemented`.

## Specs

- S1 (A-158) JSON `getValue(path)`.
- S2 (A-159) YAML `getValue(path, { document })`.
- S3 (A-160) CSS `getRules()`.
- S4 Surface: op-set tests, public API snapshot, d.ts baselines, package surface and bundle size baselines, guides, README.

## Tasks

| ID | Specs | Route | Status | Commit |
|---|---|---|---|---|
| T1 | S1 | delegated writer (parallel, disjoint surfaces) | done: 97 json tests pass, RED observed | (T1-T4 commit) |
| T2 | S2 | delegated writer (parallel, disjoint surfaces) | done: 135 yaml tests pass | (T1-T4 commit) |
| T3 | S3 | delegated writer (parallel, disjoint surfaces) | done: 75 css tests pass | (T1-T4 commit) |
| T4 | S4 | inline: shared baselines and README | done: fit-50, FIT-14, FIT-04, docs pass; fit-52 measured with Bun 1.3.14 | (T1-T4 commit) |
| T5 | all | architecture PR: retag implemented; SDK pin and floor | pending | |

## Log

- L1 (2026-12-08): "Si dale" (start batch 4)
- L2: architecture #267 merged, tag v0.26.106.
- L3: rules:implemented 637/637 with T5 retags; the YAML document outline needed a numeric expectation, fixed in the retag PR.

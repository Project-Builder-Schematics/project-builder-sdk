# C#, ASP.NET and MSBuild queries (architecture v0.26.104, batch 3 of Discussion #258)

Objective: implement A-150 to A-157 and bind their scenarios. Branch `feat/csharp-msbuild-queries`. Delivery: ask-on-risk; no release until batch 4 lands. Runner: `bun test <path>`, `bun run rules:implemented`.

## Specs

- S1 (A-150, A-151) C# read value, constant resolution and `calls(callee?)`.
- S2 (A-152, A-153) C# `getUsings()` and `getTypes()`.
- S3 (A-154) ASP.NET `getServices()`, plus the C# queries on the aspnet dialect.
- S4 (A-155 to A-157) MSBuild `getProjectReferences()`, `getPackageReferences()`, `getProjects()`.
- S5 Surface: op-set tests, public API snapshot, d.ts baselines, package surface and bundle size baselines, guides, README.

## Tasks

| ID | Specs | Route | Status | Commit |
|---|---|---|---|---|
| T1 | S1-S3 | delegated writer (parallel with T2, disjoint surfaces) | done: 137 dialect tests pass | 8f50436 |
| T2 | S4 | delegated writer (parallel with T1, disjoint surfaces) | done: 84 dialect tests pass | 8f50436 |
| T3 | S5 | inline: shared baselines and README after T1 and T2 | done: fit-50, FIT-14, FIT-04, docs pass; fit-52 measured with Bun 1.3.14 | 8f50436 |
| T4 | all | architecture PR: retag implemented; SDK pin and floor | done: architecture #266 merged, tag v0.26.105, pin moved, floor 626, rules:implemented 626/626 | (pin commit) |

## Log

- L1 (2026-12-08): "SI dale arranca con el batch 3"
- L2: architecture #265 merged, tag v0.26.104.
- L3: rules:implemented 626/626 with T4 retags copied into the submodule. Writers skipped observing RED; tests mirror every scenario.

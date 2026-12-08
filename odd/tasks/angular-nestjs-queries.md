# NestJS and Angular queries (architecture v0.26.102, batch 2 of Discussion #258)

Objective: implement A-145 to A-149 and bind their scenarios. Branch `feat/angular-nestjs-queries`. Delivery: ask-on-risk; no release until batches 3 and 4 land. Runner: `bun test <path>`, `bun run rules:implemented`.

## Specs

- S1 (A-145) NestJS `getModules()`: every top-level `@Module` class with `providers`, `controllers`, `imports`, `exports`; list elements are read values plus `line`/`column`.
- S2 (A-146) Angular `getMetadata()`: every `@Component` (`imports`, `providers`) and `@NgModule` (adds `declarations`, `exports`, `bootstrap`).
- S3 (A-147) Angular `getRootProviders()`: `ApplicationConfig` variables and inline `bootstrapApplication` configs.
- S4 (A-148) Angular `getRoutes()`: `path`, `component` or `loadComponent`/`loadChildren` `{ from, export }`, `guards`.
- S5 (A-149) Angular `getMembers()`: signal-based members and injections.
- S6 Surface: exact op sets, public API snapshot, d.ts baselines, package surface and bundle size baselines, guides.

## Tasks

| ID | Specs | Route | Status | Commit |
|---|---|---|---|---|
| T1 | S1-S6 | delegated writer (context backstop) | done: dialect tests pass; rules:implemented 618/618 with T2 retags; fitness only known env failures | b5a0c0d |
| T2 | all | architecture PR: retag implemented; SDK pin and floor | done: architecture #264 merged, tag v0.26.103, pin moved, floor 618, rules:implemented 618/618 | (pin commit) |

## Log

- L1 (2026-12-08): "si dale, arrancá con el batch 2"
- L2: architecture #263 merged, tag v0.26.102.

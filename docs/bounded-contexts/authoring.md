# Authoring

Authoring is where a schematic is written: the factory, its input schema and the edits it makes. It lives in `src/bounded-contexts/authoring/`, reaches the engine only through `src/acl/irwire/`, and is guarded by fit-49. This page maps the code as it is today.

- **Strategic model:** [Authoring](https://github.com/Project-Builder-Schematics/project-builder-architecture/blob/v0.19.0/bounded-contexts/authoring/README.md) in project-builder-architecture v0.19.0 (also at `third_party/project-builder-architecture/bounded-contexts/authoring/README.md`).
- **Layout rules:** [CODE-LAYOUT](https://github.com/Project-Builder-Schematics/project-builder-architecture/blob/v0.19.0/CODE-LAYOUT.md) and [ADR-0083](../adr/0083-hexagonal-layout.md).
- **Drawing:** `docs/bounded-contexts/sdk.hexa`, a [domainrings](https://diagrams.pbuilder.dev/) map of both contexts; see [Diagram](#diagram).

## Responsibility

Authoring gives authors file-type-aware edits through Dialects and turns every author verb into IR wire directives before they cross into Execution. The Dialect system is the core subdomain; the generic verbs and the translation to IR are supporting. The context is flat: it has one subdomain, so its layers sit directly in its folder.

## Model

| Kind | Where | What |
|---|---|---|
| Aggregate | `domain/aggregates/session/session.ts` | `Session`: the pending-directive buffer and the flush policy. It holds the `EngineClient`, and flush-before-read lives only here. |
| Entities | `domain/entities/` | `dialect-handle.ts` (the Dialect handle: identity is the normalized path, its AST is a cache), `base-handle.ts`, `handle-state.ts` |
| Value objects | `domain/valueobjects/` | `wire.ts` (`Directive`, `Batch`), `findings.ts` (the schematic roles and the Findings result shape of the `evaluation` role), `authoring-error.ts`, `dialect-error.ts`, `invoke-error.ts` (what a parent receives when `invoke` returns no Result), `read-error.ts` (`ReadTooLargeError`), `parse-error.ts` (`DialectParseError`), `not-utf8-error.ts` (`NotUtf8Error`), `file-refusal.ts` (`isFileRefusal`, `FileRefusal`), `unchecked.ts` (the refusals of a run and the unchecked entries an evaluation lists), `json-value.ts`, `schema-model.ts` |
| Domain services | `domain/services/` | `directive-factory.ts` (verb to `Directive`), `define-dialect.ts` (the Dialect contract and its kit), `repeatable.ts` (marks an op as repeatable), `schema/*` (parse, validate, sufficiency, locate, digest, files, input rejection), `evaluation.ts` (an evaluation's scope and the Findings it receives and hands on), `glob-match.ts` (glob matching as the engine's `tree.list` matches), `filename-pipeline.ts`, `identifier-names.ts`, `reject-tail.ts`, `classify-content.ts`, `run-context.ts` |
| Driven ports | `domain/ports/` | `engine-client.ts`, `emit-rejection.ts`, `package-files.ts` |
| Use cases | `application/usecases/` | `run-factory/` (`defineFactory`, plus `driving.ts` for callers in another context), `authoring-verbs/` (`find`, `glob`, `invoke`, `create`, `replaceContent`, `remove`, `rename`, `move`, `copy`, `pendingDirectives`), `scaffold/`, `pending-directives/` |

The `Directive` keeps the IR wire's shape: Authoring is conformist to it (ADR-0001), so `acl/irwire/` serialises it without translating it.

`repeatable.ts` sits apart from `define-dialect.ts` on purpose. The conformance kit and every dialect's op module import it at run time, and `define-dialect.ts` would pull in the whole handle machinery with it. `run-factory/context.ts` uses `evaluation.ts` and `findings.ts` to check an evaluation's scope inputs and the Findings it returns; `authoring-verbs/` uses `evaluation.ts` to read the Findings an invoked child returns.

## Ports

The SDK adds a port only for real I/O or a real extension point. Everything else is a plain function with no interface in front.

| Port | File | Why it is a port | Implemented by |
|---|---|---|---|
| `EngineClient` | `domain/ports/engine-client.ts` | the stdio transport to the engine | `acl/irwire/stdio-engine-client.ts`, and `testing/contract-fake.ts` in tests |
| `EmitRejection` | `domain/ports/emit-rejection.ts` | the closed rejection shape every `EngineClient` rejects with (ADR-0022) | thrown by the two clients above |
| `PackageFiles` | `domain/ports/package-files.ts` | filesystem reads under the factory package folder | `infrastructure/out/fs/package-files.ts` (`nodePackageFiles`) |
| Dialect contract | `domain/services/define-dialect.ts` | the extension point every dialect implements, authors' own included | the ten packs under `infrastructure/out/dialects/`, and authors' packs built with `@pbuilder/sdk/dialect` |

The Dialect contract has not moved to `domain/ports/` yet; ADR-0083 defers that split. Its author-facing part leaves the package as `@pbuilder/sdk/dialect` (`src/dialect/index.ts`, ADR-0009 amendment), where `defineDialect` requires a `name`. Its types (`Op`, `Query`, `OpPack`, `DialectDescriptor`, `Dialect`, `Handle`) still share a file with the kit functions (`defineDialect`, `defineOpPack`, `withOps` and the rest).

## Adapters

| Side | Folder | Adapter |
|---|---|---|
| Driving | `infrastructure/in/commons/` | the facade behind `@pbuilder/sdk` and `@pbuilder/sdk/commons`: the author verbs, `scaffold`, `copyIn` |
| Driving | `infrastructure/in/codegen/` | the `pbuilder-codegen` CLI (`cli.ts`, `emit-type.ts`, `project-codegen.ts`) |
| Driving | `testing/conformance/` | `testDialect` and `testOpPack`, behind `@pbuilder/sdk/conformance`; `src/bin/pbuilder-conformance.ts` runs them for a dialect author |
| Driven | `infrastructure/out/fs/` | `nodePackageFiles` and `nodePackageFilesUnder`, the `node:fs` adapter of `PackageFiles` |
| Driven | `infrastructure/out/dialects/<name>/` | one pack per dialect, see below |
| Driven, across contexts | `src/acl/irwire/` | `StdioEngineClient`, see below |

Codegen skips the use cases. `cli.ts` and `emit-type.ts` call `domain/services/schema/*` and read `domain/valueobjects/findings.ts` directly, because generating types runs no factory and opens no Session.

The ten dialect packs and the library each one parses with:

| Packs | Parser | Notes |
|---|---|---|
| typescript, react, angular, nestjs | ts-morph | react, angular and nestjs reuse the typescript pack's helpers |
| csharp, aspnet | web-tree-sitter | the C# grammar ships as `csharp/tree-sitter-c_sharp.wasm`; aspnet reuses the csharp pack |
| go | web-tree-sitter | the Go grammar ships as `go/tree-sitter-go.wasm` |
| msbuild | saxes | |
| json | jsonc-parser | |
| yaml | yaml | |
| css | postcss | |

A pack's `index.ts` assembles it. ts-morph's `new Project(` appears only in a pack's `ast.ts` (fit-38). The sibling edges a pack may import are listed in `ALLOWED_SIBLINGS` (`test/support/layering/dialects.ts`).

There is no `composition.ts` (deferred, ADR-0083). Each entry assembles what it needs: a dialect's `index.ts` builds its own pack, and `runFactoryForTest` wraps a `ContractFake`. In production, `runner-hosting/infrastructure/in/runner.ts` does that wiring: it passes `nodePackageFilesUnder`, taken from Authoring's `infrastructure/out/fs/`, to `defineFactory`, then runs the wrapped factory with a `StdioEngineClient` it builds over its own `FrameReader`. That last import is the one exception fit-49's `crossContext` rule names (`test/support/layering/rules.ts`). See [runner-hosting.md](runner-hosting.md).

## The engine client to Execution

`src/acl/irwire/` is the only place where Authoring's model meets Execution's IR wire, the Published Language Execution offers as its Open Host Service. The folder is named `acl/` after CODE-LAYOUT, but it translates no model: Authoring is conformist to the wire (ADR-0083, ADR-0001), and the map draws the link as `conformist`.

- `stdio-engine-client.ts`: `StdioEngineClient` implements `EngineClient` as JSON-RPC over stdio, one request in flight at a time. It decodes a wire error into an `EmitRejection`, an invoke error or a `ReadTooLargeError`, and defines the transport errors (`TransportFault`, `IntentRejectedError`, `OverlappingRunError`).
- `frame-reader.ts`: reassembles raw stdin chunks into frames.

The files keep these names for now. ADR-0083 defers CODE-LAYOUT's `irwire.in.acl.ts` / `irwire.out.acl.ts` split until the wire changes version.

## Shared kernel and platform

| Folder | Holds | Used by |
|---|---|---|
| `src/shared-kernel/` | `framing.ts` (the frame codec and the only fd-1 writer), `wire-protocol.ts` (protocol version, frame types), `batch-cap.ts` (the batch byte cap) | Authoring's engine client and the runner, which change them in lockstep. It imports no context. |
| `src/platform/` | `deep-equal.ts`, `error-text.ts` (bounded, path-scrubbed messages), `fs-errors.ts` | infrastructure, a context's `testing/` and the entries. It carries no domain rules. |

## Test kit

`testing/` holds what Authoring offers to whoever tests it: `harness/` (`runFactoryForTest`, behind `@pbuilder/sdk/testing`), `conformance/` (`testDialect`, `testOpPack`, behind `@pbuilder/sdk/conformance`), `contract-fake.ts`, `run-vehicle.ts`, `glob-pattern.ts` (`listMatching` over the domain's `glob-match.ts`, used by `contract-fake.ts` and `run-vehicle.ts`) and `rejection-messages.ts`. Only test code, the two public test-kit entries and `testing/` itself import it.

## Public entries

The public files keep their paths and are thin barrels: `src/index.ts`, `src/commons/index.ts`, `src/testing/index.ts`, `src/conformance/index.ts`, `src/dialect/index.ts` (the kit for authors' own dialects) and `src/dialects/<name>/index.ts`. `bin/pbuilder-codegen.ts` only runs `runCli` from the codegen adapter, and `src/bin/pbuilder-conformance.ts` runs the conformance kit and prints one JSON report line.

## Rules that guard it

fit-49 (`test/fitness/fit-49-layering.test.ts`, rules in `test/support/layering/rules.ts`) checks every import in `src/` and `bin/`. The rules that matter most here:

| Rule | Keeps |
|---|---|
| `domainImports`, `applicationImports`, `infrastructureImports` | the dependency rule between layers |
| `noRuntimeIo` | `domain/` and `application/` free of `node:fs`, processes, the network, stdio, `process.env` and `process.cwd()` |
| `dialectIsolation` | a dialect pack importing only the core, shared-kernel, platform, itself and its allowed siblings |
| `noClosedDialectSet` | the core never naming a dialect, so a new dialect edits no core file |
| `scaffoldLeaf` | the scaffold use case's narrow import surface |
| `handleDirection` | the run-factory use case never importing the dialect handle (ADR-0037) |
| `testingImporters` | the test kit out of production code |
| `aclImports`, `crossContext` | contexts meeting only through `acl/` or an application layer, with the runner's one named exception |

How to read a failure and where new code goes: [handbook/conventions.md](../../handbook/conventions.md).

## Diagram

[Open the map of both contexts](https://diagrams.pbuilder.dev/#s=x3hMci-IfrU,LbZDu-SzerPZAdTHUUYUOg), drawn from `sdk.hexa`. The link encodes the file, so it goes stale when `sdk.hexa` changes. After editing the file, regenerate the link and the images:

```sh
npx -y @pbuilder/domainrings link docs/bounded-contexts/sdk.hexa
npx -y @pbuilder/domainrings render docs/bounded-contexts/sdk.hexa --flow all --out docs/bounded-contexts/flows --format svg
```

One image per Authoring use case:

![The run-factory flow](./flows/authoring-run-factory.svg)
*Running a factory: the run boundary, the Session, the engine client and an evaluation's Findings.*

![The authoring-verbs flow](./flows/authoring-authoring-verbs.svg)
*The authoring verbs, lowered to directives.*

![The scaffold flow](./flows/authoring-scaffold.svg)
*Scaffold: expanding a template folder through the package-files port.*

![The pending-directives flow](./flows/authoring-pending-directives.svg)
*Pending directives: previewing what a run would commit.*

## History

This page replaces `openspec/architecture.md`, deleted with `openspec/`. Its [last version](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/0ea78c7a79e4c9f06d49d8d7e3e1051276aac71a/openspec/architecture.md) described 0.2.0; its line 65, "No `adapters/`/`ports/`/`usecases/`/`domain/` scaffold", no longer holds.

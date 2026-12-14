# Docs

A reading path through `@pbuilder/sdk`'s author-facing documentation. Start at the
quickstart; the rest is reference, read in whatever order you need it.

1. **[Quickstart](./quickstart.md)** — install, generate types, write and test a typed
   factory. The fastest way to a working example.
   **[Authoring essentials](./essentials.md)** gives a one-page tour of the verbs, templates
   and scaffolding. **[Type generation](./type-generation.md)**, **[Results and
   evaluators](./results-and-evaluators.md)**, **[Testing](./testing.md)** and
   **[Dialects](./dialects.md)** cover the topics the quickstart only touches.
2. **[Authoring verbs](./authoring-verbs.md)** — the seven directive-shaped verbs
   (`create`, `replaceContent`, `remove`, `rename`, `move`, `copy`, `copyIn`) and the
   `find().read()` read-trichotomy rule.
3. **[Authoring `create` templates](./create-templates.md)** — the template language inside
   `create()`: delimiters, the 7 pipes, loops/conditionals (a JS-to-template mapping),
   whitespace rules, sandbox limits, and the error taxonomy.
4. **[Error contract](./authoring-errors.md)** — what `AuthoringError` looks like, its
   `verb`/`path`/`reason` fields, and how to recover from a rejected run.
5. **[Pending Directives](./pending-directives.md)** — preview a factory's pending changes with `pendingDirectives()` before
   anything commits.
6. **[Authoring a dialect](./authoring-a-dialect.md)** — structured, AST-aware mutation for
   one file type (e.g. `@pbuilder/sdk/typescript`, `@pbuilder/sdk/react`), for when the verbs
   above aren't enough. The [JSON](./json-dialect.md) and [YAML](./yaml-dialect.md) guides
   cover the path-based dialects, and the [NestJS](./nestjs-dialect.md) guide covers `@Module` ops. The [Angular](./angular-dialect.md) guide covers component, root-provider, and route ops. The [CSS](./css-dialect.md) guide covers declaration ops. The [queries](./typescript-queries.md) guide covers reading TypeScript, JavaScript and JSX code with `calls`, `assignments`, `getImports` and `jsxAttributes`. The [C#](./csharp-dialect.md), [ASP.NET](./aspnet-dialect.md) and [MSBuild](./msbuild-dialect.md) guides cover the .NET dialects. The [PHP](./php-dialect.md) guide covers the PHP dialect, and [Reading PHP with queries](./php-queries.md) covers `calls`, `getUses` and `getTypes`. The [Python](./python-dialect.md) guide covers editing Python code, and [Python queries](./python-queries.md) covers reading it with `calls`, `getImports` and `getDefinitions`. The [Go](./go-dialect.md) guide covers the Go dialect, and [reading Go with queries](./go-queries.md) covers its queries. This SDK ships that content only once — this index links it rather
   than repeating it.
7. **[Manifest and Collection definition schemas](./collection-definition-schema.md)** — the JSON
   Schemas an editor reads for `project-builder.json` and `collection.json`, the keys of a
   Collection definition, and the fixtures the SDK and the CLI share.
8. **[Publishing a library](./publishing-a-library.md)** — the library folder, its scripts and
   registries, and the `pbuilder-build` step that copies the Manifest into the package.

## Contributor notes

Design records for SDK contributors — not part of the author reading path above.

- **[Engine ↔ SDK wire spec](../contracts/engine-sdk-wire-spec.md)** — the NORMATIVE wire text: frame
  grammar, `ready` handshake, reverse-callback method schemas, error shapes, factory-pointer
  grammar, exit-code taxonomy, bridge contract, and the frame-cap constant. Both repos build
  and conformance-test against this document.
- **[Engine ↔ SDK wire design](../contracts/engine-sdk-wire-design.md)** — the historical decision
  record: runner contract, the Go↔TS cross-language contracts, and (in its `## Superseded`
  section) the pre-implementation proposal the wire spec above replaced.
- **[Runner integrity invariants](../runner-integrity-invariants.md)** — what
  `dist/runner-manifest.json` covers and what it does not, the five Constraints the engine's
  closure-sealing lemma rests on and how each is enforced, why `package.json` is entry #24,
  and the gaps we know about.

# @pbuilder/sdk

Write the checks and generators that keep AI-written code on your team's rules, in TypeScript.

`@pbuilder/sdk` is the authoring library for [Project Builder](https://schematics.pbuilder.dev/),
deterministic guardrails for AI-written code. A schematic is a small, typed program of one of two
kinds. An evaluator reads the code and returns findings, and `builder validate` turns them
into an exit code that fails CI. A generator creates and edits files. Both give the same
result for the same code and input, whether you run them or your agent does.

## Check a rule

This evaluator, trimmed from
[pbuilder-evaluations-demo](https://github.com/Project-Builder-Schematics/pbuilder-evaluations-demo),
reports every exported route handler that does not call `requireUser()` first:

```ts
import type { Input, Result } from "./schema.generated.ts";
import * as ts from "@pbuilder/sdk/typescript";

export default async (_input: Input): Promise<Result> => {
  const items: Result["items"] = [];
  for (const file of await ts.glob("src/infrastructure/http/routes/**/*.ts")) {
    const { path } = file;
    const handlers = await file.inspect((ast) =>
      ast.getFunctions().filter((f) => f.isExported()).map((f) => ({
        name: f.getName() ?? "default",
        line: f.getStartLineNumber(),
        guarded: f.getStatements()[0]?.getText().startsWith("requireUser(") ?? false,
      })),
    );
    for (const h of handlers.filter((h) => !h.guarded)) {
      items.push({
        rule: "route-without-guard",
        severity: "error",
        message: `${h.name} does not call requireUser() as its first statement`,
        path,
        range: { start: { line: h.line, column: 1 } },
        fix: { schematic: "default:guard-route", inputs: { path, handler: h.name } },
      });
    }
  }
  return { items };
};
```

```sh
builder validate default:route-guard
```

```
error route-without-guard src/infrastructure/http/routes/invoices.route.ts:5:1 — postInvoice does not call requireUser() as its first statement (fix: default:guard-route) [default:route-guard]
✗ [CLI] the evaluation reported 1 finding(s) with the severity error
```

The command exits with code 6, so the CI job fails on that line.

## Generate the fix

The finding names `default:guard-route`, a generator that makes `requireUser()` the first
statement of a handler. It edits the file through the TypeScript dialect, which adds the import and the statement
by editing the syntax tree:

```ts
import type { Input } from "./schema.generated.ts";
import * as ts from "@pbuilder/sdk/typescript";
import { dirname, relative } from "node:path";

export default async ({ path, handler }: Input) => {
  const from = relative(dirname(path), "src/infrastructure/http/guard");
  await ts
    .find(path)
    .addImport("requireUser", from.startsWith(".") ? from : `./${from}`)
    .modify((ast) => {
      const fn = ast.getFunctionOrThrow(handler);
      const param = fn.getParameters()[0]?.getName() ?? "req";
      if (fn.getStatements()[0]?.getText().startsWith("requireUser(")) return;
      fn.insertStatements(0, `requireUser(${param});`);
    });
};
```

```sh
builder execute default:guard-route --path=src/infrastructure/http/routes/invoices.route.ts --handler=postInvoice
builder validate default:route-guard
```

```
✓ done — 1 modify
passed: 0 finding(s), none with the severity error
```

The engine runs a schematic against a staged copy of the project and writes to disk only after
it finishes, so a failed run writes nothing.

## Install

```sh
brew install project-builder-schematics/tap/pbuilder
```

That installs the `builder` CLI, which ships the engine. On Windows, install it with Scoop; see
[Installation](https://schematics.pbuilder.dev/getting-started/installation/) for every option.
You do not need to install Bun: the CLI provisions the runtime that schematics run on.

`builder init` adds the SDK to your `devDependencies`. To add it by hand, run
`npm install -D @pbuilder/sdk`. Then scaffold a schematic:

```sh
builder init
builder new schematic route-guard
```

[Write an evaluator](https://schematics.pbuilder.dev/guides/evaluations/) and
[Your first schematic](https://schematics.pbuilder.dev/getting-started/your-first-schematic/)
take it from there.

## What the SDK gives you

- Evaluators: schematics that check a project and return findings.
- Seven file verbs (`create`, `replaceContent`, `remove`, `rename`, `move`, `copy`, `copyIn`),
  plus `find().read()`, `glob` and `scaffold` for whole folders of templates.
- A template language with `{= =}` delimiters and pipes such as `dasherize` and `classify`.
- Dialects that edit code by its syntax tree: TypeScript, React, NestJS, Angular, JSON, YAML,
  CSS, C#, ASP.NET, MSBuild, Python, PHP and Go.
- Typed inputs and results generated from `schema.json`.
- A test harness that runs a factory in memory.

## Documentation

Full documentation is at [schematics.pbuilder.dev](https://schematics.pbuilder.dev/). The
guides in this repository:

| Guide | Covers |
|---|---|
| [Quickstart](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/quickstart.md) | A standalone factory package with tsconfig, codegen and a test |
| [Authoring essentials](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/essentials.md) | The verbs, templates and scaffolding on one page, with the rules that save debugging time |
| [Authoring verbs](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/authoring-verbs.md) | Every verb in full |
| [Templates](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/create-templates.md) | The template language |
| [Type generation](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/type-generation.md) | Inputs, `pbuilder-codegen` and project-wide generation |
| [Results and evaluators](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/results-and-evaluators.md) | Returning a value and reporting findings |
| [Testing](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/testing.md) | `runFactoryForTest` and the test harness |
| [Dialects](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/dialects.md) | Syntax-aware edits per file type |
| [Errors](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/authoring-errors.md) | `AuthoringError` and how to recover |

The [guide index](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/README.md) lists the rest.

## Contributing

See the [handbook](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/handbook/README.md) for setup, tests and pull request guidelines.

## License

[MIT](./LICENSE)

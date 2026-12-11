# @pbuilder/sdk

Write code generators in TypeScript and get the same files every time you run them.

`@pbuilder/sdk` is the authoring library for [Project Builder](https://schematics.pbuilder.dev/)
schematics. A schematic is a small, typed program that creates and edits files in a project.
A prompt to an AI agent produces something different on each run; a schematic produces the
same output byte for byte, so you write the change once and run it from then on, whether you
run it or your agent does.

```ts
import { create } from "@pbuilder/sdk/commons";
import type { Input } from "./schema.generated.ts";

export default (input: Input) => {
  create("src/services/{= .name | dasherize =}.ts", {
    template: 'export const serviceName = "{= .name =}";',
    options: { name: input.name },
  });
};
```

```sh
builder execute default:service --name=userProfile
# ~ src/services/user-profile.ts
```

## How it works

Three parts share the work:

- The `builder` CLI is what you and your agent use: it creates a workspace, scaffolds
  schematics and runs them.
- This SDK is what you write schematics with: file verbs, templates, file-type-aware edits
  (dialects) and a test harness.
- The engine, which ships inside the CLI, runs your schematic against a staged copy of the
  project and writes to disk only after it finishes. A failed run writes nothing.

## Install

```sh
brew install project-builder-schematics/tap/pbuilder   # the builder CLI
brew install oven-sh/bun/bun                           # schematics run on Bun
```

Without Homebrew, download the `builder` binary from the
[tap's releases](https://github.com/Project-Builder-Schematics/homebrew-tap/releases).
On Windows, use WSL2 with the Linux steps. Bun runs only the schematics; your project keeps its own
package manager.

You rarely install the SDK yourself: `builder init` adds it to your `devDependencies`. To add
it by hand, run `npm install -D @pbuilder/sdk`.

## Your first schematic

```sh
builder init                    # project-builder.json, schematics/, an agent skill
builder new schematic hello     # schematics/hello/{schema.json, factory.ts, ...}
```

Declare the inputs in `schematics/hello/schema.json`:

```json
{
  "properties": {
    "name": { "type": "string", "label": "Service name", "required": true }
  }
}
```

Generate the typed `Input` from it:

```sh
bunx pbuilder-codegen schematics/hello
```

Write the factory in `schematics/hello/factory.ts`. This one creates a file, then reads
`services.txt` back and appends to it, so a second run with another name adds a line instead
of overwriting the file:

```ts
import { create, find, replaceContent } from "@pbuilder/sdk/commons";
import type { Input } from "./schema.generated.ts";

export default async (input: Input) => {
  create(`src/services/${input.name}.ts`, {
    template: `export const serviceName = "${input.name}";`,
    options: {},
  });

  const existing = await find("services.txt").read();
  if (existing === undefined) {
    create("services.txt", { template: input.name, options: {} });
  } else {
    replaceContent("services.txt", `${existing}\n${input.name}`);
  }
};
```

Run it:

```sh
builder execute default:hello --name=payments
```

```
~ services.txt
~ src/services/payments.ts
✓ done — 2 modified
```

Running it again with the same name fails with `path-collision`, because `create` refuses to
overwrite an existing file unless you pass `conflict: "overwrite"`. The project is left as it
was.

You can test the factory without the CLI; see [Testing your factory](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/testing.md).

## What the SDK gives you

- Seven file verbs (`create`, `replaceContent`, `remove`, `rename`, `move`, `copy`, `copyIn`),
  plus `find().read()`, `glob` and `scaffold` for whole folders of templates.
- A template language with `{= =}` delimiters and pipes such as `dasherize` and `classify`.
- Dialects that edit code by its syntax tree: TypeScript, React, NestJS, Angular, JSON, YAML,
  CSS, C#, ASP.NET and MSBuild.
- Typed inputs and results generated from `schema.json`.
- Evaluators: schematics that check a project and return findings.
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

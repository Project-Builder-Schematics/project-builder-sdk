# Testing your factory

`@pbuilder/sdk/testing` runs a factory in-memory — no CLI, no engine, no disk. Create
`schematics/hello/factory.test.ts` next to the factory:

```ts
import { test, expect } from "bun:test";
import { runFactoryForTest } from "@pbuilder/sdk/testing";
import { create } from "@pbuilder/sdk/commons";

// in your schematic this is `import run from "./factory.ts";`
const run = (input: { name: string }) => {
  create(`src/services/${input.name}.ts`, {
    template: `export const serviceName = "${input.name}";`,
    options: {},
  });
};

test("factory creates the service file", async () => {
  const result = await runFactoryForTest(run, { name: "payments" });

  expect(result.error).toBeUndefined();
  expect(result.tree.get("src/services/payments.ts"))
    .toEqual(`export const serviceName = "payments";`);
});
```

```sh
bun test schematics
```

This runs only your schematic tests under Bun — your app's own test runner (Jest, Vitest,
whatever you use) stays untouched and the two coexist in one repo.

Three things to know:

- `result.tree` contains **committed writes only**. Files you pre-populate via the `seed`
  option are readable by the factory but never appear in the tree — which is exactly how
  you assert idempotence (an untouched seed is absent from the tree):

  ```ts
  import { test, expect } from "bun:test";
  import { runFactoryForTest } from "@pbuilder/sdk/testing";
  import { find, replaceContent } from "@pbuilder/sdk/commons";

  test("a seeded file is readable; only the write is committed", async () => {
    const run = async (input: { name: string }) => {
      const existing = await find("services.txt").read();
      replaceContent("services.txt", `${existing}\n${input.name}`);
    };

    const seed = { "services.txt": "payments" };
    const result = await runFactoryForTest(run, { name: "orders" }, { seed });

    expect(result.error).toBeUndefined();
    expect(result.tree.get("services.txt")).toEqual("payments\norders");
  });
  ```

- The options bag's other field, `packageDir` (pass `import.meta.dir`), anchors the
  package-local verbs (`scaffold`, `copyIn`, `create({ templateFile })`) and opts the run
  into schema-derived input validation against the adjacent `schema.json`. Without it those
  verbs have nothing to resolve against.

- `render: true` renders the content and the path template of every `create` before the
  harness stores the file, so the tree holds what `builder execute` writes and a typo'd
  option, an empty range or a wrong path variable fails in the test:

  ```ts
  import { test, expect } from "bun:test";
  import { runFactoryForTest } from "@pbuilder/sdk/testing";
  import { create } from "@pbuilder/sdk/commons";

  test("the errors file lists every code", async () => {
    const run = () => {
      create("src/{= .name | dasherize =}.ts", {
        template: "{= range .errors =}export const {= .code =} = '{= .code =}';\n{= end =}",
        options: { name: "Line Errors", errors: [{ code: "LINES_REQUIRED" }] },
      });
    };

    const result = await runFactoryForTest(run, {}, { render: true });

    expect(result.error).toBeUndefined();
    expect(result.tree.get("src/line-errors.ts")).toEqual("export const LINES_REQUIRED = 'LINES_REQUIRED';\n");
  });
  ```

  A template the engine would reject (a key the options lack, a `null` that reaches the
  output, a pipe on a number, an output over the budget) rejects the Instruction with the
  reason `unrepresentable-content`, or `changes-too-large` for a path that is too long, as
  `builder execute` does. The `cause` of that `AuthoringError` is a `TemplateRenderError`
  that names the template (`field`, `path`) and the failure (`kind`, `message`, and the
  missing `detail.key`). The renderer is a TypeScript port of the engine's, held equal to it
  by the render section of the conformance corpus (`conformance/render/` in the repository). It
  rejects the few constructs it does not port with the kind `unsupported`: the functions
  `slice` and `js`, indexing a string, complex numbers, and `printf` verbs other than `%v`
  and `%s`. `renderTemplate(template, options)` from the same entry renders one content
  template with the same semantics.

- `result.result` is the Result the run committed: what the factory returned, checked
  against the `result` its `schema.json` declares (see [Returning a Result](./results-and-evaluators.md#returning-a-result)).
  It is `undefined` when the factory declares none or the run failed.

- `role: "evaluation"` with `name: "collection:schematic"` runs the factory as an
  [evaluator](./results-and-evaluators.md#evaluators): `result.result` holds its Findings with their
  `source`, narrowed to the scope of the `include` and `exclude` inputs.

- `result.reads` counts the reads the engine served for each path, so a test can check
  that the factory reads a file once however many ops it chains on it. A path the factory
  never read is absent.

Without `render: true`, templates are stored **verbatim** in the test tree, so a test that
asserts on the raw `{= .name =}` text keeps passing. `./testing` ships `0.x`, semver-exempt, until real use validates
the result shape. (It tests *your factory*; the separate `./conformance` surface
conformance-tests a *dialect or op-pack* implementation — not the same audience.)

The harness follows [engine#227](https://github.com/Project-Builder-Schematics/project-builder-engine/issues/227)'s
netting: a later write to a path the run created or wrote replaces it, so two
`replaceContent` calls on one file keep the last. A `create`, `copy` or `move` onto a file
that was in the workspace still needs a `conflict` strategy other than `"error"`, and an instruction on an absent path (one
that never existed, or that the run deleted or moved away) is rejected with
`path-not-found`. `builder execute` applies the same netting from `builder` v0.19.12 on,
so a second write to a path in one run no longer fails with `path-collision` and the last
write wins. Before v0.19.12 it rejected a second write to the same path in one run, so
write each file once per run on those versions.

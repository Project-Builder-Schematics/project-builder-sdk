# Results and evaluators

What a factory hands back when it finishes, and the evaluation role that returns Findings.

## Returning a Result

A factory may hand a value back: to Launch when it is the root schematic, with the Plan of a
Dry Run or the applied operations of a Commit. Declare it under `result` in `schema.json`,
next to `properties`:

```json
{
  "properties": {},
  "result": {
    "type": "object",
    "properties": { "name": { "type": "string" }, "files": { "type": "array", "items": { "type": "string" } } },
    "required": ["name"]
  }
}
```

`type` is one of `string`, `number`, `boolean`, `null`, `object` and `array`, or a list of
them (`["string", "null"]`). An object with `properties` accepts only the keys it names, and
`required` lists the ones it must have; an object without `properties` accepts any JSON
object. An array may give its `items`. A key that is not `required` may be left out, but never set to
`undefined`: `undefined` is not JSON, so `{ "name": "a", "files": undefined }` fails. The
generated type marks such a key `files?:`, which TypeScript lets you set to `undefined` unless
your tsconfig enables `exactOptionalPropertyTypes`; leave the key out instead. Codegen emits the matching `Result` type next to
`Input`, so the compiler checks what the factory returns:

```ts
import type { Input, Result } from "./schema.generated.ts";

export default (input: Input): Result => ({ name: "payments", files: [] });
```

The SDK checks the returned value at the factory boundary before anything is written. It
must match the declaration and be JSON: no functions, class instances (a `Date`, a `Map`),
cycles, `undefined` or non-finite numbers. Its JSON encoding may take at most 1 MiB
(1048576 bytes). A schematic that declares no Result must return nothing. When any of this
fails, the run fails with an `AuthoringError` whose reason is `invalid-result`, and nothing
is written. A declared `null` is a Result and is returned as `null`.

## Evaluators

A schematic whose Collection definition entry declares `"role": "evaluation"` reads the
workspace and returns `Findings`, which the role fixes as its Result (A-120). It declares no
`result` in `schema.json`, and no input named `include` or `exclude`; codegen refuses either.
Codegen reads the role only in project mode (`pbuilder-codegen` or `--project`), since a single
directory has no Collection definition entry. For an evaluator it emits `Findings`
as the `Result` type, and adds the scope inputs `include` and `exclude`, arrays of globs, to
`Input` (A-122):

```ts
import type { Input, Result } from "./schema.generated.ts";
import { glob } from "@pbuilder/sdk/commons";

export default async (input: Input): Promise<Result> => {
  const routes = await glob("src/**/route.ts");
  const empty = [];
  for (const route of routes) if ((await route.read()) === "") empty.push(route.path);
  return {
    items: [
      ...(routes.length > 0 ? [] : [{ rule: "route-missing", message: "no route file", severity: "error" as const }]),
      ...empty.map((path) => ({ rule: "route-empty", message: "empty route file", severity: "warning" as const, path })),
    ],
  };
};
```

A finding has `rule`, `message` and `severity` (`error` or `warning`), and may have a
workspace-relative `path`, which a handle carries as its own `path`, a 1-based `range` (`{ start: { line, column }, end? }`) and a `fix`
(`{ schematic: "collection:schematic", inputs? }`). The SDK checks the returned value against
that shape as it checks any Result, then sets each finding's `source` to the schematic's
qualified name. A finding that sets `source` itself fails the run with `invalid-result` (A-121).

The scope is what `include` names, less what `exclude` names; `exclude` alone keeps every file
it does not name, and with neither nothing is narrowed. Every `glob` result, from commons or a
Dialect, is narrowed to the scope (A-123), and a finding whose `path` falls outside it is dropped
before the Result leaves the schematic (A-124). A finding without `path` is always kept. `find`
is not narrowed, so a check can read the files it compares against (A-125). Every verb a
generator has is offered as well; the engine discards an evaluation Frame's edits (A-126).

Any factory may `invoke` an evaluator, for example a generator checking what it
generated. The child's `Findings` come back as its Result, each finding sourced with the
child's qualified name, and a finding with the severity `error` is not a child failure: the
parent decides what to do with it. An evaluation that composes others may hand a child's
findings on in its own `items`, as received or as an exact copy; each keeps the child's
`source`, and a changed one fails the run like any finding that sets `source` (A-120, A-121).

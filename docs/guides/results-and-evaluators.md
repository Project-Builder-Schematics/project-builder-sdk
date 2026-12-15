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

### Files an evaluation could not check

An evaluator that cannot read a file must never count it as a file that passed. The SDK records
every [file refusal](./authoring-verbs.md#catching-every-file-refusal-isfilerefusal) of the run by
path and cause: `not-utf8` (E-46), `unparsable` (A-162) or `read-ceiling` (E-41). A refusal is
handled when the Reply holds a finding whose `path` is that file. One that is not handled, because
the factory caught it and skipped the file or did not catch it, goes into `unchecked` in the Findings
of the Reply (E-47), once per path and sorted by path:

```ts
import { glob, isFileRefusal } from "@pbuilder/sdk/commons";

export default async (input: Input): Promise<Result> => {
  const items: Result["items"] = [];
  for (const file of await glob("**/*")) {
    try {
      if ((await file.read())?.includes("debugger")) {
        items.push({ rule: "no-debugger", message: "remove the debugger statement", severity: "error", path: file.path });
      }
    } catch (error) {
      if (!isFileRefusal(error)) throw error;
    }
  }
  return { items };
};
```

Over a workspace with `assets/logo.png` (not UTF-8), `src/broken.ts` (a syntax error) and
`src/a.ts` (a `debugger` statement), the Reply is:

```json
{
  "items": [
    {
      "rule": "no-debugger",
      "message": "remove the debugger statement",
      "severity": "error",
      "path": "src/a.ts",
      "source": "app:no-debugger"
    }
  ],
  "unchecked": [
    { "path": "assets/logo.png", "cause": "not-utf8", "message": "the content is not valid UTF-8 text" },
    { "path": "src/broken.ts", "cause": "unparsable", "message": "could not be parsed" }
  ]
}
```

The `message` says what the refusal said: for `read-ceiling`, the size and the limit in bytes; for
`unparsable`, the position of the first syntax error when the dialect gives one (the tree-sitter
dialects, A-232), as `could not be parsed (first syntax error at line 3, column 1)` for a Go file whose third line is `func main( {`. It never holds
the file's content. The list holds every refused file, inside the scope or not: the scope decides
what is checked, not what is read (A-125), and a context file the check could not read weakens the
check too. An evaluator that returns no `unchecked` read every file it opened, and an evaluator that
sets `unchecked` itself fails with `invalid-result`: the SDK is the only part that sees whether the
factory handled a refusal.

A refusal the factory does not catch ends the evaluation at that read without failing the Run. The
Reply holds no findings, and the entry carries `"stopped": true`, because the files the factory had
not reached are not in the list:

```json
{
  "items": [],
  "unchecked": [
    { "path": "assets/logo.png", "cause": "not-utf8", "message": "the content is not valid UTF-8 text", "stopped": true }
  ]
}
```

A factory returns its findings when it ends, so an evaluation that throws at a refusal leaves none.
Catch the refusal, as above, to keep the findings of the files around it. In any other role a
refusal nothing catches fails the factory as before. A parent that invokes an evaluator carries the
`unchecked` entries of that child into its own list (E-47).

### A Findings Result over the ceiling

The 1 MiB ceiling above holds for every Result, but an evaluation's Findings never turn into zero
findings because of it. When the JSON encoding of the Findings goes past the ceiling, the SDK cuts
the list before the Result leaves the factory, after the scope has dropped the findings outside it
(E-48). Nothing is streamed, and the Run keeps its single commit. The cut keeps the longest prefix
of this order that fits: severity `error` before `warning`, then the order Launch reports (L-10), which
is path with the findings that have none first, then range, then rule. Findings that tie keep the
order in which the factory reported them. A Result that fits is sent in the order the factory reported. A cut one sends the kept findings in the
order of L-10, so the
same findings always give the same cut, and no `warning` is kept while an `error` was cut.

The Result then carries `truncated`:

```json
{ "findingsTotal": 5, "findingsReported": 3 }
```

Five findings of 300000 bytes each, reported as `w-2` (`src/a.ts`, warning), `e-2` (`src/z.ts`),
`w-1` (`src/a.ts`, warning), `e-1` (`src/b.ts`) and `w-3` (`src/c.ts`, warning), keep the two errors
and the first warning in L-10 order, `w-1`, `e-1` and `e-2`, with the counts above. The `unchecked`
list is cut last, in path order, and only when the Result does not fit even with no finding. Then
`truncated` also holds `uncheckedTotal` and `uncheckedReported`. A Result that fits is never cut and
carries no `truncated`. Every other Result over the ceiling fails the Run (E-40).

Any factory may `invoke` an evaluator, for example a generator checking what it
generated. The child's `Findings` come back as its Result, each finding sourced with the
child's qualified name, and a finding with the severity `error` is not a child failure: the
parent decides what to do with it. An evaluation that composes others may hand a child's
findings on in its own `items`, as received or as an exact copy; each keeps the child's
`source`, and a changed one fails the run like any finding that sets `source` (A-120, A-121).

# @pbuilder/sdk

> The TypeScript/Bun authoring layer for [Project Builder](https://schematics.pbuilder.dev/) schematics.
>
> Documentation: [schematics.pbuilder.dev](https://schematics.pbuilder.dev/)

Project Builder exists to give developers — **and the AI agents working alongside them** —
deterministic code generation. A prompt produces something different every run; a
**schematic** — a typed, testable file-mutation program — produces the same files, byte for
byte, every time. You (or your agent) encode the change once, and from then on generation
is a program you run, not an output you review.

Three pieces cooperate, each with a sharply drawn responsibility:

```mermaid
sequenceDiagram
    actor U as Developer / AI agent
    participant CLI as builder CLI
    participant E as engine
    participant F as factory<br/>(@pbuilder/sdk, Bun sidecar)

    U->>CLI: builder execute default:hello
    CLI->>E: start engine
    E->>E: raise staging tree
    E->>F: start Bun sidecar, run factory
    loop Stage — the SDK ↔ engine conversation
        F->>E: read a file (find().read())
        E-->>F: content, answered from the staging tree
        F->>E: IR directives (create, replaceContent, …)
        E->>E: stage the Instruction on the staging tree
    end
    F-->>E: factory returns
    E->>E: Commit — the Plan is written to disk
    E-->>CLI: result
    CLI-->>U: ✓ done
```

- The **`builder` CLI** owns every user- and agent-facing interaction: initialising a
  workspace, scaffolding schematics, executing them (`init` / `new` / `execute`), and the
  AI skill it drops into your repo so agents can drive it too. It ships the engine and
  starts it on every run.
- **This SDK** owns the developer experience — typed verbs, templates, dialects, the
  testing harness — and lowers everything you author into a small, stable **IR**
  (instruction records). It holds a conversation with the engine over framed stdio: reads
  come back from the staging tree, directives go out as IR. It never writes to disk.
- The **engine** owns execution, in two steps. During the Run, it **stages**:
  it raises the staging tree, starts the Bun sidecar that runs your factory, answers its
  read-backs, and stages every incoming IR Instruction on the staging tree. Only after the
  factory returns does it **commit**: the staged result is written to disk.
  The engine is the only component that ever writes — and a failed run writes nothing.

That staging tree is what makes a schematic a conversation rather than a one-shot: while
the factory runs, the SDK reads file contents back from it and emits mutations in
response — idempotent, content-aware edits instead of blind overwrites.

## Installation

### macOS / Linux

With [Homebrew](https://brew.sh) installed, grab the CLI (the `builder` binary) from the
tap:

```sh
brew install project-builder-schematics/tap/pbuilder
```

On Linux/WSL2 this needs a recent Homebrew — the cask install is verified on Homebrew 6.x;
older versions refuse casks on Linux. No Homebrew at all? Download the per-platform
tarball from the
[tap's releases](https://github.com/Project-Builder-Schematics/homebrew-tap/releases)
(`pbuilder_<version>_linux_amd64.tar.gz` and friends) and put `builder` on your `PATH` —
no brew required.

Schematics execute through a [Bun](https://bun.sh) sidecar, so Bun must be installed too:

```sh
brew install oven-sh/bun/bun   # or: curl -fsSL https://bun.sh/install | bash
```

Bun is only the schematics' runtime — your project itself keeps whatever package manager
and tooling it already uses (npm, pnpm, yarn, …).

This guide was verified against CLI **0.6.0** and SDK **0.2.x**.

### Windows

> **Not yet supported.** Windows builds of the CLI are on the roadmap; in the meantime the
> supported path on Windows is WSL2 (Ubuntu), using the Linux instructions above.

### The SDK itself

You normally don't install it by hand — `builder init` (below) adds `@pbuilder/sdk` to your
project's `devDependencies` automatically. To add it manually, use whichever package
manager your project already uses:

```sh
npm install -D @pbuilder/sdk    # or: pnpm add -D / yarn add -D / bun add -d
```

## Your first schematic in five minutes

Every step below is runnable exactly as written.

**1. Initialise a workspace** (inside any project — new or existing):

```sh
builder init
```

This creates `project-builder.json` (the workspace config), a `schematics/` folder, and an
AI skill under `.claude/skills/pbuilder/` — a command reference your coding agent picks up
automatically, no wiring needed. It also installs `@pbuilder/sdk` as a dev dependency,
creating a `package.json` first if the folder doesn't have one.

**2. Scaffold a schematic:**

```sh
builder new schematic hello
```

You get a registered, ready-to-edit package:

```
schematics/hello/
├── schema.json           # typed inputs — the contract with the user
├── schema.generated.ts   # generated from schema.json — never edit
└── factory.ts            # your authoring logic
```

`project-builder.json` now lists it under `collections.default.hello`.

**3. Declare the inputs** — replace the generated `schema.json`'s contents with the
following; every property needs a `label` (codegen fails without it):

```json
{
  "properties": {
    "name": { "type": "string", "label": "Service name", "required": true }
  }
}
```

Property types are `string`, `number`, `boolean`, and `enum` (which requires a non-empty
`choices` array of strings); `default` and `description` are optional.

An input is required unless it says `"required": false`, so `"required": true` above only
makes that explicit. When no value is given, the factory receives the input's `default`,
whatever `required` says. A required input with no value and no default fails the run before
the factory starts, with `invalid input: <name> is missing`. An optional input with no value
and no default reaches the factory without its key. Codegen follows the same rule: an input
is an optional property of `Input` (`name?: string`) only when it says `"required": false`
and has no `default`. The typed `invoke` takes the parent's view instead: a parent may leave
out an input that has a `default` or says `"required": false`, and must pass only a required
input without a default.

**4. Regenerate the input types:**

```sh
bunx pbuilder-codegen schematics/hello
```

This rewrites `schema.generated.ts` with an `Input` type derived from your schema — your
factory is typed against the schema, never against a hand-written shape.

To regenerate every registered schematic instead, run `bunx pbuilder-codegen` from the
workspace or a descendant, or `bunx pbuilder-codegen --project ./workspace` from any
directory. See [Project-wide type generation](#project-wide-type-generation) for the
accepted registrations and failure behavior.

**5. Write the factory** (`schematics/hello/factory.ts`):

```ts
import { create, find, replaceContent } from "@pbuilder/sdk/commons";
import type { Input } from "./schema.generated.ts";

export default async (input: Input) => {
  // create a new file
  create(`src/services/${input.name}.ts`, {
    template: `export const serviceName = "${input.name}";`,
    options: {},
  });

  // content-aware edit: read the tree, then create or update
  const existing = await find("services.txt").read();
  if (existing === undefined) {
    create("services.txt", { template: input.name, options: {} });
  } else {
    replaceContent("services.txt", `${existing}\n${input.name}`);
  }
};
```

The engine invokes the module's **default export** — that's the factory. (This one builds
its output strings in TypeScript; the template language below is the declarative
alternative. And if your editor flags the `.ts`-extension import or `bun:test`, that's
just missing tsconfig settings — the [quickstart](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/quickstart.md) ships one; Bun
itself runs fine without it.)

**6. Execute it** — `default:hello` is `<collection>:<schematic>` as registered in
`project-builder.json`; inputs are passed as CLI flags:

```sh
builder execute default:hello --name=payments
```

```
~ services.txt
~ src/services/payments.ts
✓ done — 2 modified
```

(`~` marks a path the run wrote.) Now run it again **with a different input**:

```sh
builder execute default:hello --name=orders
```

`services.txt` grows by one line instead of being clobbered — that's the read-back loop
from step 5 doing its job. Re-running with the **same** name, on the other hand, rejects
with `path-collision`: `create` is fail-closed on an existing path (declare `conflict: "overwrite"`
to replace it deliberately, or `conflict: "keep-existing"` to leave it), and since a failed run writes nothing, your tree is left exactly
as it was.

**7. Test it** without the CLI or a running engine — see
[Testing your factory](#testing-your-factory) below.

From here: [Authoring verbs](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/authoring-verbs.md) is the full reference for
everything you can do inside a factory, and the
[quickstart](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/quickstart.md) covers the standalone-package setup (tsconfig
included) in more depth.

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

## Project-wide type generation

```sh
bunx pbuilder-codegen                         # nearest project-builder.json, walking upward
bunx pbuilder-codegen --project ./workspace   # exactly this directory's project-builder.json
bunx pbuilder-codegen ./schematics/hello      # existing single-directory mode
```

Project mode processes **all collections**, not only `default`. The first marker found
owns discovery: malformed, unreadable, directory-shaped, or dangling markers fail without
falling back to a parent. Missing configuration or malformed top-level configuration fails
before generation. Absent or empty `collections` succeeds with zero work. A configuration
symlink does not transfer write authority to its target's directory.

Two registration forms are supported:

```json
{
  "collections": {
    "local": { "hello": { "path": "./schematics/hello" }, "check": { "path": "./schematics/check", "role": "evaluation" } },
    "shared": { "path": "./schematics/collection.json" }
  }
}
```

Both `path` values are relative to the selected project root (absolute filesystem paths
are also accepted, subject to write containment). A direct directory must contain exactly
one regular `factory.ts` or `factory.js`. The collection manifest uses:

```json
{
  "schematics": {
    "widget": { "factory": "./dist/widget.js#createWidget" }
  }
}
```

Manifest module paths are relative to the manifest's directory. An explicit export is
required: split at the **last `#`**, with a nonempty module path and an identifier-shaped
export (`default` is valid). Factories are never imported or executed, and exports are
not inspected. Compiled pointers use `schema.json` beside the actual compiled module,
not an inferred source directory. JSON configuration and manifests tolerate a leading BOM.
Inline-input registrations have no file target and fail individually; conflicting direct
and inline names also fail. Package lookup, extension inference, inheritance, URL decoding,
and recursive discovery of unregistered schematics are not supported.

Each authorized destination receives the existing fixed `schema.generated.ts`. Canonical
directory aliases are deduplicated, including failed generation attempts; distinct hardlinked
filenames are not. Output links are refused, not treated as aliases. Both the canonical
directory and output must stay inside the selected canonical project root. Positional mode
retains its existing cwd/package-root authorization and messages.

Independent entries continue after failures. Warnings go to stderr; stdout reports:

```text
pbuilder-codegen: generated 3, failed 1, duplicates 2
```

Exit status is `1` if any entry failed, otherwise `0` (including zero work). Unresolved or
refused registrations count individually; a duplicate of an attempted destination only
increments `duplicates`. Validation failures preserve prior generated output. This is not
a transaction: successful files remain changed if another entry fails.

Project mode also writes `invoke.generated.ts` next to `project-builder.json`. It adds every
registered schematic to the `InvokeRegistry` interface of `@pbuilder/sdk/commons`, under the
name an `invoke` uses, `"<collection>:<schematic>"`, with its `input` and `result` types. A
schematic that declares no Result has `result: undefined`. `invoke` reads the registry: for a
listed name, wrong inputs or a wrong use of the Result fail to compile, and any other name stays
untyped. A schematic registered under two
names gets both keys. The file is rewritten only when every entry succeeds, so a failed run
keeps the previous registry, and it gets the same output-link and containment refusals as
`schema.generated.ts`. Collections from other libraries are not typed yet. A collection or
schematic name that is empty or contains `:` fails its entry: a qualified name holds exactly one
`:`, so the engine cannot invoke it. Two entries may share a directory only with the same role;
a second entry with another role fails and names the first, so one directory keeps one Result type.

`pbuilder-codegen` does not format its output in the project's style, so a formatter such as
Prettier may rewrite `schema.generated.ts` and `invoke.generated.ts`, and `prettier --check` may
report them. Each codegen run writes the files again, which undoes any reformatting. Leave them
to the generator and list them in the formatter's ignore file, for example `.prettierignore`:

```text
**/schema.generated.ts
invoke.generated.ts
```

New JSON reads reject static nonregular inputs. Linux/macOS retain descriptor-bound output
leaf checks; other platforms retain the existing writer after project-mode leaf validation.
These checks do not promise protection against parent-directory substitution races or a
universal filesystem sandbox. Native Windows and packaged-distribution verification remain
separate from source-test evidence.

Registration fixtures follow the observed CLI **v0.9.5** contract at
`e1280b4486d24ca0eb458471f26b0226523ae774`. That access-controlled compatibility evidence
is not a public configuration specification or a guarantee about future CLI versions;
older optional-export pointer examples do not describe this project-mode contract.

## The seven mutations

Everything a factory can do to the tree is one of seven mutation verbs, all imported from
`@pbuilder/sdk/commons`:

| Verb | What it schedules |
|---|---|
| [`create(path, opts)`](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/authoring-verbs.md#create) | A new file. `path` and `template` are template strings rendered against one `options` object; the `templateFile` overload renders a package-local file instead. |
| [`replaceContent(path, content)`](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/authoring-verbs.md#replacecontent) | Wholesale replacement of an existing file's content. |
| [`remove(path)`](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/authoring-verbs.md#remove) | A deletion. An absent path is rejected with `path-not-found`. |
| [`rename(path, newName)`](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/authoring-verbs.md#rename) | A basename-only rename in place. |
| [`move(path, toDir)`](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/authoring-verbs.md#move) | A move to a different directory. |
| [`copy(from, to)`](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/authoring-verbs.md#copy) | A tree-to-tree copy, chainable via the returned handle. |
| [`copyIn(from, to)`](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/authoring-verbs.md#copyin) | A package-local file copied into the tree **verbatim** — never rendered. |

The verbs that write to a new path — `create`, `rename`, `move`, `copy`, `copyIn`, and
`scaffold` — are fail-closed on collision. Each accepts a `conflict` strategy for a destination that
already exists — `"error"` (the default), `"overwrite"` or `"keep-existing"` — and the strategy
belongs to that one call: `create` and `scaffold` take it inside their options/args object,
the rest as a trailing argument.

Four companions round out the surface:

- [`find(path).read()`](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/authoring-verbs.md#the-read-trichotomy-findpathread) — read
  a file back from the staging tree.
- [`glob(pattern, { ignore })`](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/authoring-verbs.md#many-files-at-once-globpattern--ignore-)
  resolves a handle for every file the pattern matches, ordered by path, or `[]` when none
  does. Every dialect has its own `glob`, which keeps the files of the extensions it declares.
- [`scaffold({ from, to, options })`](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/authoring-verbs.md#scaffold) — mirror an
  entire package-local folder into the tree, with dynamic file names. The workhorse for
  multi-file generators — see [Scaffolding a folder of templates](#scaffolding-a-folder-of-templates).
- [`pendingDirectives()`](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/pending-directives.md) — inspect the directives still **pending**. A `read()`
  drains the buffer, so call it before reading if you want the full picture.

### What to keep in mind

Rules that save you real debugging time — each one is a mistake we've watched happen:

- **Always pass `options: {}` to `create`**, even when the template has no tokens. The
  type requires it — and in untyped call sites (plain JS, `any`) omitting it puts
  `undefined` in the directive batch, rejecting the write as unrepresentable.
- **`find().read()` is a trichotomy**: `undefined` means the file is absent, `""` means it
  exists and is empty. Branch on `=== undefined` — never `if (!content)`, which conflates
  the two. (`classifyContent()`, from the same module, turns the result into a value you
  can `switch` over exhaustively.)
- **A read serves at most 8 MiB (8388608 bytes).** Reading a larger file, through
  `find().read()` or a dialect handle's `read`, `inspect` or `modify`, rejects with
  `ReadTooLargeError` (`path`, `size`, `limit`). Catch it to skip the file: the run goes on
  and its other writes commit. Uncaught, the factory fails and nothing is written.
- **A file the dialect cannot parse rejects with `DialectParseError`** (`path`). Catch it to
  skip the file: the run goes on, its other handles keep working and its writes commit.
  Uncaught, the factory fails and nothing is written.
- **Make mutations idempotent.** Factories re-run against already-generated projects; check
  whether your marker/import/entry is already present before inserting it. The step-5
  example shows the read-back mechanics — a production factory would also skip the append
  when the name is already listed.
- **Nothing touches disk while your factory runs.** Verbs *schedule* directives; during the
  Run the engine stages them on the staging tree only (that's why reading a path you
  created earlier in the same run sees the staged content). Disk writes happen at Commit,
  after the factory returns — a thrown error before return means nothing is written
  at all.
- **Errors are structured.** A rejected run surfaces an `AuthoringError` with
  `verb`/`path`/`reason` fields telling you which directive failed and why (one label
  quirk: content replacement reports `verb: "modify"` — including plain
  `replaceContent()`) — see the [error contract](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/authoring-errors.md).

## How templates work

`create`'s `path` and `template` are both **template strings**, rendered against the same
single `options` object — that's the core idea:

```ts
create("src/{= .name | dasherize =}/{= .name | dasherize =}.component.ts", {
  template:
    "export class {= .name | classify =}Component {\n" +
    "{= range .methods =}  {= .name =}() {}\n{= end =}}\n",
  options: {
    name: "userProfile",
    methods: [{ name: "load" }, { name: "save" }],
  },
});
```

renders the path `src/user-profile/user-profile.component.ts` with content:

```ts
export class UserProfileComponent {
  load() {}
  save() {}
}
```

The essentials:

- **Delimiters are `{= =}`, not `{{ }}`.** Inside them you reference options with a leading
  dot: `{= .name =}`, nested walks like `{= .user.address.city =}`, and `{= . =}` for the
  current context inside a loop.
- **Rendering happens in the engine at `builder execute` time.** Your factory ships the
  template and options verbatim — so template errors (a typo'd option name, a type
  mismatch) surface at run time. The test harness stores the raw `{= .name =}` text unless
  the test passes `render: true`, which renders the way the engine does (see
  [Testing your factory](#testing-your-factory)).
- **7 pipes transform string values**, chained left to right with `|`. From `"userProfile"`:
  `upper` → `USERPROFILE`, `lower` → `userprofile`, `capitalize` → `UserProfile`,
  `dasherize` → `user-profile`, `underscore` → `user_profile`, `camelize` → `userProfile`,
  `classify` → `UserProfile`. There is **no pluralize**, and `classify` does **not**
  singularize (`users` → `Users`, not `User`) — if you need the singular, pass it in your
  options.

The syntax comes from Go's `text/template`, **not** JavaScript — two rules prevent most of
the surprises:

- **Blocks open with a keyword and close with `{= end =}`** — no braces. Loops are `range`
  (the dot becomes the current element), conditionals are `if`/`else if`/`else`:

  ```
  {= range .methods =}  {= .name =}() {}
  {= end =}
  {= if eq .kind "primary" =}main{= else =}other{= end =}
  ```

- **Comparisons and logic are operator-first function calls**, never infix: `eq a b`,
  `ne`, `lt`, `gt`, `and`, `or`, `not` — `a === b && c` does not exist; you write
  `and (eq .a .b) .c`.

Two traps worth knowing before they bite: **empty arrays and objects are falsy** (so
`{= if .items =}` is the "has items" check — no `.length`), and **number literals must match
the numeric type** they're compared against (option numbers are decimals: `eq .count 2.0`,
never `eq .count 2`).

If templating gets in your way, there is always a way out: build the final
strings in TypeScript and pass a token-free template — it renders verbatim. For the full
language — `with`, variables, whitespace rules, output-path templating, sandbox limits, and
the error taxonomy — see [Authoring `create` templates](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/create-templates.md).

## Scaffolding a folder of templates

For anything bigger than a couple of files, don't write one `create()` per file — keep a
folder of template files inside your schematic package and mirror it with **`scaffold`**:

```
schematics/service/
├── schema.json
├── schema.generated.ts
├── factory.ts
└── files/                                       # your template folder
    ├── __name@dasherize__.service.ts.template
    ├── __name@dasherize__.spec.ts.template
    └── config/
        └── settings.json
```

```ts
import { scaffold } from "@pbuilder/sdk/commons";
import type { Input } from "./schema.generated.ts";

export default (input: Input) => {
  scaffold({
    from: "files",
    to: "src/services/__name@dasherize__",
    options: { name: input.name },
  });
};
```

With `name: "userProfile"` this emits `src/services/user-profile/user-profile.service.ts`,
`…/user-profile.spec.ts`, and `…/config/settings.json` — contents rendered against the same
`options`, using the template language above.

### Dynamic file names

File and folder names carry dynamic values through **filename tokens**:

- `__name__` becomes `{= .name =}` — the `name` option, rendered into the path.
- `__name@pipe__` becomes `{= .name | pipe =}` — same 7 pipes as templates, so
  `__name@dasherize__.service.ts` with `name: "userProfile"` lands as
  `user-profile.service.ts`.
- The `to` destination is translated the same way — that's how one `scaffold` call fans out
  into a per-option directory (`to: "src/services/__name@dasherize__"` above).

`scaffold` only rewrites the marker syntax; the rendering itself happens in the engine,
exactly as for `create` templates.

Three more per-entry controls, applied in a pinned order (`rename` first, token translation
second, `.template` strip last):

- **`.template` suffix** — stripped from the destination name. Use it to keep template
  files from looking like real source to your editor/tooling
  (`user.service.ts.template` → `user.service.ts`).
- **`rename`** — a static remap table matched against the *original* source-relative path,
  for the odd file whose destination doesn't follow the pattern.
- **`include` / `exclude`** — glob filters over the original paths (`*` within a segment,
  `**` across segments; `exclude` wins).

Each surviving file renders as a template, except the ones you list in `binary` (globs over
the original paths, like `include`), which are copied byte for byte (`copyIn`). A file that is
not valid text and is not listed rejects with a `binary: [...]` suggestion, and a file too
large for one emit frame rejects naming its size; neither is ever copied unrendered. Caveats: an empty `from`
folder is a silent no-op (and npm packaging commonly drops empty directories — ship a
placeholder if the folder's presence matters) while `include`/`exclude` filters that
eliminate every entry reject loudly, nested symlinked directories are skipped
silently while a symlinked `from` root rejects outright, and a single call caps at 10,000
entries. Full edge-and-error semantics:
[`scaffold` in Authoring verbs](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/authoring-verbs.md#scaffold).

`scaffold`, `copyIn`, and `create({ templateFile })` resolve **package-local** files
(relative to your schematic's folder), so the run must know where that package is — the CLI
passes this automatically; in tests you pass `packageDir` yourself (below).

## Testing your factory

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
  against the `result` its `schema.json` declares (see [Returning a Result](#returning-a-result)).
  It is `undefined` when the factory declares none or the run failed.

- `role: "evaluation"` with `name: "collection:schematic"` runs the factory as an
  [evaluator](#evaluators): `result.result` holds its Findings with their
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

## Beyond the verbs: dialects

When string-level mutation isn't enough — "add an import to this module", "set a prop on
this JSX element" — **dialects** provide structured, AST-aware operations for one file
type: see [authoring a dialect](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/authoring-a-dialect.md) for the full story. The SDK
ships these: `@pbuilder/sdk/typescript`, `@pbuilder/sdk/react`, `@pbuilder/sdk/nestjs`,
`@pbuilder/sdk/angular`, `@pbuilder/sdk/json`, `@pbuilder/sdk/yaml`, `@pbuilder/sdk/css`,
`@pbuilder/sdk/csharp`, `@pbuilder/sdk/aspnet`, and `@pbuilder/sdk/msbuild`.

A dialect's entry point is its own `find(path)`: it opens a **coalescing, awaitable
handle**. Every op you chain mutates the same live AST, and the handle serializes to
exactly **one** `replaceContent`-style directive when it flushes — chaining three ops does
not produce three writes. Its `glob(pattern, { ignore })` opens every matching file of the
dialect's extensions the same way.

### `@pbuilder/sdk/typescript`

```ts
import * as ts from "@pbuilder/sdk/typescript";

await ts.find("src/index.ts")
  .addImport("readFileSync", "node:fs")
  .addFunction("hi", "(): void {}", { export: true });
```

| Op | What it does |
|---|---|
| `addImport(name, from, opts?)` | Adds `import { name } from "from"`, merging into an existing clause from the same module. Idempotent — calling it twice never duplicates the import. With `{ position: "sorted" }` the name goes into its alphabetical place inside the braces and a new declaration goes next to its folder siblings; existing imports never move. |
| `addDefaultImport(name, from)` | Adds `import name from "from"`, merging into a declaration of that module with no default yet. Rejects a second default under another name. |
| `addNamespaceImport(name, from)` | Adds `import * as name from "from"`, merging into a default-only declaration; beside named imports it opens its own. |
| `addTypeImport(name, from)` | Adds `import type { name } from "from"` as its own statement. A no-op when the module already imports `name`, by value or as a type. |
| `addSideEffectImport(from)` | Adds `import "from"`. A no-op when that bare import already exists. |
| `addReExport(name, from)` | Adds `export { name } from "from"`, merging into an existing re-export of that module. Rejects a name the file already exports. |
| `addExportAll(from, { as? })` | Adds `export * from "from"`, or `export * as ns from "from"` with `{ as: "ns" }`. |
| `removeImport(name, from)` | Removes the named binding; deletes the whole statement when it was the last one. Idempotent on an absent binding. |
| `removeExport(name, from)` | Removes a named re-export; deletes the statement when it was the last one. Idempotent on an absent one. |
| `removeExportAll(from, { as? })` | Removes `export * from "from"` (or the `as` form). Idempotent on an absent one. |
| `sortImports()` | Sorts import declarations by module (packages first, then relative paths) and the names inside each one's braces. Only reorders, never combines or removes; nothing moves across a blank line, a comment, or a side-effect import. A no-op on a sorted file. |
| `addArrayElement(locator, element)` | Appends to the array literal `locator` points at (a variable, a call argument, or a decorator argument, then a `path` of keys and `{ key: "value" }` matches), keeping its layout. Creates missing keys; a no-op when the element is already listed. `element` is an identifier, or `{ expression }` for code. |
| `addClassProperty(className, name, initializer, opts?)` | Adds `{scope }{readonly }name = initializer;` to the only class named `className`, after its last property. A no-op when the same property exists; any other member named `name` rejects. |
| `addFunction(name, source, opts?)` | Appends a top-level function. `source` **includes** the braces (`"(): void {}"`). A no-op when the same declaration exists; another binding of `name` rejects. |
| `addVariable(name, initializer, opts?)` | Appends a top-level variable (`kind` defaults to `const`). A no-op when the same declaration exists; another binding of `name` rejects. |
| `addClass(name, source, opts?)` | Appends a top-level class. `source` **excludes** the braces — the op adds them. A no-op when the same declaration exists; another binding of `name` rejects. |
| `calls(callee?)` | Query. Resolves to `[{ callee, line, column, args }]` for every call and `new` expression whose callee is written as `callee` (every one when omitted). Each argument is a read value `{ text, constant, value? }`. |
| `assignments(property)` | Query. Resolves to `[{ target, operator, line, column, value }]` for every assignment to a property of that name, with any operator. `el["x"]` is not a property access and is not returned. |
| `getImports()` | Query. Resolves to `[{ from, typeOnly, line, column, bindings }]` for every import declaration; each binding is `{ kind, name, local }`. A `type` modifier on one named binding is not reported. |
| `.modify(fn)` | The universal escape hatch: direct [ts-morph](https://ts-morph.com) access to the file's AST for anything the named ops don't cover. |
| `.inspect(fn)` | The read escape hatch: hands `fn` the same live AST and resolves to what `fn` returns. Ends the chain; a callback that changes the file fails the factory. |

The dialect opens `.ts`, `.mts`, `.cts`, `.js`, `.mjs` and `.cjs` files. On a JavaScript file
(`.js`, `.mjs`, `.cjs`), `addTypeImport` and `addClassProperty`'s `scope`/`readonly` reject, because
they write TypeScript syntax; every other op works.

The queries (`calls`, `assignments`, `getImports`) read instead of write: they resolve to plain
data, place every entry by 1-based `line` and `column`, and resolve to `[]` when nothing matches.
Values are resolved inside the file only. See [reading code with queries](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/typescript-queries.md) for the shapes, the
examples and the limits.

The `add*` ops fail loud on a name collision with an existing value declaration or import
binding (two value declarations sharing a name is invalid TypeScript); a `type`/`interface`
sharing the name does not collide. `source`/`initializer` strings are inserted **verbatim**
— never validated or sanitized — so the author owns their syntax, and anything derived from
untrusted input is the author's responsibility to sanitize.

### `@pbuilder/sdk/react`

Mutates `.tsx` and `.jsx` files — `find()` requires one of those extensions explicitly
(extensionless paths are rejected, never normalized). On `.jsx`, the ops that write TypeScript
syntax (`addTypeImport`, `addComponentProp`, `addClassProperty`'s `scope`/`readonly`) reject,
leaving the file unchanged. The handle carries every
`@pbuilder/sdk/typescript` op plus the JSX ops below, with `.modify(fn)` as the escape hatch
for everything else:

```ts
import * as react from "@pbuilder/sdk/react";

// src/Button.tsx before: const el = <Button />;
await react
  .find("src/Button.tsx")
  .addImport("handleClick", "./handlers")
  .setJsxProp("Button", "onClick", "{handleClick}");
// -> import { handleClick } from "./handlers";
// -> const el = <Button onClick={handleClick} />;
```

| Op | What it does |
|---|---|
| `setJsxProp(target, prop, value?)` | Sets a prop on **the one** element `target` names: a tag (`"Button"`) or a tag plus props that narrow it (`{ tag: "Route", props: { path: '"/users"' } }`) — zero or multiple matches reject loudly. `value` takes three forms: `'"hi"'` (string), `'{count}'` (expression), or omitted (boolean shorthand). |
| `removeJsxProp(target, prop)` | Removes a prop from **the one** element `target` names. An absent prop is a no-op; a `{...spread}` is never touched. |
| `addJsxChild(target, jsx)` | Appends `jsx` (one JSX element or fragment, emitted verbatim) as the last child of **the one** element `target` names, at the siblings' indentation; a self-closing target becomes an open/close pair. A child with the same text already there is a no-op. |
| `wrapJsxElement(target, wrapper)` | Wraps **the one** element `target` names in `wrapper`, a self-closing JSX element whose props are kept (`'<QueryProvider client={qc} />'`). A target already directly inside that tag is a no-op. |
| `addHookCall(component, statement)` | Inserts one statement (emitted verbatim) into the body of the component named `component` — a top-level `function` or a `const` arrow/function expression — after its leading hook calls. An identical statement already there is a no-op. |
| `addComponentProp(component, name, type, options?)` | Adds `name: type` (`name?:` with `{ optional: true }`) to the component's props type — inline, or an `interface`/`type` literal in the same file — and to its destructured parameter. Same name and type is a no-op; a different type rejects. |
| `renameJsxElement(target, tag)` | Renames **the one** element `target` names, opening and closing tag together. Imports are not touched. |
| `jsxAttributes(name)` | Query. Resolves to `[{ element, line, column, value? }]` for every JSX attribute of that name, on any element. `value` is the read value of the string or of the expression inside the braces; an attribute with no value has none, and a spread attribute is never returned. |

`setJsxProp`'s `value` is emitted verbatim into executable code — same trust boundary as
the TypeScript `source` strings. One React-specific subtlety: an inserted prop lands after
a trailing `{...spread}`, so it **wins** at runtime under React's later-position precedence.

### `@pbuilder/sdk/json`

Mutates `.json` and `.jsonc` files by path, editing only the bytes it changes: comments,
indentation, key order, and line endings survive. Paths are arrays (`["scripts", "build"]`,
`["plugins", 0]`).

```ts
import * as json from "@pbuilder/sdk/json";

await json
  .find("package.json")
  .setValue(["scripts", "build"], "tsc")
  .appendItem(["keywords"], "schematics", { unique: true });
```

Named ops: `setValue`, `addKey`, `removeKey`, `renameKey`, `insertItem`, `appendItem`,
`removeItem`, `removeValue`, `replaceItem`, `moveItem`, `merge`, `updateValue`, `moveValue`,
`copyValue`, `sortKeys`. The query `getValue(path)` resolves to `{ value, line, column }`, or to
`undefined` when the path holds no value. `.modify(fn)` exposes [jsonc-parser](https://github.com/microsoft/node-jsonc-parser).
See [the JSON dialect guide](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/json-dialect.md).

### `@pbuilder/sdk/yaml`

Mutates `.yaml` and `.yml` files with the same path-based ops as the JSON dialect, plus
comments, anchors and aliases, merge keys, styles, tags, and multi-document files. A
document no op touched prints byte-identical.

```ts
import * as yaml from "@pbuilder/sdk/yaml";

await yaml
  .find("docker-compose.yml")
  .setValue(["services", "web", "image"], "node:22")
  .setComment(["services", "web"], "Public entrypoint");
```

Extra named ops: `setComment`, `removeComment`, `setAnchor`, `removeAnchor`, `setAlias`,
`addMergeKey`, `setStyle`, `setTag`, `addDocument`, `removeDocument`. The query `getValue(path)`
reads through aliases and merge keys, and also returns the node's comments, anchor and tag.
`.modify(fn)` exposes
[yaml](https://eemeli.org/yaml/). See [the YAML dialect guide](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/yaml-dialect.md).

### `@pbuilder/sdk/css`

Sets and removes declarations in `.css` files, such as design tokens synced into a file that
also holds hand-written rules. A target names one block (`{ selector }`, `{ atRule }`, or
both); a missing block is created at the end of the file, and everything else keeps its bytes.

```ts
import * as css from "@pbuilder/sdk/css";

await css
  .find("tokens.css")
  .setDeclaration({ atRule: "theme" }, "--color-primary", "#1974f9")
  .removeDeclaration({ selector: ":root" }, "--legacy-blue");
```

Named ops: `setDeclaration`, `removeDeclaration`, and the query `getDeclaration(target, property)`,
which ends the chain and resolves to `{ value, important }` (also exported as
`getDeclaration(root, target, property)` for use inside `.modify(fn)`), and the query `getRules()`,
which resolves to every block that holds declarations, with its declarations. `.modify(fn)` exposes
[postcss](https://postcss.org/). See [the CSS dialect guide](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/css-dialect.md).

### `@pbuilder/sdk/csharp`

Adds using directives, base types, members and primary constructor parameters to `.cs` files.
An op that takes a type name can import its namespace with `from`; everything else keeps its bytes.

```ts
import * as csharp from "@pbuilder/sdk/csharp";

await csharp
  .find("src/Shop.Infrastructure/SqlOrders.cs")
  .addBaseType("SqlOrders", "IOrders", { from: "Shop.Application.Ports" })
  .addConstructorParameter("SqlOrders", "db", "ShopDb", { from: "Shop.Data" });
```

Named ops: `addUsing`, `addBaseType`, `addMember`, `addConstructorParameter`. `.modify(fn)` exposes
[web-tree-sitter](https://github.com/tree-sitter/tree-sitter/tree/master/lib/binding_web) and the
C# `language`. The queries `calls(callee)`, `getUsings()` and `getTypes()` read the file back as
plain data; `getTypes()` includes the attributes of each type and member. See
[the C# dialect guide](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/csharp-dialect.md) and
[reading C# with queries](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/csharp-queries.md).

### `@pbuilder/sdk/aspnet`

Every `@pbuilder/sdk/csharp` op, plus `addService`, which registers a service in the dependency
injection container: in the top-level statements of `Program.cs`, or in one
`IServiceCollection` extension method.

```ts
import * as aspnet from "@pbuilder/sdk/aspnet";

await aspnet
  .find("Program.cs")
  .addService("Scoped", "IOrders", "SqlOrders", { serviceFrom: "Shop.Application.Ports", implementationFrom: "Shop.Infrastructure" });
```

It also has the C# queries, and `getServices()` returns every `AddSingleton`, `AddScoped` and
`AddTransient` registration of the file. See [the ASP.NET dialect guide](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/aspnet-dialect.md).

### `@pbuilder/sdk/msbuild`

Adds project references to `.csproj`, `.props` and `.targets` files, and projects to `.slnx`
solutions, by editing the XML text, never through the `dotnet` CLI; the classic `.sln` is rejected.

```ts
import * as msbuild from "@pbuilder/sdk/msbuild";

await msbuild
  .find("src/Shop.Infrastructure/Shop.Infrastructure.csproj")
  .addProjectReference("../Shop.Application/Shop.Application.csproj");

await msbuild.find("Shop.slnx").addProject("src/Shop.Api/Shop.Api.csproj", { folder: "/src/" });
```

Named ops: `addProjectReference`, `addProject`. `.modify(fn)` exposes [saxes](https://github.com/lddubeau/saxes).
The queries `getProjectReferences()`, `getPackageReferences()` and `getProjects()` return the
references of a project and the projects of a solution as plain data.
See [the MSBuild dialect guide](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/msbuild-dialect.md).

### `@pbuilder/sdk/nestjs`

Every `@pbuilder/sdk/typescript` op, plus ops that import a class and register it in the
file's `@Module` decorator, keeping the list's layout.

```ts
import * as nestjs from "@pbuilder/sdk/nestjs";

await nestjs
  .find("src/app.module.ts")
  .addModuleImport("UsersModule", "./users/users.module")
  .addProvider("UsersService", "./users/users.service");
```

Extra named ops: `addProvider`, `addController`, `addModuleImport`, `addExport`. `.modify(fn)`
exposes ts-morph. The query `getModules()` resolves to the metadata lists of every top-level
`@Module` class and leaves the file as it is. See [the NestJS dialect guide](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/nestjs-dialect.md).

### `@pbuilder/sdk/angular`

Every `@pbuilder/sdk/typescript` op, plus ops for standalone components, the application's root
providers, routes, signal inputs, outputs and state, injected dependencies, and `@NgModule`
metadata. Each op adds the imports its code needs.

```ts
import * as angular from "@pbuilder/sdk/angular";

await angular.find("src/app/app.config.ts").addRootProvider({ expression: "provideHttpClient(withFetch())" }, [
  { name: "provideHttpClient", from: "@angular/common/http" },
  { name: "withFetch", from: "@angular/common/http" },
]);
await angular.find("src/app/app.routes.ts").addLazyRoute({ path: "admin", loadChildren: "./admin/admin.routes" });
```

Extra named ops: `addComponentImport`, `addComponentProvider`, `addRootProvider`, `addRoute`,
`addLazyRoute`, `addInjection`, `addInput`, `addModel`, `addOutput`, `addSignal`, `addComputed`,
`addNgModuleImport`, `addDeclaration`, `addNgModuleProvider`, `addNgModuleExport`, `addBootstrap`.
The queries `getMetadata`, `getRootProviders`, `getRoutes` and `getMembers` read the same targets
and leave the file as it is. `.modify(fn)` exposes ts-morph. See
[the Angular dialect guide](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/angular-dialect.md).

### `.modify()` — the universal escape hatch

Every dialect handle carries one universal op alongside its named ops: `.modify(ast => …)`.
Your callback receives the **same live AST instance the named ops mutate** — a ts-morph
`SourceFile` — so anything a named op could do, `.modify()` can do too, without waiting for
a named op to exist:

```ts
import * as ts from "@pbuilder/sdk/typescript";

await ts.find("src/app.module.ts")
  .addImport("BooksModule", "./books/books.module")
  .modify((ast) => {
    // full ts-morph surface available here — decorators, call args, anything
    const imports = ast
      .getClassOrThrow("AppModule")
      .getDecoratorOrThrow("Module")
      .getArguments()[0];
    // …structured edits the named ops don't cover yet
  });
```

Because it joins the same coalescing chain, mixing named ops and `.modify()` on one handle
still flushes as a **single** write. Two things to respect:

- **Operate only on the `ast` the callback hands you.** If your schematic depends on
  ts-morph directly, that is a *separate realm* from the SDK's internal ts-morph — a
  `Node` or `SourceFile` from your own import is not interchangeable with the callback's
  AST, even at the identical ts-morph version. Never pass ts-morph objects across that
  boundary.
- **`.modify()` runs with full process privilege — it is not a sandbox.** Your own
  callbacks are your own trust; before importing a *third-party* dialect or op-pack built
  on it, read [SECURITY.md](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/SECURITY.md).

### `.inspect()` — reading the AST back

`.inspect(ast => value)` is the read counterpart of `.modify()`. It hands the callback the same
live AST, after every op chained before it, and resolves to what the callback returns. It ends
the chain, emits nothing, and is offered to every factory, so a generator can read a value to
decide what to write:

```ts
import * as ts from "@pbuilder/sdk/typescript";

const imports = await ts.find("src/main.ts")
  .addImport("BooksModule", "./books/books.module")
  .inspect((ast) => ast.getImportDeclarations().length);
```

The callback must not change the AST. The SDK prints the file before and after it, and a
difference fails the factory with `inspect() must not change "<path>"`. A callback that throws
fails it with `inspect() on "<path>" threw`, without the original message. Return plain data:
a node you keep goes stale after the next edit.

### Going deeper

Everything dialect-related lives in one reference page —
[Authoring a dialect](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/authoring-a-dialect.md): the complete method-by-method
contracts of both shipped dialects (collision rules, idempotency, rejection semantics),
how coalescing turns chained edits into one directive, async usage, and building a dialect
of your own with `defineDialect`/`defineOpPack`, validated by the conformance kit (the
`./conformance` suite that proves a dialect parses and prints files with full fidelity).
If a named op behaves in a way that surprises you, that page is where the exact contract
is written down.

## Documentation

The full reading path lives in [`docs/guides/`](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/README.md):

1. [Quickstart](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/quickstart.md) — standalone factory package, tsconfig, codegen, test.
2. [Authoring verbs](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/authoring-verbs.md) — the seven verbs + `find().read()` in full.
3. [Authoring `create` templates](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/create-templates.md) — the template language.
4. [Error contract](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/authoring-errors.md) — `AuthoringError` and recovery.
5. [Pending Directives](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/pending-directives.md) — previewing pending changes.
6. [Authoring a dialect](https://github.com/Project-Builder-Schematics/project-builder-sdk/blob/main/docs/guides/authoring-a-dialect.md) — AST-aware mutation per file type.

## Design at a glance

- **Surface ≠ contract** — rich authoring verbs lower to a small, stable IR.
- **AST-agnostic engine** — AST tooling (ts-morph, …) lives in SDK dialect modules, never in
  the engine. New file types are new packages, not engine releases.
- **Bun-native** — factories run as TypeScript directly, no transpile step.

## Development

Contributing to the SDK itself:

```sh
bun install
bun test
bun run typecheck
```

Packaging note: the internal kit under `dist/bounded-contexts/**` ships in the tarball,
documented, not stripped — `./testing`'s runtime imports it, so it must be physically present;
it stays unreachable via `package.json#exports` regardless (the boundary is
advisory-by-convention, not enforced by tarball exclusion).

`conformance/` — SDK↔engine live conformance corpus, consumed by `project-builder-engine` as a
pinned git submodule; see `conformance/README.md` and `docs/contracts/CONFORMANCE-CORPUS-HANDOFF.md`.

### Local registry (Verdaccio)

Test real publishes — tarball, `files`, `exports`, `bin` — before anything reaches npmjs.
Unlike `bun link`, this exercises the actual packaging step, so dist/packaging bugs surface
locally instead of on first contact with a consumer.

```sh
# terminal 1 — start the registry (runs in foreground)
bun run registry:up

# terminal 2 — build + publish the version in package.json under dist-tag `local`
bun run publish:local
```

Consume from another repo (e.g. `project-builder-engine`) by pointing only the `@pbuilder`
scope at the local registry:

```toml
# bunfig.toml
[install.scopes]
"@pbuilder" = "http://localhost:4873"
```

```sh
bun add @pbuilder/sdk@local   # always resolves the latest local publish
```

With npm, use `@pbuilder:registry=http://localhost:4873` in the consumer's `.npmrc` instead.

Notes:

- The `@pbuilder/*` scope is local-authoritative (no npmjs proxy) — a local publish can never
  be shadowed by the public package. Everything else proxies through to npmjs with caching.
- `publish:local` publishes the version currently in `package.json` — publishing the same
  version twice fails, so bump the version or reset the registry storage between publishes.
- To reset the registry, stop it and delete `tools/verdaccio/storage/` (git-ignored).
- Registry config lives in `tools/verdaccio/config.yaml`.

## License

[MIT](./LICENSE)

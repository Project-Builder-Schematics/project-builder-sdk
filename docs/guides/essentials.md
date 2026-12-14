# Authoring essentials

A one-page tour of what a factory can do: the mutation verbs, the rules that save debugging time, the template language and folder scaffolding. Each part links to its full reference.

## The seven mutations

Everything a factory can do to the tree is one of seven mutation verbs, all imported from
`@pbuilder/sdk/commons`:

| Verb | What it schedules |
|---|---|
| [`create(path, opts)`](./authoring-verbs.md#create) | A new file. `path` and `template` are template strings rendered against one `options` object; the `templateFile` overload renders a package-local file instead. |
| [`replaceContent(path, content)`](./authoring-verbs.md#replacecontent) | Wholesale replacement of an existing file's content. |
| [`remove(path)`](./authoring-verbs.md#remove) | A deletion. An absent path is rejected with `path-not-found`. |
| [`rename(path, newName)`](./authoring-verbs.md#rename) | A basename-only rename in place. |
| [`move(path, toDir)`](./authoring-verbs.md#move) | A move to a different directory. |
| [`copy(from, to)`](./authoring-verbs.md#copy) | A tree-to-tree copy, chainable via the returned handle. |
| [`copyIn(from, to)`](./authoring-verbs.md#copyin) | A package-local file copied into the tree **verbatim** — never rendered. |

The verbs that write to a new path — `create`, `rename`, `move`, `copy`, `copyIn`, and
`scaffold` — are fail-closed on collision. Each accepts a `conflict` strategy for a destination that
already exists — `"error"` (the default), `"overwrite"` or `"keep-existing"` — and the strategy
belongs to that one call: `create` and `scaffold` take it inside their options/args object,
the rest as a trailing argument.

Four companions round out the surface:

- [`find(path).read()`](./authoring-verbs.md#the-read-trichotomy-findpathread) — read
  a file back from the staging tree.
- [`glob(pattern, { ignore })`](./authoring-verbs.md#many-files-at-once-globpattern--ignore-)
  resolves a handle for every file the pattern matches, ordered by path, or `[]` when none
  does. Every dialect has its own `glob`, which keeps the files of the extensions it declares.
- [`scaffold({ from, to, options })`](./authoring-verbs.md#scaffold) — mirror an
  entire package-local folder into the tree, with dynamic file names. The workhorse for
  multi-file generators — see [Scaffolding a folder of templates](#scaffolding-a-folder-of-templates).
- [`pendingDirectives()`](./pending-directives.md) — inspect the directives still **pending**. A `read()`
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
- **A read of content that is not valid UTF-8 rejects with `NotUtf8Error`** (`path`, never the
  bytes). It is caught the same way. `isFileRefusal(error)` recognises it, `DialectParseError` and
  `ReadTooLargeError` together and narrows to `FileRefusal` (`path`, `cause`).
- **A file the dialect cannot parse rejects with `DialectParseError`** (`path`, and `line` and `column` for the tree-sitter dialects `csharp`, `aspnet`, `python`, `php` and `go`). Catch it to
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
  `replaceContent()`) — see the [error contract](./authoring-errors.md).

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
  [Testing your factory](./testing.md)).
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
the error taxonomy — see [Authoring `create` templates](./create-templates.md).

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
[`scaffold` in Authoring verbs](./authoring-verbs.md#scaffold).

`scaffold`, `copyIn`, and `create({ templateFile })` resolve **package-local** files
(relative to your schematic's folder), so the run must know where that package is — the CLI
passes this automatically; in tests you pass `packageDir` yourself (below).

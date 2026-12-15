# Authoring verbs

Every author verb lives on `@pbuilder/sdk/commons` — the same entry every schematic imports
from. Each verb schedules a directive; nothing is staged until the Session drains its buffer (on
the next `read()`, or when the factory returns).

## The seven verbs

The SDK ships seven author verbs whose rejections share one closed `AuthoringVerb` label
union — `create`, `replaceContent`, `remove`, `rename`, `move`, `copy`, and `copyIn` — the
last a by-reference sibling of `copy` that copies straight from the package rather than
rendering a template. `scaffold` (below) is an eighth, separately shipped mutation: it fans
out into `create`/`copyIn` directives per entry rather than carrying its own label.

## Package-local reads: the boundary

`create({ templateFile })`, `copyIn`, and `scaffold` each read a source that lives on the
package's own disk, resolved against the Session's `packageDir`. The author rule:

> the SDK rejects lexical `../` or absolute source paths, always; everything a schematic
> reads lives inside its package — symlinks are followed without target verification (see
> SECURITY.md), except `scaffold`'s own walk ROOT (`from`'s final path component), which
> rejects a symlinked directory outright rather than following it (ruling 16 — see the
> `scaffold` section below).

What the boundary is now: the SDK screens the *literal* path shape (no `..` segment, no
absolute form) before touching disk — it does **not** re-derive a containment ceiling
against the resolved filesystem target. A source path with no literal `..` segment that
resolves, through an in-package symlink, to a file outside the package is read
successfully, not rejected — this is a deliberate, documented residual (see
[SECURITY.md](../../SECURITY.md)), not an oversight. For a path that crosses the wire
by-reference (`copyIn`, a by-reference `scaffold` entry), the engine independently
re-derives its own containment ceiling at apply time (`by-reference-copy-wire`
REQ-BRC-02) — that check, not this SDK-side screen, is what a by-reference consumer
should rely on for containment.

### `create`

```ts
function create<S>(
  path: string,
  opts: { template: string; options: { [K in keyof S]: S[K] }; conflict?: ConflictStrategy }
): WritableHandle;
function create(path: string, opts: { template: string; options: JsonValue; conflict?: ConflictStrategy }): WritableHandle;
function create(
  path: string,
  opts: { templateFile: string; options: JsonValue; conflict?: ConflictStrategy }
): WritableHandle;

type ConflictStrategy = "error" | "overwrite" | "keep-existing";
```

Schedules a file-creation directive and returns a `WritableHandle` for chaining — nothing
is staged until the Session drains its buffer (on the next `read()`, or when the factory returns). `path` and
`template` are both **template strings**, rendered independently against the same `options`;
the full template mini-language (delimiters, the 7 pipes, loops, conditionals) lives in
[Authoring `create` templates](./create-templates.md) — this page only covers the call
itself. The generic `S` overload narrows `options` to a schema's keys at the type level only;
the runtime behavior is identical to the plain `CreateOptions` overload.

The third overload swaps the inline `template` string for `templateFile` — a package-local
path (resolved against the Session's `packageDir`), read at emission time; its content becomes
the same `template` field the engine renders. `templateFile`'s own VALUE is read verbatim by
content — it does **not** go through `scaffold`'s rename → token-translation → `.template`-strip
filename pipeline (below); this is an explicit request to render one named file, not a
per-entry folder walk.

```ts
import { create } from "@pbuilder/sdk/commons";

create("src/index.ts", {
  template: "export const version = '{= .version =}';",
  options: { version: "1.0.0" },
});
```

```ts
// templateFile overload — reads the template from disk instead of inlining it
create("src/index.ts", {
  templateFile: "index.ts.template",
  options: { version: "1.0.0" },
});
```

**Edge and error semantics:**

- A target path that already exists in the workspace rejects unless the create declares
  `conflict: "overwrite"` or `conflict: "keep-existing"` (`"error"` is the default, so it
  fails closed) — `AuthoringError` with `verb: "create"`, `reason: "path-collision"`. Under
  `"overwrite"` the file is replaced; under `"keep-existing"` the create is skipped and the
  file stays. A path this run created is never in conflict: the later write wins. An option
  that is not one of the three strategies, or a leftover `force` key, rejects with
  `reason: "invalid-input"`.
- `templateFile` is only usable inside a Session started with `packageDir` — there is no
  resolution anchor otherwise (`reason: "invalid-input"`, never a silent cwd fallback).
- A `templateFile` that is binary (a null byte or invalid UTF-8 anywhere in the file) or
  larger than the 64 MiB inline-render limit fails loud with `reason: "invalid-input"` — it
  never silently falls back to a by-reference copy.
- A `templateFile` that is missing, is not a regular file, or can't be read surfaces
  `reason: "source-not-found" | "source-not-regular-file" | "source-unreadable"` — the
  same three reasons `copyIn` and `scaffold` share for their own package-local reads (see
  [Error contract](./authoring-errors.md)). A literal `../` segment or an absolute
  `templateFile` path rejects `reason: "invalid-input"` instead, before any read — see the
  author rule below.

### `replaceContent`

```ts
function replaceContent(path: string, content: string): WritableHandle;
```

Schedules an in-place, wholesale content replacement for an **existing** file — `content` is
a raw string, not a template. A rejected run (the target does not exist, `reason:
"path-not-found"`) throws `AuthoringError`. Distinct from a dialect handle's `.modify(fn)`
escape hatch (see [Authoring a dialect](./authoring-a-dialect.md)), which mutates a live AST
in place rather than replacing text wholesale — but both lower to the **same** wire mutation,
so a rejected `.replaceContent()` reports `verb: "modify"` on its `AuthoringError`, not
`"replaceContent"`. This is deliberate, not a stale rename (see
[Error contract](./authoring-errors.md)).

```ts
import { replaceContent } from "@pbuilder/sdk/commons";

replaceContent("src/config.json", '{ "version": "2.0.0" }');
```

### `remove`

```ts
function remove(path: string): void;
```

Schedules a file deletion. The file must be present when the deletion reaches the engine:
removing a file that does not exist, or that this run already removed or moved away, is rejected
with `path-not-found`. Check with `find(path).read()` first when the file may be absent.

```ts
import { remove } from "@pbuilder/sdk/commons";

remove("src/legacy.ts");
```

### `rename`

```ts
function rename(path: string, newName: string, opts?: { conflict?: ConflictStrategy }): WritableHandle;
```

Schedules a basename-only rename, returning a handle for the new path (the directory is
unchanged — only the last path segment is replaced). When the new name already exists in the workspace, `conflict` decides: `"error"` (the
default) rejects with `reason: "path-collision"`, `"overwrite"` replaces the file and
`"keep-existing"` skips the rename. A rename behaves exactly like a move. A rename to the
file's own name is a no-op: nothing is sent to the engine.

```ts
import { rename } from "@pbuilder/sdk/commons";

rename("src/foo.ts", "bar.ts");
```

### `move`

```ts
function move(path: string, toDir: string, opts?: { conflict?: ConflictStrategy }): WritableHandle;
```

Schedules a move to a different directory, returning a handle for the new location. When
the destination already exists in the workspace, `conflict` decides: `"error"` (the default)
rejects with `reason: "path-collision"` and both paths stay intact, `"overwrite"` gives the
destination the source's content and the source is gone, and `"keep-existing"` skips the move,
leaving both paths intact. A move whose destination equals its source is a no-op, never a collision:
nothing is sent to the engine.

```ts
import { move } from "@pbuilder/sdk/commons";

move("src/utils/helper.ts", "src/shared");
```

### `copy`

```ts
function copy(from: string, to: string, opts?: { conflict?: ConflictStrategy }): WritableHandle;
```

Schedules a tree-to-tree copy, returning a handle you can chain further edits onto — the
fake test harness stages its content, so a chained `.read()` on the returned handle sees it.
When the destination already exists in the workspace, `conflict` decides: `"error"` (the
default) rejects with `reason: "path-collision"`, `"overwrite"` replaces it and
`"keep-existing"` skips the copy.

```ts
import { copy } from "@pbuilder/sdk/commons";

copy("src/template.ts", "src/generated/output.ts");
```

### `copyIn`

```ts
function copyIn(from: string, to: string, opts?: { conflict?: ConflictStrategy }): void;
```

Copies ONE package-local file (`from`, resolved against the Session's `packageDir`) into the
tree, always by-reference — never classified or rendered, even when the source is plain
text containing template-like sequences. This is `copy`'s sibling for package-local sources;
contrast with `create({ templateFile })`, which explicitly RENDERS a package-local source
instead.

Unlike `copy`, `copyIn` returns `void`, not a `WritableHandle`: a by-reference destination's
bytes exist only after the engine applies the directive — the fake test harness never
materializes them, so a handle chaining over tree content would lie about content that was
never staged. This asymmetry with `copy` (which *does* stage tree-to-tree content the fake
can chain over) is deliberate.

```ts
import { copyIn } from "@pbuilder/sdk/commons";

copyIn("assets/logo.svg", "src/generated/logo.svg");
```

**Edge and error semantics:**

- `from`/`to` are mandatory — a missing one rejects `reason: "invalid-input"` before any
  emission.
- Only usable inside a Session started with `packageDir` — otherwise `reason: "invalid-input"`,
  never a cwd fallback.
- The source is screened lexically (`../`/absolute rejects `reason: "invalid-input"`
  pre-read, see the author rule below), then validated for existence and
  regular-file-ness, surfacing `reason: "source-not-found" | "source-not-regular-file" |
  "source-unreadable"` — the same three reasons `create({ templateFile })` and `scaffold`
  share. The SDK does **not** re-check that the resolved source stays inside the package
  (see [SECURITY.md](../../SECURITY.md)) — a source path with no literal `..` segment that
  resolves through an in-package symlink to a file outside the package is read
  successfully, not rejected.
- A destination that already exists in the workspace rejects `reason: "path-collision"`,
  `verb: "copyIn"`, unless the call declares `conflict: "overwrite"` or `"keep-existing"` — the author never called `copy`, but the label still names the actual
  offending call.

## `scaffold`

```ts
interface ScaffoldOptions {
  from: string;
  to: string;
  options?: JsonValue;
  include?: string[];
  exclude?: string[];
  rename?: Record<string, string>;
  conflict?: ConflictStrategy;
}

function scaffold(args: ScaffoldOptions): void;
```

Walks a package-local folder (`from`, resolved against the Session's `packageDir`) and mirrors
every entry into `to`, emitting one `create` or `copyIn` directive per entry — `scaffold` is
not itself in the `AuthoringVerb` label union above; a rejection it triggers surfaces under
whichever underlying verb (`create`/`copyIn`) or `invalid-input` reason applies. `from`/`to`
are mandatory; `options` defaults to `{}`, `include` defaults to matching everything,
`exclude` defaults to matching nothing (`exclude` wins on overlap), `rename` defaults to no
remap, and `conflict` defaults to `"error"`.

Each source-relative path runs through a pinned three-step pipeline before it becomes a
destination:

1. **`rename`** — a static remap table (`Record<originalSourceRelativePath,
   newDestinationRelativePath>`) matched against the *original*, pre-translation source path.
   This is distinct from the `rename()` verb above, which renames one already-targeted file's
   basename at emit time rather than remapping a folder-walk's per-entry destination.
2. **Filename token translation** — `__name__` becomes `{= .name =}`; `__name@pipe__` becomes
   `{= .name | pipe =}`. These are rendered later by the same engine described in
   [Authoring `create` templates](./create-templates.md) — `scaffold` only rewrites the
   marker syntax, it never renders anything itself. `to` is translated the same way, so one
   `scaffold` call can fan out into a per-option destination directory (e.g.
   `to: "src/services/__name@dasherize__"`).
3. **`.template` suffix strip** — applied last, so the marker must survive step 2 to be
   recognized.

Before any of this, every file and folder name under `from` is checked as it is written on
disk, including names that `include`/`exclude` would drop. A name is rejected on every
operating system, and the call schedules nothing, when it:

- holds `{=` or `=}` — use the `__name__` token form instead (a lone `{`, `}` or `=` is fine);
- holds any of `|`, `"`, `<`, `>`, `:`, `?`, `*` or `\`, or a control character;
- is a Windows device name before its first dot, in any letter case: `CON`, `PRN`, `AUX`,
  `NUL`, `COM0`–`COM9`, `LPT0`–`LPT9`, or `COM`/`LPT` followed by `¹`, `²` or `³`
  (`con.ts` and `NUL .txt` are rejected, `CONSOLE.ts` and `com10.ts` are not);
- ends in a dot or a space.

The error names the path and the rule, for example
`invalid input: scaffold file name "src/a|b.ts": the name "a|b.ts" breaks the rule "forbidden character" (vertical bar)`.
The same rules apply to the `to` prefix and to every `rename` value, as you write them and
before token translation, since their components also become destination names: write a token
as `__name__`, never as `{= .name =}`. Their errors open with `scaffold "to" "<to>"` or
`scaffold rename value "<value>"` instead of `scaffold file name`. A `.` component, as in
`to: "."` or `"./out"`, is allowed.
A token's key starts with a letter, so `___name__.ts` becomes `_{= .name =}.ts`.

`include`/`exclude` filtering runs against the *original* source-relative path, using a
hand-rolled minimal glob dialect: `*` matches within one path segment, `**` matches across
segments. Each surviving entry then renders (emits `create`), unless it matches one of the
`binary` globs, matched against the same original path: those are copied byte for byte
(emit `copyIn`) and never read. The author declares the copies; size and options never turn a
render into a copy.

```ts
import { scaffold } from "@pbuilder/sdk/commons";

scaffold({
  from: "templates/service",
  to: "src/services",
  options: { name: "billing" },
  exclude: ["*.spec.ts"],
  binary: ["**/*.png"],
});
```

**Edge and error semantics:**

- An entry not declared in `binary` that is not valid UTF-8 text (a null byte or an invalid
  sequence anywhere in the file) rejects `reason: "invalid-input"`, naming it and suggesting
  the declaration: `invalid input: source "<path>" is not valid text, so it cannot be rendered —
  declare it in scaffold's binary option (binary: ["<pattern>"]) to copy it byte for byte`.
- An entry to render whose `create` directive, options included, does not fit one emit frame
  rejects `reason: "invalid-input"`, naming it and its size in bytes. Until splitting a
  render across frames is designed, make the file smaller or declare it in `binary`.
- An entry that is both `.template`-marked and declared in `binary` rejects
  `reason: "invalid-input"`: the marker asks for rendering, the declaration for a copy.
- A `binary` glob that matches nothing is allowed. `binary` must be an array of strings,
  like `include`/`exclude`.

- A `from` folder with zero entries no-ops silently.
- `include`/`exclude` eliminating every entry rejects fail-loud (`reason: "invalid-input"`),
  naming the filters — a distinct outcome from the empty-folder no-op above, never collapsed
  into it.
- Two or more sources collapsing to the same destination (after the pipeline) reject
  fail-loud (`reason: "invalid-input"`), naming every offending source.
- The walk never descends into a NESTED symlinked directory discovered during the walk —
  skipped silently, no error, regardless of where its target resolves. A symlinked walk
  root itself (`from`) is held to a stricter standard: it rejects (`reason: "invalid-input"`)
  rather than being followed or silently skipped — but this root check inspects only
  `from`'s FINAL path component; a symlink at a MID-path segment (e.g. `from: "link/sub"`,
  where `link` is a symlink and `sub` is a real directory reached through it) is not
  detected, and the walk proceeds through it — the same documented residual SECURITY.md
  already covers for `create`/`copyIn` reads.
- `from` resolving to the package root itself (`""`, `"."`, or `"./"`) rejects fail-loud
  (`reason: "invalid-input"`) — ruling 17 (2026-07-29); `scaffold` never implicitly mirrors
  the whole package.
- The walk is capped at 10,000 enumerated entries per call; exceeding it rejects fail-loud,
  naming the bound.
- Only usable inside a Session started with `packageDir` — otherwise `reason: "invalid-input"`,
  never a cwd fallback.
- A per-entry package-local read failure surfaces `reason: "source-not-found" |
  "source-not-regular-file" | "source-unreadable"` — the same three reasons `copyIn` and
  `create({ templateFile })` share. A per-entry source path with a literal `../` segment or
  an absolute form rejects `reason: "invalid-input"` instead, before any read.
- Once past the filters, a downstream `create`/`copyIn` collision under the default `"error"` still
  rejects `reason: "path-collision"` like any other write; `conflict` (default `"error"`)
  passes through unchanged to every emitted directive, with no per-file override.

`scaffold` returns `void` — fire-and-forget, no chainable handle, unlike `create`/`copy`.

**Packaging caveat.** The empty-folder no-op above depends on `from` existing on disk at run
time — npm tarball packaging commonly drops empty directories, so an empty `from` folder that
relies on the no-op may not survive `npm publish` at all. Ship at least a placeholder file if
the folder's presence matters.

## The read-trichotomy: `find(path).read()`

`find(path)` locates an existing file and returns a handle for reading or removing it.
`read()` resolves to exactly one of three states — never a truthiness check:

- **`absent`** — the path does not exist. `read()` resolves `undefined`.
- **`empty`** — the file exists but its content is the exact empty string `""`.
- **`present`** — any other string, including falsy-looking ones like `"0"` or `"false"`.

```ts
import { find, create, replaceContent } from "@pbuilder/sdk/commons";

const content = await find("src/config.ts").read();
if (content === undefined) {
  create("src/config.ts", { template, options });
} else if (content === "") {
  replaceContent("src/config.ts", seedContent);
} else {
  replaceContent("src/config.ts", patch(content));
}
```

Branch on the three outcomes with strict `=== undefined` / `=== ""` comparisons — never
`if (!content)`, which silently merges `undefined`, `""`, `"0"`, and `"false"`.
`classifyContent()` (also exported from `@pbuilder/sdk/commons`) names the trichotomy
directly, for an exhaustive `switch` instead of manual comparisons:

```ts
import { classifyContent } from "@pbuilder/sdk/commons";

switch (classifyContent(content)) {
  case "absent":
    // ...
    break;
  case "empty":
    // ...
    break;
  case "present":
    // ...
    break;
}
```

### A file over the read limit

A read serves at most 8 MiB (8388608 bytes). Reading a larger file rejects with
`ReadTooLargeError`, from `@pbuilder/sdk/commons`, which carries the file's `path`, its `size`
and the `limit`, all in bytes. Catching it leaves the run usable, so an evaluation can skip
the file or report it and go on; the run's other writes still commit. Uncaught, the factory
fails with a message that names the path and the limit, and nothing is written.

```ts
import { find, ReadTooLargeError } from "@pbuilder/sdk/commons";

let content: string | undefined;
try {
  content = await find("dist/bundle.js").read();
} catch (error) {
  if (!(error instanceof ReadTooLargeError)) throw error;
  skipped.push(`${error.path} (${error.size} bytes)`);
}
```

A dialect handle reads the same way. `read()` and `inspect()` reject with the error. A chainable
op such as `.modify()` returns no promise of its own, so the next `await` of the handle throws
it, and a handle that is never awaited fails the factory when the run ends. Catching the error
from a later `read()` or `inspect()` on the same handle covers that op too, since it is the same
file and the same limit: its edit is dropped and the run goes on. `ReadTooLargeError.cause` is
`"read-ceiling"`.

An [evaluator](./results-and-evaluators.md#evaluators) can turn the error into a
finding of its own, so a large file shows up in its report instead of failing the evaluation:

```ts
import type { Input, Result } from "./schema.generated.ts";
import { glob, ReadTooLargeError } from "@pbuilder/sdk/commons";

export default async (input: Input): Promise<Result> => {
  const items: Result["items"] = [];
  for (const file of await glob("src/**/*.ts")) {
    try {
      if ((await file.read())?.includes("debugger")) {
        items.push({ rule: "no-debugger", message: "remove the debugger statement", severity: "error", path: file.path });
      }
    } catch (error) {
      if (!(error instanceof ReadTooLargeError)) throw error;
      items.push({
        rule: "file-too-large",
        message: `${error.size} bytes, over the read limit of ${error.limit} bytes, so it was not checked`,
        severity: "warning",
        path: error.path,
      });
    }
  }
  return { items };
};
```

When the error is not caught, the runner writes one machine-readable line to stderr before its
failure note, so the engine can tell this failure from any other factory failure without
parsing the note (see the [wire spec](../contracts/engine-sdk-wire-spec.md#naming-the-factory-in-messages)).
The line is the same for the other two file refusals, with the kind `not_utf8` or `unparsable`
(R-16):

```text
pbuilder-runner-fault: {"kind":"read_ceiling_exceeded","path":"dist/bundle.js","size":8388609,"limit":8388608}
pbuilder-runner-fault: {"kind":"not_utf8","path":"assets/logo.png"}
pbuilder-runner-fault: {"kind":"unparsable","path":"src/broken.ts"}
```

### A file that is not valid UTF-8

A read of content that is not valid UTF-8 text, such as an image or a compiled file, rejects with
`NotUtf8Error`, from `@pbuilder/sdk/commons` (E-46). It carries the file's `path`, workspace-relative,
and its message is `the file "<path>" is not valid UTF-8 text`: it names the file and never echoes
its bytes. It is a file refusal like the read-ceiling error above and the parse error below, so
catching it leaves the run usable and the factory's other writes still commit. It does not fail the
Session the way a rejected op does (A-10). Uncaught, the factory fails and nothing is written,
except in an [evaluator](./results-and-evaluators.md#files-an-evaluation-could-not-check).

```ts
import { create, find, NotUtf8Error } from "@pbuilder/sdk/commons";

try {
  await find("assets/logo.png").read();
} catch (error) {
  if (!(error instanceof NotUtf8Error)) throw error;
  create("report.txt", { template: `skipped ${error.path}`, options: {} });
}
```

### Catching every file refusal: `isFileRefusal`

The three refusals above concern one file and leave the run usable. `isFileRefusal(error)`, from
`@pbuilder/sdk/commons`, recognises all of them, so a factory that skips any file it cannot read
catches one family and not three classes. It narrows the error to `FileRefusal`, which carries the
`path` and a `cause`: `"not-utf8"`, `"unparsable"` or `"read-ceiling"`. A missing requirement
(`RequirementNotDeclaredError`) is not a file refusal, and neither is any other error, so a bug in
the factory still surfaces.

```ts
import { glob, isFileRefusal } from "@pbuilder/sdk/commons";

const skipped: string[] = [];
for (const file of await glob("src/**/*")) {
  try {
    await file.read();
  } catch (error) {
    if (!isFileRefusal(error)) throw error;
    skipped.push(`${error.path}: ${error.cause}`);
  }
}
```

### A file the dialect cannot parse

When a dialect cannot parse a file, the op, query or callback that needed the parse rejects
with `DialectParseError`, from `@pbuilder/sdk/commons`, which carries the file's `path`. Its
message is `dialect operation failed: could not parse "<path>"`. For the `csharp`, `aspnet`,
`python`, `php` and `go` dialects, which parse with tree-sitter, the error also carries `line` and
`column`, counted from 1: where the first node tree-sitter marks as an error or as missing starts.
That is where the grammar's error recovery begins, which is not always where you would point; an
unclosed brace can put it on the first line of the file. The two fields are absent when the tree
shows no error, as for a `python` file whose indentation CPython rejects, and for every other
dialect. Catching it leaves the run
usable: the factory's other handles keep working and its writes still commit. This holds in
every role and for every dialect, whether the workspace or the run itself wrote the content.
Uncaught, the factory fails and nothing is written.

An evaluator runs over code it does not control, such as a generated file or a file in the
middle of a merge. It can skip the file and report the others:

```ts
import { isFileRefusal } from "@pbuilder/sdk/commons";
import * as ts from "@pbuilder/sdk/typescript";

for (const file of await ts.glob("src/**/*.ts")) {
  try {
    if ((await file.calls("crypto.createHash")).length > 0) {
      items.push({ rule: "weak-hash", message: "use a stronger hash", severity: "warning", path: file.path });
    }
  } catch (error) {
    if (!isFileRefusal(error)) throw error;
  }
}
```

In an evaluator, a file skipped like this is not lost: the Reply lists it as
[unchecked](./results-and-evaluators.md#files-an-evaluation-could-not-check) unless the evaluator
reports a finding on that path. `DialectParseError.cause` is `"unparsable"`; it is the refusal's own
name, never the error the parser threw.

## Many files at once: `glob(pattern, { ignore })`

`find` opens one literal path. `glob` opens every file a pattern matches and resolves to their
handles, ordered by path. When no file matches it resolves `[]`, never an error. It is
asynchronous because it lists the files first, so a forgotten `await` is a type error rather than
a silent empty loop.

```ts
import { glob } from "@pbuilder/sdk/commons";

for (const file of await glob("src/domain/**", { ignore: ["**/*.test.ts"] })) {
  const content = await file.read();
}
```

`*` matches any run of characters inside one path segment, `?` one character, `**` as a whole
segment any number of segments (zero included), and `{a,b}` either alternative. Every other
character is literal: there is no negation and no character class, so `ignore` is the only way
to leave files out. A pattern with an alternative that leaves the workspace, such as `../**` or
an absolute path, is rejected.

Every handle carries the workspace-relative path its ops act on as `path`: the path `find` was
given, the one `glob` listed, or the result path of the write verb that returned it. It is not
normalized, so `find("./a.ts").path` is `"./a.ts"`. Inside a dialect's `inspect`, the AST keeps
the dialect's own parse name, so read `path` from the handle.

`glob` sees the run, as `find(...).read()` does: a file created earlier in the run is listed and
a file removed earlier is not. Only files are listed; symbolic links never are.

Every dialect has a `glob` too, which keeps only the files whose extension the dialect declares.
See [the dialect guide](./authoring-a-dialect.md#many-files-glob).

In an [evaluator](./results-and-evaluators.md#evaluators) every `glob` result is
narrowed to the scope the `include` and `exclude` inputs name. `find` is not.

## Running a child schematic: `invoke(name, inputs)`

A composite schematic hands part of its work to another schematic. `invoke` runs the child
schematic `name`, written `collection:schematic`, with `inputs` as its input values, and resolves
the child's Result, or `undefined` when the child returns none. The collection must be declared in
the Manifest of the library the parent lives in.

```ts
import { ChildFailedError, invoke } from "@pbuilder/sdk/commons";

const port = await invoke("@company/ports:allocate", { service: "api" });

try {
  await invoke("@company/ui:button", { name: "save" });
} catch (error) {
  if (!(error instanceof ChildFailedError) || error.reason !== "invalid-input") throw error;
}
```

`pbuilder-codegen --project` types these calls. It writes `invoke.generated.ts` next to
`project-builder.json`, which adds every declared local schematic to the `InvokeRegistry`
interface of `@pbuilder/sdk/commons` under its `collection:schematic` name. For a name listed
there, `inputs` must match the child's Input type and the call resolves to its Result type, or to
`undefined` when the child declares no Result. A wrong or missing input is a compile error, and so
is using the Result as another type. `inputs` can be left out only when every input of the
child is optional. A name the registry does not list, or a name held in a `string` variable,
takes any inputs and resolves to `unknown`, as before. Include `invoke.generated.ts` in the
project's `tsconfig.json` so the compiler reads it.
Codegen does not format the file in the project's style and writes it again on every run, so list
it in the formatter's ignore file, for example `.prettierignore`, instead of reformatting it.

```ts
// project-builder.json registers "ports" with the schematic "allocate", whose Result is a number.
const port: number = await invoke("ports:allocate", { service: "api" });
```

Before the child starts, every edit the parent made is sent, so the child sees them, including a
dialect edit that was not awaited. After it returns, the child's edits are part of the run: a
`find(...).read()` sees them, and a dialect handle opened before the call reads its file again on
its next op. The handle keeps its tree, and any node kept from it, when the child left the file
unchanged; when the child changed the file, the handle parses it again and a kept node must be
looked up again inside `.modify()`. Nothing reaches the disk until the whole run commits.

A child that fails rejects with a `ChildFailedError` naming the `child` and the `reason`, one of
`exception`, `invalid-input`, `invalid-result`, `runner-guard`, `instruction-rejected` and
`invoke-still-running`. Its edits are discarded. Unhandled, it fails the parent; caught, the parent
carries on as if the child had not run. An undeclared collection rejects with an
`UndeclaredCollectionError`, a declared collection without that schematic with an
`UnknownSchematicError` naming both, and an engine that cannot launch a child with an
`InvokeUnavailableError`; either can be caught the same way. The runner sets no time limit on a
child.

A run holds at most 32 schematics on its stack at once, the root at depth 1 and each child one
deeper; the limit is fixed. An `invoke` past it starts nothing and rejects with a
`FrameDepthExceededError` naming the `limit`. It is the invoking factory's own error, not a failed
child: catch it to stop a recursion, or leave it and it fails that factory.

To test a composite schematic, give `runFactoryForTest` the children it invokes. Each runs on a
fork of the run's tree, validated against its own `schema.json` when you pass its `packageDir`:

```ts
import { runFactoryForTest } from "@pbuilder/sdk/testing";

const result = await runFactoryForTest(factory, { service: "api" }, {
  children: { "@company/ports:allocate": { factory: () => 8080, packageDir: "./ports/allocate" } },
});
```

Without `children`, every `invoke` rejects with `InvokeUnavailableError`.

A child with `role: "evaluation"` returns its Findings, each with the child's qualified name as
`source`, and runs read-only like an evaluation Frame in the engine: its edits never reach the
run, even when it succeeds.

## Next steps

- [Error contract](./authoring-errors.md) — what `AuthoringError` looks like and how to
  assert against it.
- [Pending Directives](./pending-directives.md) — preview a factory's pending changes before anything is staged.
- [Authoring a dialect](./authoring-a-dialect.md) — structured, AST-aware mutation for one
  file type (e.g. `@pbuilder/sdk/typescript`), built on top of these same verbs.

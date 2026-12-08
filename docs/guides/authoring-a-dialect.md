# Authoring a dialect

A **dialect** is an AST-library adapter: it teaches the SDK how to parse, mutate, and print one
file type. A dialect bundles three things — file extensions, a parse/print pair, and an
**op-pack** (the mutation vocabulary an author calls on a handle).

This document covers exactly the dialect-authoring surface this SDK ships today: the generic
contract (`defineDialect`/`defineOpPack`/`withOps`), the universal `.modify()` escape hatch and its read counterpart `.inspect()`, and
the two dialects currently shipped — `@pbuilder/sdk/typescript`, whose op-pack has widened past
its original thin starter shape (`addImport`) to sixteen named ops and three queries (`calls`, `assignments`, `getImports`; see [reading code with queries](./typescript-queries.md)). It opens `.ts`, `.mts`, `.cts`, `.js`, `.mjs` and `.cjs` files. The ops are: `addImport`,
`addDefaultImport`, `addNamespaceImport`, `addTypeImport`, `addSideEffectImport`, `addReExport`,
`addExportAll`, `addFunction`, `addVariable`, `addClass`, `removeImport`, `removeExport`,
`removeExportAll`, `addArrayElement`, `addClassProperty`, `sortImports`; and `@pbuilder/sdk/react`, a deliberately minimal v1
pair for `.tsx`/JSX authoring: `setJsxProp` and `addImport`, plus the TypeScript queries and `jsxAttributes`.

## Two audiences

Per [ADR-0009](../adr/0009-two-audiences-contributor-kit.md), this SDK has two
distinct audiences:

- **Authors** consume a published dialect (e.g. `@pbuilder/sdk/typescript`) inside a schematic —
  they call `find(path)` and chain ops.
- **Contributors** build a NEW dialect by calling `defineDialect`/`defineOpPack`/`withOps`.

### For authors: using a dialect

```ts
import * as ts from "@pbuilder/sdk/typescript";

await ts.find("src/index.ts").addImport("readFileSync", "node:fs");
```

`find(path)` opens a coalescing, awaitable handle. Every op you chain on it — `addImport`, or the
universal `.modify()` — mutates the SAME live AST; the handle serializes to exactly one `modify`
directive at flush (see "Coalescing" below).

`addImport(name, from)` adds `import { name } from "from";` to the file's import list, merging
into an existing named-import clause from the same module if one is already present (calling it
twice with the same name and module is idempotent — no duplicate import line).

The other import forms each have their own op, all idempotent on their own output and all
rejecting a `name` already bound elsewhere in the file:

| Op | Emits | Notes |
|---|---|---|
| `addDefaultImport(name, from)` | `import name from "from";` | Merges into a declaration of `from` that has no default yet (`import name, { a } from "from"`). Rejects when `from` already has a default import under another name. |
| `addNamespaceImport(name, from)` | `import * as name from "from";` | Merges into a default-only declaration (`import Def, * as name from "from"`); beside named imports it opens its own declaration. Rejects when `from` already has a namespace import under another name. |
| `addTypeImport(name, from)` | `import type { name } from "from";` | Always its own declaration, never merged and never the inline `{ type name }` form. A no-op when `from` already imports `name`, by value or as a type, inline or not. |
| `addSideEffectImport(from)` | `import "from";` | Its own declaration; a no-op only when a bare `import "from"` already exists. |

```ts
await ts
  .find("src/main.ts")
  .addDefaultImport("express", "express")
  .addTypeImport("Request", "express")
  .addSideEffectImport("reflect-metadata");
// -> import express from "express";
// -> import type { Request } from "express";
// -> import "reflect-metadata";
```

Re-exports, for barrel files, follow the same rules. They reject a name the file already exports
by any route — another re-export, an `export * as`, or an exported declaration — because two
exports sharing a name are invalid TypeScript:

| Op | Does | Notes |
|---|---|---|
| `addReExport(name, from)` | Adds `export { name } from "from";` | Merges into a non-type-only `export { … } from "from"`. Matched by source name, so `export { name as Y }` already counts. |
| `addExportAll(from, { as? })` | Adds `export * from "from";`, or `export * as ns from "from";` with `{ as: "ns" }` | The two forms are different statements; each is a no-op only on its own output. |
| `removeExport(name, from)` | Removes `name` from `export { … } from "from"` | Deletes the statement when it was the last specifier. Matched by source name, never the alias. Never touches local `export { x }` or `export *`. |
| `removeExportAll(from, { as? })` | Removes `export * from "from"` (or the `as` form) | Each form only removes itself; absent is a no-op. |

```ts
await ts.find("src/index.ts").addReExport("UserService", "./user.service").addExportAll("./dto");
// -> export { UserService } from "./user.service";
// -> export * from "./dto";
```

`addArrayElement(locator, element)` appends to an array literal nested inside the file, such as
a `providers` list. The `locator` starts at one of three roots and then follows a `path`:

| Root | Starts at |
|---|---|
| `{ variable: "appConfig", path }` | The initializer of the top-level variable |
| `{ call: "bootstrapApplication", argument: 1, path }` | That argument of the only call to `bootstrapApplication` |
| `{ decorator: "NgModule", path }` | The argument of the only `@NgModule(...)` decorator |

Each `path` segment is either an object key (`"providers"`) or a match, `{ path: "admin" }`, that
selects the only array element whose `path` property is that string. There are no numeric
indices: an index silently points at the wrong element once the array is reordered. At every
step the op looks through `as`, `satisfies`, `<T>` assertions, non-null `!`, and parentheses.

```ts
await ts
  .find("src/app/app.config.ts")
  .addArrayElement({ variable: "appConfig", path: ["providers"] }, { expression: "provideHttpClient()" });
// export const appConfig = { providers: [provideRouter(routes)] };
// -> export const appConfig = { providers: [provideRouter(routes), provideHttpClient()] };

await ts
  .find("src/app/app.routes.ts")
  .addArrayElement({ variable: "routes", path: [{ path: "admin" }, "providers"] }, "AdminGuard");
```

- The new element follows the list's layout: a one-line list stays on one line, a multi-line
  list gets a new line at the last entry's indentation, and a trailing comma stays trailing.
- Missing keys are created (`{}` becomes `{ providers: [X] }`), and so is the next missing call
  or decorator argument (`bootstrapApplication(App)` becomes
  `bootstrapApplication(App, { providers: [X] })`). A missing root, an argument past the next
  one, or a match that selects nothing rejects: the op never invents them. A missing key in an
  object with a spread (`{ ...base }`) or a computed key also rejects, because a created key could
  silently shadow one the object already gets; so does a key defined by a getter or setter.
- The root and every match must select exactly one node; zero or several reject.
- An element already in the array is a no-op. Elements are compared token by token, so spacing,
  line breaks, comments, and trailing commas do not count.
- A plain string `element` must be a valid identifier. Code goes in `{ expression: "..." }`, which
  must parse as exactly one expression, so it cannot close the array or add statements. Its
  content is otherwise inserted verbatim and is author-trusted, like `addFunction`'s `source`:
  never build it from consumer input.
- The op adds no import. Pair it with `addImport` for the element's binding.

`addClassProperty(className, name, initializer, options?)` adds a property to an existing class:
`{scope }{readonly }name = initializer;`, where `options` is
`{ scope?: "public" | "protected" | "private"; readonly?: boolean }` and nothing is written for
an omitted option.

```ts
await ts.find("src/app/user.service.ts").addClassProperty("UserService", "http", "inject(HttpClient)", {
  scope: "private",
  readonly: true,
});
// export class UserService {
//   private readonly cache = new Map<string, User>();
// -> private readonly http = inject(HttpClient);
//
//   load(id: string) { … }
// }
```

- The class is the only one in the file named `className`; zero or several reject.
- The property goes after the class's last property, so properties stay above the constructor
  and the methods. A class with no property gets it as its first member, above that member's
  JSDoc; an empty class gets a new line at its own indentation plus two spaces. A one-line class
  stays on one line, and a comment after the last property stays on that property's line.
- A property with the same declaration, compared token by token and ignoring a trailing `;`, is
  a no-op. Any other member named `name`, a method included, rejects.
- `initializer` must parse as exactly one expression and is otherwise author-trusted, like
  `addArrayElement`'s `{ expression }`. The op adds no import.

`addImport(name, from, { position: "sorted" })` keeps imports in order as it adds them: the name
goes into its alphabetical place inside the braces, and a new declaration goes next to its folder
siblings, before the first of them that sorts after it. It matches the file's quotes and
semicolons like every insertion.

```ts
// import { BookOpen, Users } from "lucide-react";
// import { authorHandlers } from "./domains/authors.mock";
// import { config } from "./config";
await ts.find("src/mocks/handlers.ts")
  .addImport("LayoutDashboard", "lucide-react", { position: "sorted" })
  .addImport("bookHandlers", "./domains/books.mock", { position: "sorted" });
// import { BookOpen, LayoutDashboard, Users } from "lucide-react";
// import { authorHandlers } from "./domains/authors.mock";
// import { bookHandlers } from "./domains/books.mock";
// import { config } from "./config";
```

- Order is case-insensitive. Package specifiers (`react`, `node:fs`, `@/lib`) sort ahead of
  relative ones.
- Folder siblings are the existing imports that share the most leading path segments with
  `from`. With no import in the file, the declaration goes where the unsorted form puts it.
- Existing imports never move, so a file that was out of order stays out of order around the new
  line. A new declaration goes above a comment attached to the import it precedes.

`sortImports()` sorts the whole file's imports with the same order, and the names inside each
declaration's braces, keeping a multi-line layout.

- It only reorders: it never combines two declarations of one module, removes an unused import,
  or reformats one.
- Declarations move only within a run of consecutive imports. A blank line, a comment, a
  side-effect import (`import "./polyfills";`, whose position is behaviour), or a declaration with
  a comment attached to it ends the run, and nothing crosses it. Braces that contain a comment
  keep their order.
- On a sorted file it writes nothing.

`addFunction(name, source, options?)` inserts a new top-level function declaration at the end of
the file, in call order: `options?.export` prepends `export `. `source` INCLUDES the function's
`{ … }` braces — the full signature-and-body text, e.g. `"(): void {}"` for
`function hi(): void {}` — a deliberate contrast with `addClass`'s `source`, which EXCLUDES its
braces (that op supplies them itself). `addFunction` REJECTS when a value declaration
(`function`/`const`/`let`/`var`/`class`) or an import binding already exists under `name` —
imports MERGE (safe, multiple modules can share a name), but two value declarations sharing a
name produce invalid TypeScript, so this op fails loud instead of silently colliding. The one
exception is the declaration the op would write itself: when the file already has it, compared
token by token (spacing, comments and a trailing `;` aside), the file stays as it is, so running a
schematic twice does not fail. A `type`/`interface` under the same name does NOT collide
(TypeScript legally permits a value and a type to share an identifier).

```ts
// source includes braces:
await ts.find("src/index.ts").addFunction("hi", "(): void {}", { export: true });
// -> export function hi(): void {}
// contrast addClass, whose source EXCLUDES braces (the op adds them itself).
```

`addVariable(name, initializer, options?)` inserts a new top-level variable declaration at the end
of the file, in call order: `{export }{kind} {name} = {initializer};`. `options?.kind` defaults to
`"const"` (also accepts `"let"`/`"var"`); `options?.export` prepends `export `. Rejects under the
SAME collision rule as `addFunction` — a value declaration or import binding already existing
under `name` fails loud; `type`/`interface` do not collide.

```ts
await ts.find("src/index.ts").addVariable("counter", "0", { export: true, kind: "let" });
// -> export let counter = 0;
```

`addClass(name, source, options?)` inserts a new top-level class declaration at the end of the
file, in call order: `{export }class {name} {\n{source}\n}`. `source` EXCLUDES the class's
`{ … }` braces — the op supplies them itself, a deliberate contrast with `addFunction`'s `source`,
which INCLUDES its braces. Rejects under the SAME collision rule as `addFunction`.

```ts
// source excludes braces:
await ts.find("src/index.ts").addClass("Point", "  x = 0;");
// -> class Point {\n  x = 0;\n}
// contrast addFunction, whose source INCLUDES braces (the op does NOT add them itself).
```

"An import binding" covers every import form — named, default (`import X from "m"`), and
namespace (`import * as X from "m"`) — type-only ones included.

Every op validates its `name` before it touches the file: it must be a plain ASCII JavaScript
identifier (`^[A-Za-z_$][A-Za-z0-9_$]*$`), not a reserved or strict-mode-restricted word
(`class`, `await`, `eval`, `arguments`, …), and not `__proto__`, `constructor`, or `prototype`.
A rejected name leaves the file unchanged, and `removeImport` rejects it even when there was
nothing to remove. `addVariable`'s `kind` rejects anything other than `"const"`, `"let"`, or
`"var"`.

`addFunction`'s/`addVariable`'s/`addClass`'s `source`/`initializer` strings are inserted
VERBATIM — never validated or sanitized. The author owns their own syntax, the same trust
contract `.modify()` carries.

`removeImport(name, from)` removes the named binding from `from`'s import clause. Idempotent:
removing an ABSENT binding is a no-op (zero directives emitted) — mirrors `addImport`'s own
idempotency. Removing the LAST remaining named binding in an import clause deletes the entire
import statement — no dangling `import {} from "from"`. An aliased specifier
(`{ readFileSync as rf }`) is matched by the module-EXPORTED name (`readFileSync`), not the local
alias `rf`. Scope: NAMED-binding imports only — default and namespace imports are out of scope
for this op.

A dialect handle's `.replaceContent(content)` REJECTS when an AST-op directive (any named op, or
`.modify()`) is still OPEN — buffered, not yet drained by a read or flush — on the SAME handle:
the pending AST edit would otherwise be silently lost to `.replaceContent()`'s own wholesale
overwrite. This is asymmetric and narrowly scoped: `.replaceContent()` with no AST op pending is
unaffected; an AST op enqueued AFTER `.replaceContent()` is unaffected (the restriction is
directional); and `.read()` is the documented escape — it drains the pending AST op first, so
`.replaceContent()` called AFTER a `.read()` is a legitimate sequential edit, not a collision:

```ts
const handle = ts.find("src/index.ts").addImport("readFileSync", "node:fs");
await handle.read(); // drains the pending addImport edit
handle.replaceContent("new content"); // succeeds — the documented escape
```

### `@pbuilder/sdk/react` — a second dialect

`@pbuilder/sdk/react` mutates `.tsx` files — TypeScript source containing JSX syntax — and
`.jsx` files, which parse as JavaScript with JSX. Both get the same handle; on `.jsx`,
`addTypeImport`, `addComponentProp` and `addClassProperty`'s `scope`/`readonly` reject at call
time, leaving the file unchanged, because they write TypeScript syntax a `.jsx` file cannot
hold. The dialect routes the two extensions with `byExtension` (see "One `find` for several
extensions" below). The handle carries every `@pbuilder/sdk/typescript`
op (`addImport`, `addDefaultImport`, `addFunction`, and the rest) plus the JSX ops
`setJsxProp`, `removeJsxProp`, `addJsxChild`, `wrapJsxElement`, `renameJsxElement`,
`addHookCall` and `addComponentProp`; further JSX ops are tracked as the React op-catalog follow-up. Until those land,
`.modify(fn)` is the escape hatch for anything the shipped ops don't cover — the same
universal verb the TypeScript dialect's authors already reach for.

`find(path)` requires an explicit `.tsx` or `.jsx` extension — extensionless paths are rejected, never normalized.
This is deliberate: an assumed extension would be ambiguous between `Button.tsx` and `Button.jsx`, so neither is ever picked for you.

The worked example below is the COALESCED author journey — `addImport` and `setJsxProp` on ONE
handle:

```ts
import * as react from "@pbuilder/sdk/react";

// src/Button.tsx before: const el = <Button />;
await react
  .find("src/Button.tsx")
  .addImport("handleClick", "./handlers")
  .setJsxProp("Button", "onClick", "{handleClick}");
// -> import { handleClick } from "./handlers";
// ->
// -> const el = <Button onClick={handleClick} />;
```

`addImport(name, from)` is the TypeScript dialect's own op: it merges `name` into an EXISTING
named-import clause from the SAME module, or inserts a fresh `import { name } from "from";`
otherwise — idempotent. `addImport("React", "react")` always prints `import { React } from
"react"`; use `addDefaultImport("React", "react")` for `import React from "react"`.

`setJsxProp(target, propName, value?)` targets the ONE element `target` names — zero matches or
more than one match both reject loudly (never a silent first-match). `value` accepts three forms:
a quoted string (`'"hi"'` → `hi="hi"`), an expression container (`'{count}'` → `hi={count}`), or
an omitted value (boolean shorthand, `hi`, no `=`).

#### Picking one of several same-tag elements

`target` is a tag name (`"Button"`) or an object that adds props to narrow the match. A string
prop value must equal the attribute's initializer text as written in the source; `true` matches
the prop with any value, shorthand included:

```ts
// src/App.tsx before:
// <Routes>
//   <Route path="/" element={<Home />} />
//   <Route path="/users" element={<Users />} />
// </Routes>
await react
  .find("src/App.tsx")
  .setJsxProp({ tag: "Route", props: { path: '"/users"' } }, "caseSensitive");
// -> <Route path="/users" element={<Users />} caseSensitive />
```

The reject message names the tag and the prop names, never the prop values.

`removeJsxProp(target, propName)` removes `propName` from the ONE element `target` names. An
absent prop is a no-op, and a `{...spread}` is never touched, even when it may carry the prop.

`addJsxChild(target, jsx)` appends `jsx` as the last child of the ONE element `target` names.
`jsx` must be exactly one JSX element or fragment; anything else rejects without echoing it. The
child goes on its own line at the siblings' indentation, or inline when the element's content is
inline; a self-closing target becomes an open/close pair. A child with the same text already
present is a no-op, so re-running a generator does not duplicate it. `jsx` is emitted verbatim,
the same trust boundary as `setJsxProp`'s `value`:

```ts
// src/App.tsx before:
// <Routes>
//   <Route path="/" element={<Home />} />
// </Routes>
await react.find("src/App.tsx").addJsxChild("Routes", '<Route path="/users" element={<Users />} />');
// -> <Routes>
// ->   <Route path="/" element={<Home />} />
// ->   <Route path="/users" element={<Users />} />
// -> </Routes>
```

`wrapJsxElement(target, wrapper)` wraps the ONE element `target` names in `wrapper`, which must be
exactly one self-closing JSX element; its props are kept. A target whose direct parent already
has the wrapper's tag is a no-op. `wrapper` is emitted verbatim, like `setJsxProp`'s `value`:

```ts
// src/main.tsx before: root.render(<App />);
await react.find("src/main.tsx").wrapJsxElement("App", "<QueryProvider client={queryClient} />");
// -> root.render(<QueryProvider client={queryClient}><App /></QueryProvider>);
```

#### Component ops

Ops that take a `component` name find it among the file's top-level `function Name` declarations
(exported or not) and top-level `const Name =` arrow functions or function expressions. A wrapped
component (`memo(...)`, `forwardRef(...)`) is not found; zero or several matches reject.

`addHookCall(component, statement)` inserts `statement` after the component's leading hook calls
(statements calling `useX(...)` or `React.useX(...)`), or first when there are none, at the body's
indentation. `statement` must be exactly one statement and is emitted verbatim; an identical
statement already in the body is a no-op; an expression-bodied arrow (`() => <div />`) rejects:

```ts
// src/Form.tsx before:
// export function Form() {
//   const [name, setName] = useState("");
//   return <form />;
// }
await react.find("src/Form.tsx").addHookCall("Form", "const t = useTranslation();");
// -> export function Form() {
// ->   const [name, setName] = useState("");
// ->   const t = useTranslation();
// ->   return <form />;
// -> }
```

`addComponentProp(component, name, type, options?)` adds `name: type` (or `name?: type` with
`{ optional: true }`) to the component's props type and, when the props parameter is
destructured, `name` to the destructuring (before a `...rest` element). The props type is the
first parameter's inline type literal, or an `interface` or `type` literal declared in the same
file and referenced by name; an imported or untyped props type rejects. A component without
parameters gets `({ name }: { name: type })`. The same name with the same type text is a no-op; a
different type rejects. `type` must be exactly one type and is emitted verbatim:

```ts
// src/Card.tsx before:
// interface CardProps {
//   title: string;
// }
// export function Card({ title }: CardProps) { ... }
await react.find("src/Card.tsx").addComponentProp("Card", "subtitle", "string", { optional: true });
// -> interface CardProps {
// ->   title: string;
// ->   subtitle?: string;
// -> }
// -> export function Card({ title, subtitle }: CardProps) { ... }
```

`renameJsxElement(target, tag)` renames the ONE element `target` names, opening and closing tag
together; nested elements with the same tag are left alone, and renaming to the same tag is a
no-op. Imports are not touched: chain `addImport` for the new component.

#### The `value` trust boundary

`setJsxProp`'s `value` is emitted verbatim as the prop's expression/string initializer. The SDK performs no validation, escaping, or sanitisation on `value` — it becomes executable code in the generated file.
You are solely responsible for ensuring `value` is not derived from untrusted input (schema `options`, CLI answers, network data) without your own sanitisation. By contrast, `elementName` and `propName` ARE validated name arguments and are NOT a trusted-code channel.

#### Spread-precedence warning

An inserted prop lands after the element's last existing prop — including after a trailing `{...spread}`. An inserted explicit prop lands AFTER a trailing `{...spread}` and therefore WINS at React runtime (later-position precedence).
For example, `<Button {...rest} />` plus `setJsxProp("Button", "onClick", "{safe}")` prints `<Button {...rest} onClick={safe} />`, and `safe` wins even if `rest` also supplies an `onClick`.

#### The `addImport` collision-reject limitation

`addImport` REJECTS when `name` is already bound elsewhere in the file under a different binding — whether from a different module, or the same module under an alias or a type-only specifier — and resolving the naming conflict is your responsibility, since `addImport` takes no alias argument to route around it.
For example, `import { useState } from "react";` plus `addImport("useState", "./local")` rejects rather than emitting a second, invalid `import { useState } from "./local";` declaration; renaming the existing import or choosing a different `name` is on you. The same applies to a same-module alias (`import { Foo as x } from "./a"` + `addImport("x", "./a")`) and a same-module type-only import (`import type { Icon } from "./icons"` + `addImport("Icon", "./icons")`).
The rejection also covers a TOP-LEVEL VALUE-NAMESPACE declaration sharing the name — `function`/`const`/`let`/`var`/`class`/`enum`/`namespace` — since it is the same duplicate-binding problem under a different syntax: a component file declaring `function Icon() { return null; }` plus `addImport("Icon", "./icons")` rejects rather than emitting `import { Icon } from "./icons";` alongside the existing declaration; a `type`/`interface` declaration sharing the name does NOT collide (TypeScript legally permits a value and a type to share an identifier).

### For contributors: building a dialect

A dialect is assembled from three kit verbs:

- **`defineDialect(descriptor)`** — assembles a `Dialect` from a descriptor: `name` (the
  package an author-defined dialect ships in, see "Shipping your own dialect"), `extensions`
  (file-extension matchers), `ast: { parse, print, retire? }` (the AST parse/print pair, and
  an optional `retire` described under "Several handles on one file"), and `ops` (the
  dialect's own op-pack, `{}` if none). Any other descriptor field is a compile error. The resulting `find` (and every `withOps` composition of it) throws synchronously on
  a path whose basename does not end in a declared extension, naming the file and the
  declared extensions; a bare extension (`.ts`) or a stem ending in a dot (`a..ts`) is
  rejected too. Several dialects may declare the same extension: the author picks one by
  importing its `find`. See its JSDoc `@example` in `src/bounded-contexts/authoring/domain/services/define-dialect.ts` for a runnable snippet.
- **`defineOpPack(ops)`** — declares a named record of ops over one AST type, usable standalone
  (shareable across dialects targeting the same AST type) before any `withOps` composition. See
  its JSDoc `@example` in `src/bounded-contexts/authoring/domain/services/define-dialect.ts`.
- **`withOps(base, ...packs)`** — composes additional op-packs onto a base dialect; the resulting
  handle type is the INTERSECTION of the base's ops and every attached pack's ops. An op from an
  unattached pack, or a typo, is a compile error. See its JSDoc `@example` in
  `src/bounded-contexts/authoring/domain/services/define-dialect.ts`. At composition time, `withOps` also runs an eager, synchronous,
  fail-closed check: an op name declared by two or more of the passed packs (or colliding with
  the base dialect's own ops) throws immediately, naming the colliding op — composition never
  silently resolves to whichever pack happened to be spread last. An op name that shadows the
  base handle's own vocabulary (`then`, `path`, `read`, `raw`, `modify`, `inspect`, `replaceContent`,
  `rename`, `move`, `copy`, `remove`) throws the same way — an op-pack op named `then` in particular would
  break the handle's `PromiseLike` join. `defineDialect` runs the same verb check on the base
  dialect's own `ops`, so it throws when the dialect is built, before any `withOps` or factory.

#### One `find` for several extensions

When one dialect covers files that parse differently, or where some ops do not apply, build one
dialect per extension and route between them:

- **`byExtension({ ".tsx": tsx, ".jsx": jsx })`** returns `{ extensions, find, glob }`. `find(path)`
  hands the path to the dialect whose key the basename ends with; the longest key wins, so a
  `.component.html` dialect beats an `.html` one. Each routed dialect keeps its own `ast` and
  `ops`, so the AST types may differ (a `.ts` dialect over ts-morph next to an `.html` dialect
  over an HTML AST). For a literal path, `find`'s return type is that extension's handle. A path
  matching no key rejects synchronously, naming every routed extension; a key its dialect does
  not declare throws at composition, and so does a routed dialect with an op named `extension`,
  the field that carries the routing key on its handles.
- **`withoutOps(dialect, names, reason)`** keeps the named ops on the handle (and in its type)
  but makes them reject at call time, leaving the file unchanged, with a message naming the op,
  the dialect's extensions and `reason`. Use it when an extension shares an op set but cannot
  hold what some ops write, such as type syntax in `.jsx`.
- **`overrideOps(dialect, overrides)`** replaces named ops with same-signature implementations,
  for an op that works on the extension only in a narrower form.

Both derivations throw at composition on an op name the dialect does not have. A variant that
only needs another parser is plain `defineDialect` reusing the other dialect's ops
(`ops: tsx.ops`). See their JSDoc `@example`s in `src/bounded-contexts/authoring/domain/services/define-dialect.ts`, and
`src/bounded-contexts/authoring/infrastructure/out/dialects/react/index.ts` for the `.tsx`/`.jsx` routing the React dialect ships.

A contributor's worked proof anchors are the conformance kit — `testDialect`/`testOpPack`
(`@pbuilder/sdk/conformance`) — which asserts a dialect's parse/print round-trip, per-op
fidelity, and coalescing are honest, and the type-level composition proof: an `expectTypeOf` pin
on `withOps`'s intersection type (`test/types/define-dialect.test.ts`), which fails to compile if
op-pack composition regresses.

#### Queries: ops that return a value

An op returns `void` and its handle method chains. To let authors read something back, wrap
the function in **`query(fn)`** inside the same op-pack, next to the ops: with
`count: query((ast: string[]) => ast.length)` in the pack, `await dialect.find(path).push("x").count()`
resolves to the line count, `"x"` included. See its JSDoc `@example` in
`src/bounded-contexts/authoring/domain/entities/dialect-handle.ts`.

- On the handle, a query returns `Promise<R>` and ends the chain. It does not return the
  handle, so call it last, or `await` it and keep chaining on the handle you already hold.
- It runs in chain order on the live AST, so it sees every op chained before it. It emits no
  directive, and the ops before it still coalesce into one `modify`. Like the first op, the
  first step of a fresh handle reads the file, and that read drains pending directives.
- It is contained like an op: its own `dialectError` passes through verbatim, any other throw
  becomes `<name>() on "<path>" threw`, and a failure fails the run closed.
- It must not change the AST. A query whose run changes the printed file rejects with
  `<name>() is a query and must not change "<path>"`.
- `query` only brands the function, so `withOps` checks a query's name for duplicates and
  reserved verbs like any other op.

A check no query covers can read the AST directly with `.inspect(fn)`, described below.

#### Repeatable ops: effects that depend on how many times they apply

An op that sets a state must be idempotent: applied to a file that already has its effect, it
leaves the file as it is (A-11). Some ops cannot be, by purpose: they add again on every
application, or they act on a position, so applied again they reach another element. Declare
those with **`repeatable(op)`** at the op's definition, as in
`export const appendItem = repeatable(function appendItem(...) { ... })`, so the mark travels
with the function into every pack that reuses it. See its JSDoc `@example` in
`src/bounded-contexts/authoring/domain/services/define-dialect.ts`.

`repeatable` marks the function itself and returns it; it changes nothing at run time. The
conformance kit skips its idempotency check for a chain holding a repeatable op. In the SDK's
dialects the repeatable ops are `insertItem`, `appendItem`, `removeItem` and `moveItem` of JSON
and YAML, and `addDocument` and `removeDocument` of YAML. `appendItem` with `{ unique: true }`
is idempotent all the same, and so is `moveItem` to the item's own index.

#### Validating name/identifier arguments: the `validatedOp` pattern

If your op takes a name or identifier-shaped argument that gets SPLICED into generated source —
an attribute name, an import binding, anything your AST library writes as raw text — validate
that argument BEFORE any mutation runs, not after. The shared
`src/bounded-contexts/authoring/domain/services/identifier-names.ts`, with `@pbuilder/sdk/react`'s JSX grammars in
`src/bounded-contexts/authoring/infrastructure/out/dialects/react/jsx-names.ts`, is the reference implementation: `validatedOp(validators, body)`
is the single validate-before-mutate CHOKEPOINT — it wraps an op so `body` (the actual AST
mutation) is structurally unreachable until `validators` has run and thrown on every invalid
argument. Register a per-argument grammar for each such
argument — a shared regex across argument shapes that don't share a grammar is wrong, the same
way a JSX attribute name and an import binding don't share one — plus a denylist where a
prototype-pollution-shaped risk applies (e.g. `__proto__`).

This closes a real vulnerability class, not a hypothetical one: ts-morph writes structured-API arguments like `JsxAttributeStructure.name` and import specifiers as RAW TEXT with no escaping of its own — an op that skips validation splices whatever string it is given straight into the printed file. The shipped `@pbuilder/sdk/typescript` dialect's ops do not yet validate their name arguments (a confirmed instance of this class, retrofit pending); `@pbuilder/sdk/react`'s ops are the pattern to FOLLOW going forward, not the exception — wrap any new op that takes a splice-bound name/identifier argument in `validatedOp`.

## Dialect settings

A dialect can read a file differently depending on settings, such as the JSX mode of a TypeScript
file or the YAML version of a document. A setting changes how a file is read, never how it is
printed, so an unedited file still prints byte for byte. The settings of one file resolve when a
handle opens it, from these levels in order, each overriding the previous one key by key:

1. the default the dialect declares;
2. the values read from the workspace file a setting names, such as a `tsconfig.json`;
3. the workspace settings;
4. each override whose `files` patterns match the path, in order;
5. the settings of the schematic that runs.

The runner receives the levels through `--dialect-settings` (see the
[wire spec](../contracts/engine-sdk-wire-spec.md#dialect-settings---dialect-settings-a-163-to-a-167--ca-35--ca-40)),
and a factory does not read them. A setting the dialect does not declare, or a value outside its
allowed values, fails the run when the handle reads the file, naming the dialect and the setting.
In a test, pass the levels to `runFactoryForTest` as `dialectSettings`.

```ts
import { runFactoryForTest } from "@pbuilder/sdk/testing";

await runFactoryForTest(run, input, {
  seed: { "src/app.tsx": "export const App = () => <div />;\n" },
  dialectSettings: {
    workspace: { typescript: { jsx: "preserve" } },
    overrides: [{ files: ["src/legacy/**"], dialects: { typescript: { target: "es5" } } }],
  },
});
```

### Built-in settings

| Dialect | Setting | Values | Default |
| --- | --- | --- | --- |
| `typescript` | `jsx` | `preserve`, `react`, `react-native`, `react-jsx`, `react-jsxdev` | `preserve` |
| `typescript` | `target` | `es5`, `es2015` to `es2025`, `esnext` | `esnext` |
| `typescript` | `tsconfig` | a workspace path | none |
| `yaml` | `version` | `1.1`, `1.2` | `1.2` |

The React, Angular and NestJS dialects read with the settings of `typescript`, written under that
name. The `json`, `css`, `msbuild` and `csharp` dialects declare no settings.

`tsconfig` names a file of the workspace. The dialect takes `jsx` and `target` from its
`compilerOptions`, following relative `extends` paths inside the workspace, and any value set at
another level wins over them. A value the table does not allow, such as `"target": "es3"`, is
ignored and the default stands. The `jsx` setting is passed to the compiler options of the file's
project and does not change which files parse. The `target` setting does: an identifier that needs
a newer target fails the parse under `es5`.

`.inspect()` and `.modify()` stay tied to the library. They hand you the same AST library object
the dialect reads with, now built with the resolved settings of that file, and no setting hides it
or gives you another one.

### Declaring settings in your own dialect

Pass `settings` to `defineDialect`: the allowed `values` (or a `type` of `string`, `number` or
`boolean`), a `default`, and `workspaceFile: true` for a setting that names a workspace file.
Every setting needs a default except a workspace-file setting, and `defineDialect` throws when one
is missing or when a default is not an allowed value. The settings are written under the dialect's
name. `parse` receives the resolved settings of the file with its path.

```ts
import { defineDialect } from "@pbuilder/sdk/dialect";

export const { find } = defineDialect({
  name: "@acme/ini",
  settings: {
    schema: { comments: { values: ["semicolon", "hash"], default: "semicolon" } },
  },
  parse: (source, options) => parseIni(source, options?.settings.comments),
  // ...print, extensions and ops as usual
});
```

A dialect that extends another one, as React extends TypeScript, repeats the base dialect's
`settings` object, with its `dialect` field set to the base name, to read with the same settings.
The conformance kit probes a declared setting: give the fixture `settingEffects`, one entry per
setting with a sample file, two allowed values and a `read` function, and `testDialect` checks that
the file round-trips under every value and that each value changes what `read` returns.

### How `builder sync` learns your settings

The schema you pass to `defineDialect` is the whole list of settings a workspace can set under your
dialect. A setting you do not declare is refused, and so is a value outside the allowed values.

The CLI cannot run the TypeScript that declares the schema. When `builder sync` records your dialect
in the Lock, it asks the SDK runner of the workspace to load the dialect and report the schema,
and the Lock keeps it next to the dialect's version or folder hash. The checks before a run read
the Lock and start no runner. Because the runner reads the schema from the dialect module, a
change to `settings` reaches workspaces only through a new version of the dialect, or for a local
dialect a new sync.

The runner does this with `--describe-dialect`, available from SDK 0.32.0, and runs no factory.
You can run it yourself to see what the CLI will record:

```sh
bun node_modules/@pbuilder/sdk/dist/bin/pbuilder-runner.js \
  --describe-dialect '{"kind":"local","name":"@acme/ini","root":"/work/dialects/ini","path":"/work/dialects/ini/index.ts"}'
```

```json
{"dialect":"@acme/ini","settings":{"comments":{"values":["semicolon","hash"],"default":"semicolon","workspaceFile":false}}}
```

A dialect that declares no `settings` prints `"settings":{}`, and workspaces cannot set anything
under it. If the module cannot be loaded, exports no dialect with that `name`, or `defineDialect`
refuses the declaration, the command exits non-zero and prints one line naming the dialect, which
`builder sync` shows as the reason the sync failed. The line format is in the
[wire spec](../contracts/engine-sdk-wire-spec.md#describing-a-dialect---describe-dialect-a-165--ca-41).

## The `.modify()` escape hatch

Every dialect handle carries one universal op alongside its named ops: `.modify(ast => { ... })`.
It hands your callback the SAME live AST instance the named ops mutate — anything a named op
could do, `.modify()` can do too, without waiting for a named op to exist.

`.modify()` executes your callback with full process privilege — it is not a sandbox. Read
[SECURITY.md](../../SECURITY.md) before importing any third-party dialect or op-pack that uses it.

### Use the dialect's own AST library

The full `astLibrary` namespace supplies runtime helpers, classes, constants, and upstream
types without a separate AST-library dependency in your schematic:

```ts
import { find, astLibrary } from "@pbuilder/sdk/typescript";
import type { astLibrary as ReactAst } from "@pbuilder/sdk/react";

// Inside your existing factory:
await find("src/config.ts").modify((ast) => {
  const statement: astLibrary.VariableStatementStructure = {
    kind: astLibrary.StructureKind.VariableStatement,
    declarationKind: astLibrary.VariableDeclarationKind.Const,
    declarations: [{ name: "answer", initializer: "42" }],
  };
  ast.addVariableStatement(statement);
});

type ReactFile = ReactAst.SourceFile;
```

Runtime `astLibrary` is also available from `@pbuilder/sdk/react`; use each library with its
own dialect's callback AST. Each dialect owns its library origin and version independently.
Equal package names or versions do not guarantee identity across installations or realms.
There is no singleton, cross-dialect identity, or universal cross-realm guarantee. The callback
still receives **only the AST**; existing `find`, named ops, and inference do not migrate.
Using this namespace avoids choosing a separate dependency subject to the warning below.

### Two ts-morph realms

Two ts-morph realms: if your schematic already depends on ts-morph directly, that is a separate realm from the SDK's internal ts-morph used inside `.modify(ast => …)`. A `Node`/`SourceFile` from your realm is not interchangeable with the AST the SDK hands your `.modify()` callback — even when both realms resolve the identical ts-morph version. Never pass ts-morph objects across the boundary; operate only on the `ast` the callback receives.

## The `.inspect()` read escape hatch

`.inspect(ast => value)` is to queries what `.modify()` is to named ops. Every dialect handle
has it, in every factory, generators included. It hands the callback the same live AST
`.modify()` gets, never a copy, and resolves to what the callback returns:

```ts
import { find } from "@pbuilder/sdk/typescript";

// Inside your existing factory:
const hasRouter = await find("src/app.ts").inspect((ast) =>
  ast.getImportDeclarations().some((d) => d.getModuleSpecifierValue() === "@angular/router")
);
```

- It runs in chain order, so it sees every op chained before it, and it ends the chain: it
  returns `Promise<R>`, not the handle. It emits no directive, and the ops before it still
  coalesce into one `modify`. An async callback is awaited.
- It must not change the AST. The handle prints the file before and after the callback, and a
  difference fails the factory with `inspect() must not change "<path>"`; nothing commits.
- A callback that throws fails the factory with `inspect() on "<path>" threw`, without the
  original error or its message. A `dialectError` it throws passes through verbatim.
- Return plain data. A node kept from the callback goes stale after the next edit and fails
  when used.
- `inspect` is a handle verb, so no op or query may take the name.

`.inspect()` runs through the same machinery as a query: it is a query whose function the author
passes at the call site.

## Many files: `glob`

Every dialect has `glob(pattern, { ignore })` next to `find`. It lists the files the pattern
matches, keeps those whose extension the dialect declares and opens each through the dialect's
own `find`, ordered by path. A file of another extension is left out without an error, while
`find` still rejects a literal path of another extension: a literal path claims a file type, a
pattern only searches. The pattern syntax, `ignore` and the run it sees are commons `glob`'s
([authoring verbs](./authoring-verbs.md#many-files-at-once-globpattern--ignore-)).

```ts
import * as ts from "@pbuilder/sdk/typescript";

for (const useCase of await ts.glob("src/domain/**", { ignore: ["**/*.test.ts"] })) {
  await useCase.addImport("inject", "./di");
}
```

`defineDialect` and `byExtension` write `glob` once, so a dialect you build, compose with
`withOps`, `withoutOps` or `overrideOps`, or ship as your own package has it without code of its
own. A routed dialect's `glob` keeps the files any route takes and opens each through the route of
its longest extension, as `find` does.

A handle a routed dialect returns, from `find` or from `glob`, carries its routing key as
`extension`. The routes' handle types form a union discriminated on it. A pattern that ends in a
routed extension, such as `"src/**/*.tsx"`, gets that route's handle type; any other pattern,
such as `"src/**"` or `"*.{ts,tsx}"`, gets the union, and a `switch` on `extension` narrows it:

```ts
const web = byExtension({ ".html": pages, ".component.html": components });

for (const file of await web.glob("src/**")) {
  switch (file.extension) {
    case ".component.html":
      // the ops of `components`
      break;
    case ".html":
      // the ops of `pages`
      break;
  }
}
```

## Coalescing: how edits become one `modify`

Every op you chain on a handle — named or `.modify()` — mutates the SAME live AST instance the
handle's first op parsed. The handle's buffered `modify` directive holds a lazy, memoized
`content` getter that prints the AST exactly once, at the flush that drains it: N chained edits
with no read between them collapse into exactly ONE `modify` directive.

A read (`.read()`, or any `Session.read` on ANY path — the flush is global) drains the open
directive before returning: the handle detects this by identity and re-registers a FRESH
directive for any further edits. A chain with one mid-chain read therefore produces exactly TWO
`modify` directives, cumulative — no edit is lost.

### Several handles on one file

The file's content is the truth; a handle's live AST is only a cache of it (A-7). Each write to
a path, from any handle or from a commons verb such as `replaceContent`, moves that path's
content version. Before its next op, a handle whose AST was parsed at an older version flushes
pending edits, reads the file again and re-parses. Two handles on one file therefore keep each
other's edits, awaited or not:

```ts
const a = ts.find("src/routes.ts");
const b = ts.find("src/routes.ts");
a.addImport("x", "./x");
b.addImport("y", "./y");
// src/routes.ts gets both imports.
```

The path is compared as written: `src/routes.ts` and `./src/routes.ts` are not yet recognised as
one file. An `async` op or `.modify()` that is still running when another writer changes its file
rejects, naming the file, instead of erasing that write; `await` each op before another writer
edits the same file.

Every edit lands, but only each handle's own ops keep their call order. Ops on different handles
that are not awaited interleave in the order their handles reach them, and a commons verb is
buffered the moment you call it, so it lands before unawaited handle ops you called earlier.
`await` each op when the order across writers matters, for example when two handles append to one
array.

A node you keep from one `.modify()` call belongs to the tree it came from. Once the handle
re-parses, using that node fails, naming the file and telling you to look the node up again
inside `.modify()`; the SDK never relocates it by name or position (A-8). A dialect supports this
with `ast.retire(ast)`, which the handle calls on the tree it re-parsed away from and which must
make that tree's nodes fail when used. The ts-morph dialects forget the old `SourceFile`.

## Async usage

The handle returned by a dialect's `find(path)` is the first **thenable** object on the author
surface — an ergonomic departure from the SDK's other, synchronous author verbs, inherent to an
async read-through-parse.

**Awaited-chain form** — the normal way to use a dialect:

```ts
await ts.find("src/index.ts").addImport("readFileSync", "node:fs");
```

`await` is not required for correctness, though: the run boundary drains every outstanding
handle before the run flushes, so a forgotten `await` still completes and commits its edit at run
end. `await` on the author side only sequences reads for read-your-own-writes — it does not
gate whether the edit lands.

A **forgotten-await** chain that throws still surfaces its error, contained, at the run boundary
— never as an unhandled rejection. If you need to observe or handle a dialect failure locally,
`await` the chain (or a promise derived from it) inside your own `try`/`catch`.

This containment is not `.modify()`-specific: a NAMED op (`addImport`, `addFunction`, `addVariable`,
`addClass`, `removeImport`, or a third-party dialect's own op) that throws synchronously, or whose
implementation is itself `async` and rejects, is contained exactly the same way — never an
unhandled rejection, always the pinned error shape.

The contained error intentionally carries no cause or stack from inside your `.modify()` body or a
named op's own implementation — `.cause` is always absent. To debug what went wrong, log from
inside the op or callback itself.

## Testing with the conformance kit

`@pbuilder/sdk/conformance` exports `testDialect(fixture)` and `testOpPack(fixture)`. Both are
`async` — they drive a real coalescing run and return a rejected promise on failure, never a
sync throw.

- `testDialect({ dialect, samples, module, expectedAstLibrary, libraryExercise })` asserts your dialect's `parse`/`print` pair round-trips
  every sample byte-exact. `testDialect` and `testOpPack` also inject four mandatory
  adversarial samples on every run — an empty file, and CRLF, UTF-8 BOM, and 4 MiB variants
  of a source your dialect already declares valid (the `libraryExercise` seed for
  `testDialect`, the first exercise's seed for `testOpPack`) — that your dialect's
  `parse`/`print` must round-trip byte-exact. They are format-neutral; put samples specific to
  your language's syntax in `samples`. There is no opt-out: the fixture type carries no field
  to disable them. Before each
  round-trip it rejects a stub/identity `parse` (one that returns nothing or hands back the
  input string), so an identity dialect cannot pass vacuously. It also fails a dialect whose
  published `find` accepts a path with an extension the dialect does not declare. When the
  fixture has `staleNode: { seed, keep, use }`, for a dialect whose AST hands out nodes, it
  parses `seed`, keeps a node with `keep`, re-parses and retires the old tree, and fails the
  dialect if `use` still works on the kept node (A-11).
- `testOpPack({ opPack, baseDialect, exercises })` applies each `OpExercise` (a seed, an op
  chain, and the expected byte-exact output) against the real coalescing pipeline, asserting
  per-op fidelity, coalescing-to-one, and seam-serializability. It then applies each chain
  again to its own expected output and rejects if the file changes (A-11 idempotency), unless
  the chain holds a `.modify` step or an op declared with `repeatable` (see "Repeatable ops"
  above). It runs those same six mandatory samples against your `baseDialect` too, after your
  exercises pass.

### Shipping the fixture with your dialect

An author-defined dialect ships its fixture data, so `builder sync` can prove the version it pins
(CA-13). Export a `DialectFixture` as the default export of a `./conformance` subpath:

```json
{
  "name": "@company/ini-dialect",
  "exports": { ".": "./index.js", "./conformance": "./conformance.js" },
  "peerDependencies": { "@pbuilder/sdk": "^0.17.0" }
}
```

The fixture data must test the Dialect your base file exports, the module your package exports
at its root (`exports["."]`, or `main` when there is no `exports`): the same Dialect object,
exported by name or as the default. Fixture data that builds a Dialect of its own fails as
`base_mismatch`, so the Dialect that passed is the one a factory opens. A package whose root export
picks nothing has no base file and fails the same way; it never falls back to `main`. A base file
that throws while it loads fails as `fixture_threw`, with a reason that names the base file.

The sync runs `pbuilder-conformance --dialect <installed package dir>`, a bin of the SDK that
runs under Bun. It prints one JSON line,
`{"passed":true,"dialect":"@company/ini-dialect","version":"1.0.0","failures":[]}`, where each
failure is `{"case","reason"}` and names the broken check without repeating your code or
values. It exits 0 when the fixture passes and 1 when it ran and failed; any other outcome means
the fixture could not run. A package with no `./conformance` export fails as `fixture_missing`,
and a dialect whose `name` is not the package's fails as `name_mismatch`. Run the same check from
your own tests with `checkDialectPackage(dir)` from `@pbuilder/sdk/conformance`.

A local dialect (see "A local dialect" below) runs the same fixture through
`pbuilder-conformance --local <name> --conformance <file> --path <base file>`, or
`checkLocalDialect({ name, path, conformance })`. The report carries the declaration's key as
`dialect` and an empty `version`. A `name` other than the key fails as `name_mismatch`, a
conformance file that does not exist as `fixture_missing`, and one outside the base file's
folder as `fixture_invalid`.

### Mandatory module export and fixture migration

Every existing and future dialect must export its **complete own library** at its existing
dialect entrypoint. For a ts-morph adapter, use native forwarding:

```ts
export * as astLibrary from "ts-morph";
```

Use your adapter's actual library specifier, not a centralized SDK library. A curated object,
plain wildcard barrel, renamed namespace, or type-only export does not satisfy this obligation.
`DialectModule<Library>` is exported from `@pbuilder/sdk/conformance`; it describes the runtime
module without adding descriptor/instance fields or a new public subpath. Native forwarding
and consumer type tests additionally prove erased upstream types remain available.

Contributors must migrate old `{ dialect, samples }` fixtures to **actual imported entrypoints**.
For example, a test in this repository's `test/conformance/` directory can use its existing adapter:

```ts
import * as module from "../../src/dialects/typescript/index.ts";
import * as expectedAstLibrary from "ts-morph";
import { parse, print } from "../../src/bounded-contexts/authoring/infrastructure/out/dialects/typescript/ast.ts";
import { defineDialect } from "../../src/bounded-contexts/authoring/domain/services/define-dialect.ts";
import { testDialect, type DialectFixture } from "../../src/conformance/index.ts";

const exerciseLibrary: DialectFixture<typeof expectedAstLibrary>["libraryExercise"]["modify"] = (ast, library) => {
  if (!(ast instanceof library.SourceFile) || !library.Node.isSourceFile(ast)) {
    throw new Error("incompatible adapter library");
  }
  ast.getVariableStatements()[0]!.setDeclarationKind(library.VariableDeclarationKind.Const);
};

await testDialect({
  dialect: defineDialect({ extensions: [".ts"], ast: { parse, print }, ops: {} }),
  samples: ["const x = 1;\n"],
  module,
  expectedAstLibrary,
  libraryExercise: {
    path: "example.ts", seed: "let answer = 1;\n", expect: "const answer = 1;\n",
    modify: exerciseLibrary,
  },
});
```

`exerciseLibrary` is the conformance fixture's two-argument compatibility probe, not a public
handle callback. Application `.modify()` callbacks still receive only the AST.

Resolve expected evidence from the adapter's own dependency location, independently of the
tested export. Comparing `module.astLibrary` against itself proves nothing. The kit compares
runtime export names/member identities, not namespace-object identity, and drives the actual
`module.find().modify()` through a seeded run. The exercise must emit exactly the expected
modified bytes. Each library is checked against its own adapter, never another dialect's library.
This is declared compatibility evidence, not a universal provenance or dishonest-fixture detector.

This required fixture migration is **source-breaking** for conformance callers; `testOpPack`
and application callbacks are unchanged. Full native exposure makes incompatible upstream API
changes SDK breaking changes too. Before 1.0, ship this migration in the next minor release,
not a patch; each dialect continues to own its dependency version. No release is implied here.

Passing the conformance kit (`@pbuilder/sdk/conformance`) is not a security attestation: it proves a dialect keeps the seam serializable and its ops faithful, not that the dialect's `.modify()` code is safe to execute.

## The leaf rule: dialect isolation

A dialect's `parse`/`print` pair and its ops MUST NOT import another dialect's package, and
`@pbuilder/sdk/commons` MUST NOT import any AST library (ts-morph or otherwise) — dialects and
op-packs are leaves in the dependency graph, never depending on one another.

**Documented limit**: the conformance kit's in-memory run vehicle cannot perform a full static
import-graph analysis the way a source-tree fitness function can, so it does not ship a
runtime or static scanner for this rule. `testDialect`/`testOpPack` do not check it. Third-party
dialect authors are expected to self-run their OWN static check (e.g. an import-graph lint over
their package's source) to enforce leaf-isolation locally — this is a real, documented gap for
third-party dialects, not a silently-skipped guarantee.

The SDK's own shipped `@pbuilder/sdk/typescript` dialect IS proven leaf-isolated today — by the
PRE-EXISTING `FIT-01` transitive import-graph walk in this repo's own test suite
(`test/fitness/fit-01-commons-no-ast.test.ts`), which asserts `src/commons/**` reaches no bare
AST-library import at any transitive depth. That proof lives in the fitness-function suite, not
inside `@pbuilder/sdk/conformance` — nothing under `src/conformance/**` re-implements or
duplicates it.

## Shipping your own dialect

Any author may publish a dialect of their own (A-16). Build it from `@pbuilder/sdk/dialect` alone:
it exports `defineDialect`, `defineOpPack`, `withOps`, `withoutOps`, `overrideOps`, `byExtension`,
`query` and the Dialect contract's types. Its handle behaves as the SDK's do: it chains, drains,
flushes and offers `.modify()`.

```ts
import { defineDialect } from "@pbuilder/sdk/dialect";

export const ini = defineDialect({
  name: "@company/ini-dialect",
  extensions: [".ini"],
  ast: { parse: parseIni, print: printIni },
  ops: {},
});
```

- **`name` is required, and it is the package name.** The Dialect declaration in the Manifest
  uses the same name, and the conformance fixture rejects a `name` that is not the package's.
  `defineDialect` from `@pbuilder/sdk/dialect` throws without one.
- **A schematic uses it only once declared.** List it under `dialects` in the `project-builder.json`
  of the library the schematic lives in, as `{ registry, name, range }`. A handle of an undeclared
  dialect fails the factory when it ends, naming the dialect, and no file changes. A library's
  schematic sees only the dialects its own library declares. The SDK's dialects are never declared.
- **Compositions keep the base's identity.** `withOps`, `withoutOps` and `overrideOps` on your
  dialect keep its `name`; on one of the SDK's dialects the result stays that SDK dialect, with no
  name and nothing to declare.
- **Another dialect may declare the same extension.** Handles of two dialects on one file keep both
  edits.
- **Declare the SDK range as a peer.** Put it in `peerDependencies["@pbuilder/sdk"]` of your
  package.json, never in `dependencies`: the dialect runs on the SDK of the Run, and a dialect that
  ships its own copy of the SDK fails `builder sync`.
- **Test a factory that uses it** with `runFactoryForTest(fn, input, { declaredDialects: ["@company/ini-dialect"] })`.

### A local dialect

A dialect can also live in the workspace, with no package (CA-18). Declare it in the workspace's
`project-builder.json` by the path of its base file and of its fixture data, under the key that
names it:

```json
"dialects": {
  "ini": { "path": "./dialects/ini/index.ts", "conformance": "./dialects/ini/conformance.ts" }
}
```

- **`name` is the key.** `defineDialect({ name: "ini", ... })`, and `find` and the declaration use
  the same string. The conformance fixture rejects any other `name`.
- **Keep it in its own folder.** The base file does not sit at the workspace root, and the
  conformance file sits in the base file's folder. `builder sync` records the hash of that folder
  in the Lock and runs the fixture again whenever the folder changes. Until it does, every Frame
  of the workspace stops before its factory runs.
- **The folder holds no links.** `builder sync` refuses a symlink in it, and before the factory
  starts the runner requires the base file's real path inside the folder.
- **Only the workspace declares one.** A library whose Manifest declares a local dialect fails the
  sync. A local dialect shares the host's `package.json` and runs on the SDK of the Run.

## Publishing and trust

Read [SECURITY.md](../../SECURITY.md) before publishing or importing a dialect or op-pack: importing
any dialect or op-pack runs its code with full process privilege, and there is no sandbox or
signing in v1.

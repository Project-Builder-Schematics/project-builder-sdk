# Dialects

When string-level mutation isn't enough — "add an import to this module", "set a prop on
this JSX element" — **dialects** provide structured, AST-aware operations for one file
type: see [authoring a dialect](./authoring-a-dialect.md) for the full story. The SDK
ships these: `@pbuilder/sdk/typescript`, `@pbuilder/sdk/react`, `@pbuilder/sdk/nestjs`,
`@pbuilder/sdk/angular`, `@pbuilder/sdk/json`, `@pbuilder/sdk/yaml`, `@pbuilder/sdk/css`,
`@pbuilder/sdk/csharp`, `@pbuilder/sdk/aspnet`, `@pbuilder/sdk/msbuild`, `@pbuilder/sdk/python`, `@pbuilder/sdk/php`, and `@pbuilder/sdk/go`.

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
Values are resolved inside the file only. See [reading code with queries](./typescript-queries.md) for the shapes, the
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
See [the JSON dialect guide](./json-dialect.md).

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
[yaml](https://eemeli.org/yaml/). See [the YAML dialect guide](./yaml-dialect.md).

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
[postcss](https://postcss.org/). See [the CSS dialect guide](./css-dialect.md).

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
[the C# dialect guide](./csharp-dialect.md) and
[reading C# with queries](./csharp-queries.md).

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
`AddTransient` registration of the file. See [the ASP.NET dialect guide](./aspnet-dialect.md).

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
See [the MSBuild dialect guide](./msbuild-dialect.md).

### `@pbuilder/sdk/python`

Named ops: `addImport`, `addBaseClass`, `addMember`, `addFunction`, `addParameter`. Each new line takes the indentation of its
block, and an edit that would leave the file invalid Python rejects. See
[the Python dialect guide](./python-dialect.md).

Five queries read `.py` and `.pyi` files for evaluators that check Python code: `calls(callee?)`
returns every call with its arguments as read values, each with its kind, the call's own kind, name and receiver, and the
qualified name an import gives it; `getAssignments()` every assignment of a variable, an attribute
or a string key with the kind of its value; `getImports()` every import with its module, relative
level, bindings and, for a relative import, its absolute module; `getDictEntries()` every key and
value pair of a dict literal, with the dict's position and the name it is assigned to; and
`getDefinitions()` every top-level
function and class with its decorators and parameters, each class with its bases, attributes and
methods, and the definitions nested in each. A file that is not valid Python, indentation
included, is refused with an error the factory can catch.

```ts
import * as python from "@pbuilder/sdk/python";

const insecure = (await python.find("app/client.py").calls("requests.get")).filter((call) =>
  call.args.some((arg) => arg.name === "verify" && arg.text === "False")
);
```

`.modify(fn)` and `.inspect(fn)` expose
[web-tree-sitter](https://github.com/tree-sitter/tree-sitter/tree/master/lib/binding_web) and the
Python `language`, with `withTree(text, fn)` and `isValidPython(text)`. See
[reading Python with queries](./python-queries.md).

### `@pbuilder/sdk/php`

Reads and edits `.php` files, templates with HTML included. An evaluator checks a PHP codebase
with its queries, and a generator adds use statements, parents, interfaces, members and promoted
constructor parameters. An op that takes a type name can import it with `from`; everything else
keeps its bytes.

```ts
import * as php from "@pbuilder/sdk/php";

const weakHashes = await php.find("src/Security.php").calls("md5");

await php
  .find("src/Infra/SqlOrders.php")
  .addInterface("SqlOrders", "OrderStore", { from: "Shop\\Ports" })
  .addConstructorParameter("SqlOrders", "db", "PDO");
```

Named ops: `addUse`, `addBaseType`, `addInterface`, `addMember`, `addConstructorParameter`.

The queries `calls(callee)`, `getUses()` and `getTypes()` return calls with their arguments, the
names each use statement imports with its namespace, and each class, interface, trait and enum
with its attributes, parents, traits and members. `.modify(fn)` exposes
[web-tree-sitter](https://github.com/tree-sitter/tree-sitter/tree/master/lib/binding_web) and the
PHP `language`. See [the PHP dialect guide](./php-dialect.md) and
[reading PHP with queries](./php-queries.md).

### `@pbuilder/sdk/go`

Reads `.go` files for evaluation schematics. The queries `calls(callee)`, `getImports()` and
`getDeclarations()` return plain data and leave the file as it is. This release has no ops that
edit a Go file.

```ts
import * as go from "@pbuilder/sdk/go";

const hashes = await go.find("internal/hash/hash.go").calls("md5.New");
```

`.modify(fn)` exposes [web-tree-sitter](https://github.com/tree-sitter/tree-sitter/tree/master/lib/binding_web)
and the Go `language`. See [the Go dialect guide](./go-dialect.md) and
[reading Go with queries](./go-queries.md).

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
`@Module` class and leaves the file as it is. See [the NestJS dialect guide](./nestjs-dialect.md).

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
[the Angular dialect guide](./angular-dialect.md).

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
[Authoring a dialect](./authoring-a-dialect.md): the complete method-by-method
contracts of both shipped dialects (collision rules, idempotency, rejection semantics),
how coalescing turns chained edits into one directive, async usage, and building a dialect
of your own with `defineDialect`/`defineOpPack`, validated by the conformance kit (the
`./conformance` suite that proves a dialect parses and prints files with full fidelity).
If a named op behaves in a way that surprises you, that page is where the exact contract
is written down.

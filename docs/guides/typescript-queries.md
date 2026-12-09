# Reading code with queries

A query is an op that resolves to plain data about a file and leaves the file as it is. The
TypeScript dialect (`@pbuilder/sdk/typescript`) ships three, `calls`, `assignments` and
`getImports`, and the React dialect (`@pbuilder/sdk/react`) adds `jsxAttributes`. The NestJS and
Angular dialects carry the TypeScript ones and add their own: `getModules` on
`@pbuilder/sdk/nestjs`, and `getMetadata`, `getRootProviders`, `getRoutes` and `getMembers` on
`@pbuilder/sdk/angular`.

Use a query when an evaluator has to look at how code is used: which calls a file makes and with
what arguments, which properties it assigns, which modules it imports. A query never edits the
file and never emits a directive. For the general mechanism, and for writing your own, see
[queries in the dialect guide](./authoring-a-dialect.md#queries-ops-that-return-a-value).

```ts
import * as ts from "@pbuilder/sdk/typescript";

const verifies = await ts.find("src/auth.ts").calls("jwt.verify");
```

## Files the TypeScript dialect opens

`find()` and `glob()` on `@pbuilder/sdk/typescript` open `.ts`, `.mts`, `.cts`, `.js`, `.mjs` and
`.cjs` files. A `.tsx` or `.jsx` file belongs to `@pbuilder/sdk/react`, whose handle carries the same
queries. On a JavaScript file (`.js`, `.mjs`, `.cjs`) two ops refuse, because they write
TypeScript syntax: `addTypeImport`, and `addClassProperty` with `scope` or `readonly`. Every other
op and every query works there as it does on a `.ts` file.

### Reading settings

`jsx` and `target` set how these files are read, and a `tsconfig` setting takes them from the
workspace. React, NestJS and Angular files read with the same settings. See
[dialect settings](./authoring-a-dialect.md#dialect-settings).

## Reading types with `.types()`

`.types()` on a TypeScript handle returns the type of every top-level name in the file, as the compiler prints it. React, NestJS and Angular handles carry it too. Use it when an evaluator has to judge code by its types, which a syntax walk cannot tell: whether `total` is a `number`, what a `pad` import returns, which names of a file resolve to `any`.

A schematic must declare the capability before it asks. In the Collection definition, the entry of the schematic carries `requires`:

```json
{ "name": "check-types", "requires": { "typescript": ["types"] } }
```

```ts
import * as ts from "@pbuilder/sdk/typescript";

const view = await ts.find("src/order.ts").types();
// { path: "src/order.ts", types: { pad: "(s: string) => string", total: "number" } }
```

The view is plain data: `path`, and `types` mapping each name the file declares or imports (imports, variables including destructured ones, functions, classes, interfaces, type aliases, enums) to its type text. A child schematic that returns it as its Result gets the same JSON.

How the program is built:

- One program serves the whole run. It is built on the first `.types()` call and reused by every schematic that declared the capability, children included. Each Frame is its own runner process, so the sharing holds within one process.
- The compiler options come from the workspace `tsconfig` setting, or `tsconfig.json` when the setting is absent, and from the `extends` chain of that file. A per-path override of `tsconfig` does not apply, since one program cannot hold two configurations.
- The program describes the workspace as it was when the run started. Files the run has staged, created or deleted never show in it.
- Every read goes through the engine, declaration files under `node_modules` included, so the Read Set holds them. A file over 8 MiB rejects the call with the read-ceiling error (E-41).

Errors and limits:

- A schematic that did not declare `types` gets a rejection that names the missing declaration, and the file stays usable.
- A file the `tsconfig` leaves out, or that the run created, is not in the program. The call rejects and names the path.
- A package that ships JavaScript and no types resolves to `any`. The run still commits, and the commit reports each such package once, which the CLI shows as a warning.
- `.types()` prints types. It does not report diagnostics, and it does not follow a `lib` or `types` entry the `tsconfig` lists for a package the workspace lacks.

## What every query returns

- Plain data that serializes to JSON, never an AST node. For a node, use `.inspect()`.
- Every entry that points into the file carries `line` and `column`, counted from 1, at the first
  character of what it reports.
- Entries come in the order a walk of the file meets them, so an enclosing expression comes before
  the expressions inside it.
- `[]` when nothing matches. A query never fails because what it looks for is absent.

### Read values

A query reports each value it finds as `{ text, constant }`:

- `text` is the source text as written.
- `constant` says whether the value resolves, inside its file, to literals that no request can
  influence.
- `value` is present when the value resolves to a string or numeric literal, and holds that literal.
- `properties` and `spread` are present when the value resolves to an object literal.
  `properties` lists each property whose name is an identifier or a string literal, and each
  shorthand property, in order, as `{ name, text, constant }` plus `value` as above. `spread` says
  whether the literal holds a spread element, since a property it does not list may still come from
  the spread.

A value resolves as follows. Parentheses, `as`, type assertions, `satisfies` and `!` resolve to what
they wrap. An identifier declared in the same file with `const` and an initializer, or with `let`
or `var`, an initializer and no later assignment, resolves to that initializer. Any other value
resolves to itself.

A value is constant when it resolves to a string literal, a template with no substitutions or a
numeric literal; to a template whose every substitution is constant; to a `+` whose two sides are
constant; or to a property access `o.p` where `o` resolves to an object literal whose property `p`
is constant. A call, a parameter or an imported binding is never constant, and neither is a value
that leads back to itself.

```ts
// src/hash.ts
//   const alg = "md5";
//   crypto.createHash(alg);
await ts.find("src/hash.ts").calls("crypto.createHash");
// -> [{ callee: "crypto.createHash", line: 2, column: 1,
//       args: [{ text: "alg", constant: true, value: "md5" }] }]
```

## `calls(callee?)`

Every call and every `new` expression whose callee, as written, is `callee`, such as `jwt.verify`
or `Function`. With no argument it returns every call and `new` expression of the file.

Returns `[{ callee, line, column, args }]`. `args` holds a read value for each argument, in order;
a `new Foo` with no argument list has `args: []`. A call written inside another call is an entry of
its own. A `require("fs")` call is a call like any other, so `calls("require")` finds the modules a
CommonJS file loads.

```ts
const calls = await ts.find("src/auth.ts").calls("jwt.verify");
const unsafe = calls.filter((call) => !call.args[2]?.properties?.some((p) => p.name === "algorithms"));
```

Limits: the callee is matched by its text, so `jwt.verify` does not match a call through an alias
(`const v = jwt.verify; v(...)`) or a differently named import.

## `assignments(property)`

Every assignment whose left side is a property access named `property`, such as `el.innerHTML`,
with any assignment operator.

Returns `[{ target, operator, line, column, value }]`. `target` is the left side as written,
`operator` the operator as written (`=`, `+=`), and `value` the read value of the right side.

```ts
await ts.find("src/view.ts").assignments("innerHTML");
// el.innerHTML = html;  ->  [{ target: "el.innerHTML", operator: "=", line: 1, column: 1,
//                              value: { text: "html", constant: false } }]
```

Limits: an element access such as `el["innerHTML"]` is not a property access, so it is not
returned. Only the property name is matched, never the object it belongs to.

## `getImports()`

Every import declaration of the file.

Returns `[{ from, typeOnly, line, column, bindings }]`. `from` is the module specifier's value,
`typeOnly` says whether the declaration is written `import type`, and `bindings` lists what it
binds, in order, as `{ kind, name, local }`:

- `kind` is `default`, `namespace` or `named`.
- `name` is the name the module exports: `default` for a default import, `*` for a namespace
  import.
- `local` is the name the file uses.

An import with no bindings, such as `import "./polyfill"`, has `bindings: []`.

```ts
await ts.find("src/a.ts").getImports();
// import React, { useState as useS } from "react";
// -> [{ from: "react", typeOnly: false, line: 1, column: 1, bindings: [
//      { kind: "default", name: "default", local: "React" },
//      { kind: "named", name: "useState", local: "useS" } ] }]
```

Limits: a `type` modifier on a single named binding is not reported; only `import type` on the
whole declaration sets `typeOnly`. A `require` call is not an import declaration; use
`calls("require")`.

## `jsxAttributes(name)` (React)

Every JSX attribute named `name`, on any element of a `.tsx` or `.jsx` file.

Returns `[{ element, line, column, value }]`. `element` is the tag name as written, such as `div`
or `Box.Item`, and `line` and `column` place the attribute. `value` is the read value of the
attribute: of the string for `name="x"`, and of the expression inside the braces for
`name={expression}`, so its `text` leaves the braces out. An attribute written with no value has no
`value`.

```ts
import * as react from "@pbuilder/sdk/react";

// <div dangerouslySetInnerHTML={html} />   with   const html = { __html: "<b>hi</b>" };
await react.find("src/View.tsx").jsxAttributes("dangerouslySetInnerHTML");
```

Limits: a spread attribute such as `{...props}` names no attribute, so it is never returned.

## `getModules()` (NestJS)

Every top-level class decorated with `@Module` in a file of `@pbuilder/sdk/nestjs`.

Returns `[{ className, line, column, providers, controllers, imports, exports }]`. `line` and
`column` place the class name. Each list holds the elements of that list in the decorator's object
literal, in order, as a read value plus the `line` and `column` of the element. A list is `[]` when
the decorator has no such property, when the property is not an array literal, or when the
decorator has no object literal. A file with no `@Module` class returns `[]`, and a file with
several returns an entry for each, although the module ops reject both.

```ts
import * as nestjs from "@pbuilder/sdk/nestjs";

// @Module({ providers: [UsersService] })
// export class UsersModule {}
await nestjs.find("src/users.module.ts").getModules();
// -> [{ className: "UsersModule", line: 2, column: 14, imports: [], controllers: [], exports: [],
//       providers: [{ text: "UsersService", constant: false, line: 1, column: 23 }] }]
```

Limits: only top-level classes are returned. A list written as an identifier, such as
`providers: shared`, is not followed and reads as `[]`.

## `getMetadata()` (Angular)

Every class decorated with `@Component` or `@NgModule`, at any depth, in a file of
`@pbuilder/sdk/angular`.

Returns one entry per class. A `@Component` entry is
`{ decorator, className, line, column, imports, providers }`; an `@NgModule` entry adds
`declarations`, `exports` and `bootstrap`. `decorator` is `Component` or `NgModule`, and `line` and
`column` place the class name. Lists are read as in `getModules`, and are `[]` when missing.

```ts
import * as angular from "@pbuilder/sdk/angular";

// @NgModule({ declarations: [AppComponent], bootstrap: [AppComponent] })
// export class AppModule {}
await angular.find("src/app/app.module.ts").getMetadata();
// -> [{ decorator: "NgModule", className: "AppModule", line: 2, column: 14, imports: [],
//       providers: [], exports: [], declarations: [{ text: "AppComponent", ... }],
//       bootstrap: [{ text: "AppComponent", ... }] }]
```

Limits: the lists come from the decorator's object literal only. A decorator argument that is a
variable is not followed, so its lists read as `[]`.

## `getRootProviders()` (Angular)

The elements of `providers` of every top-level variable typed `ApplicationConfig`, by annotation or
`satisfies`, and of the config argument of every `bootstrapApplication(...)` call.

Returns `[{ text, constant, line, column }]`, one read value for each provider, in file order.

```ts
// export const appConfig: ApplicationConfig = { providers: [provideRouter(routes)] };
await angular.find("src/app/app.config.ts").getRootProviders();
// -> [{ text: "provideRouter(routes)", constant: false, line: 1, column: 59 }]
```

Limits: a `bootstrapApplication` config is read only when it is an object literal written in the
file. A config passed by name, such as an import, is not followed, so a file whose only config is
imported returns `[]`.

## `getRoutes()` (Angular)

One entry for each object literal in a routes list: every top-level variable typed `Routes` or
`Route[]`, and the array argument of every `RouterModule.forRoot` or `forChild` call.

Returns `[{ path?, component?, loadComponent?, loadChildren?, guards, line, column }]`:

- `path` is the value of the `path` property when it is a string literal; otherwise it is absent.
- `component` is the text of the `component` property.
- `loadComponent` and `loadChildren` are `{ from, export? }`. `from` is the specifier of the
  `import("...")`, and `export` is the name a following `.then((m) => m.<name>)` picks.
- `guards` lists each element of `canActivate`, `canActivateChild`, `canDeactivate`, `canMatch`
  and `canLoad`, in that order, as `{ kind, text, constant, line, column }`, where `kind` is the
  property name. It is `[]` when the route has none, so a route without a guard can be found.

Any other key is absent when the route does not hold it.

```ts
// { path: "admin", canActivate: [authGuard], loadChildren: () => import("./admin/routes").then((m) => m.ADMIN_ROUTES) }
await angular.find("src/app/app.routes.ts").getRoutes();
// -> [{ path: "admin", loadChildren: { from: "./admin/routes", export: "ADMIN_ROUTES" },
//       guards: [{ kind: "canActivate", text: "authGuard", constant: false, line: 1, column: 32 }],
//       line: 1, column: 1 }]
```

Limits: routes nested under `children` are not returned. A list reached through a variable that
has no `Routes` or `Route[]` type, or a call argument that is an identifier, is not read. A lazy
property that is not an arrow function returning `import("...")` with a string literal is absent.

## `getMembers()` (Angular)

Every property of a class decorated with `@Component`, `@Directive`, `@Pipe`, `@Injectable` or
`@Service`, at any depth, whose initializer is a call to `input`, `input.required`, `model`,
`model.required`, `output`, `signal`, `computed` or `inject`, written as such.

Returns `[{ className, name, kind, required, scope, type?, argument?, line, column }]`. `kind` is
the function's name without `.required`, and `required` says whether `.required` was used. `scope`
is `private`, `protected` or `public`, the last when the property has no modifier. `type` is the
text of the call's type argument and `argument` the read value of its first argument; each is
absent when the call has none. `line` and `column` place the property.

```ts
// @Component({ ... })
// export class UserComponent { readonly id = input.required<string>(); }
await angular.find("src/app/user.component.ts").getMembers();
// -> [{ className: "UserComponent", name: "id", kind: "input", required: true, scope: "public",
//       type: "string", line: 2, column: 30 }]
```

Limits: the callee is matched by its text, so `core.signal(0)` or an aliased import is not
returned, and neither is a property whose initializer is any other expression.

## Limits that apply to every query

- Values resolve inside one file. A value that comes from an import, a parameter or a call is
  reported with `constant: false`.
- `properties` goes one level deep. A property whose value is itself an object literal reports that
  value's `text`, `constant` and `value`, not its own properties.
- Anything a query does not cover is a job for `.inspect(fn)`, which hands your callback the live
  AST and resolves to what it returns.

## Errors

`find()` rejects a path whose extension the dialect does not open, such as a `.tsx` file on
`@pbuilder/sdk/typescript`, before any query runs. A query that throws fails the factory with a
dialect error that starts with `dialect operation failed: ` and names the query and the file; the
original error and its message are dropped, since they may carry file content. Finding nothing is
not an error.

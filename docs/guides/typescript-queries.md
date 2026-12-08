# Reading code with queries

A query is an op that resolves to plain data about a file and leaves the file as it is. The
TypeScript dialect (`@pbuilder/sdk/typescript`) ships three, `calls`, `assignments` and
`getImports`, and the React dialect (`@pbuilder/sdk/react`) adds `jsxAttributes`. The NestJS and
Angular dialects carry the TypeScript ones.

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

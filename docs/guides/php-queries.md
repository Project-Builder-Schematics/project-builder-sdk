# Reading PHP with queries

A query is an op that resolves to plain data about a file and leaves the file as it is. The PHP
dialect (`@pbuilder/sdk/php`) ships three: `calls`, `getUses` and `getTypes`.

Use a query when an evaluator has to look at how code is used: which functions a file calls and
with what arguments, which classes it imports, which attributes protect a controller action. A
query never edits the file and never emits a directive. For the general mechanism, see
[queries in the dialect guide](./authoring-a-dialect.md#queries-ops-that-return-a-value). The
shapes follow [the TypeScript queries](./typescript-queries.md#what-every-query-returns).

```ts
import * as php from "@pbuilder/sdk/php";

const weakHashes = await php.find("src/Security.php").calls("md5");
```

## What every query returns

- Plain data that serializes to JSON, never an AST node. For a node, use `.inspect()` with `withTree`.
- Every entry that points into the file carries `line` and `column`, counted from 1.
- Entries come in the order a walk of the file meets them, so an enclosing expression comes before
  the expressions inside it.
- `[]` when nothing matches. A query never fails because what it looks for is absent.

### Read values

A query reports each PHP value it finds as `{ text, constant }`:

- `text` is the source text as written.
- `constant` says whether the value resolves, inside its file, to literals that no request can
  influence.
- `value` is present when the value resolves to a quoted string or a numeric literal, and holds
  that literal: the decoded string, or the number.
- `name` is present on a named argument, such as `sql: 'NOW()'`.

A bare name resolves to the initializer of a `const` of the same file with that name, declared at
the top level or in a namespace. `self::NAME` and `static::NAME` resolve to the constant of that
name of the class, interface, trait or enum that holds them. When a name is declared twice in the
same place, the first declaration wins. Any other value resolves to itself.

A value is constant when it resolves to a quoted string or a numeric literal, or to a `.`
concatenation whose two sides are constant. A double-quoted string that interpolates a variable is
not constant. Neither is a call, a variable, a property, a spread argument such as `...$rest`, or
a value that leads back to itself.

```php
<?php
const PREFIX = 'api';
route(PREFIX . '/users');
route("/{$section}");
```

```ts
await php.find("routes.php").calls("route");
// -> [{ callee: "route", line: 3, column: 1, args: [{ text: "PREFIX . '/users'", constant: true }] },
//     { callee: "route", line: 4, column: 1, args: [{ text: "\"/{$section}\"", constant: false }] }]
```

Limits: a heredoc or a nowdoc is never read as a literal, because its value depends on the
indentation of its closing marker, so it is not constant. `parent::NAME` and `OtherClass::NAME` do
not resolve, and neither does a constant a class inherits from an interface or a trait. A
constant defined with `define()` is not read. A negative number such as `-1` is an expression,
not a literal, so it is not constant.

## `calls(callee?)`

Every function call, method call (`->` and `?->`), static call (`::`) and `new` expression whose
callee, as written before its argument list, is `callee`: `md5`, `$db->query`, `DB::raw` or
`PDO`. The callee of a `new` is the class as written, and `class` for an anonymous class. With no
argument it returns every one.

Returns `[{ callee, line, column, args }]`. `args` holds a read value for each argument, in order.
`line` and `column` place the start of the expression. A call written inside another call is an
entry of its own.

```php
<?php
$hash = md5($password);
$rows = $db->query("SELECT * FROM users WHERE id = " . $id);
$raw = DB::raw(sql: 'NOW()');
```

```ts
await php.find("users.php").calls();
// -> [{ callee: "md5", line: 2, column: 9, args: [{ text: "$password", constant: false }] },
//     { callee: "$db->query", line: 3, column: 9,
//       args: [{ text: "\"SELECT * FROM users WHERE id = \" . $id", constant: false }] },
//     { callee: "DB::raw", line: 4, column: 8,
//       args: [{ name: "sql", text: "'NOW()'", constant: true, value: "NOW()" }] }]
```

Limits: the callee is matched by its text. `md5` does not match `\md5`, and `$db->query` does not
match `$this->db->query`. A call through a variable function such as `$fn()` has `$fn` as its
callee.

## `getUses()`

Every name the use statements of the file import, at the top level or in a namespace.

Returns `[{ name, kind, namespace, line, column }]`, plus `alias` for a name imported under an
alias. A list such as `use A, B;` and a group such as `use Psr\{Clock, Log};` give one entry per
name, and a group's entries carry its prefix. `name` is the full name, without a leading `\`.
`kind` is `class`, `function` or `const`. `namespace` is the namespace whose code the statement
belongs to, `""` outside any namespace, so a file with several namespaces tells them apart.
`line` and `column` place each name as written.

```php
<?php
namespace App\Http;

use App\Services\{Mailer, Clock as SystemClock};
use function App\Support\route;
```

```ts
await php.find("a.php").getUses();
// -> [{ name: "App\\Services\\Mailer", kind: "class", namespace: "App\\Http", line: 4, column: 19 },
//     { name: "App\\Services\\Clock", alias: "SystemClock", kind: "class", namespace: "App\\Http", line: 4, column: 27 },
//     { name: "App\\Support\\route", kind: "function", namespace: "App\\Http", line: 5, column: 14 }]
```

Limits: a trait `use` inside a class is not a use statement; `getTypes` lists it in `traits`. The
`use` of a closure is not listed either.

## `getTypes()`

Every class, interface, trait and enum declared at the top level of the file or inside a
namespace: the types the ops edit. A class declared inside a function or an `if` is not listed.

Returns `[{ name, namespace, kind, modifiers, attributes, extends, implements, traits, members, line, column }]`:

- `namespace` is the namespace that declares the type, `""` outside any namespace.
- `kind` is `class`, `interface`, `trait` or `enum`.
- `modifiers` lists the modifiers as written, such as `final`, `abstract` or `readonly`.
- `attributes` lists the text of each attribute inside its `#[...]`, such as
  `IsGranted('ROLE_ADMIN')`, one entry for each attribute even when several share a pair of
  brackets.
- `extends` lists the parent of a class, or the parents of an interface.
- `implements` lists the interfaces of a class or an enum.
- `traits` lists each trait the type uses, as written.
- `members` lists each member as `{ name, kind, modifiers, attributes, line, column }`, plus
  `type`, the declared or return type, when the member has one. `kind` is `constant`, `property`,
  `method` or `case`. A declaration of several properties or constants gives an entry for each. A
  promoted constructor parameter is a property too, listed right after the constructor. A
  property's name is written without `$`.
- `line` and `column` place the name, of the type and of each member.

Attributes are how Symfony and other frameworks declare routes and access control, so an
evaluator can find a controller action that carries `#[Route]` but no `#[IsGranted]`:

```ts
import * as php from "@pbuilder/sdk/php";

const [controller] = await php.find("src/Controller/UserController.php").getTypes();
const unprotected = controller.members.filter(
  (m) =>
    m.kind === "method" &&
    m.attributes.some((a) => a.startsWith("Route(")) &&
    !m.attributes.some((a) => a.startsWith("IsGranted(")) &&
    !controller.attributes.some((a) => a.startsWith("IsGranted("))
);
```

Limits: an enum's backing type, such as `string` in `enum Status: string`, is not reported. The
statements inside a method body are not listed; use `calls` or `withTree` for them.

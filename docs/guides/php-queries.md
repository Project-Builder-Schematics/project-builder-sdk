# Reading PHP with queries

A query is an op that resolves to plain data about a file and leaves the file as it is. The PHP
dialect (`@pbuilder/sdk/php`) ships four: `calls`, `getUses`, `getTypes` and `getAssignments`.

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
the top level or in a namespace, or to the value of a `define('NAME', value)`. A `define` counts
only as a statement at the top level of the file or of a namespace, with exactly two positional
arguments and a quoted string for the name; one inside a function, a branch or a loop may never
run, so it is not read. Constant names are case sensitive, and `\NAME` reads like `NAME`. When a
name is declared twice, the first declaration in the file wins, whether it is a `const` or a
`define`.

A class constant resolves to the constant of that name that the file declares:

- `self::NAME` and `static::NAME` read the class, interface, trait or enum that holds them.
- `self::NAME` also reads what that type inherits. `parent::NAME` and `Other::NAME` search the
  type, then its parents along the `extends` chain, then the interfaces it implements or extends,
  and stop at the first declaration. `parent::NAME` starts at the parent.
- `Other` is settled by the namespace and the use statements of the file, as `qualified` is, and
  names a type only when exactly one class, interface, trait or enum of the file has that fully
  qualified name, ignoring case.
- `static::NAME` reads only the type that holds it, because late static binding may pick another
  one.

Any other value resolves to itself.

```ts
// <?php
// define('API_ROOT', '/api');
// class Base { const PREFIX = 'v1'; }
// class Loader extends Base { function load() { open(API_ROOT, parent::PREFIX, Base::PREFIX); } }
await php.find("Loader.php").calls("open");
// -> args: [{ text: "API_ROOT", constant: true, value: "/api", kind: "identifier" },
//           { text: "parent::PREFIX", constant: true, value: "v1", kind: "other" },
//           { text: "Base::PREFIX", constant: true, value: "v1", kind: "other" }]
```

A heredoc without a variable or expression, and every nowdoc, resolve to a string: `value` is the
body without the newline before the closing marker, and the indentation of the closing marker is
removed from every line, as PHP 7.3 and later does. A heredoc decodes its escapes like a
double-quoted string, except that `\"` stays as written; a nowdoc decodes nothing. A document that
PHP refuses, because a body line is indented less than the closing marker or with the other
whitespace character, is not constant. A heredoc with a variable or an expression is not constant.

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
// -> [{ callee: "route", kind: "function", name: "route", line: 3, column: 1,
//       args: [{ text: "PREFIX . '/users'", constant: true, kind: "concatenation" }] },
//     { callee: "route", kind: "function", name: "route", line: 4, column: 1,
//       args: [{ text: "\"/{$section}\"", constant: false, kind: "interpolated" }] }]
```

Limits: nothing outside the file is read, so a parent or an interface declared in another file
leaves the value unresolved. A constant a trait provides, an enum case such as `Status::Active`,
and a name that two types of the file share are not read either. A cycle through parents,
interfaces or values ends without a value. A `define` outside the top level or a namespace, or
with a third argument, is not read. A negative number such as `-1` is an expression, not a
literal, so it is not constant.

## `calls(callee?)`

Every function call, method call (`->` and `?->`), static call (`::`) and `new` expression whose
callee, as written before its argument list, is `callee`: `md5`, `$db->query`, `DB::raw` or
`PDO`. The callee of a `new` is the class as written, and `class` for an anonymous class. With no
argument it returns every one.

Returns `[{ callee, kind, name, line, column, args }]`, plus `receiver` and `qualified` where they
apply. `args` holds a read value for each argument, in order, plus `kind`. `line` and `column`
place the start of the expression. A call written inside another call is an entry of its own.

The `kind` of an argument is the kind `getAssignments()` gives the same text as an assigned value:
`string`, `number`, `boolean`, `null`, `interpolated`, `concatenation`, `call`, `identifier` or
`other`, read from the syntax alone. A named argument such as `mode: 'x'` has the kind of its value,
and a spread such as `...$rest` is `other`. `kind` does not depend on `constant`: after
`const PREFIX = 'p';` the argument `PREFIX` is an `identifier` and is constant. An evaluator can
use it to tell `$db->query("... $id")`, an `interpolated` argument, from a quoted query.

An argument that is a plain variable, such as `$q`, also has `resolved` when its own scope settles
what the variable holds at the call. The scope is the innermost function, method, closure or arrow
function around the call, or the file outside them. `resolved` is
`{ text, constant, value, kind, line, column }`: the read value and the kind of the right side of
the last plain `=` to the variable before the call, with `value` left out as for any read value,
and the place of the variable that `=` writes. A destructuring such as `[$sql, $args] = build()`
gives each of its variables the whole right side.

```php
function find($db, $id) {
    $q = "SELECT * FROM users WHERE id = $id";
    $db->query($q);
}
```

```ts
(await php.find("repo.php").calls("$db->query"))[0].args[0];
// -> { text: "$q", constant: false, kind: "identifier",
//      resolved: { text: "\"SELECT * FROM users WHERE id = $id\"", constant: false,
//                  kind: "interpolated", line: 3, column: 5 } }
```

`resolved` is left out whenever something else could have changed the variable: when that `=` is
inside a branch, a loop, a `try` or a nested block; when another write comes between it and the
call (`.=`, `++`, an assignment by reference on either side, a foreach, `unset`, `global`,
`static`, a `catch`, a `&` or a closure's `use (&$q)`); and when a loop around the call writes the
variable. The trace goes one step, so `$b = $a; q($b);` resolves to `$a` and stops there. `$this`,
a parameter nothing assigns and a captured variable have none, and nothing crosses a function or a
file. A function that takes the variable by reference, such as `preg_match($p, $s, $m)` for `$m`,
writes it without the dialect seeing it.

When `resolved` is left out because a branch or a block also assigns the variable, the argument
can carry `reaching` instead (A-268, under the shared contract of A-266). It lists one value, with
the shape of `resolved`, for each plain `=` to the variable in the scope before the call, in source
order:

```ts
// function load($text, $fast) {
//     $opts = 0;
//     if ($fast) {
//         $opts = JSON_BIGINT_AS_STRING;
//     }
//     return json_decode($text, true, 512, $opts);
// }
await php.calls("json_decode");
// → [{ callee: "json_decode", ..., args: [..., { text: "$opts", constant: false, kind: "identifier",
//        reaching: [
//          { text: "0", constant: true, value: 0, kind: "number", line: 2, column: 5 },
//          { text: "JSON_BIGINT_AS_STRING", constant: false, kind: "identifier", line: 4, column: 9 } ] }] }]
```

An evaluator can drop a finding only when every element is safe. The list can hold a value that a
later assignment always replaces, so it never misses a value the variable can have. Two
assignments of the same value give two elements, and `resolved` and `reaching` are never both
present. `reaching` is present only when all of these hold, and is otherwise left out, never as a
partial list:

- every write of the variable in the scope, before or after the call and in any block, is a plain
  `=`. `.=`, `++`, an assignment by reference, a foreach, `unset`, `global`, `static`, a `catch`, a
  `&` or a closure's `use (&$q)` leaves it out. A destructuring gives the whole right side;
- at least one of those assignments is a statement of the scope's own body before the call. A
  variable that only branches assign has none, even when both arms of an `if` and `else` assign it;
- no loop that holds the call writes the variable;
- it is not a parameter and not a variable a closure captures with `use`;
- no other call in the scope takes it as a whole argument, except `isset` and `empty`, because a
  function, a method or a constructor can take it by reference, as `preg_match` does its third
  argument;
- the scope calls no `extract()`, writes no variable variable such as `$$name`, and, outside every
  function, uses no `$GLOBALS`.

An assignment whose right side holds the call, as in `$q = q($q)`, runs after the call: it gives
that call no element and no `resolved`.

- `kind` is `function` for a function call, `method` for a call through `->` or `?->`, `static`
  for a call through `::`, `new` for an object creation and `shell` for the backtick operator.
  PHP runs `` `ls $dir` `` as it runs `shell_exec("ls $dir")`, so a backtick is an entry with the
  callee and the name `shell_exec`, and `calls("shell_exec")` returns it beside the written calls.
  Its one argument is the command, read like a double-quoted string: a `string` with its `value`
  when it holds no variable, `interpolated` otherwise. A backtick used as a value, in an assignment
  or as an argument, has the kind `call`.
- `name` is what is called: the last segment of a function name or of the class of a `new`,
  without a leading `\`; the member name of a method or static call; and `class` for an anonymous
  class. When the function or member is dynamic, `name` is the expression's text, such as `$f` in
  `$f()` or `$m` in `$db->$m()`.
- `receiver` is the source text of the object of a method call, such as `$db` or `$this->conn`, and
  of the class of a static call, such as `DB`, `self` or `\App\Cache`. A function call and a `new`
  have none. Spaces and comments around `->` and `::` do not count, so `$db -> query()` is a method
  call named `query` on `$db`.
- `callee` is still the text as written before the argument list, so `$db -> query` keeps its spaces.
- `qualified` is the fully qualified name, without a leading `\`, of the function a function call
  names, of the class a `new` creates, and for a static call of the class and the member joined by
  `::`. It is present only when the file alone settles the name.

A name is settled in three cases. A name written with a leading `\` is fully qualified as it is. A
name whose first segment a use statement of the file imports resolves through that import: `use
function` for an unqualified function, and a class `use` for a class or for the first segment of a
qualified name. Inside a namespace, a class name and a qualified function name that no import binds
resolve to the current namespace, as PHP resolves them.

An unqualified function that no `use function` imports has no `qualified`, inside a namespace as
well as outside. PHP looks for it in the current namespace when the code runs and falls back to the
global function, so the file does not settle which one is called. Outside any namespace, a name that
no import binds, such as `md5` or `new PDO`, has none either. Neither do `self`, `static` and
`parent`, a dynamic name, a method call and a language construct written like a call, such as
`isset`, `empty` or `eval`, which no import rebinds. An evaluator reads `qualified` when it is present and
`callee` otherwise. A use statement applies to the calls after it, in the namespace that holds it.

```php
<?php
namespace App\Http;

use function App\Support\route;
use Illuminate\Support\Facades\DB;

route('/x');
md5($a);
DB::raw('NOW()');
$rows = $db -> query($sql);
$r = new Request();
```

```ts
await php.find("a.php").calls();
// -> [{ callee: "route", kind: "function", name: "route", qualified: "App\\Support\\route",
//       line: 7, column: 1, args: [{ text: "'/x'", constant: true, value: "/x", kind: "string" }] },
//     { callee: "md5", kind: "function", name: "md5", line: 8, column: 1,
//       args: [{ text: "$a", constant: false, kind: "identifier" }] },
//     { callee: "DB::raw", kind: "static", name: "raw", receiver: "DB",
//       qualified: "Illuminate\\Support\\Facades\\DB::raw", line: 9, column: 1,
//       args: [{ text: "'NOW()'", constant: true, value: "NOW()", kind: "string" }] },
//     { callee: "$db -> query", kind: "method", name: "query", receiver: "$db",
//       line: 10, column: 9, args: [{ text: "$sql", constant: false, kind: "identifier" }] },
//     { callee: "Request", kind: "new", name: "Request", qualified: "App\\Http\\Request",
//       line: 11, column: 6, args: [] }]
```

Limits: the callee is matched by its text. `md5` does not match `\md5`, and `$db->query` does not
match `$this->db->query`. A call through a variable function such as `$fn()` has `$fn` as its
callee and its name. `qualified` follows the use statements and the namespace of the file only: it
never looks at another file, and a name relative to the namespace such as `namespace\f()` has none.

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

Returns `[{ name, namespace, kind, backing?, modifiers, attributes, extends, implements, traits, members, line, column }]`:

- `namespace` is the namespace that declares the type, `""` outside any namespace.
- `kind` is `class`, `interface`, `trait` or `enum`.
- `backing` is `"string"` or `"int"` for a backed enum, the type written after the colon in
  `enum Status: string`. A pure enum and every other kind of type leave it out.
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

Limits: the statements inside a method body are not listed; use `calls` or `withTree` for them.

## `getAssignments()`

Every place the file gives a value to a variable, a property, a constant or a key, with that value
classified by its syntax. An evaluator uses it to find a hard-coded secret, a default credential or
a constant that holds a connection string.

Returns `[{ kind, target, name, value, line, column }]`, one entry for each place the file gives a
value, in the order a walk of the file meets the targets. `line` and `column` place the target.

- `kind` is `variable` for an assignment to a variable; `property` for an assignment to a property
  (`$this->token`, `Config::$secret`), a property declared with a default and a promoted
  constructor parameter with a default; `constant` for each name of a `const` declaration, at the
  top level, in a namespace or in a type, and for `define()` whose first argument is a quoted
  string; and `key` for an assignment to an array element (`$config['api_key']`) and for each
  element of an array literal written with `=>`, at any depth.
- `target` is the target's source text. For a `define()` it is the first argument.
- `name` is the variable or property name without `$`, the constant name, or the key: the value of
  a quoted string or a numeric literal, else the key's text.
- `value` is `{ kind, text }`, plus `string` when `kind` is `string`. `text` is the value's source
  text.

`value.kind` follows the syntax only:

| kind | the value is |
| --- | --- |
| `string` | a single-quoted string, a double-quoted string with no variable or expression, a heredoc with no variable or expression, a nowdoc, or a `.` concatenation of only those and numeric literals; `string` holds the decoded or joined value |
| `number` | an integer or float literal, with an optional leading `-` or `+` |
| `boolean`, `null` | `true` or `false`, and `null`, in any case |
| `interpolated` | a double-quoted string or a heredoc that holds a variable or an expression |
| `concatenation` | any other `.` concatenation |
| `call` | a function call, a method call, a static call or a `new`, `sprintf` included |
| `identifier` | a variable or a constant name, such as `$pw`, `PREFIX` or `\App\VERSION` |
| `other` | anything else: an array, a heredoc or nowdoc that PHP refuses, a class constant such as `self::KEY`, an arithmetic expression, a closure |

A named constant is not resolved, so `PREFIX . 'x'` is a concatenation even when `PREFIX` is a
quoted string. A heredoc or a nowdoc is read as a string under the conditions given under read
values.

A destructuring such as `[$a, $b] = f()`, `['id' => $id] = $row` or `list($a, $b) = ...` gives an
entry for each variable, property or element it assigns. Each has the whole value on the right,
because no part of that value is written per target.

```php
<?php
const PREFIX = 'api';
define('API_KEY', "k-1");
$this->token = "t-$id";
$config['api_key'] = getenv('API_KEY');
$opts = ['password' => $pw, 'retries' => -3];
[$user, $pass] = explode(':', $auth);
```

```ts
await php.find("config.php").getAssignments();
// -> [{ kind: "constant", target: "PREFIX", name: "PREFIX",
//       value: { kind: "string", text: "'api'", string: "api" }, line: 2, column: 7 },
//     { kind: "constant", target: "'API_KEY'", name: "API_KEY",
//       value: { kind: "string", text: "\"k-1\"", string: "k-1" }, line: 3, column: 8 },
//     { kind: "property", target: "$this->token", name: "token",
//       value: { kind: "interpolated", text: "\"t-$id\"" }, line: 4, column: 1 },
//     { kind: "key", target: "$config['api_key']", name: "api_key",
//       value: { kind: "call", text: "getenv('API_KEY')" }, line: 5, column: 1 },
//     { kind: "variable", target: "$opts", name: "opts",
//       value: { kind: "other", text: "['password' => $pw, 'retries' => -3]" }, line: 6, column: 1 },
//     { kind: "key", target: "'password'", name: "password",
//       value: { kind: "identifier", text: "$pw" }, line: 6, column: 10 },
//     { kind: "key", target: "'retries'", name: "retries",
//       value: { kind: "number", text: "-3" }, line: 6, column: 29 },
//     { kind: "variable", target: "$user", name: "user",
//       value: { kind: "call", text: "explode(':', $auth)" }, line: 7, column: 2 },
//     { kind: "variable", target: "$pass", name: "pass",
//       value: { kind: "call", text: "explode(':', $auth)" }, line: 7, column: 9 }]
```

Limits: only `=` counts. A compound assignment such as `.=` or `??=`, an assignment by reference, a
foreach variable, an element appended with `$a[] = ...` and an array element without a key are not
listed. Neither are a property declared without a default, a parameter default that does not
promote a property, and an enum case. A field an entry does not have is left out, never `null`.
`getAssignments` does not follow a value to where it came from: `$a = $b` has the value
`identifier` `$b`, whatever `$b` holds.

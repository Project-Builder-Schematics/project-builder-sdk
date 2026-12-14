# The PHP dialect

`@pbuilder/sdk/php` reads and edits PHP files by their syntax tree. Its queries, `calls`,
`getUses`, `getTypes` and `getAssignments`, let an evaluator check how a PHP codebase is written; they are
described in [Reading PHP with queries](./php-queries.md). Its ops let a generator import a
name, set a parent, add an interface, a member or a constructor dependency. This guide covers the
files the dialect opens, the ops, and how to reach the syntax tree yourself.

```ts
import * as php from "@pbuilder/sdk/php";

export const run = async () => {
  for (const file of await php.glob("src/**/*.php", { ignore: ["vendor/**"] })) {
    const weak = await file.calls("md5");
    // report each entry of `weak` as a finding
  }
};
```

## Files

`find` opens a path whose file name ends in `.php`. Every other path is rejected before any op
runs, `.phtml` and `.inc` included. `glob` leaves files of other extensions out without an error.

The dialect reads a file the way PHP runs it. Text outside `<?php ... ?>` tags is output, so a
template that mixes HTML and PHP is valid, and so is a class file that closes its last tag and
ends with HTML. A file without an opening tag is valid too, but PHP treats all of it as text, so
the queries find nothing in it.

A file the grammar cannot parse, such as one with an unclosed brace or a missing `;`, fails the
factory with `could not parse "<path>"` and is left as it is. The grammar is looser than PHP's own
parser, so the dialect adds checks for five compile errors it accepts, and a file with one of them
fails the same way:

- a class with more than one parent, such as `class A extends B, C {}` (an interface may extend
  several);
- a modifier written twice on one declaration, such as `public static static function f() {}`,
  and two visibilities, such as `public private $x`;
- `abstract` together with `final`, on a class or a method;
- a promoted parameter, one with `public`, `protected`, `private` or `readonly`, anywhere but a
  `__construct` that has a body (the name is case-insensitive), so a function, a closure, an arrow
  function, another method, an abstract constructor and an interface constructor are refused;
- a parameter after a variadic one.

These refusals give no line and column, because the tree holds no error node to point at.

Other code PHP refuses still parses, such as an abstract private method or an unknown class, and so
does an error PHP finds only when the code runs, such as a missing method: the dialect sees only
its file and never runs PHP. Run `php -l` in CI when you need PHP's own verdict.

The grammar also refuses two forms PHP accepts: a group use that starts with a backslash, such as
`use \App\{User, Order};`, and a trailing comma inside a group, such as `use App\{User, Order,};`.
A file that uses either fails the factory; write the group without them.

### Why the `php` grammar

tree-sitter-php ships two grammars. `php` reads a file as PHP does, with HTML outside the tags.
`php_only` reads code that has no tags at all, the way an editor reads a PHP snippet embedded in
another language. A real `.php` file starts with `<?php` and may end with `?>` and HTML, which
`php_only` reports as a syntax error. The dialect uses `php` so that it never refuses a file PHP
runs. The grammar is tree-sitter-php 0.24.2, vendored as WebAssembly and loaded through
`web-tree-sitter`.

## Arguments

Every name an op writes is checked before the op looks at the file, so a bad value rejects even
where the op would otherwise change nothing:

- A parameter name or an alias is a PHP name, letters, digits and `_` not starting with a digit,
  written without `$`. An alias must not be a reserved word, and a parameter must not be `this`.
- A class, function or constant name is such names joined by `\`, optionally starting with `\`,
  whose last part is not a reserved word. Reserved words are compared ignoring case, so
  `App\Class` rejects.
- A namespace is such names joined by `\`.
- A type must parse as exactly one PHP type: a name, a nullable type such as `?int`, a union, an
  intersection or a union of intersections.

The code you pass to `addMember` is written as given. The op checks that it is one member and
nothing more, so it is trusted as factory code, like the rest of the factory.

## Targets

`typeName` names the one class, interface, trait or enum of that name declared at the top level
of the file or inside a namespace, compared ignoring case as PHP compares class names. A type
declared inside a function or an `if` is not a target. A name that matches no declaration, or
several, such as one class in each of two namespaces, fails the factory.

## Named ops

### `addUse(name, { function?, const?, alias? })`

Writes `use name;` without a leading `\`. `function: true` writes `use function`, `const: true`
writes `use const`, and `alias` writes `use name as alias;`.

- A name the file already imports with the same kind and alias, in its own statement, in a list or
  in a group such as `use Psr\{Clock, Log};`, leaves the file as it is. Class and function names
  are compared ignoring case, constant names exactly.
- A short name, the alias or else the last part of the name, that the file already imports for
  another name rejects, because PHP refuses the file.
- The statement goes after the last use statement. When the file has none, it goes after the
  namespace statement, as the first statement of a block namespace, or after the `declare`
  statements or the opening tag of a file without a namespace, with a blank line around it.
- A file that declares several namespaces rejects, since the op cannot tell which one imports the
  name. Edit such a file with `.modify()`.

```ts
await php.find("src/Orders.php").addUse("Psr\\Log\\LoggerInterface");
// namespace Shop;\n\nclass Orders {}  ->  namespace Shop;\n\nuse Psr\Log\LoggerInterface;\n\nclass Orders {}
```

### `addBaseType(typeName, base, { from? })`

Writes `extends base` after the name of a class with no parent, before any `implements`. A class
that already extends `base` is left as it is, and one that extends another class rejects, since a
PHP class has one parent. On an interface it appends `base` to the `extends` list, or creates the
list. Names are compared ignoring case and a leading `\`. A trait or an enum rejects.

### `addInterface(typeName, interface, { from? })`

Appends `interface` to the `implements` list of a class or an enum, or creates the list after
the parent of a class or the backing type of an enum. An interface already in the list, compared
ignoring case and a leading `\`, leaves the file as it is, and the list is never reordered. An
interface or a trait rejects: an interface takes its parents with `addBaseType`.

### `addMember(typeName, source)`

Writes `source` after the last member of the type. `source` must be exactly one member: a
constant, a property, a method, a trait `use` or an enum case. One declaration of several
properties, such as `public $a, $b;`, is one member; two declarations are not. The new member is
separated from the last one as the last two members are, by a blank line or none. When the type
has one member, a one-line member follows on the next line and a longer one after a blank line.
A member with the same text, ignoring whitespace, leaves the file as it is; a different member is
never replaced.

### `addConstructorParameter(typeName, name, type, { from?, visibility?, readonly? })`

Appends `private readonly type $name`, a promoted constructor property, to the parameters of the
class's `__construct`. `visibility` writes `public` or `protected` instead of `private`, and
`readonly: false` leaves out `readonly`.

- A class without a constructor gets `public function __construct(...)` with this parameter and
  an empty body, before its first method, or after its last member when it has no method.
- A list written one parameter per line gets the new parameter on its own line, and keeps a
  trailing comma when the list has one.
- A parameter of that name written as the op would write it leaves the file as it is. One of that
  name written any other way rejects, and so does a list that ends with a variadic parameter.
- Only a class is edited. An interface, a trait or an enum rejects.

```ts
await php
  .find("src/Infra/SqlOrders.php")
  .addInterface("SqlOrders", "OrderStore", { from: "Shop\\Ports" })
  .addConstructorParameter("SqlOrders", "db", "PDO");
```

```php
<?php

namespace Shop\Infra;

use Shop\Ports\OrderStore;

class SqlOrders implements OrderStore
{
    public function __construct(private readonly PDO $db)
    {
    }
}
```

## Importing with `from`

Every op that takes a type name accepts `from`, the namespace that declares the type, and writes
`use from\Type;` with the rules of `addUse`, in the same edit. No statement is added when the file
already imports that name, or when `from` is the namespace that declares the edited type, since
PHP resolves an unqualified name in the current namespace. A namespace that encloses the file's
namespace gets a statement, because PHP does not make its types visible. With `from`, the type
must be one unqualified class name: `App\Clock`, `int` or `?Clock` rejects. Without `from`, nothing
is imported and the type is written as given. The dialect never checks that the type exists.

## Format preservation

An op changes only the bytes it must. Inserted lines take the file's line ending, and a UTF-8 byte
order mark and the final newline are kept. A new member is indented one unit deeper than its
type, where the unit is the indentation the file already uses for members, and four spaces when
it has none. Each line of `source` keeps its indentation relative to its first line. A body
written on one line, such as `{}`, is split when a member goes into it: the opening brace stays
where it is and the closing brace goes on its own line. The dialect never reads `.editorconfig`.

## Namespaces

A file may declare several namespaces, as statements (`namespace App;`) or as blocks
(`namespace App { ... }`). The queries report the namespace of every use statement and every type,
`""` for code outside any namespace.

## The escape hatch: `.modify(fn)`

For anything the queries do not cover, reach the syntax tree directly:

- `withTree(text, fn)` parses `text` and runs `fn` over the root node, then frees the tree. `fn`
  must return plain data, since a node is not usable after it returns.
- `isValidPhp(text)` says whether the grammar parses `text` with no error and the five compile
  checks described under [Files](#files) pass, with the limits described there.
- `astLibrary` is `web-tree-sitter` and `language` is the PHP grammar, to build a parser of your own.

`.inspect(fn)` hands `fn` the live `PhpDocument` without changing the file. `.modify(fn)` hands it
the same document to edit: assign a new string to `doc.text`. The dialect writes that text as
given and does not parse it again, so check text you build by hand with `isValidPhp` first.

```ts
import * as php from "@pbuilder/sdk/php";

export const run = async () => {
  const echoes = await php.find("index.php").inspect((doc) =>
    php.withTree(doc.text, (root) => root.descendantsOfType("echo_statement").map((node) => node!.text))
  );
};
```

A UTF-8 byte order mark is removed from `doc.text` and written back when the file is printed.

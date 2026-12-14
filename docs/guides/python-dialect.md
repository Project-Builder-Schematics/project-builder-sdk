# The Python dialect

`@pbuilder/sdk/python` reads and edits `.py` files. Four queries read calls, assignments,
imports and definitions for evaluators that check Python code, and five named ops add imports,
base classes, class members, functions and parameters for schematics that generate it. In Python, indentation is syntax, so an op
writes each new line at the indentation its block already uses and refuses any edit that would
leave the file invalid.

```ts
import * as python from "@pbuilder/sdk/python";

// app/adapters/sql_orders.py:
// class SqlOrders:
//     """Orders stored in SQL."""
export const run = async () => {
  await python
    .find("app/adapters/sql_orders.py")
    .addBaseClass("SqlOrders", "OrderStore", { from: "app.ports" })
    .addMember("SqlOrders", "def total(self):\n    return 0");
};
// -> from app.ports import OrderStore
// ->
// -> class SqlOrders(OrderStore):
// ->     """Orders stored in SQL."""
// ->
// ->     def total(self):
// ->         return 0
```

Ops chained on one handle coalesce into one pending directive for the file.

## Files

`find` accepts a path whose file name ends in `.py` or `.pyi` and has a stem before it. Every
other path, `.pyw` included, throws synchronously with the `dialect operation failed: ` prefix,
before any op runs. A file that is not valid Python fails the factory with
`could not parse "<path>"` and is left as it is. Indentation counts: an empty block, an unexpected
indent and a dedent to a level no enclosing block has are refused, as CPython refuses them. An
undefined name or an import that does not resolve is not refused, since the dialect sees only its
file.

The parser is [tree-sitter-python](https://github.com/tree-sitter/tree-sitter-python) 0.25.0,
compiled to WebAssembly and run by `web-tree-sitter`, so the SDK ships no native binary. It reads
the syntax of Python 3.12, including `match`, `type` aliases, type parameters and the `except*`
clause. A construct newer than that, such as a type parameter default (3.13) or `lazy import`, is
refused as invalid.

## Arguments

- A name (`className`, an import `name` or `alias`) matches `^[A-Za-z_][A-Za-z0-9_]*$` and is
  not a keyword of Python. Soft keywords such as `match`, `case`, `type` and `_` are allowed.
- A module is one or more such names joined by dots. A relative module, such as `.models` or
  `..`, is allowed only where the op writes `from module import name`.
- A `base` parses as exactly one base class: a name, a dotted name or a subscript of one, such as
  `models.Model` or `Generic[T]`.
- A function `source` parses as exactly one function definition at the top level, async or
  decorated. A class, an assignment, several statements and a source whose first line is indented
  are refused.
- A member `source` is written as given and trusted as factory code, but it must parse as exactly
  one function, class or assignment. A decorated function or class counts as one.
- A parameter `type` or `default` is source that parses as exactly one expression. `int, str` and
  `1 +` are refused.

These checks run before any other, so an invalid value rejects even where the op would leave the
file as it is.

## Targets

`className` names a class defined at the top level of the module, decorated or not. A nested
class, or a class defined inside an `if` or a function, is not a target. A name that matches no
class, or several, rejects.

## Named ops

### `addImport(module, { name?, alias? })`

Writes `import module`, or `from module import name` with `name`, adding `as alias` with `alias`.
An import that already binds the same name to the same thing leaves the file as it is. A name the
module already binds to something else rejects, whether another import, a function, a class or an
assignment at the top level binds it: give an `alias`. Only top-level statements count, so an
import inside a function binds nothing for this check.

`import a.b` binds `a` as `import a` does. Adding `import a` to a file that has `import a.b`
leaves it as it is, while adding `import a.b` to a file that has only `import a` writes it, since
only that import loads `a.b`.

With `name`, the import joins an existing `from module import ...` statement for the same module
unless that statement imports `*`. A parenthesized list written one name per line gets the new name
on its own line, and its trailing comma is kept. Otherwise the new statement goes after the last
import at the top level. A module with no import gets it before its first statement, after the
module docstring, followed by a blank line. A `__future__` import goes after the docstring and any
other `__future__` import, before every other statement, as Python requires.

### `addBaseClass(className, base, { from? })`

Appends `base` to the bases of the class, before any keyword argument such as `metaclass=`, and
creates the list when there is none. A base already in the list, compared as written ignoring
whitespace, leaves the file as it is. The list is never reordered. A list written one base per line
gets the new base on its own line.

With `from`, the op also imports the first name of `base` from that module, with the rules of
`addImport`, in the same edit: `models.Model` with `{ from: "django.db" }` adds
`from django.db import models`. The dialect never checks that the base exists.

### `addMember(className, source)`

Appends one member after the last statement of the class body. It is separated from the last
statement as the last two statements are, by blank lines or none; after a single statement, a
one-line member follows on the next line and a longer one after a blank line. A docstring or a
`pass` in the body stays where it is. A member with the same text, ignoring whitespace, leaves the
file as it is. A different member is never replaced.

A body written on the class line, as in `class A: pass`, is first moved to its own line, at the
indentation the file uses.

### `addFunction(source)`

Appends one function to the end of the module, after one blank line, and keeps the final newline of
the file. A function of the module with the same name and the same text, ignoring whitespace,
leaves the file as it is. One with the same name and another text rejects, although Python would
let the second definition replace the first. A method, and a function nested in another function
or block, is not a function of the module, so it does not count.

```ts
await python.find("app/util.py").addFunction("def double(n):\n    return n * 2");
// util.py now ends with: a blank line, then def double(n): ...
```

### `addParameter(target, name, { type?, default?, position? })`

Adds the parameter `name` to one function. `target` is a function name, `"f"`, for a function
defined by a statement of the module itself, or `"Class.method"` for a function defined by a
statement of the body of a top-level class. Async and decorated functions count. A method is never a
target of `"f"`, a function nested in another function, a block or a class is never a target, and a
target that matches no function or several rejects.

The parameter is written `name`, `name: type`, `name=default` or `name: type = default`, with spaces
around `=` only when there is an annotation. Parameters on one line are separated by `, `. When the
list has one parameter to a line, the new one gets a line of its own at the same indentation, and
the trailing comma the list has stays. Decorators, the return annotation and the body are not
changed.

A parameter of the same name with the same annotation and default, ignoring whitespace, leaves the
file as it is, whatever `position` says. One that differs, a `*args` or `**kwargs` of that name
included, rejects.

`position` is `"end"`, the default, or `"before:<name>"`. `"end"` writes the parameter after the last
positional-only or positional-or-keyword parameter, and after the `/` when that follows it, so it
lands before `*`, `*args`, keyword-only parameters and `**kwargs`. With none of those parameters it
goes first. `"before:<name>"` writes it immediately before the parameter of that name, which can be
any parameter written without its stars. The new parameter takes the kind of the place it lands in,
so one written before a bare `*` or after `*args` is keyword-only.

An insertion rejects when it would leave a parameter without a default after one with a default among
the positional parameters. It also rejects when it would displace the receiver of a method, which is
the first parameter unless the method is decorated with `staticmethod`: `"before:self"` rejects, and
so does a method with no positional first parameter, such as `def f():`, because the new parameter
would become its receiver. A function of the module has no receiver, so `self` is an ordinary
parameter there.

```ts
await python.find("app/service.py").addParameter("Service.run", "timeout", { type: "float", default: "30.0" });
// def run(self, job) -> def run(self, job, timeout: float = 30.0)
```

## Format preservation

An op changes only the bytes it must; an unedited file is byte-identical. Inserted lines take the
file's line ending, and a UTF-8 byte order mark and the final newline are kept. A comment that ends
the line of the statement an op inserts after stays on that line.

A new member takes the indentation of the statements already in the class body, tabs included.
`source` loses the indentation of its first line, and each of its other lines keeps its indentation
relative to the first, so a member written with four-space indentation keeps it inside a body
indented with two. A line inside a multi-line string keeps its bytes, since its indentation is part
of the string. When a body is opened, the indentation unit is the one the file already uses for
blocks, four spaces when it has none. The dialect never reads a formatter configuration.

Every op reparses its result, and an edit that would leave the file invalid Python rejects with the
file left as it is.

## Queries

Five queries read the file and leave it as it is: `calls(callee?)` the calls with their
arguments, their kinds, the value a variable argument holds, the call kind, receiver and qualified name, `getAssignments()` the
assignments of variables, attributes and string keys with the kind of their value, `getDictEntries()`
the key and value pairs of dict literals with the read value of each, the kind of the value, the place of the dict and its target, `getImports()`
the imports with their modules, bindings and, for a relative import, its absolute module, and
`getDefinitions()` the top-level functions and classes with their parameters, class attributes and
nested definitions. See [reading Python with queries](./python-queries.md) for the
shapes.

## The escape hatch: `.modify(fn)`

`.modify(fn)` hands `fn` the live `PythonDocument`, whose `text` you may replace.
`withTree(text, fn)` parses `text` with the dialect's parser, runs `fn` over the root node and
frees the tree when `fn` returns or throws. Have `fn` return plain data such as offsets or
strings, since a node is unusable once the tree is freed. `isValidPython(text)` is true when
`text` parses with no syntax error and no indentation error.

```ts
await python.find("settings.py").modify((doc) => {
  const [start, end] = python.withTree(doc.text, (root) => {
    const value = root.descendantsOfType("true")[0]!;
    return [value.startIndex, value.endIndex];
  });
  doc.text = doc.text.slice(0, start) + "False" + doc.text.slice(end);
});
```

`.inspect(fn)` reads the document without editing it, and `withTree` queries it the same way:

```ts
const decorators = await python.find("app/views.py").inspect((doc) =>
  python.withTree(doc.text, (root) => root.descendantsOfType("decorator").map((node) => node!.text))
);
```

For what `withTree` does not cover, such as reparsing an edited tree, build a parser from
`astLibrary` (`web-tree-sitter`) and the exported `language`, and free each tree with `delete()`.

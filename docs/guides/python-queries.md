# Reading Python with queries

A query is an op that resolves to plain data about a file and leaves the file as it is. The Python
dialect (`@pbuilder/sdk/python`) ships three: `calls`, `getImports` and `getDefinitions`.

Use a query when an evaluator has to look at how code is used: which calls a file makes and with
what arguments, which modules it imports, which decorators sit on a route handler. A query never
edits the file and never emits a directive. For the general mechanism, see
[queries in the dialect guide](./authoring-a-dialect.md#queries-ops-that-return-a-value). The
shapes follow [the TypeScript queries](./typescript-queries.md#what-every-query-returns).

```ts
import * as python from "@pbuilder/sdk/python";

const weak = await python.find("app/hashing.py").calls("hashlib.md5");
```

## Which files it reads

`find` accepts a path that ends in `.py` and rejects `.pyi` and `.pyw`. A file that is not valid
Python is refused with an error the factory can catch, so an evaluator that globs a codebase skips
the file or reports it and goes on with the others:

```ts
for (const file of await python.glob("src/**/*.py")) {
  try {
    findings.push(...(await file.calls("subprocess.run")));
  } catch (error) {
    skipped.push(file.path);
  }
}
```

Indentation is syntax in Python, and the dialect checks it as CPython does: an empty block, an
unexpected indent, a dedent to a level no enclosing block has and an `else` that does not line up
with its `if` are refused. Tabs are compared as CPython compares them.

The grammar is tree-sitter-python 0.25.0, which covers the syntax of Python 3.12. A file that uses
a later construct it does not know, such as a type parameter default (`def f[T = int]()`, 3.13) or
`lazy import` (3.15), is refused like any invalid file. An undefined name or an import that does
not resolve is not checked, because the dialect sees only its file.

## What every query returns

- Plain data that serializes to JSON, never an AST node. For a node, use `.inspect()` with `withTree`.
- Every entry that points into the file carries `line` and `column`, counted from 1.
- Entries come in the order a walk of the file meets them, so an enclosing call comes before the
  calls inside it.
- `[]` when nothing matches. A query never fails because what it looks for is absent.

### Read values

A query reports each Python value it finds as `{ text, constant }`:

- `text` is the source text as written.
- `constant` says whether the value resolves, inside its file, to literals that no request can
  influence.
- `value` is present when the value resolves to a string, bytes or numeric literal, and holds that
  literal: the decoded string, or the number. A complex number such as `2j` has no `value`.
- `name` is present on a keyword argument, such as `verify=False`.

Parentheses resolve to what they wrap. A name resolves to the right side of an assignment
`NAME = value` when that assignment is the only statement of the file that binds the name. A name
bound anywhere else too, by another assignment, `+=`, a parameter, a `for` or `with` target, an
import or a `def`, resolves to itself.

A value is constant when it resolves to a string, bytes or numeric literal; to `True`, `False` or
`None`; to an f-string whose every interpolation is constant; to adjacent strings that are all
constant, such as `"a" "b"`; or to a `+` whose two sides are constant. A call, a parameter or an
attribute is never constant, and neither is a value that leads back to itself.

```python
ALG = "md5"
h = hashlib.new(ALG)
```

```ts
await python.find("app.py").calls("hashlib.new");
// -> [{ callee: "hashlib.new", line: 2, column: 5,
//       args: [{ text: "ALG", constant: true, value: "md5" }] }]
```

## `calls(callee?)`

Every call whose callee, as written, is `callee`, such as `hashlib.md5`, `subprocess.run` or
`requests.get`. With no argument it returns every call of the file, the calls of decorators
included. Python creates an object by calling its class, so `User(name="a")` is a call too.

Returns `[{ callee, line, column, args }]`. `args` holds a read value for each argument, in order,
with `name` on a keyword argument. An unpacked argument, `*args` or `**options`, is reported with
its stars and is never constant. `line` and `column` place the start of the call. A call written
inside another call is an entry of its own.

```python
d = hashlib.md5(b"x", usedforsecurity=False)
requests.get(url, verify=False, **opts)
```

```ts
await python.find("app.py").calls();
// -> [{ callee: "hashlib.md5", line: 1, column: 5, args: [
//        { text: 'b"x"', constant: true, value: "x" },
//        { name: "usedforsecurity", text: "False", constant: true }] },
//     { callee: "requests.get", line: 2, column: 1, args: [
//        { text: "url", constant: false },
//        { name: "verify", text: "False", constant: true },
//        { text: "**opts", constant: false }] }]
```

An evaluator that flags TLS verification turned off looks for the keyword argument:

```ts
const insecure = (await file.calls("requests.get")).filter((call) =>
  call.args.some((arg) => arg.name === "verify" && arg.text === "False")
);
```

Limits: the callee is matched by its text, so `md5(...)` after `from hashlib import md5` does not
match `hashlib.md5`; check `getImports` to learn the local names a module goes by. A method call
on an expression keeps the expression, as in `session().query`. A t-string (`t"..."`) builds a
template, not a string, so it has no `value`.

## `getImports()`

Every module an import statement loads, anywhere in the file: at the top, inside a function or
inside a `try`.

Returns `[{ kind, module, level, wildcard, line, column, bindings }]`:

- `kind` is `import` for `import a` and `from` for `from a import b`. `import a, b` gives one entry
  for each module.
- `module` is the dotted name as written, without the leading dots of a relative import.
- `level` counts those dots, `0` for an absolute import, so `from .. import x` has the module `""`
  and the level `2`.
- `bindings` lists what the statement binds, in order, as `{ name, local }`. `name` is the module
  for `import` and the imported name for `from`. `local` is the name the file uses: the alias when
  there is one, and the first name of the module for `import a.b`, since that statement binds `a`.
- `wildcard` says whether the statement is `from a import *`, which has empty `bindings`.

```python
import os, numpy as np
from .models import User as U, Order
from .. import settings
```

```ts
await python.find("app/views.py").getImports();
// -> [{ kind: "import", module: "os", level: 0, wildcard: false, line: 1, column: 1, bindings: [{ name: "os", local: "os" }] },
//     { kind: "import", module: "numpy", level: 0, wildcard: false, line: 1, column: 1, bindings: [{ name: "numpy", local: "np" }] },
//     { kind: "from", module: "models", level: 1, wildcard: false, line: 2, column: 1,
//       bindings: [{ name: "User", local: "U" }, { name: "Order", local: "Order" }] },
//     { kind: "from", module: "", level: 2, wildcard: false, line: 3, column: 1, bindings: [{ name: "settings", local: "settings" }] }]
```

A layering check compares the absolute imports with the modules a layer may not import. A relative
import needs the file's own package to resolve, which the factory knows from the file's path:

```ts
const forbidden = (await file.getImports()).filter((entry) => entry.level === 0 && entry.module.startsWith("app.infrastructure"));
```

Limits: `importlib.import_module("x")` and `__import__("x")` are calls, not import statements; find
them with `calls`. The query does not resolve a relative import to an absolute module, because the
dialect does not know the package layout.

## `getDefinitions()`

Every class and every function defined by a statement of the module itself, decorated or not.

Returns one entry for each:

- A function is `{ name, kind: "function", async, decorators, line, column }`.
- A class is `{ name, kind: "class", decorators, bases, methods, line, column }`.
- `async` says whether the function is written `async def`.
- `decorators` lists the text of each decorator without its `@`, such as
  `router.get("/users/{id}")` or `dataclass(frozen=True)`.
- `bases` lists each entry of the class's parentheses as written, a keyword argument such as
  `metaclass=Meta` included.
- `methods` lists each function defined directly in the class body as
  `{ name, async, decorators, line, column }`.
- `line` and `column` place the name.

```python
@router.get("/users/{id}")
async def get_user(id: int):
    return id


class User(Base, metaclass=Meta):
    @property
    def name(self):
        return "x"
```

```ts
await python.find("app/api.py").getDefinitions();
// -> [{ name: "get_user", kind: "function", async: true, decorators: ['router.get("/users/{id}")'], line: 2, column: 11 },
//     { name: "User", kind: "class", decorators: [], bases: ["Base", "metaclass=Meta"], line: 6, column: 7,
//       methods: [{ name: "name", async: false, decorators: ["property"], line: 8, column: 9 }] }]
```

FastAPI and Flask declare routes with decorators, so an evaluator can list the route handlers of a
file and check what protects each one:

```ts
const routes = (await file.getDefinitions()).filter(
  (def) => def.kind === "function" && def.decorators.some((d) => /^router\.(get|post|put|patch|delete)\(/.test(d))
);
```

Limits: a definition nested in a function, in a class other than as a method, or in a compound
statement such as `if TYPE_CHECKING:` is not listed. The query does not report parameters, class
attributes or the statements inside a body; read them with `.inspect()` and `withTree`.

## Reading what the queries do not cover

`.inspect(fn)` hands `fn` the live `PythonDocument`, and `withTree(text, fn)` parses its `text`
into a tree-sitter tree for the length of `fn`. `fn` must return plain data, since the tree is
freed when it returns.

```ts
const asserts = await python.find("app/auth.py").inspect((doc) =>
  python.withTree(doc.text, (root) => root.descendantsOfType("assert_statement").map((node) => node!.startPosition.row + 1))
);
```

`isValidPython(text)` answers whether a text is valid Python with the same checks `find` applies,
indentation included. `astLibrary` is `web-tree-sitter` and `language` is the Python grammar, for a
factory that builds its own parser.

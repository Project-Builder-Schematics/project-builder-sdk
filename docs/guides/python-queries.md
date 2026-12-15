# Reading Python with queries

A query is an op that resolves to plain data about a file and leaves the file as it is. The Python
dialect (`@pbuilder/sdk/python`) ships five: `calls`, `getAssignments`, `getDictEntries`, `getImports` and `getDefinitions`.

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

`find` accepts a path that ends in `.py` or `.pyi` and rejects `.pyw`. A `.pyi` stub file is read
and edited as a `.py` file: each `@overload` variant is its own `getDefinitions` entry, an annotated
attribute without a value is listed in `attributes`, and a body of `...` is not read. The dialect
does not pair a stub with the `.py` file of the same name. A file that is not valid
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
`lazy import` (3.15), is refused like any invalid file. No tree-sitter-python release parses either one yet (0.25.0 is the
latest), so both stay unsupported until one does (A-175). An undefined name or an import that does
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
//       args: [{ text: "ALG", constant: true, value: "md5", kind: "identifier",
//                resolved: { text: '"md5"', constant: true, value: "md5", kind: "string", line: 1, column: 1 } }] }]
```

## `calls(callee?)`

Every call whose callee, as written, is `callee`, such as `hashlib.md5`, `subprocess.run` or
`requests.get`. With no argument it returns every call of the file, the calls of decorators
included. Python creates an object by calling its class, so `User(name="a")` is a call too.

Returns `[{ callee, line, column, args, kind?, name?, receiver?, qualified? }]`. `args` holds a read
value for each argument, in order, with `name` on a keyword argument and, for a variable that its
scope settles, `resolved`, or, when only blocks of the scope make it differ, `reaching`. An unpacked argument,
`*args` or `**options`, is reported with its stars and is never constant. `line` and `column`
place the start of the call. A call written inside another call is an entry of its own.

Each element of `args` also carries `kind`, the kind of expression the argument is. It takes the
values of `value.kind` in [`getAssignments()`](#getassignments) and is classified the same way,
from the syntax of the argument alone, with no name resolved and parentheses ignored. A keyword
argument has the kind of its value, so `verify=False` is `boolean`. An unpacked argument, `*rest`
or `**opts`, is `other`. `kind` and `constant` are independent: after `ALG = "md5"`, the argument
`ALG` is an `identifier` and constant, and `b"x"` is `other` and constant. An evaluator can
therefore tell a literal argument from a built one without reading the text:

```ts
const built = (await file.calls("subprocess.run")).filter((call) =>
  call.args.some((arg) => arg.kind === "interpolated" || arg.kind === "concatenation")
);
```

### `resolved`: the value a variable argument holds

An argument that is a plain name, such as `q` in `execute(q)` or `execute(sql=q)`, also has
`resolved` when the same scope settles what the name holds at the call:
`{ text, constant, value?, kind, line, column }`. `text`, `constant` and `value` are the read value
of the right side of the last plain `=` to the name before the call, `kind` is the kind of that
right side as above, and `line` and `column` place the name the assignment writes. The argument's
own fields do not change, and the field is left out, never `null`, when the scope does not settle
the name.

```python
def find(db, id):
    q = f"SELECT * FROM users WHERE id = {id}"
    db.execute(q)
```

```ts
await python.find("app.py").calls("db.execute");
// -> [{ callee: "db.execute", line: 3, column: 5, args: [
//        { text: "q", constant: false, kind: "identifier",
//          resolved: { text: 'f"SELECT * FROM users WHERE id = {id}"', constant: false,
//                      kind: "interpolated", line: 2, column: 5 } }],
//        kind: "method", name: "execute", receiver: "db" }]
```

The scope is the innermost `def`, `lambda` or class body that holds the call, or the module. The
assignment must be a statement of that body. Python has no block scope, so an assignment inside an
`if`, `for`, `while`, `with`, `try` or `match` never counts, not even for a call in that same
block. A destructuring gives each name what `getAssignments()` pairs it with: `a, b = 1, "x"` gives
`a` the `1` and `b` the `"x"`, and `sql, args = build()` gives each the whole call. When the right
side is itself a name, `resolved` holds that name and does not follow it.

`resolved` is left out when anything else could have changed the name:

- another write to the name comes between the assignment and the call, in the body or in any
  block of it: an assignment in a block, an augmented assignment, `(q := ...)`, `del`, a `for`
  or `with ... as` target, an `except ... as`, an import, a `case` capture, a `type` statement, or
  a `def` or `class` of that name;
- a loop that holds the call writes the name, before or after the call;
- the scope, or a function nested in it, declares the name `global` or `nonlocal`.

It is also left out for a name the innermost scope does not assign: a parameter the body never
assigns, a module variable read inside a function, a class variable read inside a method, and a
name a nested function, a `lambda` or a comprehension reads from the scope around it. A call
inside a comprehension or a generator expression never has `resolved`. A starred target
(`a, *b = f()`), a name inside a nested tuple, `_` and a name in parentheses have none either.
The trace stays in one file and takes one step, and a call that changes the value without
binding the name again, such as `q.append(x)`, is not a write.

### `reaching`: every value a variable argument can hold

When `resolved` is left out because a block of the scope also assigns the name, the argument can
carry `reaching` instead (A-266). It is a list with one element of the shape of `resolved` for
each plain `=` to the name in the scope that runs before the call, in source order:

```ts
// def load(text, fast):
//     loader = yaml.SafeLoader
//     if fast:
//         loader = yaml.CSafeLoader
//     return yaml.load(text, Loader=loader)
await py.calls("yaml.load");
// → [{ callee: "yaml.load", ..., args: [
//      { text: "text", constant: false, kind: "identifier" },
//      { name: "Loader", text: "loader", constant: false, kind: "identifier",
//        reaching: [
//          { text: "yaml.SafeLoader", constant: false, kind: "other", line: 2, column: 5 },
//          { text: "yaml.CSafeLoader", constant: false, kind: "other", line: 4, column: 9 } ] }] }]
```

An evaluator can drop a finding only when every element is safe. The list can hold a value that a
later assignment always replaces, so it never misses a value the name can have. Two assignments
of the same value give two elements, and `resolved` and `reaching` are never both present.

`reaching` is present only when all of these hold, and is otherwise left out, never as a partial
list:

- every write to the name in the scope, before or after the call and in any block, is a plain `=`
  that pairs a value with the name. An augmented assignment, `(q := ...)`, `del`, a `for`,
  `with ... as` or `except ... as` target, an import, a `case` capture, an annotation without a
  value, a starred or nested destructuring target, or a `def` or `class` of that name leaves it
  out;
- at least one of those assignments is a statement of the scope's own body before the call, so
  the name has a value on every path. A name that only blocks assign has none, even when both
  arms of an `if` and `else` assign it;
- no loop that holds the call writes the name;
- neither the scope nor a function nested in it declares the name `global` or `nonlocal`;
- the name is not a parameter of the function.

An assignment whose right side holds the call, as in `q = f(q)`, gives that call no element. A
call in a `lambda` or a comprehension has no `reaching`.

The last four fields of an entry are optional and are left out, never `null`, when they do not apply.

- `kind` is `function` when the callee is a bare name, such as `f()` or `User()`, and `method`
  when it is an attribute, such as `db.execute()`. Python has no `new` and no `static` call
  syntax, so those kinds are never returned: `User()` is a `function` call.
- `name` is the name called: the bare name, or the last identifier of the attribute.
- `receiver` is the source text before the last `.`, as written, such as `self.conn`, `db` or
  `get_db()`. Only a `method` has one.
- A callee that is neither a name nor an attribute, such as `handlers[0]()`, has no `kind`, no
  `name` and no `receiver`.
- `qualified` is the callee with the first name replaced by what an import of the file loads. See
  below.

```python
d = hashlib.md5(b"x", usedforsecurity=False)
requests.get(url, verify=False, **opts)
```

```ts
await python.find("app.py").calls();
// -> [{ callee: "hashlib.md5", line: 1, column: 5, args: [
//        { text: 'b"x"', constant: true, value: "x", kind: "other" },
//        { name: "usedforsecurity", text: "False", constant: true, kind: "boolean" }],
//        kind: "method", name: "md5", receiver: "hashlib" },
//     { callee: "requests.get", line: 2, column: 1, args: [
//        { text: "url", constant: false, kind: "identifier" },
//        { name: "verify", text: "False", constant: true, kind: "boolean" },
//        { text: "**opts", constant: false, kind: "other" }],
//        kind: "method", name: "get", receiver: "requests" }]
```

The snippet has no imports, so no entry has `qualified`.

### `qualified`

`qualified` is set when the callee is a bare name or a chain of names joined by dots and an import
of the file binds its first name. The import can sit anywhere in the file, and the file is the
only scope: no other module is read.

| import | call | `qualified` |
| --- | --- | --- |
| `import subprocess as sp` | `sp.run()` | `subprocess.run` |
| `import a as x` | `x.f()` | `a.f` |
| `import a.b as x` | `x.f()` | `a.b.f` |
| `import a.b` | `a.b.f()` | `a.b.f` |
| `from os import system` | `system()` | `os.system` |
| `from a import b as c` | `c.d()` | `a.b.d` |

`import a.b` binds `a`, so the call keeps its written name.

`qualified` is left out when no import binds the first name, such as a builtin (`eval`, `len`), a
name the file defines, or a method on a local variable (`h.update()`). It is also left out when the
name is bound anywhere else too, by an assignment, a parameter, a loop, a definition or an import
of another module, as the read values treat a name. A relative import (`from .m import g`) never
resolves, because the file alone cannot name its module. A wildcard import binds no name, and a
callee such as `get_db().commit()` is not a chain of names. To get the best name, read
`qualified ?? callee`:

```ts
const dangerous = (await file.calls()).filter((call) => (call.qualified ?? call.callee) === "subprocess.run");
```

An evaluator that flags TLS verification turned off looks for the keyword argument:

```ts
const insecure = (await file.calls("requests.get")).filter((call) =>
  call.args.some((arg) => arg.name === "verify" && arg.text === "False")
);
```

Limits: the `callee` argument matches the callee by its text, so `md5(...)` after
`from hashlib import md5` does not match `hashlib.md5`. Call `calls()` with no argument and read
`qualified` to match through imports. A method call on an expression keeps the expression, as in
`session().query`. A t-string (`t"..."`) builds a
template, not a string, so it has no `value`.

## `getAssignments()`

Every assignment of a variable, an attribute or a string key, anywhere in the file: at the top,
inside a class, a function or a block.

Returns `[{ kind, target, name, value, line, column }]`, one entry for each target of an
assignment statement, or of an annotated assignment that has a value.

- `kind` is `variable` for a plain name (`x = 1`, `x: str = "a"`), `attribute` for an attribute
  (`self.password = "x"`) and `key` for a subscript whose key is a plain string literal
  (`config["api_key"] = "x"`). Python has no constant, property or field syntax, so those kinds are
  never returned.
- `target` is the source text of the target.
- `name` is the name for a variable, the last identifier for an attribute (`b` for `obj.a.b`) and
  the decoded key for a key.
- `value` is `{ kind, text }`, plus `string` when its kind is `string`.
- `line` and `column` place the start of the target.

`value.kind` is classified from the syntax of the right side alone, with no name resolved.
Parentheses around the right side are ignored, and `text` is the expression they wrap.

| `value.kind` | Right side |
| --- | --- |
| `string` | A string literal, an f-string with no interpolation, adjacent literals, or a `+` of such literals. `string` holds the decoded, joined value. |
| `interpolated` | An f-string with an interpolation, adjacent strings of which one is such an f-string, or a `%` whose left operand is a string literal. |
| `concatenation` | A `+` with an operand that is not a string literal. |
| `number` | An integer, float or complex literal, signed or not. |
| `boolean` | `True` or `False`. |
| `null` | `None`. |
| `call` | Any call, `.format()` included. |
| `identifier` | A bare name. |
| `other` | Everything else: a bytes literal, an attribute, a subscript, a list, a dict, a lambda, a conditional and any other operator. |

A chained assignment such as `a = b = "x"` gives one entry for each target, in source order, all
with the same value. An assignment to several names, such as `a, b = f()`, gives one entry for each
name, in source order. When the right side is a tuple or list with as many elements as there are
names, as in `a, b = 1, "x"`, each name gets the element at its position. Otherwise every name gets
the whole right side.

```python
class Client:
    def __init__(self):
        self.password = "hunter2"
config["api_key"] = "k"
```

```ts
await python.find("app.py").getAssignments();
// -> [{ kind: "attribute", target: "self.password", name: "password", line: 3, column: 9,
//       value: { kind: "string", text: '"hunter2"', string: "hunter2" } },
//     { kind: "key", target: 'config["api_key"]', name: "api_key", line: 4, column: 1,
//       value: { kind: "string", text: '"k"', string: "k" } }]
```

An evaluator that looks for hard-coded secrets filters on the name and the kind of the value:

```ts
const secrets = (await file.getAssignments()).filter((entry) => /password|secret|api_key/i.test(entry.name) && entry.value.kind === "string");
```

Limits: the query returns no entry for an augmented assignment (`x += 1`), an annotation without a
value (`x: int`), an assignment expression (`(x := 1)`), the target of a `for`, a `with ... as`, an
`except ... as` or a comprehension, a default value of a parameter, a keyword argument, a `type`
statement, or a subscript whose key is not a plain string literal (`d[0]`, `d[k]`). In a
destructuring assignment, a starred name (`a, *b = f()`), a name nested in an inner tuple, an
attribute or subscript among the names and a name written `_` give no entry. A `value` is never
resolved through a name, so `x = y` is an `identifier` whatever `y` holds.

## `getDictEntries()`

Every key and value pair of a dict literal, anywhere in the file: at the top, inside a class, a
function or a block, and also in a decorator, a default value, an argument, a lambda, an element of
a comprehension and an interpolation of an f-string. It is how an evaluator sees
`{"password": "..."}` without walking the syntax tree.

Returns `[{ key, value, line, column, container, target? }]`, one entry for each `key: value` pair.

- `key` is the read value of the key expression: `{ text, constant }`, plus `value` when the key
  resolves to a string, bytes or numeric literal.
- `value` is the read value of the value expression, plus `kind` with the values of `value.kind` in
  [`getAssignments()`](#getassignments), classified from the syntax alone. It has no `resolved`.
- `line` and `column` place the start of the key.
- `container` is `{ line, column }`, the opening brace of the dict that holds the pair. The pairs of
  one dict share it.
- `target` is the source text of the target that receives the dict, only when the dict is the whole
  right side of an assignment or an annotated assignment with one target, and that target is a
  name, an attribute or a string key. It is left out otherwise, never `null`.

```python
SETTINGS = {"password": "hunter2", "port": 5432}
```

```ts
await python.find("app.py").getDictEntries();
// -> [{ key: { text: '"password"', constant: true, value: "password" },
//       value: { text: '"hunter2"', constant: true, value: "hunter2", kind: "string" },
//       line: 1, column: 13, container: { line: 1, column: 12 }, target: "SETTINGS" },
//     { key: { text: '"port"', constant: true, value: "port" },
//       value: { text: "5432", constant: true, value: 5432, kind: "number" },
//       line: 1, column: 36, container: { line: 1, column: 12 }, target: "SETTINGS" }]
```

A secrets evaluator filters on the key and the kind of the value:

```ts
const secrets = (await file.getDictEntries()).filter((entry) => /password|secret|api_key/i.test(String(entry.key.value)) && entry.value.kind === "string");
```

A key can be any expression, and none is skipped: `{1: "n"}`, `{None: 0}`, `{make(): 2}` and
`{NAME: "x"}` give an entry. A name that the file assigns once reads as what it holds, so after
`NAME = "token"` the key `NAME` is constant and its `value` is `token`. A pair that holds a dict
gives its entry first, then the entries of the inner dict follow, then the next pair of the outer
dict. A key written twice gives an entry for each. The pairs of an inner dict have no `target`;
the key of the outer entry names them.

Limits: a `**spread` gives no entry, and the pairs around it stay. A dict comprehension
(`{k: v for k in xs}`), a set (`{"a", "b"}`), an empty dict and a `dict(...)` call give none either;
`calls("dict")` reports the keyword arguments of the call by name. `target` is left out for a
chained assignment, an assignment to several names, `_`, an augmented assignment, and a dict that is
an element of a list, a call argument, a returned value or a default.

## `getImports()`

Every module an import statement loads, anywhere in the file: at the top, inside a function or
inside a `try`.

Returns `[{ kind, module, level, wildcard, line, column, bindings, absoluteModule? }]`:

- `kind` is `import` for `import a` and `from` for `from a import b`. `import a, b` gives one entry
  for each module.
- `module` is the dotted name as written, without the leading dots of a relative import.
- `level` counts those dots, `0` for an absolute import, so `from .. import x` has the module `""`
  and the level `2`.
- `bindings` lists what the statement binds, in order, as `{ name, local }`. `name` is the module
  for `import` and the imported name for `from`. `local` is the name the file uses: the alias when
  there is one, and the first name of the module for `import a.b`, since that statement binds `a`.
- `wildcard` says whether the statement is `from a import *`, which has empty `bindings`.
- `absoluteModule` is on a relative import only, and says which module the `from` clause names. See
  below.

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

A layering check compares the modules an import loads with the modules a layer may not import.
Read `absoluteModule ?? module`, which is the module the statement loads whether it is relative or
not:

```ts
const forbidden = (await file.getImports()).filter((entry) => (entry.absoluteModule ?? entry.module).startsWith("app.infrastructure"));
```

### `absoluteModule`

An entry whose `level` is above `0` carries `absoluteModule`, the dotted module that the `from`
clause names, resolved from the path the handle was opened on. The path is read as relative to the
workspace root, and the workspace root is taken to be the package root: every directory of the path
is a package, named by the directory, and no `__init__.py` or other file is read. The package of
the file is its directory, for `app/api/users.py` and for `app/api/__init__.py`, so a level of `1`
stays in `app.api` and each further level goes up one package.

| File | Import | `absoluteModule` |
| --- | --- | --- |
| `app/api/users.py` | `from .models import User` | `app.api.models` |
| `app/api/users.py` | `from . import utils` | `app.api` |
| `app/api/users.py` | `from ..core import db` | `app.core` |
| `app/api/users.py` | `from ...x import y` | `x` |
| `app/api/users.py` | `from .... import w` | left out |
| `m.py` | `from .a import b` | `a` |
| `m.py` | `from . import b` | left out |
| `my-app/m.py` | `from .a import b` | left out |

`absoluteModule` names what the clause names and not what it binds, so `from . import utils` gives
`app.api`, not `app.api.utils`. The field is left out, never `null`, when the levels go above the
workspace root, when the clause names the root itself and so no module, when a directory of the
path is not a valid Python identifier, and on an absolute import, whose `module` is already
absolute.

The assumption matters when the repository keeps its source below a directory that is not a
package, such as `src/`. A file at `src/app/api/users.py` resolves to `src.app.api.models`, since
the dialect does not know that `src` is not part of the package name. Strip that prefix from
`absoluteModule` in the evaluator.

Limits: `importlib.import_module("x")` and `__import__("x")` are calls, not import statements; find
them with `calls`.

## `getDefinitions()`

Every class and every function defined by a statement of the module itself, decorated or not.

Returns one entry for each:

- A function is `{ name, kind: "function", async, decorators, line, column, parameters, nested }`.
- A class is `{ name, kind: "class", decorators, bases, attributes, methods, nested, line, column }`.
- `async` says whether the function is written `async def`.
- `decorators` lists the text of each decorator without its `@`, such as
  `router.get("/users/{id}")` or `dataclass(frozen=True)`.
- `bases` lists each entry of the class's parentheses as written, a keyword argument such as
  `metaclass=Meta` included.
- `methods` lists each function defined directly in the class body as
  `{ name, async, decorators, line, column, parameters, nested }`.
- `parameters`, `attributes` and `nested` are described below.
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
// -> [{ name: "get_user", kind: "function", async: true, decorators: ['router.get("/users/{id}")'], line: 2, column: 11,
//       parameters: [{ name: "id", annotation: "int", kind: "positional-or-keyword" }], nested: [] },
//     { name: "User", kind: "class", decorators: [], bases: ["Base", "metaclass=Meta"], line: 6, column: 7,
//       attributes: [], nested: [],
//       methods: [{ name: "name", async: false, decorators: ["property"], line: 8, column: 9,
//                  parameters: [{ name: "self", kind: "positional-or-keyword" }], nested: [] }] }]
```

FastAPI and Flask declare routes with decorators, so an evaluator can list the route handlers of a
file and check what protects each one:

```ts
const routes = (await file.getDefinitions()).filter(
  (def) => def.kind === "function" && def.decorators.some((d) => /^router\.(get|post|put|patch|delete)\(/.test(d))
);
```

### `parameters`

Each function, method and nested function entry carries `parameters`, `[{ name, annotation?, default?, kind }]`,
one entry for each parameter in source order, `[]` when there is none.

- `name` is the identifier without its stars.
- `annotation` and `default` are the source text as written, and are left out, never `null`, when
  the parameter has none.
- `kind` is `positional-only` for a parameter before a `/`, `positional-or-keyword` for an ordinary
  one, `var-positional` for `*args`, `keyword-only` for a parameter after `*` or `*args`, and
  `var-keyword` for `**kwargs`.

The `/` and a bare `*` are not parameters and have no entry. A receiver such as `self` or `cls` is
a parameter like any other and is listed.

```python
def f(a, b: int, /, c, d: str = "x", *args, e, **kw): ...
```

```ts
// -> parameters: [{ name: "a", kind: "positional-only" },
//                 { name: "b", annotation: "int", kind: "positional-only" },
//                 { name: "c", kind: "positional-or-keyword" },
//                 { name: "d", annotation: "str", default: '"x"', kind: "positional-or-keyword" },
//                 { name: "args", kind: "var-positional" },
//                 { name: "e", kind: "keyword-only" },
//                 { name: "kw", kind: "var-keyword" }]
```

### `attributes`

Each class entry carries `attributes`, `[{ name, annotation?, value?, line, column }]`, one entry
for each plain name that a statement of the class's own body assigns, with or without an
annotation, in source order, `[]` when there is none. `x = 1`, `x: int` and `x: int = 1` each give
one entry, and `a = b = None` gives one for each name.

- `annotation` is the source text of the annotation.
- `value` is the right side classified as in `getAssignments()`: `{ kind, text }`, plus `string`
  for a string.
- `annotation` and `value` are left out, never `null`, when absent.
- `line` and `column` place the name.

The body of a method, a nested class, an `if` or a `try` is not the class's own body. A tuple
assignment such as `x, y = 1, 2`, an augmented assignment, an attribute such as `self.x` and a
subscript give no entry. An annotation without a value, which `getAssignments()` does not return,
is listed here.

### `nested`

Each function, method and class entry carries `nested`, `[]` when there is none. On a function or
a method it lists the functions and classes that a statement of its own body defines, async or
decorated. On a class it lists the classes that its body defines; the functions of the body stay in
`methods` and are not repeated. A nested entry has the shape of a top-level one, and the nesting
has no depth limit. A nested definition adds no entry to the top level of the result.

```python
def outer(x):
    def inner(y): ...
```

```ts
// -> [{ name: "outer", kind: "function", ..., parameters: [{ name: "x", kind: "positional-or-keyword" }],
//       nested: [{ name: "inner", kind: "function", ..., parameters: [{ name: "y", kind: "positional-or-keyword" }], nested: [] }] }]
```

Limits: a definition in a compound statement such as `if TYPE_CHECKING:` or a `try` is neither
listed at the top level nor nested in its parent, and a class attribute assigned inside a compound
statement of the body has no entry. The query does not report the statements inside a body; read
them with `.inspect()` and `withTree`.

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

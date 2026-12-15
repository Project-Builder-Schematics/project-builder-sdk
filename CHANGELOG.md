# Changelog

All notable changes to `@pbuilder/sdk` are documented here. The package publishes to npm
(plus `0.0.0-dev.<sha>` prereleases from `main`) — and it is NOT
zero-consumer: the engine repo and the conformance corpus consume this contract today even
beyond any npm consumer, so the breaking/behaviour entries below carry migration text
for them, not a summary claiming no migration is needed.

## 0.57.0

### A PHP call argument lists every value that can reach it

- **Added**: `reaching` on an element of `args` in a `calls()` entry of the PHP dialect (A-268, under
  the shared contract of A-266). When a variable argument has no `resolved` because a branch or a
  block also assigns it, `reaching` lists one value, of the shape of `resolved`, for each plain `=`
  to the variable in the scope before the call, in source order. It is present only when every
  write of the variable in the scope is a plain `=`, the scope's own body assigns it before the
  call, no loop around the call writes it, it is not a parameter or a captured variable, no other
  call takes it as a whole argument (except `isset` and `empty`), since a by-reference parameter can
  write it, and the scope has no `extract()`, no variable variable and, outside every function, no
  `$GLOBALS`. It is
  never a partial list and never appears beside `resolved`. The field is optional on
  `PhpCallArgument`, so no migration is needed.
- **Fixed**: an assignment whose right side holds the call, as in `$q = run($q)`, no longer gives
  that call `resolved` with the call itself as the value. The write runs after the call, so
  `resolved` now comes from the assignment before it, if any.
- **Changed**: the architecture pin moves to v0.26.160.

## 0.56.0

### Go: selector expressions that are not calls, and every value that can reach a name argument

- **Added**: `getSelectors(selector?)` on the Go dialect (A-256 to A-258). It returns each selector
  expression, written `operand.name`, that is not what a call calls, such as `http.DefaultClient`
  or `tls.VersionTLS10`, with `text`, `operand`, `name`, `line` and `column`, and `qualified` when
  an import binds the operand, by the same binding as a callee's `qualified`. A field read and a
  method value are included. A type, the key of a keyed field and a callee are not. With a
  selector, only the entries written exactly that way come back. The new `SelectorEntry` type is
  exported from `@pbuilder/sdk/go`.
- **Added**: `reaching` on a name argument of a Go `calls()` entry (A-267, with the contract of
  A-266). When a branch, a `case` or a block also assigns the name and every write of it in the
  function is a plain assignment, the argument lists one value, of the shape of `resolved`, for
  each plain assignment before the call, in source order. It is present only when the function's
  own body assigns the name before the call, no loop around the call writes it, no label comes
  before the call and the name is not a parameter. It is never a partial list and never appears
  beside `resolved`. The field is optional on the `CallArgument` type, so no migration is needed.
- **Fixed**: a `:=` in the header of an `if`, `switch` or `for` now always declares a new variable
  for the Go `calls()` trace, as A-254 says. Before, a header such as `for x := "q"; c; {}` was read
  as a write of an outer `x`, so a later `q(x)` lost its `resolved`. That argument now has the
  `resolved` of the outer assignment.
- **Changed**: the architecture pin moves to v0.26.158.

## 0.55.0

### A Python call argument lists every value that can reach it

- **Added**: `reaching` on an element of `args` in a `calls()` entry of the Python dialect (A-266).
  When a variable argument has no `resolved` because a block of its scope also assigns the name,
  `reaching` lists one value, of the shape of `resolved`, for each plain `=` to the name in the
  scope before the call, in source order. It is present only when every write to the name in the
  scope is such an assignment, the scope's own body assigns the name before the call, no loop
  around the call writes it, no `global` or `nonlocal` declares it and it is not a parameter. It is
  never a partial list and never appears beside `resolved`. The field is optional on the
  `CallArgument` type, so no migration is needed.
- **Fixed**: `calls()` on the Python dialect no longer throws a `TypeError` when an annotation
  without a value, such as `q: str`, writes the name of a variable argument. The argument has no
  `resolved` in that case.
- **Changed**: the architecture pin moves to v0.26.156.

## 0.54.0

### An evaluation reports the files it could not check, and a Result too large to send is cut

- **Added**: `NotUtf8Error`, a file refusal for a read whose content is not valid UTF-8 text
  (E-46). The engine answers such a read with wire error -32009 and its path. Before, it answered
  -32000 and the SDK raised `IntentRejectedError`, which the factory could not catch per file.
  `NotUtf8Error` joins `ReadTooLargeError` and `DialectParseError` as a `FileRefusal`; a
  `DialectParseError` now has the cause `unparsable`.
- **Added**: `isFileRefusal(error)` in `@pbuilder/sdk/commons`. It narrows an unknown error to
  `FileRefusal`, with `path` and `cause`, so a factory can skip the one file and go on.
- **Changed**: a Findings Result lists the files the evaluation could not check under `unchecked`
  (E-47): one entry per path, sorted by path, with `path`, `cause` and `message`. A refusal the
  factory catches and reports as a finding is not listed. A file the factory skipped is listed. A
  parent evaluation carries the `unchecked` entries of the child evaluations it ran.
- **Changed**: a refusal that the evaluation does not catch ends that evaluation without failing
  the Run (E-47). The Result carries no findings and one `unchecked` entry with `stopped: true`.
  Before, the Run failed and the CLI exited 5 with a developer fault. Findings are handed over when
  the evaluation returns, so an evaluator that should keep the findings it already has must catch
  the refusal with `isFileRefusal`.
- **Changed**: a Findings Result over the 1 MiB Result ceiling is cut to fit instead of failing
  the Run (E-48). The kept findings are errors first, then warnings, each in reporting order, and
  `truncated` carries `findingsTotal`, `findingsReported`, `uncheckedTotal` and
  `uncheckedReported`. A Result that fits is unchanged and keeps reporting order.
- **Changed**: a generator's uncaught not-UTF-8 or unparsable refusal writes a structured
  `pbuilder-runner-fault` line with the kind and path (R-16). The engine from v0.27.3 turns it into a
  typed error, so `builder execute` names the file and the cause instead of a developer fault. An
  older engine reads the line as before and reports a developer fault.
- **Changed**: `engines.pbuilder-engine` is now `>=0.27.3` (R-15). An older CLI embeds an older
  engine, which ignores `unchecked` and `truncated`: an evaluation stopped by a refusal would read
  as a clean pass with exit 0. That engine now refuses this SDK and names the CLI upgrade.
- **Migration**: upgrade the CLI to the release that embeds engine v0.27.3 or later. That CLI exits
  7 for an incomplete validation and lists the `unchecked` files.
- **Changed**: a parent evaluation keeps only the well-formed `unchecked` entries of a child it
  invoked, so a child built on another SDK version cannot make the parent's Result invalid.
- **Changed**: the architecture pin moves to v0.26.155.

## 0.53.0

### The Python dialect reads the key and value pairs of dict literals

- **Added**: `getDictEntries()` on the Python dialect (A-260, A-261, A-262). It returns one entry
  for each `key: value` pair of every dict literal of the file, so a secrets evaluator can see
  `{"password": "..."}` without walking the syntax tree. Each entry carries `key`, the read value of
  the key expression, `value`, the read value of the value plus its `kind` (the value kinds of
  `getAssignments()`), `line` and `column` of the key, `container`, the position of the dict's
  opening brace, and `target`, the source text of the name, attribute or string key that receives
  the dict, present only when the dict is the whole right side of an assignment with one target.
  A `**spread`, a dict comprehension, a set and a `dict(...)` call give no entry. The new public
  type is `DictEntry`. Existing queries and ops are unchanged, so no migration is needed.
- **Changed**: the architecture pin moves to v0.26.154.

## 0.52.0

### The PHP dialect lists the backtick operator as a call to `shell_exec`

- **Changed**: `calls()` gives each backtick command, such as `` `ls $dir` ``, an entry with the
  callee and name `shell_exec` and the new kind `shell`, since PHP runs it as `shell_exec()`.
  `calls("shell_exec")` returns it beside the written calls. Its one argument is the command, read
  like a double-quoted string: `string` with its `value`, or `interpolated`. Code that switches
  over every value of `kind` needs a case for `shell` (A-265).
- **Changed**: a backtick used as a value, in `getAssignments()` or as an argument, has the kind
  `call` instead of `other` (A-231, A-235).
- **Changed**: the architecture pin moves to v0.26.153.

## 0.51.0

### The PHP dialect traces variable arguments, resolves more constants and refuses five compile errors

- **Added**: an element of `args` in an entry of `calls()` whose argument is a plain variable gains
  `resolved`, `{ text, constant, value?, kind, line, column }`: the read value, the kind and the
  place of the variable's last plain `=` before the call in the same function, method, closure or
  file. It is left out when a branch, a loop, a compound write, a reference or a closure capture
  could have changed the variable, goes one step and never crosses a function or a file (A-236).
- **Changed**: read values resolve a top-level `define()` and a class constant read through
  `self::`, `parent::` or a class name when the file declares it, along the `extends` chain and the
  interfaces of the file. `C::B` and `parent::B`, which were never constant, now are when the file
  settles them. An anonymous class is its own type for `self::` (A-237).
- **Changed**: a heredoc without interpolation and a nowdoc are constant read values, read without
  the indentation of the closing marker, and `getAssignments()` and argument kinds classify them as
  `string` with a `string` field instead of `other`. A document PHP refuses stays `other` (A-238).
- **Added**: a `getTypes()` entry for a backed enum gains `backing`, `"string"` or `"int"`, right
  after `kind` (A-239). A test that compares such an entry with `toEqual` now needs it.
- **Changed**: `isValidPhp`, the parse check and `addMember` refuse a class with two parents, a
  repeated modifier or two visibilities, `abstract` with `final`, a promoted parameter outside a
  concrete constructor and a parameter after a variadic one, which used to parse. Such a refusal
  carries no `line` or `column`. Every other PHP compile error still parses (A-240).
- **Changed**: the architecture pin moves to v0.26.152.

## 0.50.0

### Python `calls()` gives a variable argument the value it holds

- **Added**: an element of `args` in a `calls()` entry whose value is a plain name gains an optional
  `resolved: { text, constant, value?, kind, line, column }`: the read value and the kind of the
  right side of the last plain `=` to the name before the call, in the innermost `def`, class body
  or module, and the place of the name it writes. It is left out when an `if`, a loop, a
  `global` or `nonlocal` declaration or any other write to the name could have changed it, and for a
  name read from another function, a lambda or a comprehension. The other fields of an argument are unchanged
  (A-229).
- **Changed**: a consumer that compares whole `calls()` arguments with `toEqual` sees `resolved` on
  a name whose value the scope settles, such as a module constant read at module level.
- **Changed**: the architecture pin moves to v0.26.151.

## 0.49.0

### A Go call argument tells the value its variable holds

- **Added**: each `calls()` argument that is a bare name gains an optional `resolved`: the value its
  last plain assignment in the same function gives it, with the place of the variable that
  assignment writes (`text`, `constant`, `value?`, `kind`, `line`, `column`). It follows one hop and
  is omitted when another write can reach the call: an assignment in a branch, block or closure, a
  compound write, `++`, a range target, `&x`, a label, or a loop around the call that writes the
  name. Package-level variables never resolve. The types `CallArgument` and `ResolvedValue` are
  exported from `@pbuilder/sdk/go` (A-253, A-254, A-255).
- **Changed**: a consumer that compares whole `calls()` arguments with `toEqual` sees `resolved` on
  a name whose value the function settles, such as one assigned from a local `const`.
- **Changed**: the architecture pin moves to v0.26.150.

## 0.48.0

### The Python dialect reads and edits `.pyi` stub files

- **Changed**: `find` accepts a `.pyi` stub file, which it used to reject, and every query and op
  works on it as on a `.py` file. Each `@overload` variant is its own `getDefinitions` entry, and
  the dialect does not pair a stub with the `.py` file of the same name. `.pyw` is still rejected
  (A-175, A-228).
- **Changed**: the architecture pin moves to v0.26.149.

## 0.47.0

### The Go dialect gains argument kinds, composite literals, every type declaration and addStatement

- **Added**: each element of `args` in an entry of `calls()` gains `kind`, with the values of
  `value.kind` in `getAssignments()`. A spread argument such as `xs...` is `other` (A-249). The
  fields an element had stay as they were. A test that compares a whole argument with `toEqual`
  now needs `kind`.
- **Added**: the query `getCompositeLiterals()` returns every composite literal with its type, the
  type resolved through the imports in `qualified`, its keyed fields with their values, and the
  count of its positional elements, so an evaluator can report an `http.Client{}` written without a
  `Timeout` (A-251).
- **Added**: `getDeclarations()` also returns defined types such as `type ID int` and aliases, with
  the kinds `type` and `alias`, and types declared inside functions, marked `local` with the
  function that holds them. The entries it returned before are unchanged (A-252).
- **Added**: the op `addStatement(funcOrMethod, source, { position? })` writes statements at the
  `start`, at the `end` (the default) or before the final `return` of a function (`"Name"`) or a
  method (`"Type.Name"`), in gofmt's layout. The same statements already at that position change
  nothing, and `beforeReturn` on a body that does not end in a `return` rejects (A-250).
- **Changed**: the architecture pin moves to v0.26.148.

## 0.46.0

### The Python dialect gains addParameter, argument kinds and richer definitions and imports

- **Added**: the op `addParameter(target, name, { type?, default?, position? })` writes one
  parameter into a module function (`"f"`) or a method (`"Class.method"`). An identical parameter
  changes nothing, and a parameter of the same name that differs rejects (A-221, A-222). The
  parameter goes at the end of the ordinary parameters or before a named one, and an insertion that
  breaks the ordering Python requires, or displaces the receiver of a method, rejects (A-223).
- **Added**: each element of `args` in an entry of `calls()` gains `kind`, with the values of
  `value.kind` in `getAssignments()`. Keyword arguments get the kind of their value and an
  unpacked argument is `other` (A-220). The fields an element had stay as they were. A test that
  compares a whole argument with `toEqual` now needs `kind`.
- **Added**: `getDefinitions()` entries gain `parameters` (`name`, `annotation`, `default`,
  `kind`) on functions and methods, `attributes` on classes, and `nested` on functions, methods and
  classes (A-224, A-225, A-226). A nested definition adds no entry to the top level.
- **Added**: a relative import in `getImports()` gains `absoluteModule`, resolved from the path of
  the file with the workspace root taken as the package root. It is left out when the path cannot
  give one (A-227).
- **Changed**: the architecture pin moves to v0.26.147.

## 0.45.0

### Each PHP call argument says what kind of expression it is

- **Added**: every element of `args` in a PHP `calls()` entry gains `kind` (A-235). It takes the
  value kinds of `getAssignments()` (`string`, `number`, `boolean`, `null`, `interpolated`,
  `concatenation`, `call`, `identifier` or `other`) and reads them from the argument's syntax
  alone. A named argument has the kind of its value, and a spread such as `...$rest` is `other`.
  `kind` is independent of `constant`, and `text`, `constant`, `value` and `name` are unchanged.

## 0.44.0

### PHP reads assignments and says what each call is; a parse error gives its position

- **Added**: `getAssignments()` on the PHP dialect (A-230, A-231). It returns every value a file
  gives to a variable, a property, a constant or an array key, as
  `{ kind, target, name, value: { kind, text, string? }, line, column }`. The value's kind comes
  from its syntax alone: `string`, `number`, `boolean`, `null`, `interpolated`, `concatenation`,
  `call`, `identifier` or `other`. A destructuring gives each target the whole value. Only `=`
  counts, so compound assignments, foreach variables and `$a[] =` are not listed.
- **Added**: each PHP `calls()` entry gains `kind` (`function`, `method`, `static` or `new`),
  `name` and, for a method or static call, `receiver` (A-233). It also gains `qualified`, the fully
  qualified name, when the file alone settles it through a use statement, a leading `\` or the
  namespace of a class (A-234). An unqualified function in a namespace with no `use function` has
  no `qualified`, because PHP picks the namespace's function or the global one only at run time. A
  language construct written like a call, such as `isset`, `empty` or `eval`, never has one.
  `callee`, `line`, `column` and `args` are unchanged.
- **Added**: `DialectParseError` gains optional `line` and `column`, counted from 1 (A-232). The
  `csharp`, `aspnet`, `python`, `php` and `go` dialects set them to the start of the first node
  tree-sitter marks as an error or as missing. The message and `path` are unchanged. A `python`
  file refused for its indentation and every other dialect leave them out.

## 0.43.0

### The Python dialect gains getAssignments, addFunction and richer calls

- **Added**: the query `getAssignments()` returns every assignment of a variable, an attribute or
  a string key, with `{ kind, target, name, value, line, column }` and the kind of the value
  (A-216).
- **Added**: the op `addFunction(source)` appends one top-level function after one blank line. An
  identical function already in the module changes nothing, and one of the same name with another
  text rejects (A-217).
- **Added**: each entry of `calls()` gains the optional fields `kind` (`function` or `method`),
  `name` and `receiver` (A-218), and `qualified`, the callee with the import that binds its first
  name resolved (A-219). The fields are left out when they do not apply, and the fields an entry
  had stay as they were, so `callee`, `line`, `column` and `args` are unchanged. A test that
  compares a whole entry with `toEqual` now needs the new fields.
- **Changed**: the architecture pin moves to v0.26.144.

## 0.42.0

### The Go dialect reads assignments, resolves calls and appends types

- **Added**: `getAssignments()` returns every value the file binds to a name, a field or a key:
  `var` and `const` declarations, `:=` and `=`, keyed fields of composite literals and map literal
  keys (A-244). Each entry has `kind`, `target`, `name`, `value`, `line` and `column`, and the value
  is read by its syntax, so `fmt.Sprintf(...)` is a `call` and a `+` with a non-constant side is a
  `concatenation` (A-245).
- **Added**: every `calls()` entry has `kind` (`function`, `method` or `conversion`) and `name`, and a
  method has `receiver` (A-248). `qualified` resolves the callee through the file's imports, so
  `osexec.Command` reads as `os/exec.Command`; read `call.qualified ?? call.callee` for one name per
  call (A-247). `callee`, `line`, `column` and `args` are unchanged. A test that compares a whole
  entry with `toEqual` now needs the new fields.
- **Added**: `addType(source)` appends one type declaration at the end of the file, and leaves the
  file as it is when the same declaration is already there (A-246).
- **Added**: the `CallEntry`, `AssignmentEntry` and `AssignmentValue` types are exported from
  `@pbuilder/sdk/go`.
- **Changed**: the architecture pin moves to v0.26.142.

## 0.41.0

### The Go dialect reads and edits Go code

- **Added**: `@pbuilder/sdk/go`, a dialect for `.go` files (A-205 to A-215). It parses with
  tree-sitter-go 0.25.0. A file the grammar cannot parse fails the factory, and so does a file
  that breaks a rule of Go the grammar leaves out: automatic semicolons, one leading package clause
  with the imports first, and a call after `go` and `defer`.
- **Added**: three queries for evaluators. `calls(callee?)` returns every call and every conversion
  written like one, with its arguments as read values; `getImports()` returns every import; and
  `getDeclarations()` returns every struct, interface, function and method declared at the top
  level.
- **Added**: four ops for generators that write gofmt's layout: `addImport(path, { name? })`,
  `addStructField(typeName, name, type, { tag? })` (realigns the fields of its section),
  `addFunction(source)` and `addMethod(typeName, source)`. Each leaves the file as it is when the
  code is already there.
- **Changed**: the runner manifest lists the Go grammar, so it carries 41 records.
- **Changed**: the architecture pin moves to v0.26.141.
- The new guides are `docs/guides/go-dialect.md` and `docs/guides/go-queries.md`.

## 0.40.0

### The PHP dialect reads and edits PHP code

- **Added**: `@pbuilder/sdk/php`, a dialect for `.php` files (A-190 to A-203). It parses with the
  `php` grammar of tree-sitter-php 0.24.2, which reads the text outside `<?php ... ?>` tags as PHP
  does, so a template that ends with HTML is valid. A file the grammar cannot parse fails the
  factory. The grammar is looser than PHP's own parser, so code PHP refuses, such as a class with
  two parents, can still parse; run `php -l` for PHP's own verdict.
- **Added**: three queries for evaluators. `calls(callee?)` returns every function call, method
  call, static call and `new` with its arguments as read values; `getUses()` returns every name the
  use statements import, with its kind, alias and namespace; `getTypes()` returns every class,
  interface, trait and enum with its attributes, parents, traits and members, promoted constructor
  properties included.
- **Added**: five ops for generators. `addUse` imports a class, function or constant once;
  `addBaseType` sets the parent of a class or adds one to an interface; `addInterface` appends to
  the `implements` list of a class or an enum; `addMember` appends one member; and
  `addConstructorParameter` appends a promoted `private readonly` parameter, adding the constructor
  when the class has none. An op that takes a type name imports it with `from`.
- **Added**: `withTree(text, fn)`, `isValidPhp(text)`, `language` and `astLibrary`
  (`web-tree-sitter`) for what the ops and queries do not cover.
- **Changed**: the runner manifest lists the PHP grammar, so it carries 40 records.
- **Changed**: the architecture pin moves to v0.26.140.

## 0.39.0

### The Python dialect reads and edits Python code

- **Added**: `@pbuilder/sdk/python`, a dialect for `.py` files (A-175 to A-185), with three queries
  for evaluators. `calls(callee?)` returns every call with its arguments as read values, keyword
  arguments named; `getImports()` returns every import with its module, relative level and the
  names it binds; `getDefinitions()` returns every top-level function and class with its decorators,
  and each class with its bases and methods. A value is constant when it resolves to literals inside
  its file, as in the other dialects, with `True`, `False` and `None` counted as literals.
- **Added**: `withTree(text, fn)`, `isValidPython(text)`, `language` and `astLibrary`
  (`web-tree-sitter`) for reading what the queries do not cover through `.inspect()` or
  `.modify()`.
- A file that is not valid Python is refused with an error the factory can catch (A-162).
  Indentation counts: an empty block, an unexpected indent and a dedent to a level no block has are
  refused as CPython refuses them, although the grammar alone accepts them. The grammar is
  tree-sitter-python 0.25.0, vendored as WebAssembly, and covers the syntax of Python 3.12; a later
  construct such as `lazy import` is refused.
- The runner manifest lists the Python grammar next to the C# one, so it carries 39 records.
- **Added**: three named ops that edit Python code. `addImport(module, { name?, alias? })` adds
  an import once, joins an existing `from` statement and puts a `__future__` import first;
  `addBaseClass(className, base, { from? })` appends a base before any keyword argument and can
  import it; `addMember(className, source)` appends a function, class or assignment to a class body
  (A-176 to A-181). A new line takes the indentation of its block, a body written on the class line
  is moved to its own line first, and an edit that would leave the file invalid Python rejects with
  the file left as it is.
- The new guides are `docs/guides/python-dialect.md` and `docs/guides/python-queries.md`.

## 0.38.2

- **Changed**: the README opens with an evaluator and the generator that fixes what it finds: the
  `route-guard` evaluator with its `builder validate` output and exit code 6, then the `guard-route`
  generator and the passing re-check. Install lists one path (Homebrew, with a Scoop link for
  Windows) and no longer asks for Bun, which the CLI installs. No API or behavior changes.

## 0.38.1

- **Changed**: the README is a short introduction: what the SDK does, an example, install steps,
  a first schematic and a table of guides. Its detailed sections moved unchanged into new guides
  under `docs/guides/`: `essentials.md`, `type-generation.md`, `results-and-evaluators.md`,
  `testing.md` and `dialects.md`. No API or behavior changes.

## 0.38.0

- **Added**: `render: true` on `runFactoryForTest` (A-174). The harness renders the content and the
  path template of every `create` the way `builder execute` does, so the tree holds what the engine
  writes. A template the engine rejects (a key the options lack, a `null` in the output, a pipe on
  a number, a size over the budget) rejects the Instruction with the reason `unrepresentable-content`,
  or `changes-too-large` for a path over its budget. The `cause` of the `AuthoringError` is a
  `TemplateRenderError` that names the template (`field`, `path`), the `kind` of the failure and, for
  a missing key, `detail.key`. Without `render` the harness stores templates as written, as before.
- **Added**: `renderTemplate` and `TemplateRenderError` from `@pbuilder/sdk/testing`, the renderer
  behind `render: true`. It is a TypeScript port of the engine's renderer. It rejects the few
  constructs it does not port with the kind `unsupported`: the functions `slice` and `js`, indexing a
  string, complex numbers and `printf` verbs other than `%v` and `%s`.
- **Added**: the render section of the conformance corpus, `conformance/render/cases.json`: 298 cases
  whose expected bytes and rejections come from the engine's own renderer. The suite checks the port
  against every case (FIT-54), and the engine can check its renderer against the same file.
- **Changed**: the architecture pin moves to v0.26.135.

## 0.37.2

- **Fixed**: the dialect ops that skip an element equal to one already in the file now compare a
  string literal by its value, so quote style and escape spelling no longer make two equal elements
  look different (A-68, A-69, A-70, A-96). `angular.addRoute({ path: 'new', ... })` over a route
  written with single quotes ended with "a different route with path ... already exists"; it now
  leaves the file as it is. The same holds for `addArrayElement`, `addClassProperty`, `addVariable`,
  `addFunction`, `addClass` and the Angular metadata ops. A string with another value is still a
  different element.

## 0.37.1

- **Fixed**: `version` at the root of a `collection.json` accepts an integer. `builder new collection`
  writes `"version": 1`, and the schema typed it as a string, so an editor flagged every
  `collection.json` the CLI created. A string is still accepted.
- **Added**: the fixture `collection-json-as-written` in `conformance/collection-definitions/`. It
  holds the `collection.json` exactly as `builder new collection` writes it, so the CLI and the
  schema cannot disagree on it again.

## 0.37.0

- **Added**: `schemas/collection.schema.json`, the JSON Schema of a `collection.json` (CA-49). It
  holds a single `$ref` to `$defs/collectionDefinition` in `schemas/project-builder.schema.json`,
  which an inline collection of the Manifest uses too, so the two modes accept the same keys. A
  collection takes `settings` and `schematics`; a schematic entry takes `factory`, `path`, `role`,
  `verifiedBy`, `title`, `jobs`, `keywords`, `description`, `hidden`, `private`, `settings` and
  `requires`. `settings` holds `dialects` and `astCache` (CA-33, CA-42).
- **Changed**: the Collection definition is closed (CA-50). An editor now flags a key that no rule
  gives a collection or a schematic entry, such as `requiers`, in the Manifest and in a
  `collection.json`. The CLI keeps the key and warns at registration. Every key the CLI writes is in
  the schema: `inputs` in a schematic entry and `version` at the root of a `collection.json`.
  The Manifest still accepts a collection that points at a `collection.json`, and a collection
  with an `alias` and path-mode entries next to its definition. `schematicContainer` is no longer
  a `$defs` entry; `collectionDefinition`, `schematicEntry` and `pathModeCollection` replace it.
- **Added**: the shared Collection definition fixtures in `conformance/collection-definitions/`
  (CA-53), each with what the CLI does with it, so the CLI suite reads the files the SDK suite
  validates against the schema. The directory ships in the package, so the CLI reads it from the
  SDK root it resolves. The format is in that directory's `README.md`.
- **Added**: the guide `docs/guides/collection-definition-schema.md`.

## 0.36.1

- **Added**: `package.json` declares `engines.pbuilder-engine: ">=0.22.0"` (R-15). An engine that
  checks the range (v0.26.0 and later) refuses to run this SDK when its own version falls outside
  it, and names both versions and the CLI upgrade instead of failing later in the runner. The
  floor is v0.22.0, the first engine that reads the per-Instruction conflict strategy (E-4).
  `requires` and `modulesWithoutTypes` stay optional, so they do not raise it. Older engines do
  not read the field.

## 0.36.0

This release adds `requires` and type-aware reads. A runner now accepts `--requires <json>`, and a
commit can carry `modulesWithoutTypes`; both are optional, so an engine that sends neither sees no
change.

### `.types()` and the `types` requirement (A-169 to A-172)

- **Added**: `.types()` on a `typescript` handle, and on the React, NestJS and Angular handles
  built on it, returns `{ path, types }`, the type text of each top-level name in the file.
- **Added**: a schematic may call it only when its Collection entry declared
  `requires: { "typescript": ["types"] }`. Otherwise the call rejects with
  `RequirementNotDeclaredError`, which names the missing declaration. The error is exported from
  `@pbuilder/sdk/commons`.
- **Added**: the runner reads `--requires <json>`, a JSON object that maps a dialect to a list of
  capabilities, and the bridge carries it as `requires`. A value of any other shape exits 1.
- **Added**: the first `.types()` call of a Frame builds that Frame's program, and the Frame reuses it for
  its later calls. It takes the compiler options from the workspace `tsconfig`, reads only through
  the engine, and describes the workspace as it was when the run started.
- **Added**: packages that resolve to JavaScript without types are typed `any` and reported once, as
  `modulesWithoutTypes` in the `ir.commit` params.
- **Added**: `runFactoryForTest` takes `requires` to declare capabilities for the factory under
  test.
- **Changed**: `@ts-morph/common` is a direct dependency, pinned to 0.29.1, because the program
  needs its bundled TypeScript library files. ts-morph resolves to the same copy. The bump moves
  minimatch to 11 and brace-expansion to 5.1, which carry the fixes for the advisories reported
  against the previous versions. The runner closure grows by one file.

## 0.35.0

This release changes the wire: the `create`, `rename`, `move`, `copy` and `copyIn` directives
carry an optional `conflict` field in place of `force`, and the batch envelope no longer has a
`force` field. The engine accepts `conflict` and rejects an envelope with `force: true`.

### A conflict strategy replaces `force` (E-4)

- **Breaking**: the boolean `force` is gone from `create`, `createFromTemplateFile`, `rename`,
  `move`, `copy`, `copyIn` and `scaffold`, and from the same operations on a handle. There is no
  alias. Each takes `conflict: "error" | "overwrite" | "keep-existing"` instead, and the SDK
  exports the `ConflictStrategy` type. When the destination already exists in the workspace,
  `"error"` (the default) fails the run, `"overwrite"` replaces the destination and
  `"keep-existing"` skips the instruction. The strategy belongs to one instruction and is never
  batch-wide. `scaffold` passes its one strategy to every `create` and `copyIn` it emits.
- **Changed**: for a `move` and a `rename`, `"error"` rejects and both paths stay intact,
  `"overwrite"` gives the destination the source's content and the source is gone, and
  `"keep-existing"` means the move does not happen. A path the run created is not in conflict,
  so a later write to it wins, and a path the run deleted is free to write.
- **Changed**: a `conflict` value other than the three strategies rejects with `invalid-input`
  at the call, and a `create` that still passes `force` rejects with `invalid-input` too. The
  collision message of the test fake and of `runFactoryForTest` now says to declare conflict
  `"overwrite"` instead of "use force to overwrite".
- **Changed**: `ContractFake` and `runFactoryForTest` apply all three strategies on `create`,
  `rename`, `move`, `copy` and `copyIn`. They no longer read an envelope `force`.
- **Fixed**: `docs/guides/create-templates.md` said `{ force: true }` on `create` overwrites the
  file. A create onto an existing file fails unless it declares `conflict: "overwrite"` or
  `conflict: "keep-existing"`.
- **Migration**: replace `force: true` with `conflict: "overwrite"` on every `create`, `rename`,
  `move`, `copy`, `copyIn` and `scaffold` call, and drop `force: false`, which was the default.
  A wire consumer reads `conflict` on those five directives instead of `force`, and no longer
  receives `force` on the batch envelope. The conformance case `collision-with-force` of
  `m2-copy` and `m2-copyin` is now `collision-with-overwrite`, and its `expected-force`
  directory is `expected-overwrite`. The `wire-create-reject-twin` case of
  `m2-create-composition` is gone, because it passed `force: true` on a create.

## 0.34.0

Architecture rules pinned at v0.26.119. The runner takes one new argument, `--ast-cache-limit`;
no wire frame changes.

### A Session keeps a bounded number of live ASTs (A-168, CA-43)

- **Added**: the runner argument `--ast-cache-limit <n|unbounded>`. Past the limit, a Session drops
  the least recently used live AST and re-parses that file on its handle's next op. An AST with
  pending edits or queued ops is never dropped, and a handle whose AST was dropped leaves the Run's
  registry until it is used again. The limit changes only time and memory; every op sees the same
  content. Launch resolves the limit from `settings.astCache` and the role defaults (CA-42, CA-43)
  and always passes it; a runner that receives no limit keeps every AST, as before.
- **Added**: `runFactoryForTest` takes an `astCacheLimit` option, unbounded when omitted.
- **Measured**: an evaluation that opens 3,500 files with `inspect` retained 371 MB of heap after a
  forced GC on 0.33.0 and 52 MB with a limit of 16.
- **Migration**: none for authors. The engine and Launch pass `--ast-cache-limit` per Frame once
  they implement CA-43; until then the behaviour is unchanged.

### Query values resolve without a type checker (A-140)

- **Changed**: `calls()`, `assignments()` and `jsxAttributes()` resolve a same-file value by walking
  the file's lexical scopes instead of asking the TypeScript type checker, so a query no longer
  builds a Program per file. On 2,000 files, parse plus `calls()` used about 28% less CPU, with the
  same entries and values.
- **Changed**: a global declared in another file of the same project no longer resolves. A-140
  limits resolution to the file; the checker resolved it before.

## 0.33.0

No wire frame changes in this release. Architecture rules pinned at v0.26.116.

### A factory runs only on the SDK the runner runs from (R-13)

- **Changed**: before the factory starts, the runner resolves `@pbuilder/sdk` and every subpath it
  exports from the factory's location, with the resolution the factory's own import gets, which
  follows the `paths` of a `tsconfig.json`. A specifier that lands in another copy of the SDK stops
  the factory (exit 1). The message names the import and the version of that copy, gives the
  version of the SDK that runs, and tells the author to point the resolution at it or to give that
  copy as the SDK root. It names no path. Until now only the bare `@pbuilder/sdk` was checked, so a
  `tsconfig.json` that mapped `@pbuilder/sdk/*` to an older SDK ran the factory against it.
- **Migration**: a manifest root whose `tsconfig.json` maps `@pbuilder/sdk/*` must map it to the
  SDK the launch runs, or the launch must give that SDK as its root. The single-instance probe's
  split message changed to the R-13 text above and names no path.

### A factory that cannot be loaded says why (R-14)

- **Fixed**: `factory module could not be resolved or loaded` and `factory module's top-level code
  threw during import` now carry the cause after a colon: the module loader's message (for example
  `Export named 'DialectParseError' not found`) or what the module threw. Paths in it are scrubbed;
  a path outside the project root becomes `<outside-project>`.
- **Fixed**: the path scrubber no longer reads a relative path such as `./missing.js` as an absolute
  one, so the import a loader names survives scrubbing.

## 0.32.4

No wire frame changes in this release. Run it with CLI v0.24.0 or later.

### Queries print a file once while nothing changes it

- **Fixed**: every query of every dialect printed the file before and after it ran, to reject a
  query that changes the file. The handle now starts a query from the print the last query ended
  with, as long as no op or `.modify()` ran since. Five queries in a row print the file six times
  instead of ten. YAML `getValue` also reads that print instead of printing the file a third
  time. On a 1 MB `pnpm-lock.yaml`, each read after the first drops from about 400 ms to about
  130 ms.
- **Fixed**: the YAML dialect walked each parsed document with the `yaml` library's `visit()`,
  which copies the path to every node, four times per parse and once per print. A plain walk
  takes its place, so the same file parses in about 40% less time and prints in about 30% less.

## 0.32.3

No wire frame changes in this release. Run it with CLI v0.24.0 or later.

### MSBuild queries are linear in large files

- **Fixed**: `getProjectReferences`, `getPackageReferences` and `getProjects` of the MSBuild dialect
  found the line and column of each entry by scanning the file from its start, once per entry,
  so a file with many entries took time quadratic in their number. The line starts are now found
  once per query. A file of 40000 package references drops from 6 s to 30 ms, with the same
  results.

## 0.32.2

No wire frame changes in this release.

- **Fixed**: the package build (`pbuilder-build`) now removes `settings.dialects` and
  `settings.overrides` from the package Manifest, as it already removed
  `settings.schematicCollections`, `glob.exclude` and `sdk.root` (CA-28). These settings describe the
  workspace that builds the library. The dialect settings of a Collection definition stay in the
  package.

## 0.32.1

No wire frame changes in this release. Run it with CLI v0.24.0 or later.

### YAML parses and reads large files faster

- **Fixed**: parsing a YAML file took time quadratic in the size of its largest mapping, because
  the `yaml` library checks each key against every earlier key of the mapping. A mapping of
  20000 keys took 1.4 s to parse. The dialect now parses without that check and finds a repeated
  key with a linear scan; a file that repeats a key is parsed again with the check, so it still
  fails as before. The same mapping now parses in 0.12 s.
- **Fixed**: `getValue` parsed the whole file again on every call. It now reuses that parse while
  the file prints the same, so reads with no op between them parse it once. On a 1 MB
  `pnpm-lock.yaml`, five reads in a row drop from 400 ms to 130 ms each on average.

## 0.32.0

No wire frame changes in this release. The runner takes a new mode, `--describe-dialect`, which a
CLI that does not send it never starts.

### The runner reports the settings schema of a dialect

- **Added**: `--describe-dialect <json>` loads one author-defined dialect, given as an entry in the
  shape of an item of `--dialects`, and prints the settings schema it declares as one JSON
  document: `{"dialect":"<name>","settings":{"<setting>":{"values":[...],"default":...,"workspaceFile":false}}}`.
  Each setting has the shape of `dialectSettings` in `dist/runner-manifest.json`, with `type` in
  place of `values` for a setting without allowed values. A dialect that declares none prints
  `"settings":{}`. The mode runs no factory and sends no frame (CA-41).
- **Added**: a dialect that cannot be loaded, or whose entry exports no dialect with its name, exits
  1, or 4 when its code throws, with one line on stderr that names the dialect. Nothing is printed
  on stdout. The line formats are in the wire spec.
- **Changed**: `dist/runner-manifest.json` lists 37 files, two more than in 0.31.1, because the
  closure gains the code that reads a dialect's schema. The runner's other flags and the wire are
  unchanged.

## 0.31.1

No wire frame changes in this release. Run it with CLI v0.24.0 or later.

### YAML getValue reads an empty file

- **Fixed**: `getValue` of the YAML dialect threw "document 0 is out of range" on a file with no
  document, such as an empty file or one that holds only comments, when the call named no
  `document`. It now returns `undefined`, as it already did for any other index past the last
  document (A-159).

## 0.31.0

No wire frame changes in this release. The runner takes a new optional flag, `--dialect-settings`,
which a CLI that does not send it leaves unset.

### Dialects read files with settings

- **Added**: a dialect can declare settings that change how it reads a file, and a run can set
  them for the whole workspace, for files that match a pattern, or for one schematic (A-163 to
  A-167). The settings of a file resolve when its handle opens it, from the dialect's default, the
  values of a workspace file the setting names, the workspace, the matching overrides in order,
  and the schematic, each level overriding the previous one key by key. A setting a dialect does
  not declare, or a value it does not allow, fails the run.
- **Added**: the TypeScript dialect declares `jsx`, `target` and `tsconfig`, and the React,
  Angular and NestJS dialects read with them. The YAML dialect declares `version` (`1.1` or
  `1.2`). The defaults keep the previous behavior. `tsconfig` reads `jsx` and `target` from the
  named file, following relative `extends` paths inside the workspace.
- **Added**: `defineDialect` accepts `settings`, and `DialectAst.parse` receives
  `{path, settings}` as an optional second argument. A setting needs a default unless it names a
  workspace file. The conformance fixture takes `settingEffects` to probe each declared setting,
  and `runFactoryForTest` takes `dialectSettings`.
- **Added**: `dist/runner-manifest.json` lists the declared settings of the built-in dialects under
  `dialectSettings`.
- **Fixed**: the YAML dialect's `getValue` read the value again with the default YAML version, so
  a value could read differently from the rest of the file. It now uses the version of the file.
- **Changed**: the check that a TypeScript or React file parses no longer builds a second project.
  It reads the parse diagnostics of the file, so it uses the settings the file was read with.

## 0.30.2

No wire frame changes in this release. Run it with CLI v0.24.0 or later.

### TypeScript queries are linear in large files

- **Fixed**: a query of the TypeScript, React or Angular dialect that follows a `let` or `var`
  variable to its value (such as `calls`, `assignments` or `jsxAttributes`) scanned every
  assignment in the file once for each variable it followed, so a large file took time quadratic
  in its size. The assignments are now scanned once per file.
- **Fixed**: the line and column of each entry in a TypeScript, React, Angular or NestJS query
  result were found by scanning the file from its start, once per entry. They now come from a
  table of line starts built once per file. With both fixes, `calls()` over a vendored three.js
  (853 KB) drops from 19 s to 0.2 s, with the same results.
- **Fixed**: after an op added a reassignment of a variable that an earlier query had already
  read, a later query on the same handle still reported the variable as constant. It now sees
  the reassignment.

### C# queries read `this` and `base` arguments

- **Fixed**: `calls` of the C# dialect and `getServices` of the ASP.NET dialect threw a TypeError
  on a call that passes `this` or `base` as an argument, such as `Raise(new Verified(this))`. They
  now read it like any other argument: `{ text: "this", constant: false }`.

## 0.30.1

No wire frame changes in this release. Run it with CLI v0.24.0 or later.

### Queries no longer load the lib declarations for every file

- **Fixed**: the TypeScript and React dialects built a program with every lib declaration the
  first time a query or `.inspect()` looked up a symbol in a file, and each file paid that cost
  again. Names resolve within the file only and no dialect reads types, so the dialects no
  longer load the lib declarations. A query over a 60-line file drops from about 59 ms to 2 ms,
  and an evaluator that reads every file of a project through `glob()` runs that much faster.
  Query results are unchanged.
- **Changed**: the AST that `.inspect()` and `.modify()` hand to a callback no longer carries the
  lib declarations, so `getType()` there no longer resolves the global types of the language,
  such as `String` or `Array`. Types from imports never resolved, since each file is parsed on
  its own.

## 0.30.0

No wire frame changes in this release. Run it with CLI v0.24.0 or later.

### A file the dialect cannot parse no longer fails the whole run

- **Added**: when a dialect cannot parse a file, the op, query or callback that needed the parse
  rejects with `DialectParseError`, exported from `@pbuilder/sdk/commons`, which carries the
  file's `path`. The message is unchanged: `dialect operation failed: could not parse "<path>"`.
- **Changed**: that rejection no longer fails the Session (A-162). Before, it failed every later
  op and read of the run, through every handle, even when the factory caught it, so one file a
  dialect refused turned a whole evaluation into an error (#344). Now a factory that catches it
  goes on: its other handles keep working and its writes commit, as with `ReadTooLargeError`.
  This holds in every role and for every dialect. A factory that does not catch it fails and
  writes nothing, as before, so a factory that never caught a parse failure behaves the same.

## 0.29.1

No wire frame changes in this release. Run it with CLI v0.24.0 or later.

### Queries resolve constants in JavaScript files

- **Fixed**: in a `.js`, `.mjs`, `.cjs` or `.jsx` file no query followed a same-file `const` to its
  initializer, so `const alg = "md5"; crypto.createHash(alg)` read as not constant and an object
  passed through a variable came back without `properties`. The TypeScript and React parsers left
  JavaScript files out of the TypeScript program, where identifiers get no symbol. Both now set
  `allowJs`, and a JavaScript file reads as the same source does in a `.ts` file (#341, #342).
  An evaluator built on 0.29.0 that refuses a constant may have reported a fixed value in a
  JavaScript file as user input; run it again on 0.29.1.

## 0.29.0

No wire frame changes in this release. Run it with CLI v0.24.0 or later.

### Queries for the TypeScript and React dialects

- **Added**: the TypeScript dialect reads how code is used. `calls(callee?)`, `assignments(property)`
  and `getImports()` reach the Angular, NestJS and React dialects and JavaScript files. The React
  dialect adds `jsxAttributes(name)`. Each query returns plain data placed by line and column, and
  `[]` when nothing matches. A value comes back as a read value `{ text, constant }`, plus `value`
  for a literal and `properties` and `spread` for an object literal (#334).
- **Changed**: the TypeScript dialect opens `.js`, `.mjs` and `.cjs` files as well as `.ts`, `.mts`
  and `.cts`. A JavaScript file is parsed as JavaScript, so type syntax is rejected. On a JavaScript
  file `addTypeImport` is refused, and `addClassProperty` refuses `scope` and `readonly`, as on a
  `.jsx` file. The dialect routes by extension as the React dialect does, so its handles now carry
  `extension`.
- The queries are described in the new guide `docs/guides/typescript-queries.md`. The `/typescript`
  bundle budget rises from 32768 to 40960 bytes.

### Queries for the NestJS and Angular dialects

- **Added**: `getModules()` on the NestJS dialect returns the `providers`, `controllers`, `imports`
  and `exports` of each top-level `@Module` class.
- **Added**: the Angular dialect reads back what its ops write. `getMetadata()` returns the lists of
  every `@Component` and `@NgModule` class. `getRootProviders()` returns the providers of an
  `ApplicationConfig` variable or of an inline `bootstrapApplication` config. `getRoutes()` returns
  every route with its `path`, its `component` or what it loads, and its `guards`. `getMembers()`
  returns every `input`, `model`, `output`, `signal`, `computed` and `inject` member of the decorated
  classes (#335).
- The ops reject a file with several targets, but each query returns an entry for every target and
  each entry names its class. List elements reuse the read values of the TypeScript queries, with
  their `line` and `column`.

### Queries for the C#, ASP.NET and MSBuild dialects

- **Added**: the C# dialect reads values the way the TypeScript one does. A constant is a string or
  numeric literal, a `const` local or field of the same file, or an interpolated string or `+`
  expression built only from constants. `calls(callee?)` returns every invocation and every `new`
  expression of a callee with its type arguments and arguments. `getUsings()` returns every using
  directive with `global`, `static` and the alias. `getTypes()` returns every type the ops edit
  with its attributes, bases, primary constructor parameters and members (#336).
- **Added**: the ASP.NET dialect carries the C# queries, and `getServices()` returns every
  `AddSingleton`, `AddScoped` and `AddTransient` registration of the file, whatever its receiver.
- **Added**: the MSBuild dialect adds `getProjectReferences()`, `getPackageReferences()` with
  versions, and `getProjects()` for `.slnx` solutions.
- Limits, also in the guides: `getTypes` lists a nested type as a member of kind `type` and does not
  list a top-level enum or delegate. `calls` does not return a target-typed `new()`. MSBuild skips a
  reference with no `Include`, such as a central package management `Update` entry, and reads a
  `Condition` only on the element and its `ItemGroup`.
- The new guide is `docs/guides/csharp-queries.md`.

### Queries for the JSON, YAML and CSS dialects

- **Added**: JSON `getValue(path)` returns `{ value, line, column }` for the value at a path, or
  `undefined` when the path holds no value. It validates the path with the helper the ops use, now
  in `json/ast.ts` (#337).
- **Added**: YAML `getValue(path, { document })` reads through aliases and merge keys, and adds
  `comment`, `inlineComment`, `anchor` and `tag` when the node has them. A `document` index past the
  last one returns `undefined`.
- **Added**: CSS `getRules()` returns every rule at any depth, and every at-rule whose body holds
  declarations, with its declarations. `getRules` and `getDeclaration` read declarations through one
  shared helper, so `getRules` also ships in the CSS op pack.
- Limits, also in the YAML guide: an inline comment on a block collection (`a: # note`) is not
  returned as `inlineComment`, because the yaml library attaches it to the first inner key. A comment
  between a tag or anchor and a block collection can leave the tag out of the position.

### An input is required unless it says `required: false`

- **Fixed**: the factory's validator now applies each input's `default` before it checks the
  input, for the root and for an invoked child alike, so a default satisfies an input that gets
  no value whatever `required` says (A-161). Before, a child that got no value for a defaulted
  input failed or ran without it.
- **Changed**: a required input with no value and no default fails with
  `invalid input: <name> is missing`. It used to fail with the type error
  `invalid input: <name> must be <type>`, as if a value of the wrong type had been given. A
  value of the wrong type still gets that message.
- **Changed**: `pbuilder-codegen` makes an `Input` property optional (`name?: T`) only when the
  input says `required: false` and has no `default`. An input with a default is now a
  non-optional property, because the factory always receives a value for it. A factory that
  guarded such an input against `undefined` can drop the guard.
- **Added**: the typed `invoke` registry (`invoke.generated.ts`) lets a parent leave out an
  input that has a default, as well as one that says `required: false`. Only a required input
  without a default must be passed. Regenerate with `pbuilder-codegen` to pick it up.
- The `required` description in `schemas/schematic-input.schema.json` says an input is required
  unless `required` is `false`, and that a default satisfies it.

## 0.28.1

No wire frame changes in this release. Run it with CLI v0.24.0 or later.

### A publishable library builds to ESM

- **Fixed**: the `environment` built-in wrote a library `tsconfig.json` with `module: "NodeNext"`.
  NodeNext picks the module format from the `package.json` nearest each source file, and the
  sources sit under the workspace root, which may declare no `"type"`. The build then emitted
  CommonJS into a package marked `"type": "module"`, and a project that installed the library
  could not load it. The `tsconfig.json` now sets `module: "ES2022"` and
  `moduleResolution: "bundler"` (#332). A library created with 0.28.0 keeps the old
  `tsconfig.json`: change those two options in it by hand.

## 0.28.0

No wire frame changes in this release. Run it with CLI v0.24.0 or later. `builder init --publishable`,
the CLI command that runs the new `environment` built-in, needs a CLI release that ships it.

### A publishable library folder

- **Added**: an internal `environment` built-in schematic that writes the library folder of a
  publishable workspace: its `package.json` with the `build`, `prepublishOnly` and `release`
  scripts (plus `login` for CodeArtifact), its `tsconfig.json` and an `.npmrc` that only
  references `${NPM_TOKEN}`. The SDK declares it under `pbuilder.builtins.environment` in its
  `package.json`, so the CLI can run it from the SDK root. It is not part of the runner manifest.
  The inputs are validated: a registry `url` with whitespace, credentials, a query or a hash is
  refused, as is a `name` that is not a valid npm package name and CodeArtifact identifiers with
  characters outside `[\w.-]`. The `name` is required when the workspace declares none (#330).
- **Added**: the `pbuilder-build` bin. It copies the root Manifest into the package, rebases the
  collection and schematic paths, and drops the workspace-only settings. It skips dotfiles and
  refuses symlinks that leave the workspace (#330). The package build now runs `build:package`
  to produce it.
- **Added**: the guide `docs/guides/publishing-a-library.md` and the contract
  `docs/contracts/SDK-BUILTIN-SCHEMATICS-CONTRACT.md` (#330).

## 0.27.1

No wire frame changes in this release. Run it with CLI v0.24.0 or later.

### pbuilder-codegen says "evaluator"

- **Changed**: the `pbuilder-codegen` messages for a schematic with the role `evaluation` call it an
  evaluator, the term the rules and the CLI now use (#328). They read `an evaluator declares a
  Result, which the role fixes as Findings` and `an evaluator declares the input "include", which
  the role imposes` (or `"exclude"`). Only the wording changed: the role value stays `evaluation`,
  and the exit code and the failure are the same. **Migration**: a script that matches the old
  text `an evaluation schematic declares` must match `an evaluator declares` instead.

## 0.27.0

No wire frame changes in this release. Run it with CLI v0.24.0 or later. The new
`schemas/schematic-input.schema.json` ships in the package for a scaffold's `$schema` to
point at.

### create checks its options when it is called

- **Changed**: `create` rejects a call whose options it does not take, with an `invalid-input`
  `AuthoringError` thrown at the call, before anything is staged (#306, A-137). Bun runs a
  factory without a typecheck, so a typo such as `{ content: "..." }` used to reach the engine
  and come back as `unknown — the SDK could not classify this failure`. Now the error names the
  path and the key: `create("src/x.ts"): the option "content" is not one create accepts`. A call
  with neither `template` nor `templateFile`, or with both, fails with `create needs exactly one
  of "template" and "templateFile"`. **Migration**: a call that passed both used to keep
  `templateFile` and drop `template` silently; pass only the one you mean. `options` is still
  optional.

### A JSON Schema for schema.json

- **Added**: the package ships `schemas/schematic-input.schema.json` (draft 2020-12), the
  contract of a schematic's `schema.json` (#307, A-138). It runs the checks `pbuilder-codegen`
  runs: every input declares a `type` (`string`, `number`, `boolean` or `enum`) and a `label`,
  an enum lists its choices as strings, and no input is named `__proto__`, `constructor` or
  `prototype`. Point `$schema` at `./node_modules/@pbuilder/sdk/schemas/schematic-input.schema.json`
  and an editor flags a missing label while you write, instead of codegen refusing it later
  with `property "path" is missing a label`. Codegen itself does not change.

## 0.26.0

No wire frame changes in this release. Run it with CLI v0.24.0 or later. An engine that does
not read the new fault line still reports the failure from the runner note, as before.

### A fault line for an uncaught read over the read limit

- **Added**: when a factory fails because it did not catch a `ReadTooLargeError`, the runner
  writes `pbuilder-runner-fault: {"kind":"read_ceiling_exceeded","path":…,"size":…,"limit":…}`
  to stderr just before its failure note (cli#281). The engine reads the line to report this
  failure under its own error, without parsing the note. The note text and the exit code (2)
  do not change, and a caught `ReadTooLargeError` writes nothing. The authoring guide shows an
  evaluation that catches the error and reports the file as a finding.

## 0.25.0

This release does not change the wire. Run it with CLI v0.24.0 or later, the same as 0.24.0.

### The path of a handle

- **Added**: every handle carries the workspace-relative path its ops act on as `readonly path`
  (#305, A-136). That covers `find` and `glob` from commons and from every dialect, and the
  handle a commons write verb returns, which carries its result path. The path is the one `find`
  was given or `glob` listed, not normalized. An evaluation can now set a finding's `path` from
  the handle it read, without listing files through `node:fs`. Inside `inspect` the AST still
  uses the dialect's parse name, so read the path from the handle.
- **Changed**: `path` joins the reserved handle names, so an op named `path` is refused when a
  dialect is defined or composed, like an op named `read`.
  Migration: rename any such op.

## 0.24.0

### A 64 MiB frame cap

- **Changed**: the frame cap `BATCH_CAP_BYTES` is 64 MiB (67108864 bytes), up from 4 MiB, to
  match the engine's `MaxMessageBytes` (engine#382). A run's pending changes flush in batches of
  up to 64 MiB less the 82-byte `ir.emit` envelope allowance before `changes-too-large`, and a
  file `scaffold` or `create({ templateFile })` renders inline can be that large; the message
  for a larger one now says "over the 64 MiB limit".
  Migration: an engine older than v0.16.0 still caps a frame at 4 MiB and rejects a larger one,
  so run this SDK with CLI v0.24.0 or later, which ships engine v0.16.0.

### A read over the read limit

- **Added**: `ReadTooLargeError` (`path`, `size`, `limit`) on commons. A read of a file larger
  than the engine's 8 MiB read limit (8388608 bytes) rejects with it, mapped from the engine's
  `-32007` on `tree.read` (engine#382). Before, the read failed the whole run with a plain host
  refusal. It applies to `find(path).read()` and to a dialect handle's `read`, `inspect` and
  `modify`. Catching it leaves the Session usable: the factory goes on and its other writes
  commit. Uncaught, the factory fails naming the path and the limit, the runner exits 2 as it
  did for the refusal, and nothing is written. On a dialect handle, a chainable op that meets the
  limit throws on the next `await` of the handle, or at the end of the run when the handle is
  never awaited. `runFactoryForTest` enforces the same limit on its reads.

### Querying a C# tree

- **Added**: `withTree(text, fn)` and `isValidCsharp(text)` on `@pbuilder/sdk/csharp`, also
  re-exported by `@pbuilder/sdk/aspnet` (#311). `withTree` parses `text` with the dialect's
  parser, runs `fn` over the root node and frees the tree's WebAssembly memory when `fn` returns
  or throws, so a query inside `inspect` or `modify` no longer needs its own parser and a
  `delete()` call. `fn` returns plain data, since a node is unusable once the tree is freed.
  `isValidCsharp` is true when `text` parses with no syntax error. The dialect's own ops already
  used both.

### A typed `invoke`

- **Added**: `pbuilder-codegen --project` writes `invoke.generated.ts` next to
  `project-builder.json` (#96). It adds every declared local schematic to the new
  `InvokeRegistry` interface of `@pbuilder/sdk/commons`, keyed `"collection:schematic"`, with its
  `input` and `result` types; a schematic without a declared Result has `result: undefined`.
  The file is rewritten only when every entry succeeds, so a failed run keeps the previous
  registry, and it gets the same output-link and containment refusals as `schema.generated.ts`.
  Single-schematic mode writes no registry, and collections from other libraries are not typed
  yet.
- **Added**: `invoke` reads the registry. For a listed name, the inputs must match the child's
  Input type and the call resolves to its Result type, so a wrong or missing input, an unknown
  input key, or using the Result as another type fails to compile. `inputs` can be left out
  only when every input of the child is optional. Any other name, including one held in a
  `string` variable, takes any inputs and resolves to `unknown` as before. Include
  `invoke.generated.ts` in the project's `tsconfig.json` so the compiler reads it.
- **Changed**: in project mode, codegen fails an entry whose collection or schematic name is
  empty or contains `:`, since the engine cannot invoke a qualified name without exactly one
  `:`. A directory registered under two entries must have the same role in both; a second entry
  with another role fails and its diagnostic names the first. Both used to pass, and the
  directory's types followed whichever entry came first.

## 0.23.1

### Parsing a file in the TypeScript and React dialects

- **Fixed**: the `typescript` and `react` dialects check a file's syntax in a separate Project
  with `noLib` and `skipLoadingLibFiles`, so a parse no longer loads the TypeScript standard
  library declarations (#308). Measured locally, `parse()` went from 37 ms to 0.5 ms per file in
  `typescript` and from 36 ms to 0.3 ms in `react`. The check reports the same diagnostics as
  before, including type syntax in a `.jsx` file, and the Project an author reads through
  `inspect` is unchanged. The API does not change.

## 0.23.0

### An invoked schematic the collection does not have

- **Added**: `UnknownSchematicError` (`collection`, `schematic`) on commons. An `invoke` whose
  collection is declared but has no schematic of that name rejects with it, mapped from the
  engine's `-32006`; it was an `UndeclaredCollectionError`, whose message said the collection was
  not declared. `runFactoryForTest` answers it for an unknown child of a known collection, which
  was a plain `Error`.

### The runner names a failing factory without a path

- **Changed**: a factory that fails ends the run with `pbuilder-runner: factory at <folder>
  failed: <message>` instead of `pbuilder-runner: <message>`, with `<folder>` relative to the
  project root. A factory whose package lies outside the project root is named
  `factory <collection:schematic>` when the runner received `--name`, else just `factory`; the
  name of the factory never carries a `../` chain or an absolute path. The `<message>` is
  scrubbed as before, so a path outside the project root inside it still reads as a relative
  path. The `[pbuilder] factory at <dir>:`
  package warnings follow the same rule, so a package outside the working directory under
  `runFactoryForTest` is now `[pbuilder] factory:`.
  Migration: an engine or a test that matched `pbuilder-runner: <message>` matches the new
  prefix; the exit codes are unchanged.
- **Added**: the runner accepts `--name` without `--role`, for a generator. It only names the
  factory in the runner's messages.

## 0.22.0

### Invoking a child schematic

- **Added**: `invoke(name, inputs?)` on commons (A-9) runs the child schematic `name`
  (`collection:schematic`) through the new `invoke` reverse callback and resolves its Result, or
  `undefined` when it returns none. Every edit the parent made, unawaited dialect edits included,
  is sent first; afterwards a dialect handle reads its file again on its next op and keeps its
  tree when the child left the file unchanged. The runner never times an invoke out.
- **Added**: `ChildFailedError` (`child`, `reason`), `UndeclaredCollectionError` (`collection`)
  and `InvokeUnavailableError` on commons, with the type `ChildFailureReason`: `exception`,
  `invalid-input`, `invalid-result`, `runner-guard`, `instruction-rejected`,
  `invoke-still-running`. An engine without `invoke` (`-32601`) or one that cannot launch a child
  (`-32004`) rejects with `InvokeUnavailableError`.
- **Added**: a run holds at most 32 schematics on its stack, the root at depth 1. An `invoke` past
  the limit starts nothing and rejects with `FrameDepthExceededError` (`limit`), exported from
  commons; the engine answers it with `-32005`. It is the invoking factory's own error, so it can
  be caught, and `runFactoryForTest` enforces the same limit.
- **Added**: `runFactoryForTest`'s `children` option hosts the child schematics a factory
  invokes, each on a fork of the run's tree with its own `schema.json`; a failed child's edits
  are dropped and the parent receives a `ChildFailedError` with the reason. The type
  `ChildSchematic` is exported from `./testing`.
- **Breaking**: `EngineClient` has a required `invoke(name, inputs?)` member, so an
  implementation of the port outside this package must add it. `ContractFake` rejects it with
  `InvokeUnavailableError`.

### The runner's project root

- **Added**: the runner takes an optional `--project-root <absolute path>`, the workspace root it
  writes message paths against: the `<dir>` token of runtime warnings and errors, the
  `--input-file` error, the single-instance probe's message and the scrubbed path of a factory
  error. An empty or relative value fails before the handshake with
  `pbuilder-runner: --project-root must be an absolute path`. Without the flag the runner keeps
  using its working directory, so engines that start it in the workspace see no change.
- **Migration (engine)**: an engine that starts the runner outside the workspace (R-1,
  engine#219) passes `--project-root <workspace>` as two argv elements, and only to SDK 0.22.0
  or later: older runners refuse any unknown flag.

### A move onto its own path

- **Fixed**: `move` and `rename` onto the file's own path send nothing. The engine refuses
  such an instruction (E8), so the no-op their docs promise failed under `builder execute`
  while `runFactoryForTest` accepted it.

### The test engine nets writes out (engine#227)

- **Behaviour**: `runFactoryForTest` and `ContractFake` follow the engine's netting rules
  (E-3, E-4, X2). A `create`, `copy`, `move` or `rename` onto a path the run created
  replaces it, and two writes to one path keep the last. Onto a file that was in the
  workspace, the same instruction without `force` is still a `collision`, even after a
  modify or a forced overwrite of that file.
- **Behaviour**: an instruction on an absent path, meaning one that never existed or that
  the run deleted or moved away, is rejected with `not-found` (`path-not-found`). That
  includes `remove`, which was idempotent in the harness; the engine already rejected it.
  Migration: guard a `remove` of a file that may be absent with `find(path).read()`.
- **Behaviour**: as in the engine, a copy whose source a move just landed on is a
  `collision`, and so is a copy or move that would close a cycle of overwrites between
  workspace files, such as a swap of two files through a third.

### Invoking an evaluation schematic

- **Added**: a factory that invokes an evaluation schematic receives its `Findings` as the
  Result, each finding sourced with the child's qualified name; a finding with the severity
  `error` is not a child failure (A-120). An evaluation factory may hand a child's findings on
  in its own Findings, as received or as an exact copy, and they keep the child's `source`; a
  finding with any other `source` is still rejected (A-121).
- **Added**: `ChildSchematic` in `./testing` takes `role`. A child with the role `evaluation`
  returns sourced Findings and runs read-only: its edits never join the run (E-24).

## 0.21.0

### The Manifest schema

- **Added**: `schemas/project-builder.schema.json` describes the sections CLI v0.19 reads and
  writes: `externals`, a declaration `{registry, range, alias?}` keyed by package name;
  `dialects`, a published dialect `{registry, range}` or a local dialect `{path, conformance?}`,
  never both (CA-13, CA-18); and `glob.exclude`, an array of non-empty patterns (CA-17).
- **Fixed**: `dependencies` is described as the deprecated alias of `externals`, with the same
  declaration shape; it was described as package names mapped to range strings, which the CLI
  refuses.

### Documentation

- **Fixed**: the README links its guides by absolute URL, since the npm package ships only `dist`
  and `schemas`. A test fails a relative link to anything the package does not ship.
- **Fixed**: the README lists the SDK's ten dialects without a count that could drift; a test
  checks the list against the package's dialect exports, the rule the runner manifest's
  `dialects` list uses.

## 0.20.0

### Finding many files

- **Added**: `glob(pattern, { ignore })` on commons (A-130, A-131). It resolves a `FoundHandle`
  for every file the pattern matches and no `ignore` pattern does, ordered by path, and `[]`
  when none matches. It sees the run: a file created earlier is listed, one removed earlier is
  not. `*`, `?`, `**` and `{a,b}` match; every other character is literal.
- **Added**: `glob` on every Dialect, the SDK's ten and author-defined ones (A-132, A-133).
  `defineDialect` and `byExtension` implement it once: it keeps the files whose extension the
  dialect declares and opens each through the dialect's `find`, so a routed dialect hands each
  file to the route of its longest extension. `find` still rejects a literal path of another
  extension.
- **Added**: a handle a `byExtension` dialect returns, from `find` or `glob`, carries its
  routing key as `extension`, typed as the literal key, so the routes' handles form a
  discriminated union (A-134). `glob`'s handle type is the route's for a pattern that ends in a
  routed extension and the union otherwise (A-135). `byExtension` throws at composition when a
  routed dialect has an op named `extension`, which the routing key would replace.
- **Added**: the `tree.list` reverse callback, `{pattern, ignore?}` answered `{paths}` (engine
  ADR-0070, engine v0.3.17). It is additive: `WIRE_PROTOCOL_VERSION` does not change, and an
  engine without it fails only a factory that calls `glob`.
- **Breaking**: `EngineClient` has a required `list(pattern, ignore?)` member, and the
  `Dialect` interface a required `glob`. **Migration**: an `EngineClient` written outside the SDK
  must implement `list` (an in-memory one can answer `[]`), and a `Dialect` object written by
  hand, rather than built with `defineDialect`, must add `glob`. `ContractFake`,
  `runFactoryForTest` and the conformance kit's run vehicle answer `list` as the engine does.

### Evaluation factories

- **Added**: a factory run with the role `evaluation` returns `Findings`, `{ items }`, which the
  role fixes as its Result (A-120). A finding has `rule`, `message` and `severity` (`error` or
  `warning`), and may have `path`, a 1-based `range` and a `fix`. The SDK checks the shape at
  the boundary and sets each finding's `source` to the schematic's `collection:schematic`; a
  finding that sets `source` fails the run with `invalid-result` (A-121).
- **Added**: the scope inputs `include` and `exclude`, arrays of globs the role imposes (A-122).
  Every `glob` result is narrowed to the scope (A-123), and a finding whose `path` falls outside
  it is dropped (A-124). `find` is not narrowed (A-125), and every verb stays available (A-126).
- **Added**: codegen in project mode reads `role` from the Collection definition entry. For
  `evaluation` it emits the `Findings` type as `Result` and `include?`/`exclude?` in `Input`, and
  fails a `schema.json` that declares a Result or an input named `include` or `exclude`.
- **Added**: the runner flags `--role <role>` and `--name <collection:schematic>`, the root's
  role and qualified name, which the engine passes unread to the runner of the root Frame
  (CA-19). With `--role evaluation` the factory returns its Findings and each finding's `source`
  is the name the runner received, an alias included. `--role evaluation` without `--name` exits
  1 before the handshake. Without `--role`, or with any other role, the factory runs as a
  generator. The bridge carries both as `BridgeParams.role` and
  `BridgeParams.name`.
- **Added**: `runFactoryForTest` takes `role` and `name`, the role and qualified name a
  test hands the run in place of the runner.

### The SDK's dialects in the runner manifest

- **Added**: `dist/runner-manifest.json` lists under `dialects` the names of the SDK's ten
  dialects, sorted (R-3). The build derives them from the package exports that point into
  `dist/dialects/<name>/`. The CLI reads the list to refuse a local dialect named after an SDK
  dialect (CA-18). `manifestVersion` stays `1`: a manifest without the list is still complete,
  and the engine and the CLI already accept the extra key.

## 0.19.0

### Local dialects and the base-file check

- **Breaking**: the conformance fixture checks fixture data against the dialect's base file
  (A-16). A published dialect's base file is the module its package exports at its root,
  `exports["."]`, picked as the engine's pointer dir picks it: a string, or the first of `bun`,
  `import` and `default`, recursively, with no fallback to `main`. The fixture data must test a
  Dialect that file exports, by reference, as a named or default export; otherwise the fixture
  fails with the new case `base_mismatch`. A base file that throws while it loads fails as
  `fixture_threw`. **Migration**: a 0.18.0 dialect package whose `./conformance` builds a
  Dialect of its own fails `builder sync`; import the Dialect from the package's root module
  instead.
- **Added**: local dialects (CA-18), declared in the workspace as `"ini": { "path", "conformance" }`
  and named by that key. `checkLocalDialect({ name, path, conformance })` from
  `@pbuilder/sdk/conformance` and `pbuilder-conformance --local <name> --conformance <file>
  --path <base file>` run the fixture on one, with the same JSON line and exit codes as
  `--dialect`, `dialect` set to the key and `version` to `""`. A `name` other than the key fails
  as `name_mismatch`, a missing conformance file as `fixture_missing`, and one outside the base
  file's folder, by path or by real path, as `fixture_invalid`. See "A local dialect" in
  `docs/guides/authoring-a-dialect.md`.
- **Added**: the runner's `--dialects` takes a local entry `{kind: "local", name, root, path}`:
  the declaration's key, the folder the engine hashed and the base file. Before the factory
  import the runner requires the base file's real path inside the folder; otherwise it exits 1
  with `the factory does not start because the dialect "<name>" resolves outside the folder of
  its base file`. Published entries keep `{name, version, root}`; an unknown `kind` is bad argv.
  **Migration**: an engine sends local entries with absolute real paths.

### Factory Result

- **Added**: a schematic can declare a Result (A-14, A-15, E-39, E-40, #276). `schema.json` takes
  an optional top-level `result`, a subset of JSON Schema (`type`, `properties`, `required`,
  `items`), and codegen emits `export type Result`. `defineFactory<O, R = void>` returns
  `Promise<R>`; on success it drains the factory, checks the Result, flushes, then sends it. The
  Result must be JSON, at most 1 MiB encoded, and what is sent is a copy parsed from the checked
  encoding; the error never repeats the value. `runFactoryForTest` returns the sent `result`.
- **Changed**: `ir.commit` carries `{result}` only when a Result is declared; a declared `null` is
  sent as `"result": null`, and an undeclared Result sends `{}`. `WIRE_PROTOCOL_VERSION` is
  unchanged.
- **Breaking**: a factory that returns a value without declaring a Result fails with the reason
  `invalid-result`, and nothing is written, a bare `defineFactory(fn)` included. The case you
  will hit is a one-expression arrow that returns by accident:
  `defineFactory(async () => create(...))` returns the handle `create` gives back. A factory that
  returns nothing is still fine when no Result is declared. **Migration**: give the arrow a block
  body, `async () => { create(...); }`, or declare `result` in `schema.json`.
- **Compatibility**: the Result reaches Launch only with engine v0.3.16 or later (CLI v0.15.1 or
  later). An older engine ignores the params of `ir.commit`, so the commit succeeds and the
  Result is dropped.

## 0.18.0

### Author-defined dialects

- **Added**: `@pbuilder/sdk/dialect`, the kit for shipping a dialect of your own (A-16):
  `defineDialect` (with `name` required), `defineOpPack`, `withOps`, `withoutOps`,
  `overrideOps`, `byExtension`, `query` and the Dialect contract's types. The exports map grows
  from 14 entries to 15. See "Shipping your own dialect" in `docs/guides/authoring-a-dialect.md`.
- **Added**: `defineDialect({ name })`. An author-defined dialect is named by the package that
  ships it; compositions keep the name, and the SDK's dialects carry none. A factory may open a
  handle of a named dialect only when the run declares it; otherwise the factory fails when it
  ends, naming the dialect, and nothing is written. `runFactoryForTest` takes
  `declaredDialects`.
- **Added**: the `pbuilder-conformance` bin (CA-13). `pbuilder-conformance --dialect <dir>` runs,
  under Bun, the fixture a dialect package exports as `./conformance`, and prints one JSON line,
  `{"passed","dialect","version","failures":[{"case","reason"}]}`. Exit 0: it passed. Exit 1:
  it ran and failed, a missing fixture (`fixture_missing`) and a `name` that is not the
  package's (`name_mismatch`) included. Exit 2: it could not run. The report never repeats the
  author's code or values. `checkDialectPackage(dir)` from `@pbuilder/sdk/conformance` runs the
  same check.
- **Added**: the runner flag `--dialects <json>`, the Frame's `[{name, version, root}]`, and the
  matching `BridgeParams.dialects`. Before the factory import the runner resolves each declared
  name from the factory's location and requires its real path inside `root`; otherwise it exits
  1 with `the factory does not start because the dialect "<name>" resolves outside the package
  the Lock pins`. **Migration**: an engine that checks the runner's accepted flags must accept
  `--dialects`; without the flag no author-defined dialect is declared.

### Dialect handles

- **Added**: `.inspect(ast => value)` on every Dialect handle, the read escape hatch: it returns
  what its callback returns and must not change the AST (#273). **Breaking**: an op or a query
  named `inspect` now fails at composition with `op-pack composition failed: op "inspect"
  collides with a reserved handle verb`.
- **Changed**: `defineDialect` checks a base dialect's own ops against the reserved handle verbs,
  as `withOps` already did for packs (#268). **Breaking**: a base op named after a handle verb,
  such as `read`, now throws when the dialect is built instead of replacing the verb silently.
- **Fixed**: several handles on one file keep every edit (A-7, #264, #266). A handle re-reads and
  re-parses when another writer changed its file; a write that lands while an async op or
  `.modify()` runs rejects, naming the file.
- **Added**: `DialectAst.retire(ast)` and the conformance fixture's `staleNode` (A-8, #265). A node
  kept from before a re-parse fails when used instead of editing a tree no file reflects.

### .NET dialects

- **Added**: msbuild `addProject(path, { folder? })` adds a project to a `.slnx` solution (#263).
- **Changed**: aspnet `addService` takes `implementation` as optional and writes the single-type
  `Add<L><S>()` when it is left out or equals `service` (#263). **Behaviour change**:
  `Add<L><S>()` and `Add<L><S, S>()` count as the same registration, so the op no longer adds a
  duplicate of either.

## 0.17.0

### C#, ASP.NET and MSBuild dialects

- **Added**: `@pbuilder/sdk/csharp` edits `.cs` files (architecture rules A-106 to A-114):
  - `addUsing(namespace, { static?, global?, alias? })`
  - `addBaseType(typeName, base, { from? })`
  - `addMember(typeName, source)`
  - `addConstructorParameter(typeName, name, type, { from? })`

  `from` names the namespace that declares a type, and the op adds its `using` unless the file
  already sees it. `addConstructorParameter` edits primary constructors only; a type with an
  explicit constructor rejects. The parser is tree-sitter-c-sharp 0.24.0 compiled to
  WebAssembly, so the SDK ships no native binary. Importing the entry loads the grammar with a
  top-level `await`. See `docs/guides/csharp-dialect.md`.
- **Added**: `@pbuilder/sdk/aspnet` extends the C# dialect with
  `addService(lifetime, service, implementation, { serviceFrom?, implementationFrom?, method? })`
  (A-115, A-116). It registers a service in the top-level statements of `Program.cs`, or in the
  named `this IServiceCollection` extension method. See `docs/guides/aspnet-dialect.md`.
- **Added**: `@pbuilder/sdk/msbuild` edits `.csproj`, `.props`, `.targets` and `.slnx` files
  with `addProjectReference(path)` (A-117, A-118). It edits the XML text and never calls the
  `dotnet` CLI. A classic `.sln` file is rejected; use `.slnx`. See
  `docs/guides/msbuild-dialect.md`.
- **Added**: the runtime dependencies `web-tree-sitter` 0.27.2 and `saxes` 6.0.0.
- **Changed**: the package ships the C# grammar,
  `dist/bounded-contexts/authoring/infrastructure/out/dialects/csharp/tree-sitter-c_sharp.wasm`
  (7.2 MB, MIT, with its license file next to it), so the unpacked package grows by about that
  much.

### Runner manifest

- **Changed**: `dist/runner-manifest.json` lists the C# grammar, so it holds 30 records instead
  of 29. This is the first record that is not runner startup code: the C# entry loads the grammar
  at import, so a run that uses the dialect reads that file (rules R-3 and R-7).
  **Migration**: an engine that checks the manifest against its own list of expected files, or
  that expects every record to be a `.js` file, must accept the `.wasm` record. An engine that
  verifies each listed digest needs no change.

## 0.16.0

### Conformance kit checks idempotency (breaking)

- **Changed**: `testOpPack` applies each exercise's chain a second time, to the exercise's own
  `expect`, as architecture rule A-11 requires. It rejects the dialect when that second run
  changes the file:
  - `testOpPack: A-11 idempotency — applying the chain [<ops>] again to its own result changed the file; an op whose effect depends on how many times it is applied must be declared with repeatable()`
  - `testOpPack: A-11 idempotency — re-applying the chain [<ops>] to its own result threw: <error>`

  A chain that holds a `.modify()` step or a repeatable op is not checked.
  **Migration**: a dialect op whose effect depends on how many times it is applied (it adds
  again, or it acts on a position) must be declared with `repeatable()`. Any other op must
  leave a file that already has its effect unchanged. `repeatable` and `defineDialect` are not
  in any `package.json` `exports` entry, so only in-repo dialect contributors are affected.
- **Added**: `repeatable(op)` marks an op as exempt from the idempotency check. The JSON and
  YAML `insertItem`, `appendItem`, `removeItem` and `moveItem`, and YAML `addDocument` and
  `removeDocument`, are declared repeatable. Their behaviour is unchanged.

### Release

- **Added**: the release pipeline also checks rule R-8 and the dependency half of R-3 on the
  packed tarball: `bin.pbuilder-codegen` is `dist/bin/pbuilder-codegen.js` and the file
  exists, `engines.node` is set, and every declared dependency resolves from an ancestor
  `node_modules` of the installed root.

## 0.15.1

### Runner

- **Changed**: the runner now waits at most `GREETING_TIMEOUT_MS` (30 000 ms) for the host's
  `ready` greeting, and exits 3 when it expires. A host can change the bound with
  `RunnerIo.greetingTimeoutMs`. It used to wait forever.
- **Changed**: when stdin closes before the greeting arrives, the runner exits 3 (transport
  fault) instead of 1 (author fault). A frame that arrives but is not a valid greeting still
  exits 1. Both notes go to plain stderr without the `pbuilder-runner: ` sentinel, so the exit
  code decides the classification.
  **Migration**: a host that classifies runner exits must treat these two cases as transport
  faults. The engine agreed to both changes and to the 30 s default.
- **Fixed**: a read left parked when a run ended could swallow the next run's greeting in the
  same process. The runner closes its reader at run end, and the parked read hands its chunk
  to the next run.

### Scaffold

- **Changed**: `scaffold()` checks the `to` prefix and every `rename` value against the
  portable file-name rule (A-17), as it already did for source paths under `from`. Names such
  as `con.ts`, `out/AUX` or `src/a|b.ts` now reject with `invalid-input`:
  - `invalid input: scaffold rename value "<value>": the name "<n>" breaks the rule "<rule>"`
  - `invalid input: scaffold "to" "<value>": the name "<n>" breaks the rule "<rule>"`

  `.` and empty components are skipped, so `to: "."` and `to: "./out"` still work.
  **Migration**: a schematic that wrote such a name must choose a portable one. The engine
  would not have created it on every platform anyway.

### Dialects

- **Fixed**: a new array or object inserted by a JSON op is laid out like the other array or
  object values in the same container. When they all sit on one line, the new value is written
  on one line too, for example `{"z": 3, "w": "v"}`. Otherwise it is written across lines, as
  before.

### Release

- **Added**: the release pipeline fails when the packed tarball breaks architecture rule R-3:
  `dist/runner-manifest.json`'s `entry` and every path it lists must exist in the `npm pack`
  output. That manifest is the SDK's whole distribution contract; no other `dist/` path is part
  of it. builder v0.12.1 and later check the same rule, so they accept 0.15.x roots. builder
  v0.12.0 refuses them because it requires `dist/transport`.

## 0.15.0

### `scaffold` copies only the files you declare in `binary` (breaking)

- **Breaking**: `scaffold()` no longer decides by itself which files to copy byte for byte. It
  used to copy a file that was not valid text, or that did not fit one emit frame once
  rendered, so a large text file could reach the workspace with its template tokens
  unrendered, and the options' size could change the outcome. Now a file is copied
  (`copyIn`) only when it matches one of the new `binary` globs, matched like
  `include`/`exclude` against the original path inside `from`. Every other file renders, and a
  file that cannot render rejects with `invalid-input`, naming it:
  - a file that is not valid UTF-8 text: `invalid input: source "<path>" is not valid text, so
    it cannot be rendered`, with a `binary: ["<pattern>"]` suggestion;
  - a file whose `create`, options included, does not fit one emit frame: the message gives its
    size in bytes and the limit;
  - a file both marked `.template` and declared `binary`.
  A `binary` glob that matches nothing is allowed.
  **Migration**: list the files a `scaffold` call should copy in `binary`, for example
  `scaffold({ from: "files", to: "src", binary: ["**/*.png"] })`. A text file over the frame
  limit must be made smaller, or declared `binary` if it needs no rendering.

### Authoring errors

- **Changed**: an option value `create()` or `scaffold()` cannot encode now rejects with an
  `AuthoringError` (`reason: "invalid-input"`, `verb: "create"`, `path` set to the file's path)
  instead of a plain `Error`. The message is unchanged. Code that tells the two apart with
  `instanceof AuthoringError` must handle the new case.
- **Changed**: an object with a `toJSON` method is rejected as such
  (`an object with a toJSON method at <path>`), since options are plain data. Convert the value
  before passing it.
- **Fixed**: a getter or proxy that throws, or a value nested too deeply to walk, rejects with
  the option's message instead of surfacing its own error or a stack overflow.
- **Fixed**: a factory that throws `undefined` or `null` now fails the run with an `Error` that
  says what was thrown. `runFactoryForTest` used to report it as success.

### Dialects

- **Changed**: `addFunction`, `addVariable` and `addClass` leave the file as it is when it already
  has the declaration they would write, compared token by token. Running a schematic twice no
  longer fails. Any other declaration of that name still rejects.
- **Changed**: React's `addArrayElement` and `addClassProperty` parse the author's code as the
  file's own language. JSX now works in `.tsx` and `.jsx`, and type syntax such as `x as T` is
  rejected in a `.jsx` file, which cannot hold it.
- **Changed**: when a NestJS module op, an Angular `imports` list, Angular `addRoute` or an
  Angular member op adds an import whose name is taken, the rejection names the op you called,
  such as `addProvider("C")`, instead of `addImport("C")`.
- **Fixed**: TypeScript's `addReExport`, `addExportAll`, `addVariable` and `addClassProperty`
  follow the file's semicolon style, as the import ops already did.
- **Fixed**: a new import in a file that starts with a shebang goes below the shebang line.
  The op used to throw, or drop the shebang when nothing followed it.
- **Fixed**: `addClassProperty` accepts reserved words such as `default` as property names.
- **Fixed**: `addExportAll` and `removeExportAll` reject a `null` or non-string `as` instead of
  adding a duplicate `export *`, and report a bad `as` under `as`. `removeImport`,
  `removeExport` and `removeExportAll` accept reserved words in the name they look up, so
  `removeImport("default", "m")` removes `{ default as x }`.
- **Fixed**: JSON's `sortKeys` keeps the spacing of an object written on one line.
- **Fixed**: JSON content merged or set into an empty object written on one line (`"jest": {}`)
  is expanded with the file's indentation in a multi-line file.

### Testing, codegen and runner

- **Added**: `RunResult.reads` from `runFactoryForTest` counts the reads the engine served for
  each path, so a test can check that a factory reads a file once.
- **Fixed**: `pbuilder-codegen` rejects an `enum` whose `choices` hold anything but strings,
  naming the property, instead of generating a type no input can satisfy.
- **Fixed**: the runner reports a too-deeply-nested `--input-file` as invalid JSON and exits 1,
  instead of crashing with exit code 4.
- **Docs**: the README notes that until engine#227 lands, `builder execute` rejects a second write
  to the same path in one run with `path-collision`, which `runFactoryForTest` does not model.

## 0.14.0

### `scaffold` rejects names that are not portable (breaking)

- **Breaking**: `scaffold()` checks every file and folder name under `from` as written on disk,
  including names `include`/`exclude` would drop, and rejects the call with `invalid-input` when a
  name holds `{=` or `=}`, holds `|`, `"`, `<`, `>`, `:`, `?`, `*`, `\` or a control character, is a
  Windows device name (`CON`, `PRN`, `AUX`, `NUL`, `COM0`–`COM9`, `LPT0`–`LPT9`, `COM`/`LPT` followed
  by `¹`, `²` or `³`, in any letter case, with or without an extension), or ends in a dot or a
  space. The error reads `invalid input: scaffold file name "<path>": the name "<name>" breaks the
  rule "<rule>"`, plus ` (<character>)` for a forbidden character; with several bad names, the
  first in byte-wise order is reported. Nothing is scheduled for the call.
  **Migration**: rename such files; write a `{= .name =}` path with the `__name__` token form.
- **Changed**: a file-name token's key starts with a letter, so `___name__.ts` becomes
  `_{= .name =}.ts` (was `{= ._name =}.ts`). This applies to `to` and `rename` values too.

## 0.13.0

### `create` options cross the wire as native JSON (breaking)

- **Breaking**: array and object `create` options now reach the engine as native JSON, not as
  JSON strings, for `create()`, `create({ templateFile })` and `scaffold()` by-value files.
  Recorded batches from `@pbuilder/sdk/testing` show the native value you passed:
  `options.methods` is `[{ name: "load" }]`, no longer `'[{"name":"load"}]'`. Strings, numbers,
  booleans and `null` pass through unchanged, and non-JSON values still reject when `create` is
  called. A `NaN` or `Infinity` nested in an array or object option now fails the batch as
  unrepresentable content in `@pbuilder/sdk/testing` instead of becoming `null`.
  **Migration**: tests that assert on a composite option as a JSON string must assert on the
  native value. Pass arrays and objects natively instead of calling `JSON.stringify` on them:
  once the engine drops its string-to-JSON promotion (engine#286), a stringified option renders
  as the string it is. The engine can drop that promotion only after it pins this release.

## 0.12.0

### `.jsx` files and per-extension dialects

- **Added**: `react.find()` accepts `.jsx` files, parsed as JavaScript with JSX, with the same
  handle as `.tsx`. On `.jsx`, `addTypeImport`, `addComponentProp` and `addClassProperty`'s
  `scope`/`readonly` reject, leaving the file unchanged.
- **Added**: dialect kit — `byExtension` routes one `find` to a dialect per file extension, each
  with its own AST and ops (longest extension first); `withoutOps` keeps named ops on the
  handle but rejects them at call time; `overrideOps` swaps named ops for same-signature
  implementations. See "One `find` for several extensions" in `docs/authoring-a-dialect.md`.
- **Changed**: React's extension rejects name both extensions. `.tsx is the only extension the
  React dialect supports` now reads `.tsx and .jsx are the only extensions the React dialect
  supports`, and the extensionless reject asks for `an explicit .tsx or .jsx extension`.
  Callers matching that message text must update it.

## 0.11.0

### The React dialect extends TypeScript

- **Added**: `react.find()` now carries every `@pbuilder/sdk/typescript` op next to
  `setJsxProp`, the same way `nestjs` and `angular` do. `.tsx` files gain `addDefaultImport`,
  `addNamespaceImport`, `addTypeImport`, `addFunction`, `addClass`, the remove ops and the rest,
  so `import React from "react"` no longer needs `.modify()`.

  ```ts
  // src/App.tsx: const el = <div />;
  await react.find("src/App.tsx").addDefaultImport("React", "react").setJsxProp("div", "hidden");
  // import React from "react";
  //
  // const el = <div hidden />;
  ```

- **Added**: React JSX ops take a target that can pick one of several same-tag elements:
  `setJsxProp({ tag: "Route", props: { path: '"/users"' } }, "caseSensitive")`. A string prop
  value must equal the attribute's initializer text; `true` matches the prop with any value. A
  tag string still works as before. The type is exported as `JsxTarget`.
- **Added**: `removeJsxProp(target, prop)` removes a prop from the one element `target` names;
  an absent prop is a no-op and a `{...spread}` is never touched.
- **Added**: `addJsxChild(target, jsx)` appends one JSX element or fragment as the last child of
  the one element `target` names, at the siblings' indentation; a self-closing target becomes an
  open/close pair, and a child with the same text already present is a no-op.
- **Added**: `wrapJsxElement(target, wrapper)` wraps the one element `target` names in a
  self-closing JSX element, keeping its props (`'<QueryProvider client={qc} />'`); a target
  already directly inside that tag is a no-op.
- **Added**: `addHookCall(component, statement)` inserts one statement into a component's
  body after its leading hook calls; the component is a top-level `function` or a `const`
  arrow/function expression, and an identical statement already there is a no-op.
- **Added**: `addComponentProp(component, name, type, options?)` adds a prop to a component's
  props type (inline, or an `interface`/`type` literal in the same file) and to its destructured
  parameter; the same name and type is a no-op, a different type rejects.
- **Added**: `renameJsxElement(target, tag)` renames one element's opening and closing tag
  together.
- **Changed**: `react.find().addImport` is now the TypeScript dialect's `addImport`. Merge,
  create, idempotency and collision outcomes are the same, with two differences: a
  self-aliased specifier (`import { X as X } from "m"` + `addImport("X", "m")`) is now a no-op
  instead of a rejection, and the collision error reads like the TypeScript one
  (`a value or import binding named "X" already exists`) instead of naming `` `name` ``.
  Callers matching that message text must update it.

### Sorted imports

- **Added**: `addImport(name, from, { position: "sorted" })` puts the name into its
  alphabetical place inside the braces, and puts a new declaration next to its folder siblings,
  before the first of them that sorts after it. Order is case-insensitive, with package
  specifiers ahead of relative ones. Existing imports never move. Without the option,
  `addImport` behaves exactly as before; any other `position` value is rejected.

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

- **Added**: `sortImports()` sorts a file's import declarations with the same order, and the
  names inside each one's braces, keeping a multi-line layout. It only reorders: it never
  combines, removes or reformats an import. Nothing moves across a blank line, a comment, a
  side-effect import or a declaration with an attached comment, and braces that contain a
  comment keep their order. On a sorted file it writes nothing. The op is available on
  `typescript`, `react`, `nestjs` and `angular`.

## 0.10.2

### Filename tokens

- **Fixed**: filename token translation (`__name__`, `__name@pipe__` in scaffold paths and
  `to`) now runs in linear time. The previous regex backtracked from every start position
  and went quadratic on long runs of near-tokens such as `__A@A@__A@A@…` (CodeQL
  `js/polynomial-redos`).
- **Changed**: a token now ends at the first `__` after it opens, so a field name can no longer
  contain `__` or end with `_`. `__a__b__` translates to `{= .a =}b__` (was `{= .a__b =}`) and
  `__name___` to `{= .name =}_` (was `{= .name_ =}`). Tokens made of plain identifiers, with
  or without pipes, translate exactly as before.

## 0.10.1

### Inserted imports follow the file's style

- **Fixed**: an import inserted by a dialect (`addImport`, `addTypeImport`, `addDefaultImport`,
  `addNamespaceImport`, `addSideEffectImport` on `@pbuilder/sdk/typescript`, and the imports
  the `angular`, `nestjs` and `react` ops add) now uses the edited file's own quote kind and
  statement-terminating semicolons, the way the newline kind already did. Before, every
  inserted import was printed as `import { x } from "m";`, so a file written with single
  quotes and no semicolons ended up with two styles. Quotes follow the file's module
  specifiers; the semicolon is dropped when most top-level statements omit it. A file that
  shows no preference (no imports, or a tie) keeps the old `"..."` and `;` output, so files
  already in that style are unchanged. Existing statements are never reformatted.

  ```ts
  // src/smoke.ts: import { a } from './a'
  await ts.find("src/smoke.ts").addTypeImport("B", "./b").addImport("c", "./c");
  // import { a } from './a'
  // import type { B } from './b'
  // import { c } from './c'
  ```

## 0.10.0

### Dialect queries

- **Added**: queries, a second kind of dialect operation. An op-pack entry wrapped in `query(fn)`
  becomes a handle method that ends the chain and resolves to `fn`'s result (`Promise<R>`)
  instead of returning the handle. It runs in chain order on the live AST, so it sees every op
  chained before it; it writes nothing, and those ops still coalesce into one `modify`. A query
  is contained like an op, and one that changes the file rejects with `<name>() is a query and
  must not change "<path>"` and fails the run. Existing ops, op-packs, `withOps` and every
  shipped dialect are unchanged. Guide: `docs/authoring-a-dialect.md`.
- **Added**: `getDeclaration(target, property)` on `@pbuilder/sdk/css` handles, the first query.
  It resolves to `{ value, important }` or `undefined`. The plain
  `getDeclaration(root, target, property)` export stays for use inside `.modify(fn)`.

  ```ts
  const primary = await css
    .find("tokens.css")
    .setDeclaration({ atRule: "theme" }, "--color-primary", "#1974f9")
    .getDeclaration({ atRule: "theme" }, "--color-primary"); // { value: "#1974f9", important: false }
  ```

## 0.9.0

### New subpath: `@pbuilder/sdk/css`

- **Added**: the CSS dialect, built on PostCSS. It edits `.css` files declaration by declaration,
  for example to sync design tokens from a JSON export into a file that also holds hand-written
  `@import` and `@custom-variant` lines, and leaves every other byte alone. A target names one
  top-level block: `{ selector }`, `{ atRule, params? }` (such as `@theme`), or a selector inside
  an at-rule. Guide: `docs/css-dialect.md`.
  - `setDeclaration(target, property, value, options?)` updates a declaration in place or adds
    it, last in its block or next to a `before` / `after` anchor; a missing block is created at
    the end of the file, after any `@import`. `important: true` writes `!important`. Setting the
    current value writes nothing.
  - `removeDeclaration(target, property)` removes a declaration; a missing one is a no-op.
  - `getDeclaration(root, target, property)` is an exported function, not an op, that reads
    `{ value, important }` from a parsed `Root`, such as the one `.modify(fn)` receives.

  ```ts
  await css
    .find("tokens.css")
    .setDeclaration({ atRule: "theme" }, "--color-primary", "#1974f9")
    .setDeclaration({ selector: "html[data-theme='nylon']" }, "--color-primary", "#0b254d");
  ```

- **Added**: `postcss` 8.5.30 as an exact-pinned runtime dependency, with its own dependencies
  `nanoid`, `picocolors` and `source-map-js`.

## 0.8.0

### Angular dialect: `@NgModule`

- **Added**: `addNgModuleImport`, `addDeclaration`, `addNgModuleProvider`, `addNgModuleExport` and
  `addBootstrap` on `@pbuilder/sdk/angular`. Each takes `(element, imports?)`, like the component
  ops, and appends to `imports`, `declarations`, `providers`, `exports` or `bootstrap` of the file's
  only `@NgModule`, creating the metadata object or the array when missing. An element already
  listed is a no-op. Guide: `docs/angular-dialect.md`.

  ```ts
  await angular.find("src/app/app.module.ts").addDeclaration("UserCard", [{ name: "UserCard", from: "./user-card" }]);
  ```

- **Changed**: `addRoute` and `addLazyRoute` also find the routes of an NgModule routing file.
  When the file has no top-level variable typed `Routes` or `Route[]`, they use the routes of the
  only `RouterModule.forRoot(...)` or `RouterModule.forChild(...)` call: its inline array, or a
  variable in the same file that it names. A typed variable still takes precedence, and every
  file the ops edited before is edited byte-identically. Migration: a file with a `RouterModule`
  call and no typed variable used to reject and is now edited. The reject for a file with neither
  shape now reads `no top-level variable typed Routes or Route[] and no RouterModule.forRoot or
  forChild call was found`, replacing `no top-level variable typed Routes or Route[] was found`.
  Update any assertion that matches the old text.

## 0.7.0

### New subpath: `@pbuilder/sdk/angular`

- **Added**: the Angular dialect. It edits the `.ts` files of an Angular project, extends
  `@pbuilder/sdk/typescript` the same way `@pbuilder/sdk/nestjs` does, and finds its targets by
  shape, never by file name, so it works with both the `app.ts` and `app.component.ts` naming
  styles. Every op that inserts code takes the imports that code needs as `{ name, from }`, adds
  them with `addImport`'s rules, and is a no-op when the same code is already there. Guide:
  `docs/angular-dialect.md`.
  - **Components**: `addComponentImport(element, imports?)` and
    `addComponentProvider(element, imports?)` append to `imports` / `providers` of the file's
    only `@Component`, creating the metadata or the array when missing.
  - **Root providers**: `addRootProvider(element, imports?)` appends to the `providers` of the
    file's only variable typed `ApplicationConfig`, whatever its name, or else of the
    `bootstrapApplication(...)` config object, which is created when missing. A config passed by
    name rejects and names the module to edit.

    ```ts
    await angular.find("src/app/app.config.ts").addRootProvider({ expression: "provideHttpClient(withFetch())" }, [
      { name: "provideHttpClient", from: "@angular/common/http" },
      { name: "withFetch", from: "@angular/common/http" },
    ]);
    ```

  - **Routes**: `addRoute({ path, component, from })` adds an eager route, and
    `addLazyRoute({ path, loadComponent | loadChildren, export? })` adds a lazy one. Both target
    the file's only variable typed `Routes` or `Route[]`. A new route goes before a `**` route,
    because Angular uses the first route that matches. A different route with the same `path`
    rejects, and so does a `path` starting with `/`. Routes are compared token by token, so a
    single-quoted route is not equal to the double-quoted one the ops write.
  - **Class members**: `addInjection(name, token, options?)` adds
    `private readonly name = inject(token)` to the only `@Component`, `@Directive`, `@Pipe`,
    `@Injectable` or `@Service` class. `addInput`, `addModel` and `addOutput` add
    `readonly name = input<T>(initial)` / `input.required<T>()`, `model(...)` and `output<T>()`.
    `addSignal` and `addComputed` add `protected readonly name = signal<T>(initial)` and
    `computed(() => expression)`. These five need a `@Component` or `@Directive` class. Modifiers
    follow the Angular style guide, and each op imports its function from `@angular/core`.

    ```ts
    await angular
      .find("src/app/user-card.ts")
      .addInput("user", { type: "User", required: true, imports: [{ name: "User", from: "./user" }] })
      .addInjection("http", "HttpClient", { imports: [{ name: "HttpClient", from: "@angular/common/http" }] });
    ```

### TypeScript dialect: `addClassProperty`

- **Added**: `addClassProperty(className, name, initializer, options?)` on
  `@pbuilder/sdk/typescript`, inherited by `@pbuilder/sdk/nestjs` and `@pbuilder/sdk/angular`,
  adds `{scope }{readonly }name = initializer;` to the only class named `className`. `options` is
  `{ scope?: "public" | "protected" | "private"; readonly?: boolean }`. The property goes after the
  class's last property, keeping the members' indentation, so properties stay above the
  constructor and the methods. A property with the same declaration is a no-op, and any other
  member with that name rejects. `initializer` must parse as exactly one expression and is
  otherwise author-trusted. Guide: `docs/authoring-a-dialect.md`.

## 0.6.0

### TypeScript dialect: `addArrayElement`

- **Added**: `addArrayElement(locator, element)` on `@pbuilder/sdk/typescript`, inherited by
  `@pbuilder/sdk/nestjs`, appends an element to an array literal nested inside the file — a
  `providers` list in an Angular `appConfig`, the second argument of `bootstrapApplication`, a
  route's `providers`, or `@NgModule` metadata. The `locator` is a root plus a `path`:
  - the root is `{ variable }` (the initializer of that top-level variable),
    `{ call, argument }` (that argument of the only call to the callee), or `{ decorator }` (the
    argument of the only decorator with that name);
  - each `path` segment is an object key, or a `{ key: "value" }` match that selects the only
    array element whose `key` property is that string. There are no numeric indices. Every step
    looks through `as`, `satisfies`, `<T>`, `!`, and parentheses.

  ```ts
  await ts
    .find("src/app/app.config.ts")
    .addArrayElement({ variable: "appConfig", path: ["providers"] }, { expression: "provideHttpClient()" });
  ```

  The root and every match must select exactly one node. Missing keys are created, and so is the
  next missing call or decorator argument; a missing root, a match that selects nothing, an
  argument past the next one, and a missing key that a spread, a computed key, or an accessor may
  already supply all reject, leaving the file unchanged. The new element follows the list's
  layout. An element already listed is a no-op, compared token by token so spacing, comments, and
  trailing commas do not count. `element` is an identifier, validated like every op's `name`, or
  `{ expression }` for code, which must parse as exactly one expression and is otherwise
  author-trusted, like `addFunction`'s `source`. The op adds no import; pair it with `addImport`.
  Guide: `docs/authoring-a-dialect.md`.

### Fixed

- The NestJS `@Module` ops (`addProvider`, `addController`, `addModuleImport`, `addExport`) no
  longer misplace the new entry when the last entry is followed by a comment containing a comma:
  `[A /* x, y */]` put the entry inside the comment, and `A // a, b` on the last line produced
  invalid TypeScript. Lists without such a comment are edited exactly as before.

## 0.5.1

### NestJS dialect

- **Added**: `@pbuilder/sdk/nestjs` returns a handle with every `@pbuilder/sdk/typescript` op
  plus four `@Module` ops: `addProvider`, `addController`, `addModuleImport`, and `addExport`,
  each taking `(name, from)`. Each op adds `import { name } from "from"` with the `addImport`
  rules, then appends `name` to the matching array of the file's only `@Module` class,
  creating the metadata object or the array when missing; an entry already listed is a no-op.
  The new entry follows the list's layout: one-line lists stay on one line, multi-line lists
  get a new line at the last entry's indentation, and a trailing comma stays trailing. An op
  rejects, leaving the file unchanged, when the file has no `@Module` class or more than one,
  or when the metadata or the target property is not a literal. Guide:
  `docs/nestjs-dialect.md`.

### TypeScript dialect: import and export ops

- **Added**: four import ops on `@pbuilder/sdk/typescript`, inherited by
  `@pbuilder/sdk/nestjs`:
  - `addDefaultImport(name, from)` emits `import name from "from";`, merging into a value
    declaration of `from` that has no default yet (`import name, { a }`,
    `import name, * as ns`). It rejects a second default under another name, a type-only
    `import type name`, and a name bound anywhere else.
  - `addNamespaceImport(name, from)` emits `import * as name from "from";`, merging into a
    default-only declaration (`import Def, * as name`). Beside named imports it opens its own
    declaration. It rejects a second namespace under another name.
  - `addTypeImport(name, from)` always emits its own `import type { name } from "from";`. It
    is a no-op when the module already imports `name`, by value or as a type, inline or not,
    and rejects a local `type`/`interface` of the same name and a name bound anywhere else.
  - `addSideEffectImport(from)` emits `import "from";`, a no-op only when that bare import
    exists.
- **Added**: four export ops for barrel files:
  - `addReExport(name, from)` emits `export { name } from "from";`, merging into a
    non-type-only `export { … } from "from"`. It is a no-op when `from` already re-exports
    `name`, matched by source name, and rejects a name the file already exports any other
    way.
  - `addExportAll(from, { as? })` emits `export * from "from";` or
    `export * as ns from "from";`; each form is a no-op only on its own output, and `as`
    rejects when already exported.
  - `removeExport(name, from)` removes a named re-export, deleting the statement when it was
    the last specifier; absent is a no-op.
  - `removeExportAll(from, { as? })` removes `export *` or its `as` form; absent is a no-op.
- Every new op validates `name` and `as` before the idempotency check, then checks for
  collisions, then edits the file.

### TypeScript dialect: stricter names and collisions

- **Behaviour change**: `removeImport`, `addFunction`, `addVariable`, and `addClass` now
  validate `name` the way `addImport` already did: it must be a plain ASCII JavaScript
  identifier, not a reserved or strict-mode-restricted word, and not `__proto__`,
  `constructor`, or `prototype`. An invalid name rejects before the file changes, and
  `removeImport` rejects it even when nothing would have been removed.
  **Migration**: a schematic that passed such a name produced broken or injected TypeScript;
  pass a valid identifier, or make the edit with `.modify()`. Non-ASCII names such as `café`
  now reject too. `removeImport("default", "m")` can no longer remove
  `import { default as x } from "m"`; use `.modify()` for that edit.
- **Behaviour change**: `addVariable`'s `kind` option rejects any value other than `"const"`,
  `"let"`, or `"var"`, including one forced past the type with a cast.
- **Behaviour change**: `addFunction`, `addVariable`, and `addClass` now reject a name already
  bound by a default import (`import X from "m"`) or a namespace import
  (`import * as X from "m"`), as they already did for named imports. Before, they emitted a
  duplicate binding TypeScript rejects.
- `source` and `initializer` arguments are code bodies and stay unvalidated, author-trusted
  input.

### Fixed

- Conformance corpus: the `m2-create-composition` fixture's `create-composite` case now
  declares `writtenPaths: ["create-composite.txt", "generated.txt"]` and ships both files in
  `expected-composite/`, because the fixture-level `lowering` stages `generated.txt` for every
  case. The rendered bytes of `create-composite.txt` are unchanged.

## 0.5.0

### JSON and YAML dialects

- **Added**: `@pbuilder/sdk/json` edits `.json` and `.jsonc` files by path through fifteen
  named ops: `setValue`, `addKey`, `removeKey`, `renameKey`, `insertItem`, `appendItem`,
  `removeItem`, `removeValue`, `replaceItem`, `moveItem`, `merge`, `updateValue`,
  `moveValue`, `copyValue`, and `sortKeys`, with `before`/`after` placement for new keys.
  Edits touch only the bytes they change: comments, indentation, key order, line endings,
  and the BOM survive, and a line comment travels with its member. `astLibrary` is
  `jsonc-parser`. Guide: `docs/json-dialect.md`.
- **Added**: `@pbuilder/sdk/yaml` edits `.yaml` and `.yml` files with the same structural ops
  plus `setComment`, `removeComment`, `setAnchor`, `removeAnchor`, `setAlias`,
  `addMergeKey`, `setStyle`, `setTag`, `addDocument`, and `removeDocument`; every op takes a
  `{ document }` option for multi-document files. A document no op touched prints
  byte-identical; a touched document is re-serialized by the `yaml` library, whose known
  normalizations are listed in `docs/yaml-dialect.md`. `astLibrary` is `yaml`.
- Values passed to either dialect are typed `JsonValue`/`YamlValue` and validated at
  runtime; `undefined`, functions, non-finite numbers, class instances, and cycles reject
  before the file changes.
- **Dependencies**: `jsonc-parser@3.3.1` and `yaml@2.9.1` join `ts-morph` as exact-pinned
  runtime dependencies. Neither has transitive dependencies or install scripts.

### Dialect extensions (breaking)

- **Breaking**: every dialect's `find` now rejects a path whose basename does not end in an
  extension the dialect declares, throwing synchronously with
  `dialect operation failed: find("<path>") — the file's extension is not one this dialect declares (<extensions>).`
  The check lives in `defineDialect` and `withOps`, so it applies to every dialect built with
  the kit. `@pbuilder/sdk/typescript` therefore rejects `a.js` and `a.tsx`; the React
  dialect keeps its own messages. Several dialects may still declare the same extension.
  **Migration**: open `.tsx` files with `@pbuilder/sdk/react`, and edit files of other types
  through `@pbuilder/sdk/commons` (`find` + `replaceContent`). A contributor dialect must
  declare every extension it intends to open.
- **Breaking**: `testDialect` fails a dialect whose published `find` accepts an undeclared
  extension.

### Conformance fixture (breaking)

- **Breaking**: the mandatory adversarial samples that `testDialect` and `testOpPack` inject
  are now format-neutral. Instead of six fixed TypeScript sources, the kit derives four from a
  source the dialect declares valid (`libraryExercise.seed` for `testDialect`,
  `exercises[0].seed` for `testOpPack`): the empty file, and CRLF, UTF-8 BOM, and 4 MiB
  variants of that seed. Non-TypeScript dialects can now pass the fixture.
  **Migration**: a TypeScript-family dialect that relied on the removed samples
  (comment-only file, two imports from one module, 4 MiB block comment) should add them to
  its own `samples`. A dialect must also round-trip the empty file.
- **Breaking**: the shared parse-failure message is now `could not parse "<path>"`, without
  `as TypeScript`. **Migration**: update assertions that matched the old text.

### Package

- **Added**: the package ships `schemas/project-builder.schema.json`, the path
  `builder init` writes into `project-builder.json`'s `$schema`, so editors validate and
  autocomplete the file once `@pbuilder/sdk` is installed.

### Fixed

- `create(path, { template | templateFile })` called without `options` (plain JavaScript, or
  TypeScript run without a typecheck) sends `{}` instead of `undefined`. The batch was
  previously rejected with `reason: "unrepresentable-content"`. Typed callers are unaffected.
- The error text an operator sees when a factory throws a plain `Error` scrubs paths by
  anchoring on the project root and the SDK package root (each also under its realpath),
  shown as `<project-root>` and `<sdk>`. A path glued to the previous word no longer leaks,
  non-`file:` URLs pass through unchanged, `file://` URLs keep their scheme, and a lone `\\`
  in prose is left alone. Other POSIX paths keep the `../` form; Windows and UNC paths still
  become `<outside-project>`.

## 0.4.0

### Ubiquitous language (breaking)

The author surface now uses the Authoring vocabulary: a Dry Run and a Plan belong to the
engine's execution, and the per-factory-invocation aggregate is the Session, not a run.

- **Breaking**: `dryRun()` is renamed `pendingDirectives()`, with no alias. Its entry type
  `DryRunEntry` is renamed `PendingDirective`, and `DryRunVerb` is removed in favour of the
  identical `AuthoringVerb`. All three were exported from `.` and `./commons`.
  **Migration**: `import { pendingDirectives, type PendingDirective, type AuthoringVerb } from "@pbuilder/sdk/commons";`
  and replace each call to `dryRun()` with `pendingDirectives()`. The returned entries keep
  the same `{ verb, path, kind? }` shape.
- **Breaking**: the `AuthoringReason` value `"outside-run"` is now `"outside-session"`.
  **Migration**: rename the `case "outside-run":` arm of an exhaustive `switch` over
  `error.reason`; the message and `origin` are unchanged.
- **Breaking**: the cross-realm registry key that pins the single ambient context changed
  from `@pbuilder/sdk:core/context#run-als` to `@pbuilder/sdk:core/context#session-als`.
  **Migration**: every copy of the SDK loaded into one process must be on 0.4.0; a 0.3.x
  copy beside it no longer shares the ambient context.
- Docs: `docs/dry-run.md` is now `docs/pending-directives.md`.

## 0.3.1

### Package resolution

- **Fixed**: `package.json` declares `main` alongside the existing `exports` map. Bun's
  `NODE_PATH` resolution leg does not consult `exports`, so a factory located outside the
  workspace could not resolve `@pbuilder/sdk` on either leg the runner depends on — neither
  its own ESM bare-specifier `import`, nor the `createRequire(anchorUrl).resolve()` that
  `probeSingleInstance` performs before it. This blocked engine ADR-0064
  (`external-factory-node-path`) and schematic collections living outside the workspace.
  **Migration**: none. `exports` still takes precedence wherever it is honoured, and `main`
  points at the same umbrella entry as `exports["."]`; only the legacy `NODE_PATH` leg,
  which ignores `exports` today, newly resolves.
- Consumers who saw the split-module-graph diagnostic *"split module graph breaks the
  single-instance ALS pin"* from an external factory were most likely hitting this: with no
  resolution through `NODE_PATH`, Bun's auto-install silently supplied a second copy from
  its global cache and the probe correctly failed closed on the wrong symptom.

## 0.3.0

### Dialect AST libraries

- **Added**: `@pbuilder/sdk/typescript` and `@pbuilder/sdk/react` export their complete
  AST library as `astLibrary` at the existing dialect entrypoints, including runtime
  helpers and upstream types. Use each namespace with its own dialect's AST; no
  cross-dialect or cross-installation identity is guaranteed. Application `.modify()`
  callbacks still receive only the AST; `find`, named ops, and inference are unchanged.
- **Changed (breaking)**: Every dialect must expose its complete own library as
  `astLibrary`. `DialectFixture` / `testDialect` now require `module`,
  `expectedAstLibrary`, and `libraryExercise` in addition to `dialect` and `samples`.
  **Migration**: pass the actual imported dialect entrypoint, independently resolved
  adapter-library evidence, and a byte-exact editing exercise. Export the library with
  native namespace forwarding, not a curated object or type-only export. See
  [fixture migration](./docs/guides/authoring-a-dialect.md#mandatory-module-export-and-fixture-migration)
  for a complete example. `testOpPack` and application callbacks need no migration.

### Project-wide type generation

- **Added**: `pbuilder-codegen` with no arguments discovers the nearest
  `project-builder.json` upward from the current directory. `--project <directory>`
  selects that directory explicitly. Both process all registered collections; the
  existing positional single-directory mode remains available.
- Direct schematic directories and collection manifests are supported without importing
  or executing factories. Canonical directory aliases are deduplicated. Destinations
  outside the selected project root and symbolic-link outputs are refused.
- Independent entries continue after failures, with warnings on stderr and a
  generated/failed/duplicates summary on stdout. Any failure yields exit status `1`;
  successful writes remain in place. See
  [project-wide type generation](./README.md#project-wide-type-generation) for registration
  formats, discovery rules, and write-boundary limitations.

### File handling

- **Fixed**: On Linux and macOS, codegen refuses symbolic-link and nonregular outputs
  and checks the opened file before truncating or writing. Ordinary creation and
  overwrite behavior are preserved. This is not a universal filesystem sandbox or
  equivalent Windows writer hardening.
- **Fixed**: `pbuilder-runner --input-file` rejects nonregular inputs before reading.
  Regular files, including symlinks to regular files, retain their existing behavior.

### Dependencies and tooling

- Updated the locked `brace-expansion` dependency from `5.0.7` to `5.0.9`.
- Pinned local Verdaccio to `6.10.3` and switched `registry:up` to the installed binary.
  CI and publish-workflow Bun versions are pinned to `1.3.14`.

## 0.2.4

### Diagnostics

- **Changed**: `pbuilder-runner` now reports plain `Error` messages on stderr instead of
  the generic `run failed`, with best-effort absolute-path scrubbing and the existing
  message-length limit. Exit codes and the fallback for non-`Error` thrown values are
  unchanged. Scrubbing is not a security boundary; authors must keep secrets out of error
  messages.

## 0.2.3

### Documentation

- **Fixed**: JSDoc examples on `CreateOptions`, `create`, the `Directive` wire type,
  `defineFactory`, and the testing harness showed `{{name}}`-style template placeholders,
  but the engine's template language uses `{= .name =}` delimiters. These examples ship in
  the published type declarations, so editor hover docs taught a syntax that never renders.
- README rewritten as a zero-to-schematic onboarding guide: deterministic-codegen
  positioning, CLI/SDK/engine execution-flow diagram (commit and apply phases), verified
  install paths (Homebrew tap, Linux tarball fallback, Windows not-yet-supported note), a
  live-tested walkthrough, the seven mutation verbs, the template language, scaffold with
  dynamic filename tokens, testing, and both shipped dialects including `.modify()`.
- `docs/quickstart.md` aligned with the published package: npm-first install, the
  default-export rule for CLI-executed factories.
- Package description named a verb that no longer exists (`modify` → `replaceContent`).

## 0.2.0

### Behaviour Changes — package-local read containment removed (ADR-0077)

**Fixed**: A schematic package no longer needs a `collection.json` ancestor to run.
Previously `defineFactory({ packageDir })` walked upward for a `collection.json` marker
and failed the run before the factory body executed when none was found — which is every
inline-collection project, where the collection lives inside `project-builder.json` and
no `collection.json` ever exists on disk. `packageDir` is now the sole run anchor.

**Changed (breaking)**: `AuthoringReason` narrows from twelve members to eleven:
`source-outside-package` is removed. **Migration**: delete the `case
"source-outside-package":` arm from any exhaustive `switch (err.reason)` — TypeScript will
point at it. A source path with a literal `..` segment or an absolute path now rejects
`invalid-input` (it rejected `source-outside-package` before, but was always rejected —
this is a reason change, not a new rejection). A source that resolves outside the package
through an in-package symlink is **no longer rejected by the SDK at all**.

**Changed**: The SDK no longer resolves package-local source paths through a disk-canonicalization pass, so an in-package symlink pointing outside `packageDir` is no
longer rejected by the SDK. Whether such a source is rejected at all now depends on the
engine's own apply-time ceiling re-derivation — the SDK makes no claim either way. See
[SECURITY.md](./SECURITY.md) for the v1 trust model.

**Changed (breaking, ruling 16 follow-through, 2026-07-29)**: A `from` root that is itself a symlinked directory now rejects `invalid-input` — previously it was
followed transparently, the walk enumerating whatever the link happened to point at. This
check inspects only `from`'s FINAL path component — a symlink at a MID-path segment (e.g.
`from: "link/sub"`) is not detected and remains the documented SECURITY.md residual.
**Migration**: replace the symlinked `from` with a real directory, or point `from` directly
at the symlink's target path (relative to `packageDir`) — a `scaffold({ from })` call whose
root's FINAL component resolves through a symlink no longer walks the target's content;
a symlink earlier in the path is unaffected by this change.

**Changed (breaking, ruling 17, 2026-07-29)**: A `from` value that refers to the
package directory itself — the literal `""`, `"."`, or `"./"` forms — previously
resolved to `packageDir` and walked the ENTIRE package silently; all three now reject
`invalid-input` (`folder-scaffold` REQ-FSC-11). **Migration**: name the intended
subfolder explicitly — there is no shorthand for "mirror the whole package."

**Fixed (round-3 error-handling hardening, 2026-07-29)**: five `scaffold` gaps closed
in one batch:

1. A `rename` value containing a literal `..` segment now rejects BEFORE the join
   against `to` — previously, when `to`'s own depth happened to normalize the `..`
   away, the file silently relocated OUTSIDE `to` instead of rejecting
   (`folder-scaffold` REQ-FSC-02).
2. `include`/`exclude` must now be arrays of strings — a non-array value used to throw
   a raw, unbranded `TypeError`, and a non-string element silently compiled into an
   always-empty-matching pattern; both now reject `invalid-input` at entry.
3. A `scaffold` call made outside any run now reports `outside-run` (previously
   `invalid-input`), matching `copyIn`'s existing behaviour on the same failure.
4. Intra-scaffold destination-collision detection now keys on the NORMALIZED
   destination path, catching renames that collide only after `.`/`..` normalization —
   previously undetected here.
5. The walk's documented 10,000-entry bound now counts every enumerated directory
   entry, not only files — a directory-only tree was previously unbounded regardless of
   depth or breadth.

### Behaviour Changes — `@pbuilder/sdk/typescript` `addImport`

`addImport`'s naive first-match, unconditional-merge implementation is replaced by the same
CLAIMED four-branch algorithm already shipped and judgment-day-approved for
`@pbuilder/sdk/react` (`REQ-RXD-05`), adapted with one deliberate posture deviation (self-alias)
and TS-specific handling for multi-declaration modules, empty-clause merge targets, side-effect
import coexistence, and directive-prologue placement. `REQ-TSD-01.1`–`.4`'s outcomes are
unchanged, and `addImport`'s call signature (`addImport(name: string, from: string): void`) is
frozen.

**Fixes** — the following inputs previously produced silently broken output; they now reject
with a loud, branded error, or insert correctly, before this change:

1. **Type-only merge** — merging a value-bound name into a type-only import declaration
   (`import type { A } from "m"`) silently produced a type-contaminated clause
   (`import type { A, B }`, making `B` type-only). Now rejected (or routed to a fresh, separate
   declaration when no collision applies).
2. **Cross-module and value-namespace collisions** — a name already bound by a different
   module's import, or already claimed by a top-level `function`/`const`/`let`/`var`/`class`/
   `enum`/`namespace` declaration, was not checked at all; `addImport` would happily create a
   second, colliding binding. Now rejected, file-wide, before any AST mutation.
3. **Aliased-to-a-different-name collisions** — `import { Foo as x } from "m"` followed by
   `addImport("x", "m")` merged a second, unaliased `x` into the same clause, producing an
   invalid duplicate local-name binding. Now rejected.
4. **Same-local-name idempotency against default, namespace, and mixed-declaration shapes** —
   only the named-import clause was checked for an already-bound name; `addImport("Def", "m")`
   against `import Def from "m"` grafted a duplicate `Def` binding
   (`import Def, { Def } from "m"`) instead of no-op'ing. Now a clean no-op, matching the
   already-correct behaviour for plain named imports.
5. **Directive-prologue placement** — inserting a fresh import into a file starting with a
   directive (e.g. `"use client";`) placed the import ABOVE the directive, silently voiding it
   (a directive only takes effect as the file's first-in-scope statement) while leaving the file
   syntactically valid. The import is now inserted AFTER the leading directive prologue.

**Restructured (not a fix)** — one case changes shape without becoming more or less correct:

- **Side-effect import coexistence** (`import "polyfill";`) — `addImport("X", "polyfill")`
  previously converted the side-effect statement into a combined form
  (`import X, { ... } from "polyfill"`). It is now left byte-unchanged, and a separate
  `import { X } from "polyfill";` declaration is added instead. Both shapes are valid
  TypeScript with the same net import surface; use `.modify()` if the combined-form output is
  specifically needed.

**Injection-safety** — `addImport`'s `name` argument now runs through the same validation gate
already shipped for `@pbuilder/sdk/react` (`assertValidImportBinding`): a hostile or
grammatically-invalid `name` is rejected before it can reach the AST, closing a confirmed
`name`-splice injection on this op specifically. This closes the injection for `addImport`
only — the sibling ops' (`addFunction`/`addVariable`/`addClass`) `name`/`source`/`initializer`
arguments remain raw-spliced, author-trusted input; tracked separately in
`openspec/pending-changes.md`, out of scope for this change.

**No change** — a shebang file (`#!/usr/bin/env node`) still rejects `addImport` calls with a
contained, fail-closed error (zero directives, target file byte-unchanged) **on the
fresh-create path with no directive prologue** — the only path that inserts at the very top
of the file; this existing behaviour is pinned as a regression guard rather than upgraded to
successful insertion. A shebang file whose import lands via another branch succeeds normally
(merging into an existing import, or creating below a directive prologue — the shebang stays
on line 1 in both). Shebang-aware top-of-file insertion is deferred and tracked as a followup
in `openspec/pending-changes.md` ("ADR-03 shebang-aware insertion, registered at S-004").

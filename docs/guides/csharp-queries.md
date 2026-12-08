# Reading C# with queries

A query is an op that resolves to plain data about a file and leaves the file as it is. The C#
dialect (`@pbuilder/sdk/csharp`) ships three, `calls`, `getUsings` and `getTypes`. The ASP.NET
dialect (`@pbuilder/sdk/aspnet`) carries them and adds `getServices`.

Use a query when an evaluator has to look at how code is used: which calls a file makes and with
what arguments, which namespaces it imports, which attributes protect an action, which services
it registers. A query never edits the file and never emits a directive. For the general mechanism,
see [queries in the dialect guide](./authoring-a-dialect.md#queries-ops-that-return-a-value).
The shapes follow [the TypeScript queries](./typescript-queries.md#what-every-query-returns).

```ts
import * as csharp from "@pbuilder/sdk/csharp";

const hashes = await csharp.find("src/Hashing.cs").calls("MD5.Create");
```

## What every query returns

- Plain data that serializes to JSON, never an AST node. For a node, use `.inspect()` with `withTree`.
- Every entry that points into the file carries `line` and `column`, counted from 1.
- Entries come in the order a walk of the file meets them, so an enclosing expression comes before
  the expressions inside it.
- `[]` when nothing matches. A query never fails because what it looks for is absent.

### Read values

A query reports each C# value it finds as `{ text, constant }`:

- `text` is the source text as written.
- `constant` says whether the value resolves, inside its file, to literals that no request can
  influence.
- `value` is present when the value resolves to a string or numeric literal, and holds that
  literal: the decoded string, or the number.
- `name` is present on an argument written with a name, such as `x: 1`.

An identifier resolves to the initializer of a `const` local or a `const` field of the same file
with that name. Any other value resolves to itself.

A value is constant when it resolves to a string literal (regular, verbatim or raw) or a numeric
literal; to an interpolated string whose every interpolation is constant; or to a `+` whose two
sides are constant. A call, a parameter or a property is never constant, and neither is a value
that leads back to itself.

```cs
const string Alg = "SHA1";
var h = HashAlgorithm.Create(Alg);
```

```ts
await csharp.find("Program.cs").calls("HashAlgorithm.Create");
// -> [{ callee: "HashAlgorithm.Create", typeArguments: [], line: 2, column: 9,
//       args: [{ text: "Alg", constant: true, value: "SHA1" }] }]
```

## `calls(callee?)`

Every invocation and every `new` expression whose callee, as written without its type arguments,
is `callee`, such as `MD5.Create` or `HttpClient`. With no argument it returns every one.

Returns `[{ callee, typeArguments, line, column, args }]`. `typeArguments` lists the text of each
type argument and is `[]` when there is none. `args` holds a read value for each argument, in
order. `line` and `column` place the start of the expression. A call written inside another call
is an entry of its own.

```cs
services.AddScoped<IFoo, Foo>();
var client = new HttpClient();
```

```ts
await csharp.find("Program.cs").calls();
// -> [{ callee: "services.AddScoped", typeArguments: ["IFoo", "Foo"], line: 1, column: 1, args: [] },
//     { callee: "HttpClient", typeArguments: [], line: 2, column: 14, args: [] }]
```

Limits: the callee is matched by its text, so `MD5.Create` does not match a call through a
`using` alias or a differently qualified name. A target-typed `new()` has no type to match and is
not returned. A string with a `\` escape other than the usual ones keeps the character after the
backslash.

## `getUsings()`

Every using directive of the file, inside a block namespace too: what `addUsing` writes.

Returns `[{ namespace, global, static, line, column }]`, plus `alias` for an alias directive.
`namespace` is the name the directive imports as written, and `global` and `static` say whether it
is written `global using` or `using static`.

```ts
await csharp.find("A.cs").getUsings();
// using static System.Math;  ->  [{ namespace: "System.Math", global: false, static: true, line: 1, column: 1 }]
```

Limits: the query reads directives only, never what a namespace declares.

## `getTypes()`

Every class, record, struct and interface declared at the top level of the file or inside a
namespace, the types the ops edit, each part of a partial type included. A type nested in another
type is listed as a member of kind `type`, not as an entry of its own.

Returns `[{ name, kind, modifiers, attributes, bases, parameters, members, line, column }]`:

- `kind` is `class`, `record`, `struct` or `interface`.
- `modifiers` lists the modifiers as written.
- `attributes` lists the text of each attribute inside its brackets, such as
  `Authorize(Roles = "Admin")`, one entry for each attribute even when several share a pair of
  brackets.
- `bases` lists each entry of the base list as written.
- `parameters` lists the primary constructor's parameters as `{ name, type }`, `[]` when it has none.
- `members` lists each member as `{ name, kind, modifiers, attributes, line, column }`, plus
  `type`, the declared or return type, when the member has one. `kind` is `field`, `property`,
  `method`, `constructor`, `event`, `indexer`, `operator` or `type`. A field that declares several
  variables gives an entry for each. `name` is the member's name, the type's name for a
  constructor, `this` for an indexer, and `operator` followed by the operator for an operator.
- `line` and `column` place the name, of the type and of each member.

```ts
// [Authorize] public class Orders { public void Get() { } }
const [orders] = await csharp.find("Orders.cs").getTypes();
const methods = orders.members.filter((m) => m.kind === "method");
```

Limits: an enum or a delegate at the top level is not listed, and neither are the statements inside
a member body. A destructor is not a member of any listed kind.

## `getServices()` (ASP.NET)

Every invocation of `AddSingleton`, `AddScoped` or `AddTransient` in the file, whatever its
receiver: the registrations `addService` writes.

Returns `[{ lifetime, service, implementation, args, line, column }]`. `lifetime` is `Singleton`,
`Scoped` or `Transient`. `service` is the first type argument and `implementation` the second, or
the first when there is one; both are absent when the invocation has no type argument. `args`
holds a read value for each argument, so a registration through a factory shows it. `line` and
`column` place the start of the invocation.

```cs
builder.Services.AddScoped<IUserService, UserService>();
builder.Services.AddTransient<IMailer>(sp => new SmtpMailer());
```

```ts
import * as aspnet from "@pbuilder/sdk/aspnet";

await aspnet.find("Program.cs").getServices();
// -> [{ lifetime: "Scoped", service: "IUserService", implementation: "UserService", args: [], line: 1, column: 1 },
//     { lifetime: "Transient", service: "IMailer", implementation: "IMailer",
//       args: [{ text: "sp => new SmtpMailer()", constant: false }], line: 2, column: 1 }]
```

Limits: only these three methods are read. `AddDbContext<Db>()`, `TryAddScoped` and a
registration through a helper of your own are not returned; use `calls` for them.

# Render corpus

The cases that hold the renderer of the SDK equal to the engine's (A-174). The engine renders every
`create` that `builder execute` runs. The test harness renders the same templates when a test passes
`render: true`, with a TypeScript port of that renderer. This directory is the corpus both
renderers answer to, and the engine is the authority: a case that the port disagrees with is a
defect of the port.

It is unrelated to the runner fixtures in the sibling directories, which `corpus.json` lists.

## Format

`cases.json` holds `{ "cases": [...] }`. A case has these keys, in this order:

| Key | Content |
|---|---|
| `name` | Unique name of the case. |
| `kind` | `content` renders a `create` template. `path` renders a path template (A-18, A-19). |
| `template` | The template text, or `{ "repeat": text, "times": n }` for a budget edge too long to write out. |
| `options` | The options of the `create`, a JSON value. |
| `expect` | `{ "output": text }`, `{ "outputBytes": n }` when the output is too long to list, or `{ "rejection": kind, "detail": {...} }`. |

A rejection `kind` is one of `template-size`, `render`, `null-value`, `unknown-pipe`,
`pipe-coercion`, `output-budget` and `path-component`. The `detail` holds only what the engine's
error carries and a consumer asserts: `name` for an unknown pipe, `pipe` and `kind` for a pipe on a
value that is not a string, `resource` (`output` or `path`) for a budget, `rule` and `character` for
a path component. A consumer compares the kind and every key of `detail` the case lists.

The cases that name a missing key add `detail.key`. The engine compares it with the missing key its
render diagnostic names, and the SDK port compares it with the key its own error carries.

## How the expectations were made

Every `expect` comes from the engine's own renderer, run in a scratch Go module over a copy of its
`template` package, and never from reading the code. The same file gave the same answers under Go
1.25.0 and Go 1.27.5. A text that the engine prints with Go's `%v` (a float literal such as
`1234567.0`, which prints `1.234567e+06`) is in the corpus as the engine printed it.

## What the port does not render

The port rejects a construct it does not port with the kind `unsupported`, and the corpus holds no
case for one: the functions `slice` and `js`, indexing a string, complex and hexadecimal-float
literals, an escape `\x` or octal at or above `0x80`, an integer above 2^53, and `printf` verbs
other than `%v`, `%s` and `%%`. The post-render gates on a whole path that the engine applies after
the component check, and the ceiling on the output of a whole Run, are not ported either.

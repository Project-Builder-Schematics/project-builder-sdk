# Engine ↔ SDK Wire Spec (Normative)

**Wire-spec version**: 1 (engine build target: PC-PROTO-01; matches `WIRE_PROTOCOL_VERSION`)
**Status**: normative — both repos build and conformance-test against this document, not
against `docs/contracts/engine-sdk-wire-design.md` (that file is now the historical decision record,
reconciled to rev 3 alongside this doc's creation — see its header).
**Reconciled against BUILT code**: `stdio-engine-client` (2026-07-15) — every shape below is
read directly off the shipped SDK code (`src/acl/irwire/**`, `src/shared-kernel/**`, `src/bounded-contexts/authoring/domain/valueobjects/wire.ts`), not proposed
from first principles. A value that drifts from here fails `fit-33`/`fit-34` at build/test
time, never a runtime desync (REQ-WPS-06/WPS-11).

This document exists because REQ-WPS-11 requires ONE normative text both repos build and
conformance-test against. It carries every section WPS-11.3 mandates: the frame grammar, the
`ready` handshake, the five reverse-callback method schemas, error shapes, the factory-pointer
grammar, the exit-code taxonomy, the bridge contract, and the frame-cap constant.

## Frame Grammar (WPS-01)

Every message — in both directions — travels as:

```
<4-byte big-endian length prefix><UTF-8 JSON body>
```

The prefix is the UTF-8 SERIALIZED byte length of the body — never the JS string's UTF-16
`.length` — so multi-byte payloads (e.g. non-ASCII characters) round-trip exactly. There is no
delimiter byte and no newline framing; the length prefix is the only frame boundary signal.
Single owner in the SDK: `src/shared-kernel/framing.ts`'s `encodeFrame`/`decodeFrameBody`.

Fault posture on a received frame: a body that fails to parse as JSON rejects the ONE pending
call (classified `malformed`) but does NOT tear the connection down — the body's boundary was
known from the prefix, the stream stays aligned, and subsequent calls proceed normally. An
oversize declared length and an EOF mid-frame are FATAL (fail-closed): no resynchronization is
ever attempted, and the reader never byte-scans for a plausible next boundary.

## Ready Handshake (WPS-02)

The FIRST message the runner reads MUST be a structurally valid greeting:

```ts
interface ReadyGreeting {
  method: "ready";
  protocolVersion: number; // MUST be an integer
}
```

`protocolVersion` MUST equal `WIRE_PROTOCOL_VERSION = 1` EXACTLY — never a range or a `>=`
check. A structurally invalid greeting (missing `method`, non-integer `protocolVersion`, wrong
shape) or a version mismatch fails the run AT THE GREETING — exit 1, the error naming both the
expected and the received version — before any reverse callback is ever issued. This is the
mechanism WPS-11's "divergence cannot re-materialize silently" claim rests on: a stale-engine
build fails LOUDLY at first contact, never mid-run.

The runner waits at most 30 000 ms for the greeting (`GREETING_TIMEOUT_MS`, overridable through
`RunnerIo.greetingTimeoutMs`). A host that sends nothing in that time, and a host that closes
stdin before sending any frame, fail the run with exit 3, a transport fault: the host is hung or
gone, which is not a validation failure. Their stderr notes are plain text, without the
`pbuilder-runner: ` sentinel, so the engine classifies them by the exit code:
`the host never sent {method:"ready"} within <ms> ms; …` and
`the host closed stdin before sending {method:"ready"}; …`.

`WIRE_PROTOCOL_VERSION` (this handshake's version) is DISTINCT from `Batch.protocolVersion`
(the IR/emit envelope schema version carried inside `ir.emit`'s `params.batch` — see below);
the two are never conflated, and the greeting frame itself carries no IR-envelope version
field.

## Reverse-Callback Method Schemas (WPS-05, WPS-10)

The runner ISSUES requests; the host only ever RESPONDS — there is no host-issued request
method (WPS-09). The runner MUST NOT issue any method outside this closed set of five:

```ts
const REVERSE_CALLBACK_METHODS = ["tree.read", "tree.list", "ir.emit", "ir.commit", "ir.discard"] as const;

interface RequestFrame  { type: "request";  id: `s${number}`; method: ReverseMethod; params: unknown }
interface ResponseFrame { type: "response"; id: string; result?: unknown; error?: WireError }
```

| Method | Request `params` | Success `result` |
|---|---|---|
| `tree.read` | `{path: string}` — project-relative, never absolute | `null` (not-found) \| `{content: string}` (an empty file is `{content: ""}`, never conflated with not-found) |
| `tree.list` | `{pattern: string, ignore?: string[]}` — `*`, `?`, `**` and `{a,b}` match, every other character is literal (E-37); every `{a,b}` alternative passes the containment gate, and an escape is rejected `-32000 "path escapes workspace"` | `{paths: string[]}`: the files a `tree.read` of the same Run can open, sorted bytewise, `[]` when none matches; symbolic links are never listed (engine ADR-0070) |
| `ir.emit` | `{batch: Batch}` — `Batch.protocolVersion` is the IR/emit envelope schema version | `{appliedCount: number}` on full acceptance |
| `ir.commit` | `{}`, or `{result: <JSON>, modulesWithoutTypes: [<string>, ...]}` with each key present only when it applies: the Result when the factory declares one (A-14), the modules when the run built a type-aware program that resolved some to `any` (A-172, CA-48); scoped to the current single run | `{}` acknowledgment |
| `ir.discard` | `{}` — same scoping as `ir.commit` | `{}` acknowledgment |
| `invoke` | `{name: string, inputs: object}` — `name` is the child's `collection:schematic`; `inputs` is `{}` when the parent passes none | `{result: <JSON>}` for a Result, `{result: null}` for a declared null, `{}` for no Result: only the presence of the `result` key tells the last two apart |

`ir.commit` carries the root factory's Result (A-14, E-39) in an optional `result` key. The key
is present only when the factory's `schema.json` declares a Result, and then holds the Result the
SDK validated at the factory boundary, so a declared `null` is sent as `"result": null`. A factory
that declares no Result sends `{}`, with no `result` key, as before. The SDK checks before sending
that the Result's JSON encoding is at most 1 MiB (1048576 bytes, E-40); the engine checks it again
on arrival. An invalid or oversized Result never reaches the wire: the factory fails with an
`AuthoringError` whose reason is `invalid-result` (exit 1), and the run discards. The field is
additive, so `WIRE_PROTOCOL_VERSION` is unchanged.

`invoke` (A-9, engine contract on sdk#94) runs a child schematic in a Frame forked from the parent's Staging Tree and replies when the child returns. The runner never times it out: it waits however long the child runs, and only the engine bounds a running child. Its rejections map as follows, never by message text:

| `code` | `data` | The SDK rejects with |
|---|---|---|
| `-32003` `child failed` | `{child, cause, message}`, `cause` one of `exception`, `invalid-input`, `invalid-result`, `runner-guard`, `instruction-rejected`, `invoke-still-running` | `ChildFailedError` with `child` and `reason`; a `cause` outside the set degrades to `exception` |
| `-32002` `undeclared collection` | `{collection}` | `UndeclaredCollectionError` with `collection` (CA-5) |
| `-32006` `unknown schematic` | `{collection, schematic}` | `UnknownSchematicError` with `collection` and `schematic`: the collection is declared but has no such schematic (CA-5); missing data reads from the invoked name |
| `-32005` `frame depth exceeded` | `{limit}`, always `32` (E-2) | `FrameDepthExceededError` with `limit`; a missing `limit` reads as `32` |
| `-32004` `invoke not available`, or `-32601` from an engine without `invoke` | none | `InvokeUnavailableError` |
| any other, such as `-32000` `invoke failed` | none | `IntentRejectedError` with the host's message |

`tree.read` (engine#382) answers a file larger than the engine's `MaxSourceReadBytes` (8 MiB) with `-32007` `read of "<path>" exceeds MaxSourceReadBytes (8 MiB): <size> bytes` and `data` `{path, size, limit}`, `limit` being `8388608`. The SDK rejects the read with `ReadTooLargeError` carrying the three fields; a `-32007` without that data, and any other `tree.read` error, rejects with `IntentRejectedError` carrying the host's message. The error does not fail the Session: a factory that catches it goes on, and its other writes commit.

While a child runs, the engine refuses the parent's `ir.emit` with `emitRejectionCode` `child-running`. The SDK never sends one then, since every callback waits for the previous reply, and it would degrade to `unknown` like any code outside the allowlist.

Every SUCCESS response, for any of the six methods, uses the field name `result` — never
`error` for a success acknowledgment. Every REJECTION response uses the field name `error`.
Request IDs are runner-issued, `s`-prefixed (`s0`, `s1`, `s2`, ...); exactly ONE request is in
flight at a time (ADR-03, sequential single-in-flight) — there is no pending-ID map on the SDK
side.

## Error Shapes (WPS-08)

```ts
interface WireError {
  code: number;
  message: string;
  data?: EmitRejectionData; // present only for -32001 (ir.emit rejections)
}

interface EmitRejectionData {
  emitRejectionCode: "collision" | "not-found" | "unrepresentable" | "cap" | "unknown";
  failedIndex?: number;   // directive-level codes only: "collision", "not-found"
  appliedCount: number;
}
```

An `ir.emit` rejection MUST carry `error: {code: -32001, message, data: {emitRejectionCode,
failedIndex?, appliedCount}}` — a domain-classified rejection, distinguishable from the generic
transport codes already in use engine-side (`-32700` parse error, `-32601` unknown method,
`-32000` generic error). `ir.commit`/`ir.discard` rejections carry `error: {code, message}`
WITHOUT the `data` field — that field is `ir.emit`-specific.

`"unknown"` is a first-class, round-tripping member of `emitRejectionCode` — the documented
degrade target for an out-of-contract payload (an unrecognized code, a `failedIndex` present
alongside a batch-level code, or a negative/non-integer `failedIndex`). The SDK never invents a
code by parsing `message` text, and never crashes on a malformed rejection payload; a host that
explicitly sends `"unknown"` round-trips it like any other allowlisted code.

## Factory-Pointer Grammar (WPS-08)

```
<url>#<export>
```

`<url>` MUST be a `file:` URL with an EMPTY host component — checked BEFORE any dynamic
import, since a factory module's top-level code runs at import time (input validation after
import is not a containment control). `<export>` is an OPTIONAL fragment naming a non-default
export; an absent fragment (or an empty fragment) resolves to the module's default export. The
pointer splits on the FIRST `#` only.

## Declared Dialects (`--dialects`, A-16 / CA-5 / CA-18)

`--dialects <json>` is optional: a JSON array of the author-defined dialects the Frame's library
declares. An absent flag means none is declared. Each entry is one of:

- `{name, version, root}`, a published dialect: `root` is the absolute path of the copy the Lock
  pins. `version` is carried, not checked.
- `{kind: "local", name, root, path}`, a local dialect (CA-18): `name` is the key of its
  declaration, `root` the absolute path of the folder whose hash the engine checked against the
  Lock, and `path` the absolute path of its base file.

Every field is a non-empty string. Any other shape, an unknown `kind` included, fails as bad argv
(exit 1) with fixed text that never echoes the value.

Before the factory import, at the same point as the single-instance probe, the runner checks
each entry, resolution-only:

- A published dialect's `name` is resolved from the factory's location, and its real path must
  sit inside the real path of `root`. Otherwise the runner exits 1 with `the factory does not
  start because the dialect "<name>" resolves outside the package the Lock pins`.
- A local dialect's name is no specifier, so the real path of `path` must sit inside the real
  path of `root` instead. Otherwise the runner exits 1 with `the factory does not start because
  the dialect "<name>" resolves outside the folder of its base file`.

No file changes in either case. This keeps the dialect that runs the one the Lock records (A-4);
it is no security boundary. The runner then passes the declared names to the run: a handle of
any other author-defined dialect fails the factory when it ends, naming the dialect, and nothing
is written (exit 4, as every dialect rejection). The bridge carries the same list as
`BridgeParams.dialects` and converts it to the same flag.

## SDK Imports and Factory Load Failures (R-13, R-14)

Before the factory import, the single-instance probe resolves `@pbuilder/sdk` and every subpath the
`exports` of the runner's own `package.json` lists, from the factory's location, as the factory's
own import does. Bun's resolution follows the `paths` of a `tsconfig.json`, so a mapping there
counts. Every specifier that resolves must land in the package the runner runs from. Otherwise
the runner exits 1 with `the factory does not start because the import "<specifier>" resolves to
a copy of the SDK other than the one the runner runs from (version <v>)`, followed by the two
exits: point that resolution at the SDK that runs, or give the copy it reaches as the SDK root.
The message gives versions, never a path. A subpath that resolves to no file is skipped; a
factory that imports it fails at the import. The bare `@pbuilder/sdk` still has to resolve, as
before.

When the factory import fails, the note carries the cause after a colon:
`factory module could not be resolved or loaded: <message>` (exit 1) holds the module loader's
message, such as `Cannot find module` or `Export named '<name>' not found`, and
`factory module's top-level code threw during import: <message>` (exit 4) holds what the module
threw. Known roots in the message become `<project-root>` and `<sdk>`, any other path outside
the project root becomes `<outside-project>`, and the note is bounded like every other.

## Dialect Settings (`--dialect-settings`, A-163 to A-167 / CA-35 / CA-40)

`--dialect-settings <json>` is optional: a JSON object with the settings layers of the Frame. An
absent flag means no layer sets anything, and every dialect reads with its defaults. The object has
three optional keys:

- `workspace`: a layer, the settings of the workspace.
- `overrides`: a list of `{files, dialects}`. `files` is a list of glob patterns in the syntax of
  E-37, matched against the workspace-relative path of the file a handle opens, and `dialects` is a
  layer.
- `schematic`: a layer, the settings of the schematic that runs.

A layer maps a dialect name to an object of its settings, for example
`{"typescript": {"jsx": "react-jsx"}}`. Any other shape, an unknown key included, fails as bad argv
(exit 1) with fixed text that never echoes the value.

The runner hands the layers to the run, and the SDK resolves the settings of each file when a
handle opens it, in this order, each level overriding the previous one key by key: the defaults of
the dialect, the values read from the workspace file a setting names, `workspace`, each matching
entry of `overrides` in list order, `schematic`. A composed dialect (`react`, `angular`, `nestjs`)
reads with the settings of its base dialect, `typescript`.

A setting the dialect does not declare, or a value its declaration does not allow, fails the run
when the handle reads the file, naming the dialect and the setting (exit 4, as every dialect
rejection). The bridge carries the same object as `BridgeParams.dialectSettings` and converts it to
the same flag. The runner manifest lists the declared settings of the built-in dialects under
`dialectSettings`, beside `dialects`.

## AST Cache Limit (`--ast-cache-limit`, A-168 / CA-42)

A Session keeps the parsed AST of each file its handles use. A large evaluation can open thousands
of files, so `settings.astCache` bounds how many of those ASTs stay in memory. It has one field,
`limit`: a positive integer or the string `"unbounded"`.

Launch resolves the limit of the schematic, the default of its role included, and always passes it
as `--ast-cache-limit <n|unbounded>` (CA-43). Launch is the only place that knows the defaults, so
the runner holds none: when the flag is absent, the runner keeps every AST, whatever the role. A
value that is neither a positive integer nor `unbounded` fails as bad argv (exit 1) with fixed text
that never echoes the value. The bridge carries the same value as `BridgeParams.astCacheLimit` and
converts it to the same flag. SDK runners older than 0.34.0 do not know the flag.

Where the setting is written and how its levels combine belongs to the Manifest (CA-42): in the
workspace Manifest and in a Collection definition it is keyed by role, as
`{"evaluation": {"limit": 16}, "generator": {"limit": "unbounded"}}`, and in a schematic entry it
is a plain `{"limit": 4}`. The most specific level wins. Lower the limit when an evaluation runs out
of memory on a large workspace, and raise it or set `"unbounded"` when it re-parses the same files
many times.

Past the limit the Session drops the least recently used live AST and the handle parses the file
again on its next op. The limit affects only the time and memory a run spends. Every op sees
the same content, so the same factory writes the same bytes with any limit. The Session never drops the AST of
a handle with pending edits or with ops still queued, even when that keeps more ASTs than the
limit. A handle whose AST was dropped keeps the text of its file, so parsing it again does not read
the file from the engine while nothing else changed it.

## Requirements (`--requires`, A-169 / CA-47)

`--requires <json>` is optional: a JSON object that maps a dialect name to the list of capabilities
the Frame's schematic declared in `requires` (CA-44), for example `{"typescript":["types"]}`. The
engine passes the bytes Launch handed it, unread, to the runner of each Frame, so a child never
takes the requirements of its parent. An absent flag means the schematic requires nothing. A value
that is not an object, or whose values are not lists of strings, fails as bad argv (exit 1) with
fixed text that never echoes the value. The runner does not check that the dialect or the
capability exists, since registration refuses those (CA-45).

The runner uses the requirements for one decision: `.types()` on a `typescript` handle, or on a
handle of a dialect built on it, answers only when the list of `typescript` holds `types` (A-169).
Otherwise the call rejects, naming the schematic and the missing declaration, and the run goes on
when the factory catches it. The bridge carries the same object as `BridgeParams.requires` and
converts it to the same flag. SDK runners older than 0.36.0 do not know the flag.

## Type-Aware Program and Modules Without Types (A-170 to A-172 / CA-48)

The first `.types()` call of a run that is allowed to ask builds one TypeScript program, and every
later call of the same runner process reuses it. A call that builds it reads through the engine
only, with `tree.list` and `tree.read`: the `tsconfig` and its `extends` chain, the files its
`include` selects, the `package.json` files and the declaration files of the dependencies. Every
read enters the Read Set, and a file over 8 MiB, a `.d.ts` included, rejects the call with the
read-ceiling error of E-41 (exit 2 with the `pbuilder-runner-fault` line, when nothing catches it).
The program describes the workspace as it was when the run started: the runner remembers a path as
it was before the run first wrote it, so staged edits never reach the program. Each Frame is its own
runner process, so the sharing of one program holds within a process.

The runner collects the modules a workspace file imports whose package resolves to JavaScript with
no declaration file and no `@types` package, each by package name, once. When it commits, it adds
them to the `ir.commit` params as `"modulesWithoutTypes": ["left-pad", ...]`. The key is absent when
there is nothing to report or no program was built. The engine passes the lists of its Frames to
Launch unread, and the CLI raises one `warn_modules_without_types`. A failed run sends no commit,
so it reports nothing.

## Describing a Dialect (`--describe-dialect`, A-165 / CA-41)

`--describe-dialect <json>` is a mode of its own. The runner loads one author-defined dialect, prints
the settings schema it declares, and exits. It runs no factory, reads no stdin and sends no frame.
The value is one entry in the shape of an item of `--dialects`: `{name, version, root}` or
`{kind: "local", name, root, path}`. The only other flag the mode takes is `--project-root`; any
other flag, `--factory` included, fails as an unrecognized flag (exit 1). Runners older than 0.32.0
do not know the flag and refuse it, so a CLI picks the mode by the SDK version of the workspace.

The runner checks the entry as it does for `--dialects`, resolution-only, then imports it. A
published dialect's `name` is resolved from `root`, and a local dialect is read from `path`. The
dialect is the export of the module whose `name` equals the entry's `name`, under any export name.

On success stdout carries one JSON document and a newline, and nothing else:

```json
{"dialect":"@acme/ini","settings":{"comments":{"values":["semicolon","hash"],"default":"semicolon","workspaceFile":false}}}
```

Each setting has the shape of an entry of `dialectSettings` in `dist/runner-manifest.json`, so one
decoder reads both: `values` for a setting with allowed values, otherwise `type`; `default` when
the dialect declares one; and `workspaceFile`. A dialect that declares no settings prints
`"settings":{}`. Whatever the dialect prints to stdout while it loads goes to stderr, as in a run.

On failure stdout stays empty and stderr carries one bounded line that names the dialect. It never
echoes the entry, and paths in a thrown message are scrubbed (REQ-WPS-07). The exit code and line
are:

| Exit | Line |
|---|---|
| 1 | `pbuilder-runner: --describe-dialect must be one JSON {name, version, root} or {kind: "local", name, root, path} string` |
| 1 | `pbuilder-runner: dialect "<name>" could not be loaded: its base file is missing or outside its folder` (local) |
| 1 | `pbuilder-runner: dialect "<name>" could not be loaded: it does not resolve inside the package the Lock pins` (published) |
| 1 | `pbuilder-runner: dialect "<name>" could not be resolved or loaded` (a module that cannot be found or does not parse) |
| 1 | `pbuilder-runner: dialect "<name>": its entry exports no dialect with that name` |
| 4 | `pbuilder-runner: dialect "<name>" threw while it loaded: <message>` (the module throws at its top level, or `defineDialect` refuses its settings declaration) |

## Root Role and Name (`--role`, `--name`, CA-19)

`--role <role>` and `--name <collection:schematic>` are optional, and the engine passes each as
its own argv element, only to the runner of the root Frame and only when it has a value. They are
the role the root's Collection definition entry declares and the qualified name the request
addressed the root by, an alias included, as Launch handed them to the Run. The engine never reads
them.

`--role evaluation` without `--name` fails as bad argv (exit 1) before the handshake. The runner
hands both to the run: with the role `evaluation` the factory returns its Findings and each
finding's `source` is set to `--name` (A-120, A-121). Without `--role`, or with any other role,
the factory runs as a generator; `--name` alone is accepted and only names the factory in the
runner's messages (see "Naming the Factory in Messages"). The SDK decides nothing about whether a
Frame is read-only (E-24). The bridge carries the same values as
`BridgeParams.role` and `BridgeParams.name` and converts them to the same flags.

## Project Root (`--project-root`)

`--project-root <path>` is optional and takes an absolute path, the workspace the Run reads and
writes. Every path the runner names in a message is relative to it: the `<dir>` of a runtime
warning or error, the `--input-file` error, the cause of a factory that cannot be loaded and
the paths scrubbed from a factory's error. A runner started in an empty temporary directory (engine
rule R-1) therefore writes the same text as one started in the workspace. An empty or relative
value fails as bad argv (exit 1) before the handshake.

Without the flag the runner takes its working directory as the project root, which is right for
an engine that starts it in the workspace. That fallback goes once the engine's SDK floor passes
the flag. The runner never reads the project root for anything but message text.

## Naming the Factory in Messages

A factory that fails ends the run with one stderr note, and the runtime warnings about its
package (no `schema.json`, an empty or unreadable one) name the same factory. Neither ever names
it by a `../` chain or an absolute path:

| Where the factory's folder is | Failure note | Warning prefix |
|---|---|---|
| inside the project root | `pbuilder-runner: factory at <folder> failed: <message>` | `[pbuilder] factory at <folder>:` |
| outside it, with `--name` | `pbuilder-runner: factory <collection:schematic> failed: <message>` | `[pbuilder] factory <collection:schematic>:` |
| outside it, without `--name` | `pbuilder-runner: factory failed: <message>` | `[pbuilder] factory:` |

`<folder>` is relative to the project root. The whole note is bounded as every runner note is.

When the error that fails the factory is a `ReadTooLargeError` the factory did not catch, the
runner writes one more line just before that note:

```
pbuilder-runner-fault: {"kind":"read_ceiling_exceeded","path":"<path>","size":<size>,"limit":<limit>}
```

The JSON is one line, with its keys in that order. `path`, `size` and `limit` are the `-32007`
`data` as the engine sent it. The line is not bounded, since a cut would break the JSON; the
engine bounds what it parses. A `ReadTooLargeError` the factory caught writes no line, and no
other failure writes one. `kind` names the fault, so later faults can use the same line; the
engine treats an unknown `kind`, or a line that does not parse, as no fault and reads the note.
The note and the exit code (2) are unchanged.

## Exit-Code Taxonomy (EXC-01)

| Code | Meaning |
|---|---|
| 0 | success — the factory run completed and its intent was accepted |
| 1 | validation failure — bad argv, an invalid/mismatched greeting, a bridge contract version mismatch (`BridgeVersionMismatchError`, BRB-01.2), a rejected factory pointer, a rejected export, a failed single-instance probe, a malformed `--dialects`, `--role evaluation` without `--name`, a malformed `--describe-dialect`, a dialect that `--describe-dialect` cannot load or finds no dialect in, a declared dialect resolving outside its pinned `root`, or a local dialect's base file outside its folder, an oversize/malformed `--input-file`, a factory module that cannot be FOUND OR LOADED (`ERR_MODULE_NOT_FOUND`, Bun's `ResolveMessage`/`BuildMessage` shapes, or a `SyntaxError` from the factory import — a module that never RAN, distinct from the module's own top-level code throwing during import, which is exit 4), or an `AuthoringError` whose `origin` **is** `"authoring-rejected"` (an SDK-side authoring misuse: `outside-session`, `invalid-input`, `reserved-name`, `invalid-result`, `source-*`) |
| 2 | emit-rejection / host refusal — an `AuthoringError` whose `origin` is NOT `"authoring-rejected"`, an `IntentRejectedError` (the host answered `ir.commit`/`ir.discard`/`tree.read` with an error envelope), or a `ReadTooLargeError` (`tree.read` answered `-32007`); the error's own message surfaces in the runner's bounded stderr note |
| 3 | transport fault — a `TransportFault` (`kind`: `malformed`, `desync` (reserved: currently indistinguishable from and reported as `malformed`), `oversize`, `timeout`, or `eof`), including one at GREETING time (a malformed/oversize/EOF-truncated first frame), no greeting within `GREETING_TIMEOUT_MS`, or stdin closed before any frame |
| 4 | crash — anything else: a non-`AuthoringError`/non-`TransportFault` thrown value, including the author's factory module, or the dialect that `--describe-dialect` loads, throwing at its own top level during import |

Classification reads ONLY the terminal error's own identity (`instanceof` checks) — it NEVER
consults `.cause`. A double-fault (e.g. a `discard()` call that itself fails while unwinding
from an original error) preserves the ORIGINAL error's exit class; the double-fault attaches as
`.cause`, invisible to the classifier.

An overlapping run-entry invocation (`OverlappingRunError`, SEC-02 — a second `runRunner`/
`enterBridge` call while one is already in flight in this process) is explicitly OUTSIDE this
taxonomy: it rejects immediately, before the in-flight run's own try/catch is ever entered, and
produces no wire frame and no exit code of its own — there is nothing to send over the wire for
an attempt that never started.

## Bridge Contract (BRB-01)

```ts
const BRIDGE_CONTRACT_VERSION = 1; // in-process JS bridge — INDEPENDENT of WIRE_PROTOCOL_VERSION
```

The engine does not use the bridge today: it always spawns `dist/bin/pbuilder-runner.js` as a
subprocess and reads no other SDK path besides `dist/runner-manifest.json` and `package.json`.
The bridge is the contract for an in-process host. Such a host's bootstrap dynamic-imports
`bootstrap-bridge.ts` and calls `enterBridge(expectedVersion, params, io)` exactly ONCE per run. The SDK TOLERATES sequential
re-entry within one engine process (the fd-1 capture is idempotent — the first capture's real
write handle is cached and reused). A read still parked when a run ends, after a timed-out
call for example, never takes a later run's bytes: `FrameReader` reads each source through
one shared puller, so at most one read is outstanding, and the runner closes its reader at run
end, so the parked read's chunk goes to the next run's reader
([#167](https://github.com/Project-Builder-Schematics/project-builder-sdk/issues/167)). A version mismatch
rejects IMMEDIATELY — naming both the expected and the installed bridge version — with no
protection armed and no factory-related code ever reached. On a match, the bridge arms the SAME fd-1
capture + console redirect the direct-spawn path gets (RUN-08), then hands `params` through the
SAME `RUN-01`..`RUN-04` gates the argv-spawn path uses — never a duplicated, weaker check. This
version is co-versioned with, but tracked INDEPENDENTLY of, `WIRE_PROTOCOL_VERSION` above — a
bridge-contract bump does not imply a wire-protocol bump, and vice versa.

An in-process host MUST reach `bootstrap-bridge.ts` via an absolute file-path dynamic
`import()` — never a bare package-specifier deep import (e.g.
`@pbuilder/sdk/bounded-contexts/runner-hosting/infrastructure/in/bootstrap-bridge`) — since the
package's `exports` map (`package.json`) exposes no such subpath and that import fails closed
with `ERR_PACKAGE_PATH_NOT_EXPORTED`. The file's location under `dist/` is not a contract: it
moved in 0.15.0, so a host must not hard-code it.

## Frame-Cap Constant (WPS-06)

```ts
const BATCH_CAP_BYTES = 67108864; // 64 MiB — the frame-body cap, both legs
const EMIT_FRAME_ENVELOPE_ALLOWANCE_BYTES = 82; // fixed ir.emit envelope allowance
const EMIT_BATCH_BUDGET_BYTES = BATCH_CAP_BYTES - EMIT_FRAME_ENVELOPE_ALLOWANCE_BYTES; // 67108782
```

`BATCH_CAP_BYTES` (SDK, `src/shared-kernel/batch-cap.ts`) MUST equal the engine's `MaxMessageBytes` BY VALUE
— a shared cross-repo constant-naming contract, not merely a coincidental match. The cap
applies to the ENCODED FRAME BODY — the serialized JSON the length prefix counts — on both
legs:

- **Inbound**: a frame declaring a length strictly over `BATCH_CAP_BYTES` is rejected BEFORE
  allocation (reject-before-alloc); a declared length of exactly `BATCH_CAP_BYTES` is within
  the cap.
- **Outbound (`ir.emit`)**: enforcement is DETERMINISTIC and batch-anchored. A `Batch` is
  accepted iff its serialized UTF-8 byte length is at most `EMIT_BATCH_BUDGET_BYTES` —
  `BATCH_CAP_BYTES` minus a FIXED envelope allowance. The allowance (`82`) is the serialized
  overhead of the `ir.emit` request envelope (`{type,id,method,params:{batch}}`) carrying the
  LONGEST request id the SDK can mint (`s${Number.MAX_SAFE_INTEGER}`, 17 characters), so the
  accept/reject verdict never varies with the request ordinal (a shorter real id only leaves
  headroom), and an accepted batch's ACTUAL encoded frame body can never exceed
  `BATCH_CAP_BYTES` — exactly as the engine's own `recvFrame` would measure it. An over-budget
  batch is rejected locally (`EmitRejection{code:"cap"}`), never written to the wire.
  `ContractFake` (the engine stand-in the conformance harness delegates to) enforces the
  IDENTICAL budget through the same `exceedsEmitBatchBudget` measurer — the fake and the real
  transport cannot diverge on the same batch.

`fit-34` (`FEH-06`) fails the SDK's own test suite the moment `src/shared-kernel/batch-cap.ts`'s exported
values drift from the `67108864` / `82` literals pinned here — a build/test-time failure, never
a runtime desync against a live engine.

## Cross-Repo Build Target

Engine `PC-PROTO-01` MUST build against THIS wire-spec version (`1`) and
`docs/contracts/engine-sdk-wire-design.md` rev 3 — NOT rev 2 (rev 2 described NDJSON framing, a
single-initiator model, and a `session.init` handshake, all superseded — see that document's
`## Superseded (historical)` section). Conformance is measured by the Go side passing the same
wire vectors this repo's fake-engine harness already encodes (`test/bounded-contexts/authoring/testing/harness.test.ts` +
`test/bounded-contexts/authoring/testing/*.e2e.test.ts`) — a spawned-process, real-stdio proof requiring no Go toolchain on
the SDK side. Engine `MaxMessageBytes` MUST equal SDK `BATCH_CAP_BYTES` (`67108864`, 64 MiB) per
the Frame-Cap Constant clause above.

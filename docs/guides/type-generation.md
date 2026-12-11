# Type generation

`pbuilder-codegen` turns each schematic's `schema.json` into the `Input` (and `Result`) types its factory is checked against.

## Required and optional inputs

An input is required unless it says `"required": false`, so `"required": true` above only
makes that explicit. When no value is given, the factory receives the input's `default`,
whatever `required` says. A required input with no value and no default fails the run before
the factory starts, with `invalid input: <name> is missing`. An optional input with no value
and no default reaches the factory without its key. Codegen follows the same rule: an input
is an optional property of `Input` (`name?: string`) only when it says `"required": false`
and has no `default`. The typed `invoke` takes the parent's view instead: a parent may leave
out an input that has a `default` or says `"required": false`, and must pass only a required
input without a default.

## Project-wide type generation

```sh
bunx pbuilder-codegen                         # nearest project-builder.json, walking upward
bunx pbuilder-codegen --project ./workspace   # exactly this directory's project-builder.json
bunx pbuilder-codegen ./schematics/hello      # existing single-directory mode
```

Project mode processes **all collections**, not only `default`. The first marker found
owns discovery: malformed, unreadable, directory-shaped, or dangling markers fail without
falling back to a parent. Missing configuration or malformed top-level configuration fails
before generation. Absent or empty `collections` succeeds with zero work. A configuration
symlink does not transfer write authority to its target's directory.

Two registration forms are supported:

```json
{
  "collections": {
    "local": { "hello": { "path": "./schematics/hello" }, "check": { "path": "./schematics/check", "role": "evaluation" } },
    "shared": { "path": "./schematics/collection.json" }
  }
}
```

Both `path` values are relative to the selected project root (absolute filesystem paths
are also accepted, subject to write containment). A direct directory must contain exactly
one regular `factory.ts` or `factory.js`. The collection manifest uses:

```json
{
  "schematics": {
    "widget": { "factory": "./dist/widget.js#createWidget" }
  }
}
```

Manifest module paths are relative to the manifest's directory. An explicit export is
required: split at the **last `#`**, with a nonempty module path and an identifier-shaped
export (`default` is valid). Factories are never imported or executed, and exports are
not inspected. Compiled pointers use `schema.json` beside the actual compiled module,
not an inferred source directory. JSON configuration and manifests tolerate a leading BOM.
Inline-input registrations have no file target and fail individually; conflicting direct
and inline names also fail. Package lookup, extension inference, inheritance, URL decoding,
and recursive discovery of unregistered schematics are not supported.

Each authorized destination receives the existing fixed `schema.generated.ts`. Canonical
directory aliases are deduplicated, including failed generation attempts; distinct hardlinked
filenames are not. Output links are refused, not treated as aliases. Both the canonical
directory and output must stay inside the selected canonical project root. Positional mode
retains its existing cwd/package-root authorization and messages.

Independent entries continue after failures. Warnings go to stderr; stdout reports:

```text
pbuilder-codegen: generated 3, failed 1, duplicates 2
```

Exit status is `1` if any entry failed, otherwise `0` (including zero work). Unresolved or
refused registrations count individually; a duplicate of an attempted destination only
increments `duplicates`. Validation failures preserve prior generated output. This is not
a transaction: successful files remain changed if another entry fails.

Project mode also writes `invoke.generated.ts` next to `project-builder.json`. It adds every
registered schematic to the `InvokeRegistry` interface of `@pbuilder/sdk/commons`, under the
name an `invoke` uses, `"<collection>:<schematic>"`, with its `input` and `result` types. A
schematic that declares no Result has `result: undefined`. `invoke` reads the registry: for a
listed name, wrong inputs or a wrong use of the Result fail to compile, and any other name stays
untyped. A schematic registered under two
names gets both keys. The file is rewritten only when every entry succeeds, so a failed run
keeps the previous registry, and it gets the same output-link and containment refusals as
`schema.generated.ts`. Collections from other libraries are not typed yet. A collection or
schematic name that is empty or contains `:` fails its entry: a qualified name holds exactly one
`:`, so the engine cannot invoke it. Two entries may share a directory only with the same role;
a second entry with another role fails and names the first, so one directory keeps one Result type.

`pbuilder-codegen` does not format its output in the project's style, so a formatter such as
Prettier may rewrite `schema.generated.ts` and `invoke.generated.ts`, and `prettier --check` may
report them. Each codegen run writes the files again, which undoes any reformatting. Leave them
to the generator and list them in the formatter's ignore file, for example `.prettierignore`:

```text
**/schema.generated.ts
invoke.generated.ts
```

New JSON reads reject static nonregular inputs. Linux/macOS retain descriptor-bound output
leaf checks; other platforms retain the existing writer after project-mode leaf validation.
These checks do not promise protection against parent-directory substitution races or a
universal filesystem sandbox. Native Windows and packaged-distribution verification remain
separate from source-test evidence.

Registration fixtures follow the observed CLI **v0.9.5** contract at
`e1280b4486d24ca0eb458471f26b0226523ae774`. That access-controlled compatibility evidence
is not a public configuration specification or a guarantee about future CLI versions;
older optional-export pointer examples do not describe this project-mode contract.

# The schemas of the Manifest and the Collection definition

The package publishes three JSON Schemas under `schemas/`. They help an editor check a file as you
type. They do not decide what a workspace accepts: the CLI still validates at registration.

| File | Describes |
|---|---|
| `schemas/project-builder.schema.json` | The Manifest, `project-builder.json`. |
| `schemas/collection.schema.json` | A `collection.json`, the Collection definition of one collection. |
| `schemas/schematic-input.schema.json` | The `schema.json` of a schematic. |

## Pointing a file at its schema

`builder init` writes `$schema` in the Manifest, and `builder new collection` writes it in a new
`collection.json`. A `$schema` that is already there is kept. You can add it by hand:

```json
{ "$schema": "./node_modules/@pbuilder/sdk/schemas/collection.schema.json", "schematics": {} }
```

## One definition for both modes

The shape of a Collection definition is written once, as `$defs/collectionDefinition` in the
Manifest schema. A collection in inline mode uses it inside `project-builder.json`, and
`collection.schema.json` is a single `$ref` to it, so a `collection.json` and an inline
collection accept the same keys.

At collection level:

| Key | Holds |
|---|---|
| `settings` | `dialects` (settings that change how a dialect reads a file, under the dialect's name) and `astCache`, keyed by role (`evaluation`, `generator`), each `{ "limit": <positive integer or "unbounded"> }`. |
| `schematics` | The schematics of the collection, by name. |
| `$schema` | The path of the schema of a `collection.json`. |
| `version` | The format version at the root of a `collection.json`. The CLI writes the integer `1`, and a string is accepted too. |

In a schematic entry:

| Key | Holds |
|---|---|
| `factory` | The factory file, in inline mode and in a `collection.json`. |
| `path` | The schematic directory, in path mode. |
| `inputs` | An object, written by the CLI in every inline entry. |
| `role` | `generator` (the default), `setup`, `teardown` or `evaluation`. |
| `verifiedBy` | Qualified names (`collection:schematic`) of the evaluators that verify a generator. |
| `title`, `jobs`, `keywords`, `description` | Selection metadata. `title`, each job and each keyword are non-empty strings. |
| `hidden`, `private` | Visibility flags. |
| `settings` | `dialects`, and `astCache` as a plain `{ "limit": ... }`, because a schematic has one role. |
| `requires` | What the schematic requires of a dialect: dialect names, each with a list of capabilities, for example `{ "typescript": ["types"] }`. |

In the Manifest, a collection also holds its `alias` and its path-mode entries next to these keys.
A path-mode entry is a schematic name whose value has a `path`.

## The definition is closed

The collection and each schematic entry set `additionalProperties: false`, so an editor flags a
key that no rule gives them, such as `requiers` for `requires`. The CLI keeps an unknown key and
raises `warn_collection_definition_unknown_key` once for it; registration goes on.

The schema checks shape only. It does not know the dialects of a workspace, so a `requires` that
names an unknown dialect is valid against the schema and the CLI refuses it at registration.

Every key the CLI writes is in the definition: `inputs`, the object it writes in each inline
entry, and `version`, which the CLI writes at the root of a `collection.json`. The definition
is shared, so an inline collection accepts `version` too.

## Shared fixtures

`conformance/collection-definitions/` holds the Collection definitions that the SDK suite and the
CLI suite both read, so a key added on one side only makes a fixture fail. See
[the fixtures](../../conformance/collection-definitions/README.md) for the format.

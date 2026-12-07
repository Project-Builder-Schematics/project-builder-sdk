# SDK built-in schematics: discovery contract

The SDK ships schematics that produce the boilerplate of an environment (CA-27). The CLI finds
them through the `package.json` of the SDK root it resolves (R-3). This file is the contract the
CLI reads.

## `package.json` fields

```json
{
  "pbuilder": {
    "environment": "js",
    "builtins": {
      "environment": "./dist/builtins/environment"
    }
  }
}
```

- `pbuilder.environment` is the id of the environment this SDK provides. `js` is the JavaScript
  environment.
- `pbuilder.builtins` maps a built-in name to a directory, relative to the SDK root.
- Each directory holds `factory.js`, whose default export is the factory, and `schema.json`,
  the inputs of the factory in the usual wrapped shape.

A built-in is not in `dist/runner-manifest.json`: the runner never loads it. It is not in any
Manifest, so it is never selectable, and `builder execute` refuses it.

## The `environment` built-in

The CLI runs it with the usual runner against the workspace root. Inputs (all optional except
where noted):

| Input | Default | Meaning |
|---|---|---|
| `name` | workspace `package.json` `name` + `-schematics`; required when that `package.json` declares no name | Package name |
| `directory` | `library` | Library folder, relative to the workspace root |
| `registry` | `github` | `npm`, `github`, `codeartifact` or `custom` |
| `domain`, `domainOwner`, `region`, `repository` | none | Required when `registry` is `codeartifact` |
| `url` | none | Required when `registry` is `custom` |

It writes, in the library folder: `package.json`, `tsconfig.json`, `.gitignore` and, except for
`codeartifact`, `.npmrc`. It never writes a Manifest and never reads or edits the bundler
configuration of the project. A missing or invalid input (`name` against npm's name rules, `url` as an http(s) URL without
credentials, query or hash, the CodeArtifact inputs as `[\w.-]+`) fails the run with a message naming
the input, never its value.

## The build bin

`bin.pbuilder-build` of the SDK `package.json` is the production build step (CA-28). The `build`
script of the library folder runs it after `tsc`. See
[Publishing a library](../guides/publishing-a-library.md).

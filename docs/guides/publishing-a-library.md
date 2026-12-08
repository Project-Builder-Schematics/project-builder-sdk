# Publishing a library

A library is a workspace's schematics wrapped in a package. The wrapper lives in a library
folder (`library/` by default) that holds the package's `package.json`, its TypeScript build
and its registry configuration. The Manifest (`project-builder.json`) stays at the workspace
root.

The CLI creates the folder by running the SDK's `environment` built-in; its inputs and the
discovery contract are in [SDK built-in schematics](../contracts/SDK-BUILTIN-SCHEMATICS-CONTRACT.md).

## What the folder holds

| File | Purpose |
|---|---|
| `package.json` | Name, `version` `0.0.0`, the scripts below, `publishConfig`, a `pbuilder.manifest` reference to the root Manifest, and `@pbuilder/sdk` as dev and peer dependency |
| `tsconfig.json` | Compiles `../schematics/**/*.ts` into `dist/` with `tsc`, always as ES modules (`module: "ES2022"`), whatever `type` the workspace `package.json` declares |
| `.npmrc` | The registry and the token, read from `${NPM_TOKEN}` (never a literal) |
| `.gitignore` | `dist`, `node_modules` and the generated `project-builder.json` |

The inputs `url`, `name`, `domain`, `domainOwner`, `region` and `repository` are validated: `url`
must be an http(s) URL without credentials, query or hash, and the others take only the characters
npm and AWS allow. A refused input never echoes its value.

The compiler is always `tsc`. The SDK never detects the bundler the project already uses and
never changes its configuration. If your collections live outside `schematics/`, widen the
`include` of `tsconfig.json`.

## Scripts

| Script | Runs |
|---|---|
| `build` | `tsc -p tsconfig.json && pbuilder-build` |
| `prepublishOnly` | `npm run build` |
| `release` | `npm publish` (for `codeartifact`: `npm run login && npm publish`) |
| `login` | `aws codeartifact login --tool npm ...` (`codeartifact` only; a token lasts at most 12 hours) |

Publish with `npm run release`, not `npm publish` alone for CodeArtifact, so the login runs first.

## Registries

| `registry` | Target | `.npmrc` |
|---|---|---|
| `github` (default) | GitHub Packages | `@scope:registry=...` when the name is scoped, and `//npm.pkg.github.com/:_authToken=${NPM_TOKEN}` |
| `npm` | npmjs, public access | `//registry.npmjs.org/:_authToken=${NPM_TOKEN}` |
| `custom` | the `url` input | the token line for that host |
| `codeartifact` | AWS CodeArtifact | none; `login` configures npm |

Export `NPM_TOKEN` before publishing.

## `pbuilder-build`

Run it from the library folder (the `build` script does):

```sh
pbuilder-build
```

It reads the Manifest named by `pbuilder.manifest` in `package.json` and writes
`project-builder.json` in the library folder:

- keeps `version`, `$schema`, `collections`, `dialects` and `externals`;
- removes `settings.schematicCollections`, `settings.dialects`, `settings.overrides`,
  `glob.exclude` and `sdk.root`, and any `settings`, `glob` or `sdk` object that ends up empty.
  The dialect settings a library gives its schematics travel in its Collection definitions, which
  the package keeps;
- rebases the `path` of every collection to `./dist/<path>`, and copies the files `tsc` does not
  emit (`collection.json`, `schema.json`, templates; everything that is not `.ts`) next to the
  compiled code. Dotfiles and dot-directories (`.env`, `.npmrc`, `.secret/`) are never copied, and
  a symlink that leaves the workspace is refused. Factory pointers in a copied `collection.json` change from `.ts#` to `.js#`;
- never changes the workspace Manifest and never contacts a registry.

It exits 1 with `pbuilder-build: <reason>` when `pbuilder.manifest` is missing, when a collection
path leaves the workspace or names it whole, or when the package Manifest would overwrite the workspace one.

Local dialect paths are copied as they are and are not compiled.

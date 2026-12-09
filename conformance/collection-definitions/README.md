# Collection definition fixtures

The shared fixtures of the Collection definition schema (CA-53). The SDK owns them. The SDK suite
validates each one against the schema, and the CLI suite reads the same files and runs them
through registration, so the two cannot drift. They are unrelated to the runner fixtures in the
sibling directories of `conformance/`, which `corpus.json` lists.

## Format

- `<name>.json` is one Collection definition: the content of a `collection.json`, and the value
  of an inline collection in the Manifest. A fixture is named by its file without the extension.
- `index.json` lists every fixture with what the CLI does with it:

  ```json
  { "fixtures": { "minimal-entry": { "cli": "accepts" } } }
  ```

  | `cli` | Registration | Against the schema |
  |---|---|---|
  | `accepts` | Succeeds with no `warn_collection_definition_unknown_key` | Valid |
  | `warns` | Succeeds and raises `warn_collection_definition_unknown_key` | Invalid |
  | `refuses` | Fails | Invalid |

A fixture that the CLI refuses for a reason other than its shape, such as an unknown dialect, is
not in the set. The files use the same names in the CLI suite as in the SDK suite, with the
collection named `app` when a fixture is registered inline.

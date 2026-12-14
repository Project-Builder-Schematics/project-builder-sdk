# The Go dialect

`@pbuilder/sdk/go` reads `.go` files through queries. It is built for evaluation schematics that
check a Go codebase: which calls a file makes and with what arguments, which packages it imports,
which structs, interfaces, functions and methods it declares. This release ships the queries. The
ops that edit a Go file are not available yet.

```ts
import * as go from "@pbuilder/sdk/go";

// internal/hash/hash.go:
// package hash
//
// import "crypto/md5"
//
// func Sum(b []byte) []byte {
// 	h := md5.New()
// 	h.Write(b)
// 	return h.Sum(nil)
// }
export const run = async () => {
  const uses = await go.find("internal/hash/hash.go").calls("md5.New");
  // -> [{ callee: "md5.New", line: 6, column: 7, args: [] }]
};
```

## Files

`find` accepts a path whose file name ends in `.go` and has a stem before it. Every other path,
`go.mod` and `go.sum` included, throws synchronously with the `dialect operation failed: ` prefix,
before any query runs. A file that is not valid Go syntax fails the factory with
`could not parse "<path>"` and is left as it is, and so does a non-empty file without a package
clause. A compile error that is not a syntax error, such as an unknown type or an unused import,
does not: the dialect sees only its file and has no compiler behind it.

The parser is [tree-sitter-go](https://github.com/tree-sitter/tree-sitter-go) 0.25.0, compiled to
WebAssembly and run by `web-tree-sitter`, so the SDK ships no native binary.

## Queries

Three queries read a file and leave it as it is: `calls(callee?)` the calls and the conversions
written like calls, `getImports()` the imports, and `getDeclarations()` the structs, interfaces,
functions and methods declared at the top level. See [reading Go with queries](./go-queries.md)
for the shapes and their limits.

## Ops

The ops that add imports, struct fields, functions and methods are not part of this release.

## The escape hatch: `.modify(fn)`

`.modify(fn)` hands `fn` the live `GoDocument`, whose `text` you may replace.
`withTree(text, fn)` parses `text` with the dialect's parser, runs `fn` over the root node and
frees the tree when `fn` returns or throws. Have `fn` return plain data such as offsets or
strings, since a node is unusable once the tree is freed. `isValidGo(text)` is true when `text`
parses with no syntax error and has a package clause.

```ts
await go.find("main.go").modify((doc) => {
  const [start, end] = go.withTree(doc.text, (root) => {
    const name = root.descendantsOfType("identifier").find((node) => node.text === "old")!;
    return [name.startIndex, name.endIndex];
  });
  doc.text = doc.text.slice(0, start) + "renamed" + doc.text.slice(end);
});
```

`.inspect(fn)` reads the document without editing it, and `withTree` queries it the same way:

```ts
const specs = await go.find("main.go").inspect((doc) =>
  go.withTree(doc.text, (root) => root.descendantsOfType("import_spec").map((node) => node!.text))
);
```

For what `withTree` does not cover, such as reparsing an edited tree, build a parser from
`astLibrary` (`web-tree-sitter`) and the exported `language`, and free each tree with `delete()`.

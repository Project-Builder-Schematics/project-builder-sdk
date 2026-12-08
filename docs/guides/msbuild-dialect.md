# The MSBuild dialect

`@pbuilder/sdk/msbuild` edits the XML files of a .NET build. It is built for schematics that
scaffold several projects and wire them together, such as the layers of a hexagonal solution:
its ops add a project reference or add a project to a `.slnx` solution, and leave every other
byte of the file alone. It edits the
XML text itself and never runs the `dotnet` CLI.

```ts
import * as msbuild from "@pbuilder/sdk/msbuild";

// src/Shop.Infrastructure/Shop.Infrastructure.csproj:
// <Project Sdk="Microsoft.NET.Sdk">
//   <PropertyGroup>
//     <TargetFramework>net10.0</TargetFramework>
//   </PropertyGroup>
// </Project>
export const run = async () => {
  await msbuild
    .find("src/Shop.Infrastructure/Shop.Infrastructure.csproj")
    .addProjectReference("../Shop.Application/Shop.Application.csproj")
    .addProjectReference("../Shop.Domain/Shop.Domain.csproj");
};
```

Ops chained on one handle coalesce into one pending directive for the file.

## Files

`find` accepts a path whose file name ends in `.csproj`, `.props`, `.targets` or `.slnx` and has
a stem before that extension (`Directory.Build.props`, `Shop.slnx`). Every other path throws
synchronously with the `dialect operation failed: ` prefix, before any op runs. That includes the
classic `.sln` solution format, which is not XML; use `.slnx`.

A file that is not well-formed XML fails the factory with `could not parse "<path>"` and is left
as it is.

## Placement

The placement of `addProject` in a solution is described under its op below.

- A reference goes after the last `ProjectReference` of the first `ItemGroup` without a
  `Condition` that holds one.
- When there is none, a new `ItemGroup` holding it goes after the last child element of
  `Project`, after a blank line. An empty `Project` gets it as its first child, and a
  self-closing `<Project />` is opened to hold it.
- A new element takes the indentation of its siblings, or one unit deeper than its parent when
  it has none. The unit is the first indentation step the file shows between an element and its
  parent, two spaces when the file shows none. The dialect never reads `.editorconfig`.
- A new line uses the file's line ending (`\r\n` when the file has one, else `\n`).

## Named ops

### `addProjectReference(path)`

Adds `<ProjectReference Include="path" />` to a file whose root element is `Project`. `path` is
a relative path whose file name ends in `proj` (`.csproj`, `.fsproj`, `.vbproj`, `.proj`),
written with the separators you give. A reference to the same path anywhere in the file,
comparing `/` and `\` as one separator, leaves the file as it is, so a second run changes
nothing.

```ts
msbuild.find("src/Shop.Api/Shop.Api.csproj").addProjectReference("../Shop.Infrastructure/Shop.Infrastructure.csproj");
// <ItemGroup>
//   <ProjectReference Include="..\Shop.Application\Shop.Application.csproj" />
//   <ProjectReference Include="../Shop.Infrastructure/Shop.Infrastructure.csproj" />
// </ItemGroup>
```

### `addProject(path, { folder? })`

Adds `<Project Path="path" />` to a `.slnx` file, whose root element is `Solution`. `path`
follows the same rules as for `addProjectReference`.

- **Without `folder`**, the project goes after the last `Project` child of `Solution`, or after
  its last child when it has none.
- **With `folder`**, a solution folder name, `/` followed by one or more non-empty segments that
  each end in `/` (`/src/`, `/src/Core/`), the project goes after the last `Project` of the `Folder` child of `Solution`
  whose `Name` is that name, or as its last child when it has none. When there is no such
  `Folder`, a new one holding the project goes after the last `Folder` child of `Solution`, or as
  its first child when it has none. Only the named folder is created, never its parents, and the
  folder is never inferred from `path`.

A project of the same path, comparing `/` and `\` as one separator, leaves the file as it is when
it already sits where the op would put it.

```ts
msbuild.find("Shop.slnx").addProject("src/Shop.Api/Shop.Api.csproj", { folder: "/src/" });
// <Solution>
//   <Folder Name="/src/">
//     <Project Path="src/Shop.Domain/Shop.Domain.csproj" />
//     <Project Path="src/Shop.Api/Shop.Api.csproj" />
//   </Folder>
// </Solution>
```

## Queries

A query reads the file and returns plain data. It never changes the file, so it emits no
directive, and its result is the same after a JSON round trip. Each entry has a 1-based `line` and
`column` for the `<` that starts the element. Attribute values come back as written, with XML
entities decoded, so `..\Core\Core.csproj` keeps its backslashes. Entries follow document order,
and a query returns `[]` when nothing matches, when the root element is not the one it reads, or
when the file is empty. An element without the attribute a query needs (`Include` or `Path`) is
left out.

### `getProjectReferences()`

Lists every `ProjectReference` of a file whose root element is `Project`, wherever it sits. Use it
to check which projects a project depends on, for example before `addProjectReference`.

```ts
// App.csproj:
// <Project Sdk="Microsoft.NET.Sdk">
//   <ItemGroup>
//     <ProjectReference Include="..\Core\Core.csproj" />
//   </ItemGroup>
// </Project>
const refs = await msbuild.find("App.csproj").getProjectReferences();
// [{ path: "..\\Core\\Core.csproj", conditional: false, line: 3, column: 5 }]
```

Returns `{ path, conditional, line, column }[]`. `path` is the `Include` attribute, and
`conditional` is `true` when the element or the `ItemGroup` that holds it has a `Condition`
attribute. A `Condition` on any other ancestor, such as a `Choose` branch, is not read.

### `getPackageReferences()`

Lists every `PackageReference` of a file whose root element is `Project`. Use it to check the
packages a project depends on and their versions.

```ts
// <ItemGroup>
//   <PackageReference Include="Newtonsoft.Json" Version="13.0.1" />
//   <PackageReference Include="Serilog" />
// </ItemGroup>
const packages = await msbuild.find("App.csproj").getPackageReferences();
// [{ name: "Newtonsoft.Json", version: "13.0.1", conditional: false, line: 2, column: 3 },
//  { name: "Serilog", conditional: false, line: 3, column: 3 }]
```

Returns `{ name, version?, conditional, line, column }[]`. `name` is the `Include` attribute.
`version` is the `Version` attribute, or the trimmed text of a `Version` child element, and is
absent when the reference has neither, as with central package management. The query reads the
reference itself and never `Directory.Packages.props`. `conditional` follows
`getProjectReferences()`.

### `getProjects()`

Lists every `Project` of a `.slnx` file whose root element is `Solution`. Use it to check which
projects a solution holds and in which solution folder.

```ts
// App.slnx:
// <Solution>
//   <Project Path="src/App/App.csproj" />
//   <Folder Name="/tests/">
//     <Project Path="tests/App.Tests/App.Tests.csproj" />
//   </Folder>
// </Solution>
const projects = await msbuild.find("App.slnx").getProjects();
// [{ path: "src/App/App.csproj", line: 2, column: 3 },
//  { path: "tests/App.Tests/App.Tests.csproj", folder: "/tests/", line: 4, column: 5 }]
```

Returns `{ path, folder?, line, column }[]`. `path` is the `Path` attribute and `folder` is the
`Name` of the nearest enclosing `Folder`, absent for a project outside any folder. A file whose
root element is not `Solution`, such as a `.csproj`, returns `[]`.

## Rejections

Every rejection throws before the file changes, with the `dialect operation failed: ` prefix and
the op's name:

- a `path` that is not a string, is absolute (`/src/A.csproj`, `C:\A.csproj`), or whose file
  name does not end in `proj`;
- for `addProjectReference`, a file whose root element is not `Project`, such as a `.slnx`
  `<Solution>`, or an empty file;
- for `addProject`, a file whose root element is not `Solution`, or an empty file; a `folder`
  that is not a solution folder name, `/` and `/src//` included, or an option other than `folder`; and a project of the
  same path that already sits anywhere else in the solution.

## Format preservation

A file no op touched prints byte-identical. An edited file changes only the inserted range: the
XML declaration, comments, attribute quotes, blank lines, whitespace, a UTF-8 BOM and the final
newline stay as they are. The value written into `Include` is escaped (`&`, `<`, `>`, `"`), so
it can never become markup.

## The escape hatch: `.modify(fn)`

`.modify(fn)` hands `fn` the live `MsbuildDocument`, whose `text` is the file without its BOM.
Replace `text` for anything the op does not cover. `astLibrary` is the
[`saxes`](https://github.com/lddubeau/saxes) package the dialect parses with; with
`{ position: true }`, its `position` after an `opentag` or `closetag` event is the offset just
past the tag's `>`:

```ts
import * as msbuild from "@pbuilder/sdk/msbuild";

await msbuild.find("Shop.Api.csproj").modify((doc) => {
  const parser = new msbuild.astLibrary.SaxesParser({ position: true });
  let start: number | undefined;
  parser.on("opentag", (node) => {
    if (node.name === "Nullable") start = parser.position;
  });
  parser.on("closetag", (node) => {
    if (node.name === "Nullable" && start !== undefined) {
      const end = doc.text.lastIndexOf("<", parser.position - 1);
      doc.text = `${doc.text.slice(0, start)}enable${doc.text.slice(end)}`;
    }
  });
  parser.write(doc.text).close();
});
```

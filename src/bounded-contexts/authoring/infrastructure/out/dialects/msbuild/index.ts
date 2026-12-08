import { defineDialect, defineOpPack, query, withOps, type GlobOptions, type Handle, type Query } from "../../../../domain/services/define-dialect.ts";
import { parse, print, type MsbuildDocument } from "./ast.ts";
import { addProject, addProjectReference, type ProjectOptions } from "./ops.ts";
import { getPackageReferences, getProjectReferences, getProjects } from "./queries.ts";

export * as astLibrary from "saxes";
export type { MsbuildDocument, ProjectOptions };
export type { PackageReferenceEntry, ProjectReferenceEntry, SolutionProjectEntry } from "./queries.ts";

type MsbuildOps = {
  addProjectReference: (ast: MsbuildDocument, path: string) => void;
  addProject: (ast: MsbuildDocument, path: string, options?: ProjectOptions) => void;
  getProjectReferences: Query<MsbuildDocument, [], ReturnType<typeof getProjectReferences>>;
  getPackageReferences: Query<MsbuildDocument, [], ReturnType<typeof getPackageReferences>>;
  getProjects: Query<MsbuildDocument, [], ReturnType<typeof getProjects>>;
};

const opsPack = defineOpPack<MsbuildDocument, MsbuildOps>({
  addProjectReference,
  addProject,
  getProjectReferences: query(getProjectReferences),
  getPackageReferences: query(getPackageReferences),
  getProjects: query(getProjects),
});

const msbuildDialect = withOps(
  defineDialect({ extensions: [".csproj", ".props", ".targets", ".slnx"], ast: { parse, print }, ops: {} }),
  opsPack
);

/**
 * Opens a `.csproj`, `.props`, `.targets` or `.slnx` file. `addProjectReference(path)` edits a
 * file whose root element is `Project`; `addProject(path, { folder? })` adds a project to a `.slnx`
 * `<Solution>`, in the solution folder `folder` (such as `/src/`) when given. The
 * dialect edits the XML text and changes only the bytes it must: the XML declaration, comments,
 * attribute quotes, indentation, line endings, a BOM, and the final newline survive. The classic
 * `.sln` format and any other extension throw synchronously with the `dialect operation failed: `
 * prefix, and a file that is not well-formed XML fails the factory. `.modify(fn)` hands `fn` the
 * live `MsbuildDocument`; edit its `text`, reading offsets with `astLibrary` (`saxes`), for
 * anything the op does not cover.
 *
 * @example
 * import * as msbuild from "@pbuilder/sdk/msbuild";
 *
 * // Shop.Infrastructure.csproj before:
 * // <Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n    <TargetFramework>net10.0</TargetFramework>\n  </PropertyGroup>\n</Project>\n
 * export const run = async () => {
 *   await msbuild
 *     .find("src/Shop.Infrastructure/Shop.Infrastructure.csproj")
 *     .addProjectReference("../Shop.Application/Shop.Application.csproj");
 * };
 * // -> <Project Sdk="Microsoft.NET.Sdk">
 * // ->   <PropertyGroup>
 * // ->     <TargetFramework>net10.0</TargetFramework>
 * // ->   </PropertyGroup>
 * // ->
 * // ->   <ItemGroup>
 * // ->     <ProjectReference Include="../Shop.Application/Shop.Application.csproj" />
 * // ->   </ItemGroup>
 * // -> </Project>
 *
 * @example
 * import * as msbuild from "@pbuilder/sdk/msbuild";
 *
 * // Shop.slnx before:
 * // <Solution>\n</Solution>\n
 * export const run = async () => {
 *   await msbuild.find("Shop.slnx").addProject("src/Shop.Api/Shop.Api.csproj", { folder: "/src/" });
 * };
 * // -> <Solution>
 * // ->   <Folder Name="/src/">
 * // ->     <Project Path="src/Shop.Api/Shop.Api.csproj" />
 * // ->   </Folder>
 * // -> </Solution>
 */
export function find(path: string): Handle<"found", MsbuildDocument, MsbuildOps> {
  return msbuildDialect.find(path);
}

/**
 * Opens every file `pattern` matches that this dialect edits, ordered by path; a file of any
 * other extension is left out without an error (A-132). Resolves `[]` when none matches. The
 * pattern syntax and `ignore` are commons `glob`'s, and it sees the run as `find` does.
 *
 * @example
 * import * as msbuild from "@pbuilder/sdk/msbuild";
 *
 * export const run = async () => {
 *   for (const file of await msbuild.glob("**\/*.csproj")) await file.read();
 * };
 */
export function glob(pattern: string, options?: GlobOptions): Promise<Handle<"found", MsbuildDocument, MsbuildOps>[]> {
  return msbuildDialect.glob(pattern, options);
}

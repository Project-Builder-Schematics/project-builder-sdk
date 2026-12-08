import { describe, it, expect } from "bun:test";
import { parse, print } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/msbuild/ast.ts";
import {
  getPackageReferences,
  getProjectReferences,
  getProjects,
} from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/msbuild/queries.ts";

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));

describe("getProjectReferences (A-155)", () => {
  it("returns each project reference", () => {
    const source = '<Project Sdk="Microsoft.NET.Sdk">\n  <ItemGroup>\n    <ProjectReference Include="..\\Core\\Core.csproj" />\n  </ItemGroup>\n</Project>';
    const found = getProjectReferences(parse(source));
    expect(found).toEqual([{ path: "..\\Core\\Core.csproj", conditional: false, line: 3, column: 5 }]);
    expect(json(found)).toEqual(found);
  });

  it("marks a reference conditional on its own Condition or on its ItemGroup's", () => {
    const source = [
      "<Project>",
      "  <ItemGroup>",
      '    <ProjectReference Include="a.csproj" Condition="Exists(\'a\')" />',
      '    <ProjectReference Include="b.csproj" />',
      "  </ItemGroup>",
      '  <ItemGroup Condition="\'$(X)\' == \'1\'">',
      '    <ProjectReference Include="c.csproj" />',
      "  </ItemGroup>",
      "</Project>",
    ].join("\n");
    expect(getProjectReferences(parse(source)).map((r) => [r.path, r.conditional, r.line])).toEqual([
      ["a.csproj", true, 3],
      ["b.csproj", false, 4],
      ["c.csproj", true, 7],
    ]);
  });

  it("counts columns from the start of the line and lines across CRLF", () => {
    const source = '<Project>\r\n\t<ItemGroup>\r\n\t\t<ProjectReference Include="a.csproj" />\r\n\t</ItemGroup>\r\n</Project>';
    expect(getProjectReferences(parse(source))).toEqual([{ path: "a.csproj", conditional: false, line: 3, column: 3 }]);
  });

  it("returns [] for a root that is not Project, for no references, and for an empty file", () => {
    expect(getProjectReferences(parse('<Solution><Project Path="a.csproj" /></Solution>'))).toEqual([]);
    expect(getProjectReferences(parse("<Project />"))).toEqual([]);
    expect(getProjectReferences(parse(""))).toEqual([]);
  });

  it("leaves the document unchanged", () => {
    const source = '<Project>\n  <ItemGroup>\n    <ProjectReference Include="a.csproj" />\n  </ItemGroup>\n</Project>\n';
    const doc = parse(source);
    getProjectReferences(doc);
    expect(print(doc)).toBe(source);
  });
});

describe("getPackageReferences (A-156)", () => {
  const SOURCE = [
    '<Project Sdk="Microsoft.NET.Sdk">',
    "  <ItemGroup>",
    '    <ProjectReference Include="..\\Core\\Core.csproj" />',
    '    <PackageReference Include="Newtonsoft.Json" Version="13.0.1" />',
    "  </ItemGroup>",
    `  <ItemGroup Condition="'$(Configuration)' == 'Debug'">`,
    '    <PackageReference Include="Serilog" Version="3.1.1" />',
    "  </ItemGroup>",
    "</Project>",
  ].join("\n");

  it("returns each package reference with its version", () => {
    const found = getPackageReferences(parse(SOURCE));
    expect(found).toEqual([
      { name: "Newtonsoft.Json", version: "13.0.1", conditional: false, line: 4, column: 5 },
      { name: "Serilog", version: "3.1.1", conditional: true, line: 7, column: 5 },
    ]);
    expect(json(found)).toEqual(found);
  });

  it("reads the version from a Version child element", () => {
    const source = '<Project>\n  <ItemGroup>\n    <PackageReference Include="Serilog">\n      <Version>3.1.1</Version>\n    </PackageReference>\n  </ItemGroup>\n</Project>';
    expect(getPackageReferences(parse(source))).toEqual([{ name: "Serilog", version: "3.1.1", conditional: false, line: 3, column: 5 }]);
  });

  it("omits version for a central-package-management reference", () => {
    const found = getPackageReferences(parse('<Project>\n  <ItemGroup>\n    <PackageReference Include="Serilog" />\n  </ItemGroup>\n</Project>'));
    expect(found).toEqual([{ name: "Serilog", conditional: false, line: 3, column: 5 }]);
    expect(Object.keys(found[0]!)).not.toContain("version");
  });

  it("marks a reference conditional on its own Condition", () => {
    const found = getPackageReferences(parse('<Project><ItemGroup><PackageReference Include="A" Version="1" Condition="true" /></ItemGroup></Project>'));
    expect(found.map((r) => r.conditional)).toEqual([true]);
  });

  it("returns [] for a root that is not Project and for an empty file", () => {
    expect(getPackageReferences(parse("<Solution />"))).toEqual([]);
    expect(getPackageReferences(parse(""))).toEqual([]);
  });

  it("leaves the document unchanged", () => {
    const doc = parse(SOURCE);
    getPackageReferences(doc);
    expect(print(doc)).toBe(SOURCE);
  });
});

describe("getProjects (A-157)", () => {
  const SOLUTION = [
    "<Solution>",
    '  <Project Path="src/App/App.csproj" />',
    '  <Folder Name="/tests/">',
    '    <Project Path="tests/App.Tests/App.Tests.csproj" />',
    "  </Folder>",
    "</Solution>",
  ].join("\n");

  it("returns each project with its folder", () => {
    const found = getProjects(parse(SOLUTION));
    expect(found).toEqual([
      { path: "src/App/App.csproj", line: 2, column: 3 },
      { path: "tests/App.Tests/App.Tests.csproj", folder: "/tests/", line: 4, column: 5 },
    ]);
    expect(Object.keys(found[0]!)).not.toContain("folder");
    expect(json(found)).toEqual(found);
  });

  it("returns [] for a root that is not Solution and for an empty file", () => {
    expect(getProjects(parse('<Project><ProjectReference Include="a.csproj" /></Project>'))).toEqual([]);
    expect(getProjects(parse(""))).toEqual([]);
  });

  it("leaves the document unchanged", () => {
    const doc = parse(SOLUTION);
    getProjects(doc);
    expect(print(doc)).toBe(SOLUTION);
  });
});

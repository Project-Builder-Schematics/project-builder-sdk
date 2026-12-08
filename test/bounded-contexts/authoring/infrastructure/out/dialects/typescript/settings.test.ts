// A-163, A-164, A-166: the reading settings of the TypeScript dialect, what they map to in the
// library, and the values the dialect reads from the tsconfig a setting names.
import { describe, expect, it } from "bun:test";
import { resolveSettings } from "../../../../../../../src/bounded-contexts/authoring/domain/services/dialect-settings.ts";
import { parse } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/typescript/ast.ts";
import { parse as parseTsx } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/react/ast.ts";
import { compilerOptionsOf, TYPESCRIPT_SETTINGS } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/typescript/settings.ts";

const WORKSPACE_TSCONFIG = { workspace: { typescript: { tsconfig: "tsconfig.json" } } };

function resolveWith(files: Record<string, string>, run = WORKSPACE_TSCONFIG, path = "src/a.ts") {
  return resolveSettings(TYPESCRIPT_SETTINGS, "typescript", run, path, async (file) => files[file]);
}

describe("the TypeScript settings schema (A-164, A-165)", () => {
  it("declares only reading settings, each with a default but the tsconfig", () => {
    const { schema } = TYPESCRIPT_SETTINGS;
    expect(Object.keys(schema)).toEqual(["jsx", "target", "tsconfig"]);
    expect(schema.jsx).toEqual({ values: ["preserve", "react", "react-native", "react-jsx", "react-jsxdev"], default: "preserve" });
    expect(schema.target?.default).toBe("esnext");
    expect(schema.tsconfig).toEqual({ type: "string", workspaceFile: true });
  });
});

describe("what the settings map to in the library", () => {
  it("maps jsx and target to the compiler options of the Project", () => {
    const file = parse("const x = 1;\n", { settings: { jsx: "react-jsx", target: "es2022" } });
    expect(file.getProject().getCompilerOptions()).toMatchObject({ jsx: 4, target: 9 });
    expect(file.getLanguageVersion()).toBe(9);
  });

  it("leaves the library defaults when a caller has no settings, as an op parsing a snippet does", () => {
    expect(compilerOptionsOf(undefined)).toEqual({});
    expect(parse("const x = 1;\n").getProject().getCompilerOptions().jsx).toBeUndefined();
  });

  it("reads a .tsx file with the settings of the TypeScript dialect (A-163)", () => {
    const file = parseTsx("const x = <div />;\n", { settings: { jsx: "react", target: "es5" } });
    expect(file.getProject().getCompilerOptions()).toMatchObject({ jsx: 2, target: 1 });
  });
});

describe("the syntax check reads a file with the settings it was parsed with", () => {
  const astral = "const 𠮷 = 1;\n";

  it("accepts under the defaults a file whose identifier needs a newer target", () => {
    expect(() => parse(astral, { settings: { target: "esnext" } })).not.toThrow();
  });

  it("rejects the same file under a target that cannot hold it", () => {
    expect(() => parse(astral, { settings: { target: "es5" } })).toThrow("syntactically invalid TypeScript source");
    expect(() => parseTsx(astral, { settings: { target: "es5" } })).toThrow("syntactically invalid JSX source");
  });

  it("builds no second Project: a .ts file's own parse diagnostics decide", () => {
    expect(() => parse("let = ;\n", { settings: {} })).toThrow();
  });
});

describe("the values the tsconfig gives (A-166)", () => {
  it("takes jsx and target from the file the setting names", async () => {
    const files = { "tsconfig.json": '{ "compilerOptions": { "jsx": "react-jsx", "target": "es2022" } }' };
    expect(await resolveWith(files)).toEqual({ jsx: "react-jsx", target: "es2022", tsconfig: "tsconfig.json" });
  });

  it("reads comments, trailing commas, and the case of a target", async () => {
    const files = { "tsconfig.json": '// base\n{ "compilerOptions": { "target": "ES2020", /* x */ "jsx": "Preserve", }, }' };
    expect(await resolveWith(files)).toMatchObject({ jsx: "preserve", target: "es2020" });
  });

  it("maps the alias ES6 to es2015", async () => {
    expect((await resolveWith({ "tsconfig.json": '{ "compilerOptions": { "target": "ES6" } }' })).target).toBe("es2015");
  });

  it("leaves the default for a value the schema does not allow", async () => {
    const files = { "tsconfig.json": '{ "compilerOptions": { "target": "es3", "jsx": "none" } }' };
    expect(await resolveWith(files)).toEqual({ jsx: "preserve", target: "esnext", tsconfig: "tsconfig.json" });
  });

  it("follows `extends` through the workspace, the nearest file winning", async () => {
    const files = {
      "tsconfig.json": '{ "extends": "./configs/base", "compilerOptions": { "target": "es2021" } }',
      "configs/base.json": '{ "extends": "./root.json", "compilerOptions": { "jsx": "react" } }',
      "configs/root.json": '{ "compilerOptions": { "jsx": "preserve", "target": "es5" } }',
    };
    expect(await resolveWith(files)).toMatchObject({ jsx: "react", target: "es2021" });
  });

  it("follows an `extends` that lists several files, the last winning", async () => {
    const files = {
      "tsconfig.json": '{ "extends": ["./a.json", "./b.json"] }',
      "a.json": '{ "compilerOptions": { "jsx": "react" } }',
      "b.json": '{ "compilerOptions": { "jsx": "react-native" } }',
    };
    expect((await resolveWith(files)).jsx).toBe("react-native");
  });

  it("does not leave the workspace, follow a package name, or loop", async () => {
    const files = {
      "tsconfig.json": '{ "extends": ["@company/config", "../outside.json", "./loop.json"] }',
      "../outside.json": '{ "compilerOptions": { "jsx": "react" } }',
      "loop.json": '{ "extends": "./tsconfig.json", "compilerOptions": { "target": "es2019" } }',
    };
    expect(await resolveWith(files)).toMatchObject({ jsx: "preserve", target: "es2019" });
  });

  it("gives the defaults for a file that does not parse as an object", async () => {
    expect(await resolveWith({ "tsconfig.json": "not json at all" })).toMatchObject({ jsx: "preserve", target: "esnext" });
  });

  it("lets an explicit jsx at any level win over the tsconfig", async () => {
    const files = { "tsconfig.json": '{ "compilerOptions": { "jsx": "react-jsx" } }' };
    const run = { ...WORKSPACE_TSCONFIG, schematic: { typescript: { jsx: "preserve" } } };
    expect((await resolveWith(files, run)).jsx).toBe("preserve");
  });
});

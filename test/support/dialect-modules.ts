import * as typescript from "../../src/dialects/typescript/index.ts";
import * as react from "../../src/dialects/react/index.ts";
import * as nestjs from "../../src/dialects/nestjs/index.ts";
import * as angular from "../../src/dialects/angular/index.ts";
import * as json from "../../src/dialects/json/index.ts";
import * as yaml from "../../src/dialects/yaml/index.ts";
import * as css from "../../src/dialects/css/index.ts";
import * as go from "../../src/dialects/go/index.ts";
import * as csharp from "../../src/dialects/csharp/index.ts";
import * as python from "../../src/dialects/python/index.ts";
import * as aspnet from "../../src/dialects/aspnet/index.ts";
import * as msbuild from "../../src/dialects/msbuild/index.ts";
import * as php from "../../src/dialects/php/index.ts";
import * as expectedAstLibrary from "ts-morph";
import * as jsoncParser from "jsonc-parser";
import * as yamlLibrary from "yaml";
import * as postcss from "postcss";
import * as webTreeSitter from "web-tree-sitter";
import * as saxes from "saxes";
import { defineDialect } from "../../src/bounded-contexts/authoring/domain/services/define-dialect.ts";
import { TYPESCRIPT_SETTINGS } from "../../src/bounded-contexts/authoring/infrastructure/out/dialects/typescript/settings.ts";
import { YAML_SETTINGS } from "../../src/bounded-contexts/authoring/infrastructure/out/dialects/yaml/settings.ts";
import * as typescriptAst from "../../src/bounded-contexts/authoring/infrastructure/out/dialects/typescript/ast.ts";
import * as reactAst from "../../src/bounded-contexts/authoring/infrastructure/out/dialects/react/ast.ts";
import * as jsonAst from "../../src/bounded-contexts/authoring/infrastructure/out/dialects/json/ast.ts";
import * as yamlAst from "../../src/bounded-contexts/authoring/infrastructure/out/dialects/yaml/ast.ts";
import * as cssAst from "../../src/bounded-contexts/authoring/infrastructure/out/dialects/css/ast.ts";
import * as goAst from "../../src/bounded-contexts/authoring/infrastructure/out/dialects/go/ast.ts";
import * as csharpAst from "../../src/bounded-contexts/authoring/infrastructure/out/dialects/csharp/ast.ts";
import * as pythonAst from "../../src/bounded-contexts/authoring/infrastructure/out/dialects/python/ast.ts";
import * as msbuildAst from "../../src/bounded-contexts/authoring/infrastructure/out/dialects/msbuild/ast.ts";
import * as phpAst from "../../src/bounded-contexts/authoring/infrastructure/out/dialects/php/ast.ts";

// TypeScript-syntax adversarial samples: the kit's mandatory set is format-neutral, so these
// stay covered here for both ts-morph dialects.
const TS_SYNTAX_SAMPLES = [
  "// just a comment, no statements\n",
  'import { a } from "m";\nimport { b } from "m";\n',
];

// A-167: what each declared reading setting changes, seen through the library's own tree.
type Probe = { sample: string; values: readonly [unknown, unknown]; read: (ast: unknown) => unknown };
const typescriptEffects: Record<string, Probe> = {
  jsx: {
    sample: "const x = 1;\n",
    values: ["preserve", "react-jsx"],
    read: (ast) => (ast as import("ts-morph").SourceFile).getProject().getCompilerOptions().jsx,
  },
  target: { sample: "const x = 1;\n", values: ["es5", "esnext"], read: (ast) => (ast as import("ts-morph").SourceFile).getLanguageVersion() },
};
const yamlEffects: Record<string, Probe> = {
  version: { sample: "enabled: yes\n", values: ["1.1", "1.2"], read: (ast) => (ast as yaml.YamlStream).documents[0]!.toJS() },
};

const libraryExercise = {
  seed: "let answer = 1;\n",
  expect: "const answer = 1;\n",
  modify(ast: unknown, library: typeof expectedAstLibrary) {
    if (!(ast instanceof library.SourceFile) || !library.Node.isSourceFile(ast)) {
      throw new Error("library does not recognize the adapter AST");
    }
    ast.getVariableStatements()[0]!.setDeclarationKind(library.VariableDeclarationKind.Const);
  },
};

// A-11: a node kept from a tree the handle re-parsed away from must fail when used.
const staleNode = {
  seed: "export function main() {}\n",
  keep: (ast: unknown) => (ast as import("ts-morph").SourceFile).getFunctionOrThrow("main"),
  use: (node: unknown) => void (node as import("ts-morph").FunctionDeclaration).rename("primary"),
};

const goLibraryExercise = {
  path: "library.go",
  seed: "package a\n\nfunc old() {}\n",
  expect: "package a\n\nfunc renamed() {}\n",
  modify(ast: unknown, library: typeof webTreeSitter) {
    const doc = ast as go.GoDocument;
    const parser = new library.Parser();
    parser.setLanguage(go.language);
    const tree = parser.parse(doc.text);
    if (tree === null || tree.rootNode.hasError) throw new Error("library does not recognize the adapter AST");
    const name = tree.rootNode.descendantsOfType("identifier").find((node) => node.text === "old")!;
    doc.text = `${doc.text.slice(0, name.startIndex)}renamed${doc.text.slice(name.endIndex)}`;
    tree.delete();
  },
};

const csharpLibraryExercise = {
  seed: "internal class A\n{\n}\n",
  expect: "public class A\n{\n}\n",
  modify(ast: unknown, library: typeof webTreeSitter) {
    const doc = ast as csharp.CsharpDocument;
    const parser = new library.Parser();
    parser.setLanguage(csharp.language);
    const tree = parser.parse(doc.text);
    if (tree === null || tree.rootNode.hasError) throw new Error("library does not recognize the adapter AST");
    const modifier = tree.rootNode.descendantsOfType("modifier")[0]!;
    doc.text = `${doc.text.slice(0, modifier.startIndex)}public${doc.text.slice(modifier.endIndex)}`;
    tree.delete();
  },
};

export const DIALECT_MODULES = [
  {
    entrypoint: "src/dialects/typescript/index.ts", specifier: "ts-morph",
    adapter: new URL("../../src/bounded-contexts/authoring/infrastructure/out/dialects/typescript/ast.ts", import.meta.url),
    module: typescript, expectedAstLibrary,
    dialect: defineDialect({ extensions: [".ts"], ast: typescriptAst, ops: {}, settings: TYPESCRIPT_SETTINGS }),
    settingEffects: typescriptEffects,
    samples: ["const x = 1;\n", ...TS_SYNTAX_SAMPLES, `/*${"a".repeat(4 * 1024 * 1024)}*/\nconst x = 1;\n`],
    libraryExercise: { ...libraryExercise, path: "library.ts" }, staleNode,
  },
  {
    entrypoint: "src/dialects/react/index.ts", specifier: "ts-morph",
    adapter: new URL("../../src/bounded-contexts/authoring/infrastructure/out/dialects/react/ast.ts", import.meta.url),
    module: react, expectedAstLibrary,
    dialect: defineDialect({ extensions: [".tsx"], ast: reactAst, ops: {}, settings: TYPESCRIPT_SETTINGS }),
    settingEffects: typescriptEffects,
    samples: ["const el = <Button />;\n", ...TS_SYNTAX_SAMPLES], libraryExercise: { ...libraryExercise, path: "library.tsx" }, staleNode,
  },
  {
    entrypoint: "src/dialects/nestjs/index.ts", specifier: "ts-morph",
    adapter: new URL("../../src/bounded-contexts/authoring/infrastructure/out/dialects/typescript/ast.ts", import.meta.url),
    module: nestjs, expectedAstLibrary,
    dialect: defineDialect({ extensions: [".ts"], ast: typescriptAst, ops: {}, settings: TYPESCRIPT_SETTINGS }),
    settingEffects: typescriptEffects,
    samples: ["@Module({ providers: [A] })\nexport class M {}\n", ...TS_SYNTAX_SAMPLES],
    libraryExercise: { ...libraryExercise, path: "library.ts" }, staleNode,
  },
  {
    entrypoint: "src/dialects/angular/index.ts", specifier: "ts-morph",
    adapter: new URL("../../src/bounded-contexts/authoring/infrastructure/out/dialects/typescript/ast.ts", import.meta.url),
    module: angular, expectedAstLibrary,
    dialect: defineDialect({ extensions: [".ts"], ast: typescriptAst, ops: {}, settings: TYPESCRIPT_SETTINGS }),
    settingEffects: typescriptEffects,
    samples: ["@Component({ imports: [A] })\nexport class C {}\n", ...TS_SYNTAX_SAMPLES],
    libraryExercise: { ...libraryExercise, path: "library.ts" }, staleNode,
  },
  {
    entrypoint: "src/dialects/json/index.ts", specifier: "jsonc-parser",
    adapter: new URL("../../src/bounded-contexts/authoring/infrastructure/out/dialects/json/ast.ts", import.meta.url),
    module: json, expectedAstLibrary: jsoncParser,
    dialect: defineDialect({ extensions: [".json"], ast: jsonAst, ops: {} }),
    samples: ['{ "a": [1, 2] }\n'],
    libraryExercise: {
      path: "library.json", seed: '{ "answer": 1 }\n', expect: '{ "answer": 2 }\n',
      modify(ast: unknown, library: typeof jsoncParser) {
        const doc = ast as json.JsonDocument;
        if (library.parseTree(doc.text) === undefined) throw new Error("library does not recognize the adapter AST");
        doc.text = library.applyEdits(doc.text, library.modify(doc.text, ["answer"], 2, {}));
      },
    },
  },
  {
    entrypoint: "src/dialects/yaml/index.ts", specifier: "yaml",
    adapter: new URL("../../src/bounded-contexts/authoring/infrastructure/out/dialects/yaml/ast.ts", import.meta.url),
    module: yaml, expectedAstLibrary: yamlLibrary,
    dialect: defineDialect({ extensions: [".yaml"], ast: yamlAst, ops: {}, settings: YAML_SETTINGS }),
    settingEffects: yamlEffects,
    samples: ["a:\n  - 1\n"],
    libraryExercise: {
      path: "library.yaml", seed: "answer: 1\n", expect: "answer: 2\n",
      modify(ast: unknown, library: typeof yamlLibrary) {
        const doc = (ast as yaml.YamlStream).documents[0];
        if (!library.isDocument(doc)) throw new Error("library does not recognize the adapter AST");
        doc.set("answer", 2);
      },
    },
  },
  {
    entrypoint: "src/dialects/css/index.ts", specifier: "postcss",
    adapter: new URL("../../src/bounded-contexts/authoring/infrastructure/out/dialects/css/ast.ts", import.meta.url),
    module: css, expectedAstLibrary: postcss,
    dialect: defineDialect({ extensions: [".css"], ast: cssAst, ops: {} }),
    samples: [":root {\n  --a: 1;\n}\n"],
    libraryExercise: {
      path: "library.css", seed: "a { color: red; }\n", expect: "a { color: blue; }\n",
      modify(ast: unknown, library: typeof postcss) {
        if (!(ast instanceof library.Root)) throw new Error("library does not recognize the adapter AST");
        ast.walkDecls("color", (node) => {
          node.value = "blue";
        });
      },
    },
  },
  {
    entrypoint: "src/dialects/csharp/index.ts", specifier: "web-tree-sitter",
    adapter: new URL("../../src/bounded-contexts/authoring/infrastructure/out/dialects/csharp/ast.ts", import.meta.url),
    module: csharp, expectedAstLibrary: webTreeSitter,
    dialect: defineDialect({ extensions: [".cs"], ast: csharpAst, ops: {} }),
    samples: ["namespace Shop;\n\npublic class A(int x) : IA\n{\n}\n"],
    libraryExercise: { ...csharpLibraryExercise, path: "library.cs" },
  },
  {
    entrypoint: "src/dialects/aspnet/index.ts", specifier: "web-tree-sitter",
    adapter: new URL("../../src/bounded-contexts/authoring/infrastructure/out/dialects/csharp/ast.ts", import.meta.url),
    module: aspnet, expectedAstLibrary: webTreeSitter,
    dialect: defineDialect({ extensions: [".cs"], ast: csharpAst, ops: {} }),
    samples: ["var builder = WebApplication.CreateBuilder(args);\nvar app = builder.Build();\n"],
    libraryExercise: { ...csharpLibraryExercise, path: "library.cs" },
  },
  {
    entrypoint: "src/dialects/go/index.ts", specifier: "web-tree-sitter",
    adapter: new URL("../../src/bounded-contexts/authoring/infrastructure/out/dialects/go/ast.ts", import.meta.url),
    module: go, expectedAstLibrary: webTreeSitter,
    dialect: defineDialect({ extensions: [".go"], ast: goAst, ops: {} }),
    samples: ['package shop\n\nimport "fmt"\n\ntype A struct{}\n'],
    libraryExercise: goLibraryExercise,
  },
  {
    entrypoint: "src/dialects/msbuild/index.ts", specifier: "saxes",
    adapter: new URL("../../src/bounded-contexts/authoring/infrastructure/out/dialects/msbuild/ast.ts", import.meta.url),
    module: msbuild, expectedAstLibrary: saxes,
    dialect: defineDialect({ extensions: [".csproj"], ast: msbuildAst, ops: {} }),
    samples: ['<Project Sdk="Microsoft.NET.Sdk">\n</Project>\n'],
    libraryExercise: {
      path: "library.csproj", seed: "<Project>\n  <A>1</A>\n</Project>\n", expect: "<Project>\n  <A>2</A>\n</Project>\n",
      modify(ast: unknown, library: typeof saxes) {
        const doc = ast as msbuild.MsbuildDocument;
        let wellFormed = true;
        const parser = new library.SaxesParser();
        parser.on("error", () => void (wellFormed = false));
        parser.write(doc.text).close();
        if (!wellFormed) throw new Error("library does not recognize the adapter AST");
        doc.text = doc.text.replace("<A>1</A>", "<A>2</A>");
      },
    },
  },
  {
    entrypoint: "src/dialects/python/index.ts", specifier: "web-tree-sitter",
    adapter: new URL("../../src/bounded-contexts/authoring/infrastructure/out/dialects/python/ast.ts", import.meta.url),
    module: python, expectedAstLibrary: webTreeSitter,
    dialect: defineDialect({ extensions: [".py"], ast: pythonAst, ops: {} }),
    samples: ["class A(Base):\n    def f(self):\n        return 1\n"],
    libraryExercise: {
      path: "library.py", seed: "DEBUG = True\n", expect: "DEBUG = False\n",
      modify(ast: unknown, library: typeof webTreeSitter) {
        const doc = ast as python.PythonDocument;
        const parser = new library.Parser();
        parser.setLanguage(python.language);
        const tree = parser.parse(doc.text);
        if (tree === null || tree.rootNode.hasError) throw new Error("library does not recognize the adapter AST");
        const value = tree.rootNode.descendantsOfType("true")[0]!;
        doc.text = `${doc.text.slice(0, value.startIndex)}False${doc.text.slice(value.endIndex)}`;
        tree.delete();
      },
    },
  },
  {
    entrypoint: "src/dialects/php/index.ts", specifier: "web-tree-sitter",
    adapter: new URL("../../src/bounded-contexts/authoring/infrastructure/out/dialects/php/ast.ts", import.meta.url),
    module: php, expectedAstLibrary: webTreeSitter,
    dialect: defineDialect({ extensions: [".php"], ast: phpAst, ops: {} }),
    samples: ["<?php\n\nnamespace Shop;\n\nfinal class Orders implements OrderStore\n{\n}\n"],
    libraryExercise: {
      path: "library.php", seed: "<?php\nclass A\n{\n}\n", expect: "<?php\nfinal class A\n{\n}\n",
      modify(ast: unknown, library: typeof webTreeSitter) {
        const doc = ast as php.PhpDocument;
        const parser = new library.Parser();
        parser.setLanguage(php.language);
        const tree = parser.parse(doc.text)!;
        const declaration = tree.rootNode.descendantsOfType("class_declaration")[0]!;
        doc.text = `${doc.text.slice(0, declaration.startIndex)}final ${doc.text.slice(declaration.startIndex)}`;
        tree.delete();
      },
    },
  },
] as const;

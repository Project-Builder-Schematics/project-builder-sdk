import { describe, it, expect } from "bun:test";
import * as react from "../../../../../../../src/dialects/react/index.ts";
import { parse, parseJsx } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/react/ast.ts";
import { jsxAttributes } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/react/queries.ts";
import { calls } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/typescript/queries.ts";
import { defineFactory } from "../../../../../../../src/bounded-contexts/authoring/application/usecases/run-factory/context.ts";
import { makeSpyClient, collectModifies } from "../../../../../../support/spy-client.ts";

const SOURCE = [
  'const html = { __html: "<b>hi</b>" };',
  "export const A = () => <div dangerouslySetInnerHTML={html} />;",
  "export const B = (p: { c: string }) => <Box.Item dangerouslySetInnerHTML={{ __html: p.c }} />;",
  "",
].join("\n");

describe("jsxAttributes (A-144)", () => {
  it("returns each attribute of the name with its value", () => {
    const found = jsxAttributes(parse(SOURCE), "dangerouslySetInnerHTML");
    expect(JSON.parse(JSON.stringify(found))).toEqual([
      {
        element: "div",
        line: 2,
        column: 29,
        value: { text: "html", constant: false, spread: false, properties: [{ name: "__html", text: '"<b>hi</b>"', constant: true, value: "<b>hi</b>" }] },
      },
      {
        element: "Box.Item",
        line: 3,
        column: 50,
        value: { text: "{ __html: p.c }", constant: false, spread: false, properties: [{ name: "__html", text: "p.c", constant: false }] },
      },
    ]);
  });

  it("reads a string attribute, a bare attribute and ignores spreads", () => {
    const found = jsxAttributes(parse('const a = <input type="text" disabled {...rest}></input>;'), "type");
    expect(found).toEqual([{ element: "input", line: 1, column: 18, value: { text: '"text"', constant: true, value: "text" } }]);
    const bare = jsxAttributes(parse("const a = <input disabled {...rest} />;"), "disabled");
    expect(bare).toEqual([{ element: "input", line: 1, column: 18 }]);
    expect("value" in bare[0]!).toBe(false);
    expect(jsxAttributes(parse("const a = <input {...rest} />;"), "rest")).toEqual([]);
  });

  it("returns [] when nothing matches", () => {
    expect(jsxAttributes(parse("const a = <div />;"), "id")).toEqual([]);
  });

  it("carries the TypeScript queries on a .tsx file", () => {
    expect(calls(parse("const a = <div>{f()}</div>;"), "f")).toHaveLength(1);
  });

  it("ends a handle chain with the data and leaves the file unchanged", async () => {
    const { client, emitted } = makeSpyClient({ "a.tsx": SOURCE });
    let found: unknown;
    await defineFactory<void>(async () => {
      found = await react.find("a.tsx").jsxAttributes("dangerouslySetInnerHTML");
    })(undefined, { client });
    expect(found).toHaveLength(2);
    expect(collectModifies(emitted)).toHaveLength(0);
    expect(await client.read("a.tsx")).toBe(SOURCE);
  });
});

describe("resolution in .jsx files (A-140)", () => {
  it("reads the properties of an object passed through a const in a .jsx file", () => {
    const source = 'const d = { __html: "<b>hi</b>" };\nexport const A = () => <div dangerouslySetInnerHTML={d} />;\n';
    expect(jsxAttributes(parseJsx(source), "dangerouslySetInnerHTML")[0]!.value).toEqual(jsxAttributes(parse(source), "dangerouslySetInnerHTML")[0]!.value);
    expect(calls(parseJsx('const alg = "md5";\ncrypto.createHash(alg);\n'), "crypto.createHash")[0]!.args[0]).toEqual({ text: "alg", constant: true, value: "md5" });
  });
});

describe("the program behind a file", () => {
  it("holds the file alone, without the lib declarations, and still resolves a same-file const", () => {
    for (const ast of [parse('const alg = "md5";\ncrypto.createHash(alg);\n'), parseJsx('const alg = "md5";\ncrypto.createHash(alg);\n')]) {
      expect(calls(ast, "crypto.createHash")[0]!.args[0]).toEqual({ text: "alg", constant: true, value: "md5" });
      expect(ast.getProject().getProgram().compilerObject.getSourceFiles().map((file) => file.fileName)).toEqual([ast.getFilePath()]);
    }
  });
});

import { describe, it, expect } from "bun:test";
import { parse } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/php/ast.ts";
import { getTypes, type PhpTypeEntry } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/php/queries.ts";

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));

describe("getTypes enum backing type (A-239)", () => {
  it("a backed enum reports its backing type, and the field sits between kind and modifiers", () => {
    const [status, code] = json(getTypes(parse("<?php\nenum Status: string implements HasLabel { case A = 'a'; }\nenum Code: int { case One = 1; }\n"))) as [PhpTypeEntry, PhpTypeEntry];
    expect(status).toEqual({
      name: "Status",
      namespace: "",
      kind: "enum",
      backing: "string",
      modifiers: [],
      attributes: [],
      extends: [],
      implements: ["HasLabel"],
      traits: [],
      members: [{ name: "A", kind: "case", modifiers: [], attributes: [], line: 2, column: 48 }],
      line: 2,
      column: 6,
    });
    expect(Object.keys(status)).toEqual(["name", "namespace", "kind", "backing", "modifiers", "attributes", "extends", "implements", "traits", "members", "line", "column"]);
    expect(code.backing).toBe("int");
  });

  it("an attribute and a namespace do not change the backing type, and an enum without cases still has one", () => {
    const [status] = getTypes(parse("<?php\nnamespace App;\n#[Attr]\nenum Status: string {}\n")) as [PhpTypeEntry];
    expect(status).toMatchObject({ kind: "enum", namespace: "App", backing: "string", attributes: ["Attr"] });
  });

  it("a pure enum and every other kind of type has no backing field", () => {
    const entries = json(getTypes(parse("<?php\nenum Pure { case A; }\nclass C { const X = 1; function f(int $a): string {} }\ninterface I {}\ntrait T {}\n")));
    expect(entries.map((entry) => entry.kind)).toEqual(["enum", "class", "interface", "trait"]);
    for (const entry of entries) expect("backing" in entry).toBe(false);
  });
});

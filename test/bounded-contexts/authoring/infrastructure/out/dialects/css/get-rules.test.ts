import { describe, it, expect } from "bun:test";
import * as css from "../../../../../../../src/dialects/css/index.ts";
import { apply } from "./harness.ts";

const SOURCE = `:root {
  --brand: #333;
}

@media (min-width: 600px) {
  .card {
    color: red !important;
  }
}

@font-face {
  font-family: Inter;
}
`;

async function rulesOf(source: string): Promise<{ rules: unknown; after: string | undefined; modifies: number }> {
  let rules: unknown;
  const outcome = await apply(source, async (h) => {
    rules = await h.getRules();
  });
  expect(outcome.error).toBeUndefined();
  return { rules, after: outcome.after, modifies: outcome.modifies };
}

describe("getRules (A-160)", () => {
  it("returns each block with its declarations and leaves the file unchanged", async () => {
    const { rules, after, modifies } = await rulesOf(SOURCE);
    expect(rules).toEqual([
      { selector: ":root", line: 1, column: 1, declarations: [{ property: "--brand", value: "#333", important: false, line: 2, column: 3 }] },
      {
        selector: ".card",
        atRule: "media",
        params: "(min-width: 600px)",
        line: 6,
        column: 3,
        declarations: [{ property: "color", value: "red", important: true, line: 7, column: 5 }]
      },
      { atRule: "font-face", line: 11, column: 1, declarations: [{ property: "font-family", value: "Inter", important: false, line: 12, column: 3 }] }
    ]);
    expect(after).toBe(SOURCE);
    expect(modifies).toBe(0);
  });

  it("returns [] for an empty file", async () => {
    expect((await rulesOf("")).rules).toEqual([]);
  });

  it("lists an empty rule with no declarations", async () => {
    expect((await rulesOf(".a {}\n")).rules).toEqual([{ selector: ".a", line: 1, column: 1, declarations: [] }]);
  });

  it("lists a rule nested in a rule, with the closest enclosing at-rule", async () => {
    const { rules } = await rulesOf(".a {\n  color: red;\n  &:hover {\n    color: blue;\n  }\n}\n");
    expect(rules).toEqual([
      { selector: ".a", line: 1, column: 1, declarations: [{ property: "color", value: "red", important: false, line: 2, column: 3 }] },
      { selector: "&:hover", line: 3, column: 3, declarations: [{ property: "color", value: "blue", important: false, line: 4, column: 5 }] }
    ]);
  });

  it("skips an at-rule without a body and one with no direct declarations", async () => {
    const { rules } = await rulesOf("@layer x;\n@media print {\n  .a {\n    color: red;\n  }\n}\n");
    expect((rules as { selector?: string }[]).map((r) => r.selector)).toEqual([".a"]);
  });

  it("reads a parsed Root directly", () => {
    expect(css.getRules(css.astLibrary.parse(".a { color: red }"))).toEqual([
      { selector: ".a", line: 1, column: 1, declarations: [{ property: "color", value: "red", important: false, line: 1, column: 6 }] }
    ]);
  });
});

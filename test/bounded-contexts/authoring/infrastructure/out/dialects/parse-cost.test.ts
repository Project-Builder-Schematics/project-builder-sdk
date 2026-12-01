// Parsing one file must not load the TypeScript lib declarations: a Program over them costs
// tens of milliseconds per file, which an evaluation pays on every file it inspects.

import { describe, it, expect, spyOn } from "bun:test";
import { Project, type ts } from "ts-morph";
import { parse as parseTs } from "../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/typescript/ast.ts";
import { parse as parseTsx, parseJsx } from "../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/react/ast.ts";

const parsers: [string, (source: string) => unknown][] = [
  ["typescript .ts", (source) => parseTs(source)],
  ["typescript .tsx", (source) => parseTs(source, ".tsx")],
  ["typescript .jsx", (source) => parseTs(source, ".jsx")],
  ["react .tsx", parseTsx],
  ["react .jsx", parseJsx],
];

function programsBuiltBy(run: () => void): ts.Program[] {
  const original = Project.prototype.getProgram;
  const programs: ts.Program[] = [];
  const spy = spyOn(Project.prototype, "getProgram").mockImplementation(function (this: Project) {
    const program = original.call(this);
    programs.push(program.compilerObject);
    return program;
  });
  try {
    run();
  } finally {
    spy.mockRestore();
  }
  return programs;
}

describe("dialect parse — no lib declarations per file", () => {
  for (const [name, parse] of parsers) {
    // A .jsx root without allowJs is left out of its Program, so a Program may hold no file at all.
    it(`${name}: no Program a parse builds holds more than the parsed file`, () => {
      const programs = programsBuiltBy(() => void parse('import { a } from "./a";\nexport const b = a;\n'));
      expect(programs.length).toBeGreaterThan(0);
      expect(programs.filter((program) => program.getSourceFiles().length > 1)).toEqual([]);
    });

    it(`${name}: invalid syntax is still rejected`, () => {
      expect(() => parse("let = ;")).toThrow();
    });
  }

  it("a .jsx file with type syntax is still rejected, by both dialects", () => {
    expect(() => parseTs("const x: number = 1;", ".jsx")).toThrow();
    expect(() => parseJsx("const x: number = 1;")).toThrow();
  });
});

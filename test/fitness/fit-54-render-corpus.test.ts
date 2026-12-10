/**
 * FIT-54 (A-174): the render section of the conformance corpus, `conformance/render/cases.json`.
 * The engine checks every case against its real renderer and the SDK checks every case against its
 * port of it, so the port cannot drift from what `builder execute` writes. The engine is the
 * authority: a case the port disagrees with is a defect of the port.
 */
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkRenderCase, loadRenderCases, templateOf, type RenderCase } from "../../src/acceptance/shared/render-corpus.ts";

const ROOT = new URL("../../", import.meta.url).pathname;
const cases = loadRenderCases();

const REJECTIONS: string[] = ["template-size", "render", "null-value", "unknown-pipe", "pipe-coercion", "output-budget", "path-component"];
const DETAIL_KEYS = ["name", "pipe", "kind", "resource", "rule", "character", "key"];

describe("FIT-54 — the render corpus is well formed", () => {
  it("holds cases whose names are unique", () => {
    const names = cases.map((kase) => kase.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("writes each case with the keys the engine's decoder reads and no other", () => {
    const raw = JSON.parse(readFileSync(join(ROOT, "conformance/render/cases.json"), "utf-8")) as { cases: Record<string, unknown>[] };
    expect(Object.keys(raw)).toEqual(["cases"]);
    for (const kase of raw.cases) expect(Object.keys(kase)).toEqual(["name", "kind", "template", "options", "expect"]);
  });

  it("gives each case one expectation the engine can read", () => {
    for (const kase of cases) {
      const keys = Object.keys(kase.expect);
      const shape = "rejection" in kase.expect ? ["rejection", "detail"].filter((k) => keys.includes(k)) : keys;
      expect(keys.sort()).toEqual([...shape].sort());
      if ("rejection" in kase.expect) {
        expect(REJECTIONS).toContain(kase.expect.rejection as string);
        for (const key of Object.keys(kase.expect.detail ?? {})) expect(DETAIL_KEYS).toContain(key);
      } else expect(["output", "outputBytes"].filter((k) => keys.includes(k)).length).toBe(1);
    }
  });

  it("covers content and path templates, every rejection and every pipe", () => {
    expect(new Set(cases.map((kase) => kase.kind))).toEqual(new Set(["content", "path"]));
    const rejected = new Set<string>(cases.flatMap((kase) => ("rejection" in kase.expect ? [kase.expect.rejection] : [])));
    expect([...rejected].sort()).toEqual([...REJECTIONS].sort());
    for (const pipe of ["capitalize", "upper", "lower", "dasherize", "camelize", "classify", "underscore"]) {
      expect(cases.some((kase) => templateOf(kase).includes(`| ${pipe} =}`))).toBe(true);
    }
  });

  it("keeps the example of the issue", () => {
    const kase = cases.find((candidate) => candidate.name === "issue-example-range-of-codes")!;
    expect(templateOf(kase)).toBe("{= range .errors =}export const {= .code =} = '{= .code =}';\n{= end =}");
    expect(kase.options).toEqual({ errors: [{ code: "LINES_REQUIRED" }] });
    expect(kase.expect).toEqual({ output: "export const LINES_REQUIRED = 'LINES_REQUIRED';\n" });
  });
});

describe("FIT-54 — the renderer of the SDK gives what every case expects", () => {
  it.each(cases.map((kase): [string, RenderCase] => [kase.name, kase]))("%s", (_name, kase) => {
    expect(checkRenderCase(kase)).toBeUndefined();
  });

  it("[red-proof] a renderer that disagrees fails the check and names the case", () => {
    const kase = cases.find((candidate) => candidate.name === "upper-pipe-on-a-name")!;
    expect(checkRenderCase(kase, () => "ab")).toBe(
      'render case "upper-pipe-on-a-name": a defect of the renderer of the SDK, which renders "ab" where the case expects "AB"'
    );
  });
});

/**
 * FIT-49: the `schema.json` input contract ships as a JSON Schema (SDK #307), and it agrees
 * with pbuilder-codegen's own checks, so an editor flags exactly what codegen would refuse.
 */
import { describe, it, expect, beforeAll } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import Ajv2020 from "ajv/dist/2020";
import { checkSufficiency } from "../../src/bounded-contexts/authoring/domain/services/schema/schema-sufficiency.ts";
import { ensureTscBuild } from "../support/shared-build.ts";

const PROJECT_ROOT = new URL("../../", import.meta.url).pathname;
const SCHEMA_PATH = "schemas/schematic-input.schema.json";
const validate = new Ajv2020({ allErrors: true }).compile(JSON.parse(readFileSync(join(PROJECT_ROOT, SCHEMA_PATH), "utf-8")));

const CASES: Array<[string, unknown]> = [
  ["a labelled string input", { properties: { path: { type: "string", label: "Path" } } }],
  ["an input without a label", { properties: { path: { type: "string", description: "Where" } } }],
  ["an input with a non-string label", { properties: { path: { type: "string", label: 1 } } }],
  ["an input without a type", { properties: { path: { label: "Path" } } }],
  ["an input of an unknown type", { properties: { path: { type: "object", label: "Path" } } }],
  ["an enum with choices", { properties: { kind: { type: "enum", label: "Kind", choices: ["a", "b"] } } }],
  ["an enum without choices", { properties: { kind: { type: "enum", label: "Kind" } } }],
  ["an enum with no choice", { properties: { kind: { type: "enum", label: "Kind", choices: [] } } }],
  ["an enum with a number choice", { properties: { kind: { type: "enum", label: "Kind", choices: ["a", 1] } } }],
  ["a non-enum input whose choices hold a number", { properties: { path: { type: "string", label: "Path", choices: [1] } } }],
  ["an input named constructor", { properties: { constructor: { type: "string", label: "C" } } }],
  ["optional fields of any shape", { properties: { path: { type: "string", label: "Path", required: "yes", description: 2, default: null } } }],
  ["a $schema reference and a Result", { $schema: "./node_modules/@pbuilder/sdk/" + SCHEMA_PATH, properties: {}, result: { type: "string" } }],
];

describe("FIT-49 — schematic-input.schema.json is published", () => {
  let packed: string[] = [];
  beforeAll(() => {
    ensureTscBuild();
    const result = spawnSync("bun", ["pm", "pack", "--dry-run"], { cwd: PROJECT_ROOT, encoding: "utf-8" });
    if (result.status !== 0) throw new Error(`FIT-49: bun pm pack --dry-run failed.\nstderr: ${result.stderr}`);
    packed = result.stdout
      .split("\n")
      .filter((line) => line.startsWith("packed "))
      .map((line) => line.replace(/^packed\s+\S+\s+/, "").trim());
  });

  it("the tarball contains the schema", () => {
    expect(packed).toContain(SCHEMA_PATH);
  });

  for (const [name, schema] of CASES) {
    it(`agrees with codegen on ${name}`, () => {
      expect(validate(schema)).toBe(checkSufficiency(JSON.stringify(schema)).length === 0);
    });
  }

  it("names the input and the missing label", () => {
    expect(validate({ properties: { path: { type: "string" } } })).toBe(false);
    expect(validate.errors).toContainEqual(expect.objectContaining({
      instancePath: "/properties/path",
      keyword: "required",
      params: { missingProperty: "label" },
    }));
  });
});

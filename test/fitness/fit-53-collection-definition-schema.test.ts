/**
 * FIT-53: the Collection definition schema (CA-49..CA-53). The shared fixtures say what the CLI
 * does with each Collection definition and the schema agrees: what the CLI accepts with no warning
 * validates, what it refuses or warns about does not. The Manifest keeps accepting the shapes it
 * accepted before the definition was closed.
 */
import { describe, it, expect } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import Ajv2020 from "ajv/dist/2020";
import { ensureTscBuild } from "../support/shared-build.ts";

const ROOT = new URL("../../", import.meta.url).pathname;
const FIXTURES = join(ROOT, "conformance/collection-definitions");
const read = (path: string): any => JSON.parse(readFileSync(path, "utf-8"));

const ajv = new Ajv2020({ allErrors: true, strict: false });
const manifest = ajv.compile(read(join(ROOT, "schemas/project-builder.schema.json")));
const collection = ajv.compile(read(join(ROOT, "schemas/collection.schema.json")));

const index: Record<string, { cli: "accepts" | "warns" | "refuses" }> = read(join(FIXTURES, "index.json")).fixtures;

describe("FIT-53 — the Collection definition schema is published", () => {
  it("the tarball contains both schemas", () => {
    ensureTscBuild();
    const result = spawnSync("bun", ["pm", "pack", "--dry-run"], { cwd: ROOT, encoding: "utf-8" });
    expect(result.status).toBe(0);
    const packed = result.stdout.split("\n").filter((l) => l.startsWith("packed ")).map((l) => l.replace(/^packed\s+\S+\s+/, "").trim());
    expect(packed).toContain("schemas/project-builder.schema.json");
    expect(packed).toContain("schemas/collection.schema.json");
  }, 60_000);
});

describe("FIT-53 — the shared fixtures", () => {
  it("every fixture file is declared in the index and every declaration has a file", () => {
    const files = readdirSync(FIXTURES).filter((f) => f.endsWith(".json") && f !== "index.json").map((f) => f.slice(0, -5));
    expect(files.sort()).toEqual(Object.keys(index).sort());
  });

  for (const [name, { cli }] of Object.entries(index)) {
    const definition = read(join(FIXTURES, `${name}.json`));
    it(`${name} (CLI ${cli}) is ${cli === "accepts" ? "valid" : "invalid"} as a collection.json and as an inline collection`, () => {
      const expected = cli === "accepts";
      expect(collection(definition)).toBe(expected);
      expect(manifest({ collections: { app: definition } })).toBe(expected);
    });
  }

  it("each invalid fixture is flagged for its own key", () => {
    const flagged = (name: string): string[] => {
      collection(read(join(FIXTURES, `${name}.json`)));
      return (collection.errors ?? []).map((e) => `${e.instancePath}|${e.keyword}`);
    };
    expect(flagged("unknown-entry-key")).toEqual(["/schematics/check|additionalProperties"]);
    expect(flagged("role-outside-the-four")).toContain("/schematics/check/role|enum");
    expect(flagged("jobs-not-a-list")).toContain("/schematics/add-page/jobs|type");
    expect(flagged("requires-not-a-list")).toContain("/schematics/check/requires/typescript|type");
    expect(flagged("astcache-limit-zero").some((e) => e.startsWith("/settings/astCache/evaluation/limit"))).toBe(true);
  });
});

describe("FIT-53 — the Manifest keeps accepting what it accepted", () => {
  const VALID: Array<[string, unknown]> = [
    ["a collection that points at a collection.json", { collections: { app: { path: "./schematics/app/collection.json" } } }],
    ["an inline collection", { collections: { app: { schematics: { check: { factory: "./check/factory.ts" } } } } }],
    ["path-mode entries next to the definition", { collections: { app: { add: { path: "./schematics/add" } } } }],
    ["path-mode entries next to inline schematics, with an alias", { collections: { app: { alias: "a", add: { path: "./schematics/add" }, schematics: { check: { factory: "./c.ts" } } } } }],
  ];
  for (const [name, value] of VALID) {
    it(`accepts ${name}`, () => expect(manifest(value)).toBe(true));
  }

  it("flags a path-mode entry with no path", () => {
    expect(manifest({ collections: { app: { add: { role: "generator" } } } })).toBe(false);
  });
});

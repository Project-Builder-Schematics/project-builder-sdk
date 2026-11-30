/**
 * FIT-48: the `project-builder.json` schema ships at the path `builder init` writes (SDK #76).
 *
 * The CLI writes `"$schema": "./node_modules/@pbuilder/sdk/schemas/project-builder.schema.json"`,
 * so that exact package-relative path must be in the publishable tarball, and the file must
 * keep the config's forward-compat invariant: unknown top-level keys and unknown `sdk` keys
 * are preserved by the CLI, so the schema must not reject them.
 */
import { describe, it, expect, beforeAll } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { ensureTscBuild } from "../support/shared-build.ts";

const PROJECT_ROOT = new URL("../../", import.meta.url).pathname;
const SCHEMA_PATH = "schemas/project-builder.schema.json";

interface ObjectSchema {
  type?: string;
  properties?: Record<string, ObjectSchema>;
  additionalProperties?: unknown;
  $schema?: string;
}

describe("FIT-48 — project-builder.json schema is published", () => {
  let packed: string[] = [];
  beforeAll(() => {
    ensureTscBuild();
    const result = spawnSync("bun", ["pm", "pack", "--dry-run"], { cwd: PROJECT_ROOT, encoding: "utf-8" });
    if (result.status !== 0) {
      throw new Error(`FIT-48: bun pm pack --dry-run failed.\nstderr: ${result.stderr}`);
    }
    packed = result.stdout
      .split("\n")
      .filter((line) => line.startsWith("packed "))
      .map((line) => line.replace(/^packed\s+\S+\s+/, "").trim());
  });

  it("the tarball contains the schema at the path builder init references", () => {
    expect(packed).toContain(SCHEMA_PATH);
  });

  it("the schema describes every top-level key the CLI reads or writes", () => {
    const schema = JSON.parse(readFileSync(join(PROJECT_ROOT, SCHEMA_PATH), "utf-8")) as ObjectSchema;
    expect(schema.$schema).toBeString();
    expect(Object.keys(schema.properties ?? {}).sort()).toEqual(
      ["$schema", "collections", "dependencies", "dialects", "externals", "glob", "sdk", "settings", "skill", "version"].sort()
    );
  });

  // The shapes below are the CLI's parser (catalog/domain/aggregates/manifest, CLI v0.19.4):
  // Declarations() for externals and dialects, GlobExclusions() for glob.
  describe("the sections the CLI v0.19 parser reads", () => {
    const schema = JSON.parse(readFileSync(join(PROJECT_ROOT, SCHEMA_PATH), "utf-8")) as Record<string, any>;
    const resolve = (node: Record<string, any>): Record<string, any> =>
      typeof node.$ref === "string" ? schema.$defs[node.$ref.replace("#/$defs/", "")] : node;
    const published = resolve({ $ref: "#/$defs/publishedDeclaration" });

    it("a published declaration needs an ecosystem id as its registry and a range", () => {
      expect(published.required).toEqual(["registry", "range"]);
      expect(published.properties.registry.pattern).toBe("^[a-z][a-z0-9-]*$");
      expect(published.properties.range.type).toBe("string");
    });

    it("externals and the legacy dependencies hold declarations keyed by package name, with alias and exclude", () => {
      for (const key of ["externals", "dependencies"]) {
        const entry = resolve(schema.properties[key].additionalProperties);
        expect(entry.allOf[0]).toEqual({ $ref: "#/$defs/publishedDeclaration" });
        expect(entry.properties.alias.type).toBe("string");
        expect(entry.properties.exclude).toMatchObject({ type: "array", items: { type: "string" } });
      }
      expect(schema.properties.dependencies.deprecated).toBe(true);
    });

    it("a dialect is either published or local, never both", () => {
      const forms = schema.properties.dialects.additionalProperties.oneOf.map(resolve);
      const local = forms.find((form: Record<string, any>) => form.properties?.path !== undefined);
      const pub = forms.find((form: Record<string, any>) => form.properties?.path === undefined);
      expect(local.required).toEqual(["path"]);
      expect(local.properties.conformance.type).toBe("string");
      expect(local.not).toEqual({ anyOf: [{ required: ["registry"] }, { required: ["range"] }] });
      expect(pub.allOf[0]).toEqual({ $ref: "#/$defs/publishedDeclaration" });
      expect(pub.not).toEqual({ anyOf: [{ required: ["path"] }, { required: ["conformance"] }] });
    });

    it("glob.exclude is an array of non-empty patterns", () => {
      expect(schema.properties.glob.type).toBe("object");
      expect(schema.properties.glob.properties.exclude).toMatchObject({ type: "array", items: { type: "string", minLength: 1 } });
    });
  });

  it("the schema allows unknown keys at the top level and inside sdk", () => {
    const schema = JSON.parse(readFileSync(join(PROJECT_ROOT, SCHEMA_PATH), "utf-8")) as ObjectSchema;
    expect(schema.additionalProperties).not.toBe(false);
    expect(schema.properties?.sdk?.additionalProperties).not.toBe(false);
  });
});

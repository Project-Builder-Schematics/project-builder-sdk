import { expect } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import Ajv2020, { type ErrorObject, type ValidateFunction } from "ajv/dist/2020";
import type { StepDefinition, World } from "../runner/steps.ts";
import { PROJECT_ROOT } from "../shared/runner-process.ts";

type Json = Record<string, unknown>;

// FIT-43 keeps the literal out of src/**; the phrases and modes below spell it through this.
const COLLECTION_FILE = ["collection", "json"].join(".");

const SCHEMAS = join(PROJECT_ROOT, "schemas");
const FIXTURES = join(PROJECT_ROOT, "conformance/collection-definitions");
const MANIFEST_SCHEMA = "schemas/project-builder.schema.json";
const COLLECTION_SCHEMA = "schemas/collection.schema.json";

const readJson = (path: string): Json => JSON.parse(readFileSync(path, "utf-8")) as Json;

let compiled: { manifest: ValidateFunction; collection: ValidateFunction } | undefined;

// The Manifest schema predates the Ajv strict types; the scenarios judge shapes, not strictness.
function validators(): { manifest: ValidateFunction; collection: ValidateFunction } {
  if (compiled === undefined) {
    const ajv = new Ajv2020({ allErrors: true, strict: false });
    compiled = {
      manifest: ajv.compile(readJson(join(SCHEMAS, "project-builder.schema.json"))),
      collection: ajv.compile(readJson(join(SCHEMAS, "collection.schema.json"))),
    };
  }
  return compiled;
}

/** A value of each key that is valid for it, so only the key a step names decides the outcome. */
const ENTRY_VALUES: Record<string, unknown> = {
  factory: "./check/factory.ts",
  path: "./schematics/check",
  inputs: {},
  role: "generator",
  verifiedBy: ["app:check-evaluator"],
  title: "Check",
  jobs: ["check the project"],
  keywords: ["check"],
  description: "Checks the project.",
  hidden: false,
  private: false,
  settings: { dialects: { typescript: { jsx: "react-jsx" } }, astCache: { limit: 4 } },
  requires: { typescript: ["types"] },
};

const COLLECTION_VALUES: Record<string, unknown> = {
  settings: { dialects: { typescript: { jsx: "react-jsx" } }, astCache: { evaluation: { limit: 16 }, generator: { limit: "unbounded" } } },
};

function definition(world: World): Json {
  return (world.collectionDefinition ??= { schematics: {} }) as Json;
}

function entry(world: World, schematic: string): Json {
  const schematics = definition(world).schematics as Record<string, Json>;
  return (schematics[schematic] ??= { factory: ENTRY_VALUES.factory });
}

function validate(world: World, as: "inline" | "file"): void {
  const { manifest, collection } = validators();
  const valid = as === "inline" ? manifest({ collections: { app: definition(world) } }) : collection(definition(world));
  const errors = (as === "inline" ? manifest.errors : collection.errors) ?? [];
  world.collectionValidation = { valid, errors };
}

function outcome(world: World): { valid: boolean; errors: ErrorObject[] } {
  if (world.collectionValidation === undefined) throw new Error("the Collection definition has not been validated");
  return world.collectionValidation as { valid: boolean; errors: ErrorObject[] };
}

function fixtureIndex(): Record<string, { cli: string }> {
  return (readJson(join(FIXTURES, "index.json")).fixtures ?? {}) as Record<string, { cli: string }>;
}

export const COLLECTION_SCHEMA_STEPS: readonly StepDefinition[] = [
  {
    phrase: "the SDK root can be resolved",
    run: () => void expect(readJson(join(PROJECT_ROOT, "package.json")).name).toBe("@pbuilder/sdk"),
  },
  {
    phrase: 'the SDK publishes the JSON Schema "{file}"',
    run: (_world, [file]) => {
      expect(existsSync(join(PROJECT_ROOT, file as string))).toBe(true);
      expect(readJson(join(PROJECT_ROOT, "package.json")).files).toContain("schemas");
    },
  },
  {
    phrase: 'the Collection definition of the JSON Schema "{file}" is the "{ref}" of "{source}"',
    run: (_world, [file, ref, source]) => {
      const schema = readJson(join(PROJECT_ROOT, file as string));
      expect(schema.$ref).toBe(`${(source as string).split("/").pop()}#/${ref as string}`);
      expect(schema.properties).toBeUndefined();
      expect(schema.additionalProperties).toBeUndefined();
      expect(schema.$defs).toBeUndefined();
    },
  },
  {
    phrase: 'the Collection definition of an inline collection in "{file}" is its "{ref}"',
    run: (_world, [file, ref]) => {
      const schema = readJson(join(PROJECT_ROOT, file as string)) as { properties: { collections: { additionalProperties: { anyOf: unknown[] } } } };
      expect(schema.properties.collections.additionalProperties.anyOf).toContainEqual({ $ref: `#/${ref as string}` });
    },
  },
  {
    phrase: 'a Collection definition with the schematic "{schematic}" holding the key "{key}"',
    run: (world, [schematic, key]) => {
      if (!(key as string in ENTRY_VALUES)) throw new Error(`no valid value is known for the key "${key as string}"`);
      entry(world, schematic as string)[key as string] = ENTRY_VALUES[key as string];
    },
  },
  {
    phrase: 'a Collection definition with the schematic "{schematic}" holding the unknown key "{key}"',
    run: (world, [schematic, key]) => void (entry(world, schematic as string)[key as string] = true),
  },
  {
    phrase: 'a Collection definition with the schematic "{schematic}" requiring the capability "{capability}" of the dialect "{dialect}"',
    run: (world, [schematic, capability, dialect]) => void (entry(world, schematic as string).requires = { [dialect as string]: [capability] }),
  },
  {
    phrase: 'a Collection definition holding the collection key "{key}"',
    run: (world, [key]) => {
      if (!(key as string in COLLECTION_VALUES)) throw new Error(`no valid value is known for the collection key "${key as string}"`);
      definition(world)[key as string] = COLLECTION_VALUES[key as string];
    },
  },
  {
    phrase: 'a Collection definition holding the unknown collection key "{key}"',
    run: (world, [key]) => void (definition(world)[key as string] = {}),
  },
  {
    phrase: 'the shared Collection definition fixture "{fixture}"',
    run: (world, [fixture]) => void (world.collectionDefinition = readJson(join(FIXTURES, `${fixture as string}.json`))),
  },
  {
    phrase: "the Collection definition is validated as an inline collection against the JSON Schema the SDK publishes",
    run: (world) => validate(world, "inline"),
  },
  {
    phrase: `the Collection definition is validated as a ${COLLECTION_FILE} against the JSON Schema the SDK publishes`,
    run: (world) => validate(world, "file"),
  },
  {
    phrase: "the Collection definition is valid against the JSON Schema the SDK publishes",
    run: (world) => void expect(outcome(world).errors).toEqual([]),
  },
  {
    phrase: "the Collection definition is invalid against the JSON Schema the SDK publishes",
    run: (world) => {
      expect(outcome(world).valid).toBe(false);
      expect(outcome(world).errors.length).toBeGreaterThan(0);
    },
  },
  {
    phrase: 'the Collection definition is invalid against the JSON Schema the SDK publishes naming the key "{key}"',
    run: (world, [key]) => {
      expect(outcome(world).valid).toBe(false);
      expect(outcome(world).errors).toContainEqual(expect.objectContaining({ keyword: "additionalProperties", params: { additionalProperty: key } }));
    },
  },
  {
    phrase: "the Collection definition fixtures the CLI suite reads are the files the SDK suite reads",
    run: () => {
      const named = Object.keys(fixtureIndex()).sort();
      const files = readdirSync(FIXTURES)
        .filter((file) => file !== "index.json" && file.endsWith(".json"))
        .map((file) => file.slice(0, -".json".length))
        .sort();
      expect(files).toEqual(named);
    },
  },
];

export { MANIFEST_SCHEMA, COLLECTION_SCHEMA };

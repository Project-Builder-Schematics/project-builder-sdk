import { expect } from "bun:test";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Ajv2020, { type ErrorObject } from "ajv/dist/2020";
import type { StepDefinition, World } from "../runner/steps.ts";
import { PROJECT_ROOT } from "../shared/runner-process.ts";
import { scratchDirectory } from "../shared/scratch.ts";
import { declaredRoles } from "./evaluation-steps.ts";
import { factoryRun } from "../shared/factory-run.ts";

/** A-15: the codegen bin, run on a schematic package, as an author runs `pbuilder-codegen <dir>`. */
const CODEGEN = join(PROJECT_ROOT, "bin/pbuilder-codegen.ts");

function packages(world: World): Map<string, string> {
  world.codegenPackages ??= new Map<string, string>();
  return world.codegenPackages as Map<string, string>;
}

/** A-138: the JSON Schema the SDK publishes for `schema.json`. */
const validateInputs = new Ajv2020({ allErrors: true }).compile(
  JSON.parse(readFileSync(join(PROJECT_ROOT, "schemas/schematic-input.schema.json"), "utf-8")) as object
);

function declare(
  world: World,
  name: string,
  input: string,
  type: string,
  result: string | undefined,
  labelled = true,
  extra: Record<string, unknown> = {}
): string {
  const dir = scratchDirectory("codegen-");
  const schema = { properties: { [input]: { type, ...(labelled ? { label: input } : {}), ...extra } }, ...(result === undefined ? {} : { result: { type: result } }) };
  writeFileSync(join(dir, "schema.json"), JSON.stringify(schema));
  packages(world).set(name, dir);
  return dir;
}

/** A-150: `unset` leaves the `required` key out. */
const REQUIRED: Record<string, Record<string, unknown>> = { unset: {}, true: { required: true }, false: { required: false } };

/**
 * A-150: a schematic whose `schema.json` declares one input, for codegen and for a factory run;
 * the run validates its input against that `schema.json`, as the factory's own package does.
 */
function declareRequired(world: World, name: string, input: string, type: string, required: string, extra: Record<string, unknown> = {}): void {
  const presence = REQUIRED[required];
  if (presence === undefined) throw new Error(`no required value "${required}"`);
  factoryRun(world).packageDir = declare(world, name, input, type, undefined, true, { ...presence, ...extra });
}

type Codegen = { readonly exitCode: number; readonly stderr: string; readonly generated?: string };

function codegen(world: World): Codegen {
  if (world.codegen === undefined) throw new Error("the codegen has not run");
  return world.codegen as Codegen;
}

function generated(world: World): string {
  const ran = codegen(world);
  expect(ran.exitCode).toBe(0);
  return ran.generated!;
}

/** The codegen failed, and its diagnostic is returned. */
function failure(world: World): string {
  const ran = codegen(world);
  expect(ran.exitCode).not.toBe(0);
  return ran.stderr;
}

/** The TypeScript a JSON type is emitted as. */
const EMITTED: Record<string, string> = { string: "string", number: "number", boolean: "boolean", array: "string[]" };

/**
 * A schematic with a role is registered in a Manifest beside it, as the Collection definition
 * entry codegen reads the role from (CA-14), and codegen runs over that project.
 */
function runCodegen(dir: string, role: string | undefined): Codegen {
  if (role !== undefined) {
    writeFileSync(join(dir, "factory.ts"), "export default () => {};\n");
    writeFileSync(join(dir, "project-builder.json"), JSON.stringify({ collections: { app: { schematic: { path: ".", role } } } }));
  }
  const ran = Bun.spawnSync(["bun", CODEGEN, ...(role === undefined ? ["."] : ["--project", "."])], { cwd: dir, stdout: "pipe", stderr: "pipe" });
  const output = join(dir, "schema.generated.ts");
  return { exitCode: ran.exitCode, stderr: ran.stderr.toString(), ...(ran.exitCode === 0 ? { generated: readFileSync(output, "utf-8") } : {}) };
}

export const CODEGEN_STEPS: readonly StepDefinition[] = [
  {
    phrase: 'a schematic "{name}" declaring the input "{input}" of type "{type}" and the Result of type "{result}"',
    run: (world, [name, input, type, result]) => declare(world, name as string, input as string, type as string, result as string),
  },
  {
    phrase: 'a schematic "{name}" declaring the input "{input}" of type "{type}" and no Result',
    run: (world, [name, input, type]) => declare(world, name as string, input as string, type as string, undefined),
  },
  {
    phrase: 'a schematic "{name}" declaring the input "{input}" of type "{type}" without a label',
    run: (world, [name, input, type]) => declare(world, name as string, input as string, type as string, undefined, false),
  },
  {
    phrase: 'a schematic "{name}" declaring the input "{input}" of type "{type}" whose required is "{required}"',
    run: (world, [name, input, type, required]) => declareRequired(world, name as string, input as string, type as string, required as string),
  },
  {
    phrase: 'a schematic "{name}" declaring the input "{input}" of type "{type}" with the default "{default}" whose required is "{required}"',
    run: (world, [name, input, type, value, required]) =>
      declareRequired(world, name as string, input as string, type as string, required as string, { default: value }),
  },
  {
    phrase: 'the codegen runs for the schematic "{name}"',
    run: (world, [name]) => {
      const dir = packages(world).get(name as string);
      if (dir === undefined) throw new Error(`no schematic "${name as string}" was declared`);
      world.codegen = runCodegen(dir, declaredRoles(world).get(name as string));
    },
  },
  {
    // Both schematics are registered in one project as "app:<name>", so one registry covers both.
    phrase: 'the codegen runs for the schematics "{first}" and "{second}"',
    run: (world, names) => {
      const root = scratchDirectory("codegen-project-");
      const collection: Record<string, { path: string }> = {};
      for (const name of names as string[]) {
        const dir = packages(world).get(name);
        if (dir === undefined) throw new Error(`no schematic "${name}" was declared`);
        mkdirSync(join(root, name));
        copyFileSync(join(dir, "schema.json"), join(root, name, "schema.json"));
        writeFileSync(join(root, name, "factory.ts"), "export default () => {};\n");
        collection[name] = { path: `./${name}` };
      }
      writeFileSync(join(root, "project-builder.json"), JSON.stringify({ collections: { app: collection } }));
      const ran = Bun.spawnSync(["bun", CODEGEN, "--project", "."], { cwd: root, stdout: "pipe", stderr: "pipe" });
      expect(ran.exitCode).toBe(0);
      world.codegenProject = root;
    },
  },
  {
    // The Input a parent passes is optional in a key when the schematic's own Input type makes it
    // optional, or when the registry lifts it with Partial<Pick<...>> (A-150).
    phrase: 'the generated typed invoke of the schematic "{name}" takes the input "{input}" as "{presence}"',
    run: (world, [name, input, presence]) => {
      const root = world.codegenProject as string | undefined;
      if (root === undefined) throw new Error("the codegen has not run for a project");
      const key = JSON.stringify(input as string);
      const own = readFileSync(join(root, name as string, "schema.generated.ts"), "utf-8").split("\n");
      const declared = own.find((line) => line === `  ${input as string}: string;` || line === `  ${input as string}?: string;`);
      expect(declared).toBeDefined();
      const entry = readFileSync(join(root, "invoke.generated.ts"), "utf-8")
        .split("\n")
        .find((line) => line.startsWith(`    "app:${name as string}": `));
      expect(entry).toBeDefined();
      const lifted = /Partial<Pick<Input\d+, ([^>]+)>>/.exec(entry!)?.[1]?.split(" | ").includes(key) ?? false;
      expect(declared!.includes("?:") || lifted ? "optional" : "required").toBe(presence as string);
    },
  },
  {
    phrase: 'the generated Input type has the property "{input}" of type "{type}"',
    run: (world, [input, type]) => {
      const emitted = EMITTED[type as string];
      if (emitted === undefined) throw new Error(`no emitted form for the type "${type as string}"`);
      const lines = generated(world).split("\n");
      expect(lines.some((line) => line === `  ${input as string}: ${emitted};` || line === `  ${input as string}?: ${emitted};`)).toBe(true);
    },
  },
  {
    phrase: 'the generated Input type has the property "{input}" as "{presence}"',
    run: (world, [input, presence]) => {
      const marker = { required: "", optional: "?" }[presence as string];
      if (marker === undefined) throw new Error(`no presence "${presence as string}"`);
      expect(generated(world).split("\n")).toContain(`  ${input as string}${marker}: string;`);
    },
  },
  {
    phrase: 'the generated Result type is "{type}"',
    run: (world, [type]) => void expect(generated(world)).toContain(`export type Result = ${type as string};`),
  },
  {
    // The Input type must be there, so a file that failed to generate cannot pass.
    phrase: 'no Result type is generated for the schematic "{name}"',
    run: (world) => {
      expect(generated(world)).toContain("export type Input = {");
      expect(generated(world)).not.toContain("export type Result");
    },
  },
  {
    // The typed invoke is generated in project mode, so the schematic is registered as "app:<name>".
    phrase: 'the generated typed invoke of the schematic "{name}" returns the Result type "{type}"',
    run: (world, [name, type]) => {
      const dir = packages(world).get(name as string)!;
      writeFileSync(join(dir, "factory.ts"), "export default () => {};\n");
      writeFileSync(join(dir, "project-builder.json"), JSON.stringify({ collections: { app: { [name as string]: { path: "." } } } }));
      const ran = Bun.spawnSync(["bun", CODEGEN, "--project", "."], { cwd: dir, stdout: "pipe", stderr: "pipe" });
      expect(ran.exitCode).toBe(0);
      expect(readFileSync(join(dir, "schema.generated.ts"), "utf-8")).toContain(`export type Result = ${type as string};`);
      const registry = readFileSync(join(dir, "invoke.generated.ts"), "utf-8");
      expect(registry).toContain('import type { Input as Input0, Result as Result0 } from "./schema.generated.ts";');
      expect(registry).toContain(`    "app:${name as string}": { input: Input0; result: Result0 };`);
    },
  },
  {
    phrase: "the generated Result type is Findings",
    run: (world) => {
      expect(generated(world)).toContain("export type Result = Findings;");
      expect(generated(world)).toMatch(/^export type Findings = \{ items: Array<\{ rule: string; message: string; severity: "error" \| "warning";/m);
    },
  },
  {
    phrase: 'the codegen fails naming the input "{input}"',
    run: (world, [input]) => {
      expect(failure(world)).toContain(input as string);
    },
  },
  {
    phrase: 'the codegen failure names the missing key "{key}"',
    run: (world, [key]) => void expect(failure(world)).toContain(`is missing a ${key as string}`),
  },
  {
    phrase: 'the schema.json of the schematic "{name}" is validated against the JSON Schema the SDK publishes',
    run: (world, [name]) => {
      const dir = packages(world).get(name as string);
      if (dir === undefined) throw new Error(`no schematic "${name as string}" was declared`);
      validateInputs(JSON.parse(readFileSync(join(dir, "schema.json"), "utf-8")));
      world.inputValidation = validateInputs.errors ?? [];
    },
  },
  {
    phrase: 'the validation fails naming the input "{input}" and the missing key "{key}"',
    run: (world, [input, key]) =>
      void expect(world.inputValidation as ErrorObject[]).toContainEqual(expect.objectContaining({
        instancePath: `/properties/${input as string}`,
        keyword: "required",
        params: { missingProperty: key },
      })),
  },
  {
    phrase: "the schema.json is valid against the JSON Schema the SDK publishes",
    run: (world) => void expect(world.inputValidation).toEqual([]),
  },
  {
    phrase: "the codegen fails because an evaluator declares a Result",
    run: (world) => void expect(failure(world)).toContain("an evaluator declares a Result"),
  },
];

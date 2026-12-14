import { expect } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChildFailedError, UnknownSchematicError, find, invoke, isFileRefusal } from "../../commons/index.ts";
import * as ts from "../../dialects/typescript/index.ts";
import type { ChildSchematic } from "../../testing/index.ts";
import type { StepDefinition, World } from "../runner/steps.ts";
import { endedRun, expectSuccess, factoryRun, ranRun, REPORTED_BEFORE_REFUSAL } from "../shared/factory-run.ts";
import { scratchDirectory } from "../shared/scratch.ts";

/**
 * A-9: the child schematics a scenario defines, each named `app:<child>` (CATALOG: the collection
 * `app`). A child's behaviours run in the order the steps are written; failing and returning
 * early come after them.
 */
interface ChildSpec {
  readonly behaviours: Array<() => Promise<unknown>>;
  /** With the role `evaluation` the child returns these findings as its Findings (A-120). */
  role?: ChildSchematic["role"];
  readonly findings: Array<Record<string, unknown>>;
  result?: () => Promise<unknown>;
  fails?: true;
  leavesInvokeRunning?: true;
  /** The directory of a `schema.json` that declares the child's inputs. */
  packageDir?: string;
  /** What the child's runner receives it requires of each dialect (CA-47). */
  requires?: ChildSchematic["requires"];
  /** Set when the child's factory body starts. */
  ran?: true;
}

/** What the parent received from the last invoke of a child. */
interface Reply {
  readonly result?: unknown;
  readonly hasResult: boolean;
  readonly error?: unknown;
}

const CHILDREN = "invokeChildren";
const REPLIES = "invokeReplies";
const RECOVERED = "invokeRecovered";
const NEVER_RETURNS = "app:never-returns";
const DECLARED = "invokeDeclaredCollections";

// A child that returns a Result declares it, so the harness validates it as the engine would.
let resultSchemaDir: string | undefined;
function resultSchema(): string {
  if (resultSchemaDir === undefined) {
    const dir = mkdtempSync(join(tmpdir(), "pbuilder-acceptance-child-"));
    writeFileSync(join(dir, "schema.json"), JSON.stringify({ properties: {}, result: { type: "string" } }));
    process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
    resultSchemaDir = dir;
  }
  return resultSchemaDir;
}

const qualified = (child: string): string => `app:${child}`;

function specs(world: World): Map<string, ChildSpec> {
  return ((world[CHILDREN] as Map<string, ChildSpec> | undefined) ??= new Map());
}

// Steps that name the same child describe one child (CATALOG).
function defineChild(world: World, name: string, edit: (spec: ChildSpec) => void): void {
  const all = specs(world);
  let spec = all.get(name);
  if (spec === undefined) {
    spec = { behaviours: [], findings: [] };
    all.set(name, spec);
  }
  edit(spec);
  factoryRun(world).children = childSchematics(world);
}

function childSchematics(world: World): Record<string, ChildSchematic> {
  const schematics: Record<string, ChildSchematic> = {};
  for (const [name, spec] of specs(world)) {
    schematics[qualified(name)] = {
      factory: async () => {
        spec.ran = true;
        try {
          for (const behaviour of spec.behaviours) await behaviour();
        } catch (error) {
          // A factory that throws returns nothing, so an evaluation hands over what it reported (E-47).
          throw spec.role === "evaluation" && isFileRefusal(error) ? Object.assign(error, { [REPORTED_BEFORE_REFUSAL]: spec.findings }) : error;
        }
        if (spec.leavesInvokeRunning) void invoke(NEVER_RETURNS).catch(() => undefined);
        if (spec.fails) throw new Error(`the child schematic "${name}" failed`);
        if (spec.role === "evaluation") return { items: spec.findings };
        return spec.result === undefined ? undefined : spec.result();
      },
      ...(spec.role === undefined ? {} : { role: spec.role }),
      ...(spec.requires === undefined ? {} : { requires: spec.requires }),
      ...(spec.packageDir !== undefined ? { packageDir: spec.packageDir } : spec.result === undefined ? {} : { packageDir: resultSchema() }),
    };
  }
  schematics[NEVER_RETURNS] = { factory: () => new Promise(() => {}) };
  // The harness knows a collection through its schematics: one never invoked declares it.
  for (const collection of declared(world)) schematics[`${collection}:declared-collection`] ??= { factory: () => undefined };
  return schematics;
}

function declared(world: World): Set<string> {
  return ((world[DECLARED] as Set<string> | undefined) ??= new Set());
}

function replies(world: World): Map<string, Reply> {
  return ((world[REPLIES] as Map<string, Reply> | undefined) ??= new Map());
}

async function reply(world: World, name: string): Promise<Reply> {
  await ranRun(world);
  const received = replies(world).get(name);
  if (received === undefined) throw new Error(`the child schematic "${name}" was not invoked`);
  return received;
}

/** The scenarios write A-9's causes in words; the SDK carries them as kebab-case reasons. */
const REASON: Record<string, string> = {
  exception: "exception",
  "invalid input": "invalid-input",
  "invalid Result": "invalid-result",
  "runner guard": "runner-guard",
  "Instruction rejected": "instruction-rejected",
  "invoke still running": "invoke-still-running",
};

function expectChildFailed(error: unknown, name: string, cause?: string): void {
  expect(error).toBeInstanceOf(ChildFailedError);
  expect((error as ChildFailedError).child).toBe(qualified(name));
  if (cause !== undefined) expect((error as ChildFailedError).reason).toBe(REASON[cause] as never);
}

function invokeAction(world: World, name: string, recover: boolean): void {
  factoryRun(world).actions.push(async () => {
    try {
      const result = await invoke(qualified(name));
      replies(world).set(name, { result, hasResult: result !== undefined });
    } catch (error) {
      replies(world).set(name, { hasResult: false, error });
      if (!recover) throw error;
      world[RECOVERED] = error;
    }
  });
}

export const INVOKE_STEPS: readonly StepDefinition[] = [
  {
    phrase: 'a Manifest with the local collection "{collection}"',
    run: (world, [collection]) => {
      declared(world).add(collection as string);
      factoryRun(world).children = childSchematics(world);
    },
  },
  {
    phrase: 'the author invokes the name "{name}" and recovers from its failure',
    run: (world, [name]) =>
      void factoryRun(world).actions.push(async () => {
        try {
          await invoke(name as string);
        } catch (error) {
          world[RECOVERED] = error;
        }
      }),
  },
  {
    phrase: 'the recovered failure is an unknown-schematic error naming the collection "{collection}" and the schematic "{schematic}"',
    run: async (world, [collection, schematic]) => {
      await ranRun(world);
      expect(world[RECOVERED]).toBeInstanceOf(UnknownSchematicError);
      expect((world[RECOVERED] as UnknownSchematicError).collection).toBe(collection as string);
      expect((world[RECOVERED] as UnknownSchematicError).schematic).toBe(schematic as string);
    },
  },
  {
    phrase: 'a child schematic "{child}" that declares the role "{role}" and reports the finding "{rule}" with the severity "{severity}" for the path "{path}"',
    run: (world, [name, role, rule, severity, path]) =>
      defineChild(world, name as string, (spec) => {
        spec.role = role as ChildSchematic["role"];
        spec.findings.push({ rule, message: `${rule as string} reported`, severity, path });
      }),
  },
  {
    phrase: 'a child schematic "{child}" that declares the role "evaluation" and reads the file "{path}" without handling the refusal',
    run: (world, [name, path]) =>
      defineChild(world, name as string, (spec) => {
        spec.role = "evaluation";
        spec.behaviours.push(() => find(path as string).read());
      }),
  },
  {
    phrase: 'the author reports the findings of the child schematic "{child}"',
    run: (world, [name]) => {
      const run = factoryRun(world);
      run.actions.push(() => {
        const received = replies(world).get(name as string)?.result as { items?: Array<Record<string, unknown>> } | undefined;
        if (received?.items === undefined) throw new Error(`the child schematic "${name as string}" returned no Findings`);
        run.findings.push(...received.items);
      });
    },
  },
  {
    phrase: 'the child schematic "{child}" returned the Findings "{rules}"',
    run: async (world, [name, rules]) => {
      const received = (await reply(world, name as string)).result as { items: Array<Record<string, unknown>> };
      expect(received.items.map((finding) => finding.rule).join(", ")).toBe(rules as string);
    },
  },
  {
    phrase: "no child failure was recovered",
    run: async (world) => {
      await ranRun(world);
      expect(world[RECOVERED]).toBeUndefined();
    },
  },
  {
    phrase: 'a child schematic "{child}" whose Result is the content of the file "{path}"',
    run: (world, [name, path]) => defineChild(world, name as string, (spec) => void (spec.result = () => find(path as string).read())),
  },
  {
    phrase: 'a child schematic "{child}" that adds the import "{name}" from "{module}" to the file "{path}"',
    run: (world, [name, binding, module, path]) =>
      defineChild(world, name as string, (spec) =>
        void spec.behaviours.push(async () => {
          await ts.find(path as string).addImport(binding as string, module as string);
        })
      ),
  },
  {
    // A type view is plain data; the child returns it as the JSON text of its Result.
    phrase: 'a child schematic "{child}" that asks its Dialect handle on the file "{path}" for its types',
    run: (world, [name, path]) =>
      defineChild(world, name as string, (spec) => void (spec.result = async () => JSON.stringify(await ts.find(path as string).types()))),
  },
  {
    phrase: 'a child schematic "{child}" whose runner receives the requirement "{capability}" of the dialect "{dialect}" and that asks its Dialect handle on the file "{path}" for its types',
    run: (world, [name, capability, dialect, path]) =>
      defineChild(world, name as string, (spec) => {
        spec.requires = { [dialect as string]: [capability as string] };
        spec.result = async () => JSON.stringify(await ts.find(path as string).types());
      }),
  },
  {
    phrase: 'the Result of the child schematic "{child}" is a type view of the file "{path}"',
    run: async (world, [name, path]) => {
      const received = await reply(world, name as string);
      expectSuccess(world);
      expect(JSON.parse(received.result as string).path).toBe(path as string);
    },
  },
  {
    phrase: 'the invoke of the child schematic "{child}" failed because the requirement "{capability}" of the dialect "{dialect}" is not declared',
    run: async (world, [name, capability, dialect]) => {
      await ranRun(world);
      expectChildFailed(world[RECOVERED], name as string, "exception");
      expect((world[RECOVERED] as Error).message).toContain(`requirement "${capability as string}" of the dialect "${dialect as string}"`);
    },
  },
  {
    phrase: 'a child schematic "{child}" that fails when it runs',
    run: (world, [name]) => defineChild(world, name as string, (spec) => void (spec.fails = true)),
  },
  {
    phrase: 'a child schematic "{child}" that returns while an invoke it made is still running',
    run: (world, [name]) => defineChild(world, name as string, (spec) => void (spec.leavesInvokeRunning = true)),
  },
  {
    phrase: 'the author invokes the child schematic "{child}"',
    run: (world, [name]) => invokeAction(world, name as string, false),
  },
  {
    phrase: 'the author invokes the child schematic "{child}" and recovers from its failure',
    run: (world, [name]) => invokeAction(world, name as string, true),
  },
  {
    phrase: 'the Result of the child schematic "{child}" contains "{text}"',
    run: async (world, [name, text]) => {
      const received = await reply(world, name as string);
      expectSuccess(world);
      expect(received.result as string).toContain(text as string);
    },
  },
  {
    phrase: 'the child schematic "{child}" returned no Result',
    run: async (world, [name]) => void expect((await reply(world, name as string)).hasResult).toBe(false),
  },
  {
    phrase: "the factory completes without failure",
    run: (world) => expectSuccess(world),
  },
  {
    phrase: 'the recovered failure is a child-failed error naming the child "{child}" with the cause "{cause}"',
    run: async (world, [name, cause]) => {
      await ranRun(world);
      expectChildFailed(world[RECOVERED], name as string, cause as string);
    },
  },
  {
    phrase: 'a child schematic "{child}" declaring the required input "{input}" of type "{type}"',
    run: (world, [name, input, type]) =>
      defineChild(world, name as string, (spec) => {
        const dir = scratchDirectory("child-");
        writeFileSync(join(dir, "schema.json"), JSON.stringify({ properties: { [input as string]: { type, label: input, required: true } } }));
        spec.packageDir = dir;
      }),
  },
  {
    phrase: 'the recovered failure says the input "{input}" is missing',
    run: async (world, [input]) => {
      await ranRun(world);
      expect((world[RECOVERED] as Error).message).toContain(`invalid input: ${input as string} is missing`);
    },
  },
  {
    phrase: 'the factory of the child schematic "{child}" has not run',
    run: async (world, [name]) => {
      await ranRun(world);
      const spec = specs(world).get(name as string);
      if (spec === undefined) throw new Error(`no child schematic "${name as string}" was defined`);
      expect(spec.ran).toBeUndefined();
    },
  },
  {
    phrase: 'the factory fails with a child-failed error naming the child "{child}"',
    run: (world, [name]) => {
      factoryRun(world).failureExpected = true;
      expectChildFailed(endedRun(world).error, name as string);
    },
  },
  {
    phrase: 'the reply of the child schematic "{child}" carries the typed error with the cause "{cause}" and no Result',
    run: async (world, [name, cause]) => {
      const received = await reply(world, name as string);
      expectChildFailed(received.error, name as string, cause as string);
      expect(received.hasResult).toBe(false);
    },
  },
  {
    phrase: 'the reply of the child schematic "{child}" carries the Result and no error',
    run: async (world, [name]) => {
      const received = await reply(world, name as string);
      expect(received.error).toBeUndefined();
      expect(received.hasResult).toBe(true);
    },
  },
];

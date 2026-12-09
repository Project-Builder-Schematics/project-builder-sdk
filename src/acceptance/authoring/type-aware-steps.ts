import { expect } from "bun:test";
import { RequirementNotDeclaredError } from "../../commons/index.ts";
import type { TypeView } from "../../dialects/typescript/index.ts";
import { afterScenario, type StepDefinition, type World } from "../runner/steps.ts";
import { endedRun, factoryRun, ranRun } from "../shared/factory-run.ts";
import { onHandle, recordOutcome, type DialectHandle, type Outcome } from "./handle-steps.ts";

function typeReportOf(result: object): { builds: number; modulesWithoutTypes: readonly string[] } {
  return (result as Record<symbol, { builds: number; modulesWithoutTypes: readonly string[] }>)[Symbol.for("@pbuilder/sdk:test/type-report")] ?? { builds: 0, modulesWithoutTypes: [] };
}

type TypedHandle = DialectHandle & { types(): Promise<TypeView> };

async function recorded(world: World): Promise<Outcome> {
  await ranRun(world);
  const outcome = world.outcome as Outcome | undefined;
  if (outcome === undefined) throw new Error("no outcome was recorded");
  return outcome;
}

async function recordedView(world: World): Promise<TypeView> {
  const outcome = await recorded(world);
  if (!("value" in outcome)) throw new Error(`the types were refused: ${String((outcome.rejection as Error).message)}`);
  return outcome.value as TypeView;
}

function expectUndeclared(error: unknown, capability: string, dialect: string): void {
  expect(error).toBeInstanceOf(RequirementNotDeclaredError);
  expect((error as RequirementNotDeclaredError).capability).toBe(capability);
  expect((error as RequirementNotDeclaredError).dialect).toBe(dialect);
  expect((error as Error).message).toContain(`requirement "${capability}" of the dialect "${dialect}"`);
}

export const TYPE_AWARE_STEPS: readonly StepDefinition[] = [
  {
    phrase: 'the runner of the factory receives the requirement "{capability}" of the dialect "{dialect}"',
    run: (world, [capability, dialect]) => {
      const run = factoryRun(world);
      run.requires = { ...run.requires, [dialect as string]: [...(run.requires?.[dialect as string] ?? []), capability as string] };
    },
  },
  {
    phrase: 'the author asks the Dialect handle "{handle}" for its types',
    run: (world, [handle]) => onHandle(world, handle as string, (h) => (h as TypedHandle).types()),
  },
  {
    phrase: 'the author asks the Dialect handle "{handle}" for its types and records the outcome',
    run: (world, [handle]) => recordOutcome(world, handle as string, (h) => (h as TypedHandle).types()),
  },
  {
    phrase: 'the recorded outcome is a type view of the file "{path}"',
    run: async (world, [path]) => {
      const view = await recordedView(world);
      expect(view.path).toBe(path as string);
      expect(Object.isFrozen(view)).toBe(true);
    },
  },
  {
    // The factory added `import { x } from "./x"`; the view of the file as it started knows no `x`.
    phrase: 'the recorded outcome is a type view of the file "{path}" as it was when the Run started',
    run: async (world, [path]) => {
      const view = await recordedView(world);
      expect(view.path).toBe(path as string);
      expect(view.types.a).toBe("number");
      expect(Object.hasOwn(view.types, "x")).toBe(false);
    },
  },
  {
    phrase: 'the recorded outcome is a refusal naming the missing declaration of the capability "{capability}" of the dialect "{dialect}"',
    // A step that follows may invoke a child, so the factory runs once every step has been read.
    run: (world, [capability, dialect]) => {
      afterScenario(world, async () => {
        const outcome = await recorded(world);
        if (!("rejection" in outcome)) throw new Error("no refusal was recorded");
        expectUndeclared(outcome.rejection, capability as string, dialect as string);
      });
    },
  },
  {
    phrase: 'the factory fails because the requirement "{capability}" of the dialect "{dialect}" is not declared',
    run: (world, [capability, dialect]) => {
      factoryRun(world).failureExpected = true;
      expectUndeclared(endedRun(world).error, capability as string, dialect as string);
    },
  },
  {
    phrase: 'the Run has built the type-aware program exactly "{n}" time',
    run: async (world, [n]) => {
      await ranRun(world);
      expect(typeReportOf(endedRun(world)).builds).toBe(Number(n));
    },
  },
  {
    phrase: "the Run has built no type-aware program",
    run: async (world) => {
      await ranRun(world);
      expect(typeReportOf(endedRun(world)).builds).toBe(0);
    },
  },
  {
    phrase: 'the Run\'s tree served a read of the file "{path}"',
    run: async (world, [path]) => {
      await ranRun(world);
      expect(endedRun(world).reads.get(path as string) ?? 0).toBeGreaterThan(0);
    },
  },
  {
    phrase: 'the recorded types resolve the import "{name}" of the file "{path}" to the type "{type}"',
    run: async (world, [name, path, type]) => {
      const view = await recordedView(world);
      expect(view.path).toBe(path as string);
      expect(view.types[name as string]).toBe(type as string);
    },
  },
  {
    phrase: 'the runner reports the modules without types "{modules}"',
    run: async (world, [modules]) => {
      await ranRun(world);
      expect([...typeReportOf(endedRun(world)).modulesWithoutTypes].sort()).toEqual((modules as string).split(",").map((name) => name.trim()).sort());
    },
  },
  {
    phrase: "the runner reports no module without types",
    run: async (world) => {
      await ranRun(world);
      expect(typeReportOf(endedRun(world)).modulesWithoutTypes).toEqual([]);
    },
  },
];

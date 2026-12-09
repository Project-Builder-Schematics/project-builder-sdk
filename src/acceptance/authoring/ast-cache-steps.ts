import { expect } from "bun:test";
import type { StepDefinition, World } from "../runner/steps.ts";
import { factoryRun, ranRun } from "../shared/factory-run.ts";

async function stateOf(world: World, handle: string): Promise<{ live: boolean; registered: boolean }> {
  const state = (await ranRun(world)).cacheStates.get(handle);
  if (state === undefined) throw new Error(`no handle "${handle}" is open`);
  return state;
}

export const AST_CACHE_STEPS: readonly StepDefinition[] = [
  {
    // The limit is what CA-42 resolves; the SDK receives the resolved value, so the step hands it over.
    phrase: 'a Session whose AST cache limit is "{limit}"',
    run: (world, [limit]) => void (factoryRun(world).astCacheLimit = limit === "unbounded" ? limit : Number(limit)),
  },
  {
    phrase: 'the runner of the factory receives the AST cache limit "{limit}"',
    run: (world, [limit]) => void (factoryRun(world).astCacheLimit = limit === "unbounded" ? limit : Number(limit)),
  },
  {
    // The harness hands the Session what the runner would receive, and with no limit it keeps every AST.
    phrase: "the runner of the factory receives no AST cache limit",
    run: (world) => void (factoryRun(world).astCacheLimit = undefined),
  },
  {
    phrase: 'the Dialect handle "{handle}" holds a live AST',
    run: async (world, [handle]) => void expect((await stateOf(world, handle as string)).live).toBe(true),
  },
  {
    phrase: 'the Dialect handle "{handle}" holds no live AST',
    run: async (world, [handle]) => void expect((await stateOf(world, handle as string)).live).toBe(false),
  },
  {
    phrase: 'the Dialect handle "{handle}" is registered in the Session',
    run: async (world, [handle]) => void expect((await stateOf(world, handle as string)).registered).toBe(true),
  },
  {
    phrase: 'the Dialect handle "{handle}" is not registered in the Session',
    run: async (world, [handle]) => void expect((await stateOf(world, handle as string)).registered).toBe(false),
  },
];

import { expect } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { NotUtf8Error } from "../../commons/index.ts";
import type { StepDefinition, World } from "../runner/steps.ts";
import { endedRun, expectSuccess, factoryRun, ranRun } from "../shared/factory-run.ts";
import { PROJECT_ROOT, Refusal, serveRunner, type RunnerRequest } from "../shared/runner-process.ts";
import type { Outcome } from "./handle-steps.ts";

/** A seed is a string, so a lone surrogate stands for bytes that are not valid UTF-8. */
const NOT_UTF8 = "\uD800\uDBFF";

interface Unchecked {
  path: string;
  cause: string;
  message: string;
  stopped?: boolean;
}

interface RepliedFindings {
  items: Array<Record<string, unknown>>;
  unchecked?: Unchecked[];
  truncated?: { findingsTotal: number; findingsReported: number };
}

/** The Findings of the Reply, after checking the run succeeded. */
async function replied(world: World): Promise<RepliedFindings> {
  await ranRun(world);
  expectSuccess(world);
  return endedRun(world).result as RepliedFindings;
}

async function unchecked(world: World, path: string): Promise<Unchecked> {
  const entry = (await replied(world)).unchecked?.find((each) => each.path === path);
  if (entry === undefined) throw new Error(`the Reply does not list the unchecked file "${path}"`);
  return entry;
}

interface RunnerRun {
  readonly exitCode: number;
  readonly stderr: string;
  readonly requests: readonly RunnerRequest[];
}

let runnerRuns = 0;

/**
 * The steps' closures cannot cross into the runner process, so the same read of the same workspace
 * runs again there, the stand-in engine answering as the engine does (-32009 for content that is
 * not valid UTF-8).
 */
async function inRunner(world: World, factory: string, root?: { readonly role: string; readonly name: string }): Promise<RunnerRun> {
  const seed = factoryRun(world).seed;
  const dir = join(PROJECT_ROOT, "node_modules/.pbuilder-acceptance", `incomplete-${process.pid}-${runnerRuns++}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "schema.json"), JSON.stringify({ properties: {} }));
  writeFileSync(join(dir, "factory.js"), factory);
  try {
    const argv = ["--factory", pathToFileURL(join(dir, "factory.js")).href, "--input", "{}"];
    if (root !== undefined) argv.push("--role", root.role, "--name", root.name);
    return await serveRunner(argv, (request) => {
      if (request.method === "tree.read") {
        const path = request.params.path!;
        const content = seed[path];
        if (content === undefined) return null;
        if (!content.isWellFormed()) return new Refusal({ code: -32009, message: "content is not valid UTF-8 text", data: { path } });
        return { content };
      }
      return request.method === "ir.emit" ? { appliedCount: 0 } : {};
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const commonsUrl = (): string => pathToFileURL(join(PROJECT_ROOT, "src/commons/index.ts")).href;
const typescriptUrl = (): string => pathToFileURL(join(PROJECT_ROOT, "src/dialects/typescript/index.ts")).href;

/** The factory of a runner scenario: what reads the file, by the cause the scenario expects. */
function refusingFactory(cause: string, path: string): string {
  const quoted = JSON.stringify(path);
  switch (cause) {
    case "not-utf8":
      return `import { find } from ${JSON.stringify(commonsUrl())};\nexport default async () => { await find(${quoted}).read(); };\n`;
    case "unparsable":
      return `import * as ts from ${JSON.stringify(typescriptUrl())};\nexport default async () => { ts.find(${quoted}).addImport("y", "./y"); };\n`;
    default:
      throw new Error(`no refusing factory for the cause "${cause}"`);
  }
}

const RUNNER_RUN = "incompleteRunnerRun";

function reportFinding(world: World, finding: Record<string, unknown>): void {
  const run = factoryRun(world);
  run.actions.push(() => void run.findings.push(finding));
}

export const INCOMPLETE_RUN_STEPS: readonly StepDefinition[] = [
  {
    phrase: 'a workspace containing the file "{path}" with content that is not valid UTF-8',
    run: (world, [path]) => void (factoryRun(world).seed[path as string] = NOT_UTF8),
  },
  {
    phrase: 'the recorded outcome is a not-UTF-8 error naming the path "{path}"',
    run: async (world, [path]) => {
      await ranRun(world);
      const outcome = world.outcome as Outcome | undefined;
      if (outcome === undefined || !("rejection" in outcome)) throw new Error("no rejection was recorded");
      expect(outcome.rejection).toBeInstanceOf(NotUtf8Error);
      expect((outcome.rejection as NotUtf8Error).path).toBe(path as string);
    },
  },
  {
    phrase: 'the factory fails with a not-UTF-8 error naming the path "{path}"',
    run: async (world, [path]) => {
      await ranRun(world);
      factoryRun(world).failureExpected = true;
      const error = endedRun(world).error;
      expect(error).toBeInstanceOf(NotUtf8Error);
      expect((error as NotUtf8Error).path).toBe(path as string);
    },
  },
  {
    phrase: 'the author reports the findings, each with a message of "{bytes}" bytes:',
    run: (world, [bytes, table]) => {
      const [, ...rows] = table as string[][];
      for (const [rule, severity, path] of rows) reportFinding(world, { rule, severity, path, message: "m".repeat(Number(bytes)) });
    },
  },
  {
    phrase: 'the Reply lists the unchecked file "{path}" with the cause "{cause}"',
    run: async (world, [path, cause]) => void expect((await unchecked(world, path as string)).cause).toBe(cause as string),
  },
  {
    phrase: 'the Reply lists the unchecked file "{path}" with the cause "{cause}" and marks the evaluation as stopped there',
    run: async (world, [path, cause]) => {
      const entry = await unchecked(world, path as string);
      expect(entry.cause).toBe(cause as string);
      expect(entry.stopped).toBe(true);
    },
  },
  {
    phrase: 'the Reply lists exactly the unchecked files "{paths}"',
    run: async (world, [paths]) =>
      void expect(((await replied(world)).unchecked ?? []).map((entry) => entry.path).join(", ")).toBe(paths as string),
  },
  {
    phrase: "the Reply lists no unchecked file",
    run: async (world) => void expect((await replied(world)).unchecked).toBeUndefined(),
  },
  {
    phrase: "the Reply carries no findings",
    run: async (world) => void expect((await replied(world)).items).toEqual([]),
  },
  {
    phrase: "the Reply carries no truncation",
    run: async (world) => void expect((await replied(world)).truncated).toBeUndefined(),
  },
  {
    phrase: 'the Reply reports "{reported}" of "{total}" findings',
    run: async (world, [reported, total]) => {
      const { truncated } = await replied(world);
      expect(truncated?.findingsReported).toBe(Number(reported));
      expect(truncated?.findingsTotal).toBe(Number(total));
    },
  },
  {
    phrase: 'the runner reports a refusal with the cause "{cause}" naming the path "{path}"',
    run: async (world, [cause, path]) => {
      await ranRun(world);
      factoryRun(world).failureExpected = true;
      const error = endedRun(world).error as { cause?: unknown; path?: unknown } | undefined;
      expect(error?.cause).toBe(cause as string);
      expect(error?.path).toBe(path as string);
      const served = await inRunner(world, refusingFactory(cause as string, path as string));
      const lines = served.stderr.trimEnd().split("\n");
      const kind = (cause as string).replaceAll("-", "_");
      expect(lines.at(-2)).toBe(`pbuilder-runner-fault: ${JSON.stringify({ kind, path })}`);
      expect(lines.at(-1)).toContain("failed");
      expect(served.exitCode).not.toBe(0);
    },
  },
  {
    phrase: 'the runner reports the Result with the unchecked file "{path}" with the cause "{cause}"',
    run: async (world, [path, cause]) => {
      await ranRun(world);
      const factory = `import { find } from ${JSON.stringify(commonsUrl())};\nexport default async () => { try { await find(${JSON.stringify(path)}).read(); } catch {} return { items: [] }; };\n`;
      const served = await inRunner(world, factory, { role: "evaluation", name: "app:hex-boundaries" });
      world[RUNNER_RUN] = served;
      expect(served.exitCode).toBe(0);
      const commit = served.requests.find((request) => request.method === "ir.commit");
      expect((commit?.params.result as RepliedFindings | undefined)?.unchecked).toMatchObject([{ path, cause }]);
    },
  },
  {
    phrase: 'the runner sends no other message about the file "{path}"',
    run: (world, [path]) => {
      const served = world[RUNNER_RUN] as RunnerRun | undefined;
      if (served === undefined) throw new Error("the runner has not run");
      expect(served.stderr).not.toContain(path as string);
      expect(served.stderr).not.toContain("pbuilder-runner-fault");
      for (const request of served.requests) {
        if (request.method === "tree.read" || request.method === "ir.commit") continue;
        expect(JSON.stringify(request)).not.toContain(path as string);
      }
    },
  },
];

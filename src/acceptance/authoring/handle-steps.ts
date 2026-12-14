import { expect } from "bun:test";
import type { FunctionDeclaration, SourceFile } from "ts-morph";
import * as commons from "../../commons/index.ts";
import { DialectParseError, ReadTooLargeError } from "../../commons/index.ts";
import type { StepDefinition, World } from "../runner/steps.ts";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { endedRun, factoryRun, ranRun } from "../shared/factory-run.ts";
import { PROJECT_ROOT, Refusal, serveRunner } from "../shared/runner-process.ts";

/** A Dialect handle: thenable, with one method per op plus read, replaceContent and modify. */
export type DialectHandle = PromiseLike<unknown> & {
  addImport(name: string, from: string): DialectHandle;
  replaceContent(content: string): DialectHandle;
  read(): Promise<string | undefined>;
  modify(edit: (ast: SourceFile) => void): DialectHandle;
};

let readCeilingRuns = 0;

export type Outcome = { readonly value: unknown } | { readonly rejection: unknown };

/** E-41: the typed read-ceiling error, naming the path, the size when given, and the limit. */
function expectReadCeiling(error: unknown, path: string, limit: string, size?: string): void {
  expect(error).toBeInstanceOf(ReadTooLargeError);
  const ceiling = error as ReadTooLargeError;
  expect(ceiling.path).toBe(path);
  expect(ceiling.limit).toBe(Number(limit));
  expect(ceiling.message).toContain(`"${path}"`);
  expect(ceiling.message).toContain(`${limit} bytes`);
  if (size !== undefined) expect(ceiling.size).toBe(Number(size));
}

function handleIn(handles: Map<string, unknown>, name: string): DialectHandle {
  const handle = handles.get(name);
  if (handle === undefined) throw new Error(`no handle "${name}" is open`);
  return handle as DialectHandle;
}

/** Adds an action on a handle. A Dialect handle is thenable, so an action that must not wait returns nothing. */
export function onHandle(world: World, name: string, act: (handle: DialectHandle, handles: Map<string, unknown>) => unknown): void {
  factoryRun(world).actions.push((handles) => act(handleIn(handles, name), handles));
}

/** `and records the outcome` never aborts the factory; the outcome replaces any earlier one. */
export function recordOutcome(world: World, name: string, outcomeOf: (handle: DialectHandle) => PromiseLike<unknown>): void {
  onHandle(world, name, async (handle) => {
    try {
      world.outcome = { value: await outcomeOf(handle) } satisfies Outcome;
    } catch (rejection) {
      world.outcome = { rejection } satisfies Outcome;
    }
  });
}

/**
 * The handle the run opened under this name, after running the factory if no step ended it.
 * Wrapped, because returning a thenable Dialect handle from an async function would await it.
 */
async function openedHandle(world: World, name: string): Promise<{ readonly handle: object }> {
  return { handle: handleIn((await ranRun(world)).handles, name) };
}

export const HANDLE_STEPS: readonly StepDefinition[] = [
  {
    phrase: 'the author adds the import "{name}" from "{module}" through the Dialect handle "{handle}" and waits for it',
    run: (world, [name, module, handle]) => onHandle(world, handle as string, (h) => h.addImport(name as string, module as string)),
  },
  {
    phrase: 'the author adds the import "{name}" from "{module}" through the Dialect handle "{handle}" without waiting',
    run: (world, [name, module, handle]) =>
      onHandle(world, handle as string, (h) => {
        h.addImport(name as string, module as string);
      }),
  },
  {
    phrase: 'the author replaces the content through the Dialect handle "{handle}" with "{text}"',
    run: (world, [handle, text]) =>
      onHandle(world, handle as string, (h) => {
        h.replaceContent(text as string);
      }),
  },
  {
    phrase: 'the author reads through the Dialect handle "{handle}"',
    run: (world, [handle]) => onHandle(world, handle as string, (h) => h.read()),
  },
  {
    phrase: 'the author appends the statement "{text}" through .modify() on the Dialect handle "{handle}"',
    run: (world, [text, handle]) =>
      onHandle(world, handle as string, (h) => {
        h.modify((ast) => void ast.addStatements(text as string));
      }),
  },
  {
    phrase: 'the author keeps the function "{name}" as the node "{node}" through .modify() on the Dialect handle "{handle}"',
    run: (world, [name, node, handle]) =>
      onHandle(world, handle as string, (h, handles) => {
        h.modify((ast) => void handles.set(`node ${node as string}`, ast.getFunctionOrThrow(name as string)));
      }),
  },
  {
    phrase: 'the author renames the kept node "{node}" to "{newName}" through .modify() on the Dialect handle "{handle}"',
    run: (world, [node, newName, handle]) =>
      onHandle(world, handle as string, (h, handles) => {
        h.modify(() => void (handles.get(`node ${node as string}`) as FunctionDeclaration).rename(newName as string));
      }),
  },
  {
    phrase: 'the author waits for the Dialect handle "{handle}" and records the outcome',
    run: (world, [handle]) => recordOutcome(world, handle as string, (h) => h),
  },
  {
    phrase: 'the author adds the import "{name}" from "{module}" through the Dialect handle "{handle}" and records the outcome',
    run: (world, [name, module, handle]) =>
      recordOutcome(world, handle as string, (h) => h.addImport(name as string, module as string)),
  },
  {
    phrase: 'the author reads through the Dialect handle "{handle}" and records the outcome',
    run: (world, [handle]) => recordOutcome(world, handle as string, (h) => h.read()),
  },
  {
    phrase: 'the recorded outcome is a rejection naming the binding "{name}"',
    run: async (world, [name]) => {
      await ranRun(world);
      const outcome = world.outcome as Outcome | undefined;
      if (outcome === undefined) throw new Error("no outcome was recorded");
      expect("rejection" in outcome).toBe(true);
      const rejection = (outcome as { rejection: unknown }).rejection;
      expect(rejection).toBeInstanceOf(Error);
      expect((rejection as Error).message).toStartWith("dialect operation failed: ");
      expect((rejection as Error).message).toContain(`binding named ${JSON.stringify(name)}`);
    },
  },
  {
    phrase: 'the Dialect handle "{handle}" offers .modify()',
    run: async (world, [handle]) => {
      const { handle: opened } = await openedHandle(world, handle as string);
      expect(typeof (opened as { modify?: unknown }).modify).toBe("function");
    },
  },
  {
    phrase: 'the author opens the commons handle "{handle}" on the file "{path}"',
    run: (world, [handle, path]) =>
      void factoryRun(world).actions.push((handles) => void handles.set(handle as string, commons.find(path as string))),
  },
  {
    phrase: 'the commons handle "{handle}" offers no .modify()',
    run: async (world, [handle]) => {
      const { handle: opened } = await openedHandle(world, handle as string);
      expect(typeof (opened as { read?: unknown }).read).toBe("function");
      expect("modify" in opened).toBe(false);
    },
  },
  {
    phrase: 'the author reads the file "{path}" through the commons handle',
    run: (world, [path]) => void factoryRun(world).actions.push(() => commons.find(path as string).read()),
  },
  {
    phrase: 'the author reads the file "{path}" through the commons handle and records the outcome',
    run: (world, [path]) =>
      void factoryRun(world).actions.push(async () => {
        try {
          world.outcome = { value: await commons.find(path as string).read() } satisfies Outcome;
        } catch (rejection) {
          world.outcome = { rejection } satisfies Outcome;
        }
      }),
  },
  {
    phrase: 'the recorded outcome is a parse error naming the path "{path}"',
    run: async (world, [path]) => {
      await ranRun(world);
      const outcome = world.outcome as Outcome | undefined;
      if (outcome === undefined || !("rejection" in outcome)) throw new Error("no rejection was recorded");
      expect(outcome.rejection).toBeInstanceOf(DialectParseError);
      expect((outcome.rejection as DialectParseError).path).toBe(path as string);
      expect((outcome.rejection as Error).message).toContain(`"${path as string}"`);
    },
  },
  {
    phrase: 'the recorded outcome is a parse error naming the path "{path}" at line "{line}" and column "{column}"',
    run: async (world, [path, line, column]) => {
      await ranRun(world);
      const outcome = world.outcome as Outcome | undefined;
      if (outcome === undefined || !("rejection" in outcome)) throw new Error("no rejection was recorded");
      const error = outcome.rejection as DialectParseError;
      expect(error).toBeInstanceOf(DialectParseError);
      expect(error.path).toBe(path as string);
      expect(error.message).toContain(`"${path as string}"`);
      expect(error.line).toBe(Number(line));
      expect(error.column).toBe(Number(column));
    },
  },
  {
    phrase: 'the recorded outcome is a read-ceiling error naming the path "{path}", the size "{n}" bytes and the limit "{limit}" bytes',
    run: async (world, [path, n, limit]) => {
      await ranRun(world);
      const outcome = world.outcome as Outcome | undefined;
      if (outcome === undefined || !("rejection" in outcome)) throw new Error("no rejection was recorded");
      expectReadCeiling(outcome.rejection, path as string, limit as string, n as string);
    },
  },
  {
    // The steps' closures cannot cross into the runner process, so the same read of the same
    // workspace runs again there, the stand-in engine refusing it as the engine does (-32007).
    phrase: 'the runner reports a read-ceiling failure naming the path "{path}", the size "{n}" bytes and the limit "{limit}" bytes',
    run: async (world, [path, n, limit]) => {
      expectReadCeiling(endedRun(world).error, path as string, limit as string, n as string);
      factoryRun(world).failureExpected = true;
      const seed = factoryRun(world).seed;
      const dir = join(PROJECT_ROOT, "node_modules/.pbuilder-acceptance", `read-ceiling-${process.pid}-${readCeilingRuns++}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "schema.json"), JSON.stringify({ properties: {} }));
      writeFileSync(
        join(dir, "factory.js"),
        `import { find } from ${JSON.stringify(pathToFileURL(join(PROJECT_ROOT, "src/commons/index.ts")).href)};\nexport default async () => { await find(${JSON.stringify(path)}).read(); };\n`
      );
      try {
        const cap = Number(limit);
        const served = await serveRunner(["--factory", pathToFileURL(join(dir, "factory.js")).href, "--input", "{}"], (request) => {
          if (request.method !== "tree.read") return {};
          const content = seed[request.params.path!];
          if (content === undefined) return null;
          const size = Buffer.byteLength(content);
          if (size <= cap) return { content };
          const data = { path: request.params.path, size, limit: cap };
          return new Refusal({ code: -32007, message: `read of "${data.path}" exceeds MaxSourceReadBytes (8 MiB): ${data.size} bytes`, data });
        });
        const lines = served.stderr.trimEnd().split("\n");
        expect(lines.at(-2)).toBe(`pbuilder-runner-fault: ${JSON.stringify({ kind: "read_ceiling_exceeded", path, size: Number(n), limit: Number(limit) })}`);
        expect(lines.at(-1)).toContain(`over the read limit of ${limit as string} bytes`);
        expect(served.exitCode).toBe(2);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    phrase: 'the factory fails with a read-ceiling error naming the path "{path}" and the limit "{limit}" bytes',
    run: (world, [path, limit]) => {
      factoryRun(world).failureExpected = true;
      expectReadCeiling(endedRun(world).error, path as string, limit as string);
    },
  },
  {
    phrase: 'the author replaces the content of the file "{path}" through the commons handle with "{text}"',
    run: (world, [path, text]) =>
      void factoryRun(world).actions.push(() => {
        commons.replaceContent(path as string, text as string);
      }),
  },
];

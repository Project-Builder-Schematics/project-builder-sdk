/**
 * A-9 in the harness: `runFactoryForTest` hosts the child schematics a factory invokes. A child
 * runs on a fork of the parent's tree; its edits join the run when it succeeds and are dropped
 * when it fails, and the parent receives its Result or a ChildFailedError naming the reason.
 */
import { describe, expect, it } from "bun:test";
import { runFactoryForTest } from "../../../../src/testing/index.ts";
import {
  ChildFailedError,
  FrameDepthExceededError,
  InvokeUnavailableError,
  UndeclaredCollectionError,
  UnknownSchematicError,
  create,
  find,
  invoke,
  replaceContent,
} from "../../../../src/commons/index.ts";

const ECHO = new URL("../../../fixtures/harness-children/echo/", import.meta.url).pathname;
const echo = { factory: (input: { count: number }) => `count ${input.count}`, packageDir: ECHO };

async function failure(fn: () => Promise<unknown>): Promise<unknown> {
  return fn().then(
    () => undefined,
    (err: unknown) => err
  );
}

describe("runFactoryForTest hosts child schematics (A-9)", () => {
  it("returns the child's Result, validated against the child's own schema", async () => {
    let seen: unknown;
    const { error } = await runFactoryForTest(
      async () => void (seen = await invoke("lib:echo", { count: 2 })),
      undefined,
      { children: { "lib:echo": echo } }
    );

    expect(error).toBeUndefined();
    expect(seen).toBe("count 2");
  });

  it("the child sees the parent's edits, and its own edits join the run", async () => {
    let seen: string | undefined;
    const { error, tree } = await runFactoryForTest(
      async () => {
        create("parent.txt", { template: "p", options: {} });
        await invoke("lib:writer");
        seen = await find("child.txt").read();
      },
      undefined,
      {
        children: {
          "lib:writer": {
            factory: async () => {
              const parent = await find("parent.txt").read();
              create("child.txt", { template: `saw ${parent}`, options: {} });
            },
          },
        },
      }
    );

    expect(error).toBeUndefined();
    expect(seen).toBe("saw p");
    expect(tree.get("child.txt")).toBe("saw p");
    expect(tree.get("parent.txt")).toBe("p");
  });

  it("a failed child's edits are discarded and the parent can recover", async () => {
    let caught: unknown;
    const { error, tree } = await runFactoryForTest(
      async () => {
        caught = await failure(() => invoke("lib:broken"));
        create("after.txt", { template: "a", options: {} });
      },
      undefined,
      {
        children: {
          "lib:broken": {
            factory: () => {
              create("child.txt", { template: "c", options: {} });
              throw new Error("boom");
            },
          },
        },
      }
    );

    expect(error).toBeUndefined();
    expect(caught).toBeInstanceOf(ChildFailedError);
    expect((caught as ChildFailedError).child).toBe("lib:broken");
    expect((caught as ChildFailedError).reason).toBe("exception");
    expect(tree.has("child.txt")).toBe(false);
    expect(tree.get("after.txt")).toBe("a");
  });

  it("names the reason: invalid input, invalid Result, a rejected Instruction", async () => {
    const reasons: unknown[] = [];
    await runFactoryForTest(
      async () => {
        for (const [name, inputs] of [["lib:echo", { count: "two" }], ["lib:liar", { count: 1 }], ["lib:clash", {}]] as const) {
          reasons.push(((await failure(() => invoke(name, inputs))) as ChildFailedError).reason);
        }
      },
      undefined,
      {
        seed: { "taken.txt": "x" },
        children: {
          "lib:echo": echo,
          "lib:liar": { factory: () => 42 as unknown as string, packageDir: ECHO },
          "lib:clash": { factory: () => void create("taken.txt", { template: "y", options: {} }) },
        },
      }
    );

    expect(reasons).toEqual(["invalid-input", "invalid-result", "instruction-rejected"]);
  });

  it("a child that returns while an invoke it sent is still running is a failed child", async () => {
    let caught: unknown;
    await runFactoryForTest(
      async () => void (caught = await failure(() => invoke("lib:hasty"))),
      undefined,
      {
        children: {
          "lib:hasty": { factory: () => void invoke("lib:slow").catch(() => undefined) },
          "lib:slow": { factory: () => new Promise<void>(() => {}) },
        },
      }
    );

    expect((caught as ChildFailedError).reason).toBe("invoke-still-running");
  });

  it("an unhandled child failure fails the parent and commits nothing", async () => {
    const { error, tree } = await runFactoryForTest(
      async () => {
        replaceContent("a.txt", "parent");
        await invoke("lib:broken");
      },
      undefined,
      { seed: { "a.txt": "seed" }, children: { "lib:broken": { factory: () => Promise.reject(new Error("boom")) } } }
    );

    expect(error).toBeInstanceOf(ChildFailedError);
    expect(tree.size).toBe(0);
  });

  it("a collection no child belongs to is undeclared; without children, invoke is not available", async () => {
    let undeclared: unknown;
    await runFactoryForTest(async () => void (undeclared = await failure(() => invoke("forms:render"))), undefined, {
      children: { "lib:echo": echo },
    });
    let unavailable: unknown;
    await runFactoryForTest(async () => void (unavailable = await failure(() => invoke("lib:echo", { count: 1 }))), undefined);

    expect(undeclared).toBeInstanceOf(UndeclaredCollectionError);
    expect((undeclared as UndeclaredCollectionError).collection).toBe("forms");
    expect(unavailable).toBeInstanceOf(InvokeUnavailableError);
  });

  it("an unknown schematic of a known collection rejects as UnknownSchematicError, which the parent can recover from", async () => {
    let caught: unknown;
    const { error, tree } = await runFactoryForTest(
      async () => {
        caught = await failure(() => invoke("lib:missing"));
        replaceContent("a.txt", "recovered");
      },
      undefined,
      { seed: { "a.txt": "seed" }, children: { "lib:echo": echo } }
    );

    expect(caught).toBeInstanceOf(UnknownSchematicError);
    expect((caught as UnknownSchematicError).collection).toBe("lib");
    expect((caught as UnknownSchematicError).schematic).toBe("missing");
    expect(error).toBeUndefined();
    expect(tree.get("a.txt")).toBe("recovered");
  });

  it("concurrent invokes run one after the other, as over the engine's single-in-flight wire", async () => {
    let seenByB: string | undefined;
    const { error, tree } = await runFactoryForTest(
      async () => void (await Promise.all([invoke("lib:a"), invoke("lib:b")])),
      undefined,
      {
        seed: { "a.txt": "seed" },
        children: {
          "lib:a": { factory: async () => void replaceContent("a.txt", "from a") },
          "lib:b": { factory: async () => void (seenByB = await find("a.txt").read()) },
        },
      }
    );

    expect(error).toBeUndefined();
    expect(seenByB).toBe("from a");
    expect(tree.get("a.txt")).toBe("from a");
  });

  it("a name that is not collection:schematic is rejected as such, not as an undeclared collection", async () => {
    let caught: unknown;
    await runFactoryForTest(async () => void (caught = await failure(() => invoke("nocolon"))), undefined, { children: { "lib:echo": echo } });

    expect(caught).not.toBeInstanceOf(UndeclaredCollectionError);
    expect((caught as Error).message).toContain('"nocolon"');
  });

  it("caps a Run at 32 Frames: the invoke past the limit is the parent's own error, which it can catch", async () => {
    let frames = 0;
    let refused: unknown;
    const deep = {
      factory: async () => {
        frames++;
        try {
          await invoke("lib:deep");
        } catch (err) {
          if (!(err instanceof FrameDepthExceededError)) throw err;
          refused = err;
        }
      },
    };

    const { error } = await runFactoryForTest(async () => void (await invoke("lib:deep")), undefined, { children: { "lib:deep": deep } });

    expect(error).toBeUndefined();
    expect(frames).toBe(31);
    expect(refused).toBeInstanceOf(FrameDepthExceededError);
    expect((refused as FrameDepthExceededError).limit).toBe(32);
  });

  it("an uncaught frame-depth error fails that Frame, which its parent receives as a failed child", async () => {
    let frames = 0;
    const deep = { factory: async () => void (frames++, await invoke("lib:deep")) };

    const { error } = await runFactoryForTest(async () => void (await invoke("lib:deep")), undefined, { children: { "lib:deep": deep } });

    expect(frames).toBe(31);
    expect(error).toBeInstanceOf(ChildFailedError);
    expect((error as ChildFailedError).reason).toBe("exception");
    expect((error as Error).message).toContain("32");
  });
});

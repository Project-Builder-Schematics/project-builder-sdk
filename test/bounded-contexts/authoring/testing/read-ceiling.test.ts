import { describe, expect, it } from "bun:test";
import { create, find, ReadTooLargeError } from "../../../../src/commons/index.ts";
import * as typescript from "../../../../src/dialects/typescript/index.ts";
import { SOURCE_READ_CAP_BYTES } from "../../../../src/shared-kernel/batch-cap.ts";
import { runFactoryForTest } from "../../../../src/testing/index.ts";

const BIG = "a".repeat(SOURCE_READ_CAP_BYTES + 1);
const BIG_TS = `//${"a".repeat(SOURCE_READ_CAP_BYTES - 1)}`;
const seed = { "big.txt": BIG, "big.ts": BIG_TS, "small.ts": "export const a = 1;\n" };

function expectReadCeiling(error: unknown, path: string): void {
  expect(error).toBeInstanceOf(ReadTooLargeError);
  expect((error as ReadTooLargeError).path).toBe(path);
  expect((error as ReadTooLargeError).limit).toBe(8388608);
  expect((error as Error).message).toContain(`"${path}"`);
  expect((error as Error).message).toContain("8388608 bytes");
}

describe("a read over the read limit (engine#382)", () => {
  it("caught on a commons handle, the factory continues and its other writes commit", async () => {
    let outcome: unknown;
    const { error, tree } = await runFactoryForTest(
      async () => {
        try {
          await find("big.txt").read();
        } catch (caught) {
          outcome = caught;
        }
        create("report.txt", { template: "skipped big.txt", options: {} });
      },
      undefined,
      { seed }
    );

    expect(error).toBeUndefined();
    expectReadCeiling(outcome, "big.txt");
    expect((outcome as ReadTooLargeError).size).toBe(8388609);
    expect(tree.get("report.txt")).toBe("skipped big.txt");
  });

  it("uncaught on a commons handle, the factory fails naming the path and the limit, and nothing is written", async () => {
    const { error, tree } = await runFactoryForTest(
      async () => {
        create("report.txt", { template: "partial", options: {} });
        await find("big.txt").read();
      },
      undefined,
      { seed }
    );

    expectReadCeiling(error, "big.txt");
    expect(tree.has("report.txt")).toBe(false);
  });

  it("caught from a dialect inspect, the Session is not failed: other handles and writes commit", async () => {
    let outcome: unknown;
    const { error, tree } = await runFactoryForTest(
      async () => {
        try {
          await typescript.find("big.ts").inspect((ast) => ast.getStatements().length);
        } catch (caught) {
          outcome = caught;
        }
        await typescript.find("small.ts").replaceContent("export const a = 2;\n");
        create("report.txt", { template: "skipped big.ts", options: {} });
      },
      undefined,
      { seed }
    );

    expect(error).toBeUndefined();
    expectReadCeiling(outcome, "big.ts");
    expect(tree.get("small.ts")).toBe("export const a = 2;\n");
    expect(tree.get("report.txt")).toBe("skipped big.ts");
  });

  it("a chainable dialect op over the limit throws on the next await of its handle, and a caught one lets the run commit", async () => {
    let outcome: unknown;
    const { error, tree } = await runFactoryForTest(
      async () => {
        const handle = typescript.find("big.ts").modify(() => {});
        try {
          await handle;
        } catch (caught) {
          outcome = caught;
        }
        create("report.txt", { template: "skipped big.ts", options: {} });
      },
      undefined,
      { seed }
    );

    expect(error).toBeUndefined();
    expectReadCeiling(outcome, "big.ts");
    expect(tree.get("report.txt")).toBe("skipped big.ts");
  });

  it("a chainable dialect op over the limit that is never awaited fails the factory, and nothing is written", async () => {
    const { error, tree } = await runFactoryForTest(
      async () => {
        typescript.find("big.ts").modify(() => {});
        create("report.txt", { template: "partial", options: {} });
      },
      undefined,
      { seed }
    );

    expectReadCeiling(error, "big.ts");
    expect(tree.has("report.txt")).toBe(false);
  });
});

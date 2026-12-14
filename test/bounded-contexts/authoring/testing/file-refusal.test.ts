/**
 * E-46: content that is not valid UTF-8 is a file refusal the factory can catch, and L5: one guard
 * recognises the whole family (not UTF-8, unparsable, over the read ceiling).
 */
import { describe, expect, it } from "bun:test";
import {
  create,
  DialectParseError,
  find,
  isFileRefusal,
  NotUtf8Error,
  ReadTooLargeError,
  RequirementNotDeclaredError,
} from "../../../../src/commons/index.ts";
import * as typescript from "../../../../src/dialects/typescript/index.ts";
import { SOURCE_READ_CAP_BYTES } from "../../../../src/shared-kernel/batch-cap.ts";
import { runFactoryForTest } from "../../../../src/testing/index.ts";

const BINARY = "\uD800PNG";
const seed = { "logo.png": BINARY, "bin.ts": BINARY, "a.ts": "export const a = 1;\n" };

describe("E-46: a read of content that is not valid UTF-8", () => {
  it("caught on a commons handle, the factory goes on and its edits commit", async () => {
    let outcome: unknown;
    const { error, tree } = await runFactoryForTest(
      async () => {
        try {
          await find("logo.png").read();
        } catch (caught) {
          outcome = caught;
        }
        create("report.txt", { template: "skipped logo.png", options: {} });
      },
      undefined,
      { seed }
    );

    expect(error).toBeUndefined();
    expect(outcome).toBeInstanceOf(NotUtf8Error);
    expect((outcome as NotUtf8Error).path).toBe("logo.png");
    expect((outcome as NotUtf8Error).name).toBe("NotUtf8Error");
    expect((outcome as Error).message).toContain('"logo.png"');
    expect((outcome as Error).message).not.toContain("PNG");
    expect(tree.get("report.txt")).toBe("skipped logo.png");
  });

  it("uncaught, the factory fails naming the path and nothing is written", async () => {
    const { error, tree } = await runFactoryForTest(
      async () => {
        create("report.txt", { template: "partial", options: {} });
        await find("logo.png").read();
      },
      undefined,
      { seed }
    );

    expect(error).toBeInstanceOf(NotUtf8Error);
    expect((error as NotUtf8Error).path).toBe("logo.png");
    expect(tree.has("report.txt")).toBe(false);
  });

  it("a Dialect handle over it recovers: the Session is not failed (A-10 still holds for a rejected op)", async () => {
    let outcome: unknown;
    const { error, tree } = await runFactoryForTest(
      async () => {
        try {
          await typescript.find("bin.ts").inspect((ast) => ast.getStatements().length);
        } catch (caught) {
          outcome = caught;
        }
        await typescript.find("a.ts").replaceContent("export const a = 2;\n");
      },
      undefined,
      { seed }
    );

    expect(error).toBeUndefined();
    expect(outcome).toBeInstanceOf(NotUtf8Error);
    expect(tree.get("a.ts")).toBe("export const a = 2;\n");
  });
});

describe("L5: isFileRefusal", () => {
  async function caught(run: () => unknown, files: Record<string, string>): Promise<unknown> {
    let outcome: unknown;
    await runFactoryForTest(
      async () => {
        try {
          await run();
        } catch (error) {
          outcome = error;
        }
      },
      undefined,
      { seed: files }
    );
    return outcome;
  }

  it("matches the three refusals, each with its path and cause", async () => {
    const notUtf8 = await caught(() => find("logo.png").read(), seed);
    const unparsable = await caught(() => typescript.find("broken.ts").addImport("y", "./y"), { "broken.ts": "const r = /unterminated" });
    const ceiling = await caught(() => find("big.txt").read(), { "big.txt": "a".repeat(SOURCE_READ_CAP_BYTES + 1) });

    expect(notUtf8).toBeInstanceOf(NotUtf8Error);
    expect(unparsable).toBeInstanceOf(DialectParseError);
    expect(ceiling).toBeInstanceOf(ReadTooLargeError);
    for (const [error, path, cause] of [
      [notUtf8, "logo.png", "not-utf8"],
      [unparsable, "broken.ts", "unparsable"],
      [ceiling, "big.txt", "read-ceiling"],
    ] as const) {
      expect(isFileRefusal(error)).toBe(true);
      if (isFileRefusal(error)) {
        expect(error.path).toBe(path);
        expect(error.cause).toBe(cause);
      }
    }
  });

  it("does not match a missing requirement or a plain error", () => {
    expect(isFileRefusal(new RequirementNotDeclaredError("typescript", "types", "app:x"))).toBe(false);
    expect(isFileRefusal(new Error("x"))).toBe(false);
    expect(isFileRefusal(undefined)).toBe(false);
    expect(isFileRefusal({ path: "a", cause: "not-utf8" })).toBe(false);
  });
});

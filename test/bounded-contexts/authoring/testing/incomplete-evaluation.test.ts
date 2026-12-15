/**
 * E-47 and E-48: an evaluation that could not check every file lists what it skipped, and a Findings
 * Result over the ceiling is cut to fit instead of failing the Run.
 */
import { describe, expect, it } from "bun:test";
import { AuthoringError, create, find, invoke, NotUtf8Error } from "../../../../src/commons/index.ts";
import * as typescript from "../../../../src/dialects/typescript/index.ts";
import { SOURCE_READ_CAP_BYTES } from "../../../../src/shared-kernel/batch-cap.ts";
import { runFactoryForTest } from "../../../../src/testing/index.ts";

const EVALUATION = { role: "evaluation", name: "app:hex-boundaries" } as const;
const BINARY = "\uD800PNG";
const SEED = { "logo.png": BINARY, "src/a.ts": "export const a = 1;" };

type Severity = "error" | "warning";
const finding = (rule: string, path?: string, severity: Severity = "error", message = `${rule} reported`) => ({
  rule,
  message,
  severity,
  ...(path === undefined ? {} : { path }),
});

async function skip(path: string): Promise<void> {
  try {
    await find(path).read();
  } catch {
    // the factory skips the file
  }
}

const resultOf = async (run: () => unknown, options: Record<string, unknown> = {}) =>
  runFactoryForTest(run, {}, { ...EVALUATION, seed: SEED, ...options });

describe("E-47: a refusal the factory does not handle is unchecked", () => {
  it("lists the file a factory skipped, with its cause, and keeps the findings", async () => {
    const { error, result } = await resultOf(async () => {
      await skip("logo.png");
      return { items: [finding("port-exists", "src/a.ts")] };
    });

    expect(error).toBeUndefined();
    expect(result as unknown).toEqual({
      items: [{ ...finding("port-exists", "src/a.ts"), source: "app:hex-boundaries" }],
      unchecked: [{ path: "logo.png", cause: "not-utf8", message: "the content is not valid UTF-8 text" }],
    });
  });

  it("does not list a refusal the factory reports as a finding on that path", async () => {
    const { result } = await resultOf(async () => {
      await skip("logo.png");
      return { items: [finding("unreadable", "logo.png", "warning")] };
    });

    expect(result as unknown).toEqual({ items: [{ ...finding("unreadable", "logo.png", "warning"), source: "app:hex-boundaries" }] });
  });

  it("lists a file a Dialect cannot parse with the position of the first syntax error", async () => {
    const { result } = await resultOf(
      async () => {
        try {
          await typescript.find("broken.ts").addImport("y", "./y");
        } catch {
          // skipped
        }
        return { items: [] };
      },
      { seed: { "broken.ts": "const r = /unterminated" } }
    );

    const [entry] = (result as { unchecked: Array<{ path: string; cause: string; message: string }> }).unchecked;
    expect(entry).toMatchObject({ path: "broken.ts", cause: "unparsable" });
    expect(entry!.message).toMatch(/^could not be parsed/);
  });

  it("lists a file over the read ceiling with its size and the limit", async () => {
    const { result } = await resultOf(
      async () => {
        await skip("big.txt");
        return { items: [] };
      },
      { seed: { "big.txt": "a".repeat(SOURCE_READ_CAP_BYTES + 1) } }
    );

    expect((result as { unchecked: unknown[] }).unchecked).toEqual([
      { path: "big.txt", cause: "read-ceiling", message: `the file is ${SOURCE_READ_CAP_BYTES + 1} bytes, over the read limit of ${SOURCE_READ_CAP_BYTES} bytes` },
    ]);
  });

  it("lists a file once however often it is read, sorted by path", async () => {
    const { result } = await resultOf(
      async () => {
        await skip("z.png");
        await skip("logo.png");
        await skip("logo.png");
        return { items: [] };
      },
      { seed: { "logo.png": BINARY, "z.png": BINARY } }
    );

    expect((result as { unchecked: Array<{ path: string }> }).unchecked.map((entry) => entry.path)).toEqual(["logo.png", "z.png"]);
  });

  it("lists a refused file outside the scope as well", async () => {
    const run = async () => {
      await skip("logo.png");
      return { items: [] };
    };
    const { result } = await runFactoryForTest(run, { include: ["src/**"] }, { ...EVALUATION, seed: SEED });

    expect((result as unknown as { unchecked: Array<{ path: string }> }).unchecked.map((entry) => entry.path)).toEqual(["logo.png"]);
  });

  it("ends the evaluation at an uncaught refusal without failing the Run, with no findings", async () => {
    const { error, result } = await resultOf(async () => {
      await find("logo.png").read();
      return { items: [finding("port-exists", "src/a.ts")] };
    });

    expect(error).toBeUndefined();
    expect(result as unknown).toEqual({
      items: [],
      unchecked: [{ path: "logo.png", cause: "not-utf8", message: "the content is not valid UTF-8 text", stopped: true }],
    });
  });

  it("carries the unchecked files of a child it invokes", async () => {
    const children = {
      "app:port-check": {
        role: "evaluation" as const,
        factory: async () => {
          await skip("logo.png");
          return { items: [] };
        },
      },
    };
    const { error, result } = await resultOf(
      async () => {
        await invoke("app:port-check");
        return { items: [] };
      },
      { children }
    );

    expect(error).toBeUndefined();
    expect((result as { unchecked: Array<{ path: string; cause: string }> }).unchecked).toMatchObject([{ path: "logo.png", cause: "not-utf8" }]);
  });

  it("an evaluation that read every file carries no unchecked and no truncated", async () => {
    const { result } = await resultOf(async () => {
      await find("src/a.ts").read();
      return { items: [finding("port-exists", "src/a.ts")] };
    });

    expect(Object.keys(result as object)).toEqual(["items"]);
  });

  it("in any other role an uncaught refusal still fails the factory", async () => {
    const { error } = await runFactoryForTest(
      async () => {
        create("report.txt", { template: "partial", options: {} });
        await find("logo.png").read();
      },
      {},
      { seed: SEED }
    );

    expect(error).toBeInstanceOf(NotUtf8Error);
  });

  it("an author cannot set the unchecked list of the Result", async () => {
    const { error } = await resultOf(() => ({ items: [], unchecked: [{ path: "x", cause: "not-utf8", message: "m" }] }));

    expect(error).toHaveProperty("message", "invalid Result: Result.unchecked is not declared");
  });

  it("still fails an evaluation that returns a shape that is not Findings", async () => {
    const { error } = await resultOf(() => ({ items: "no" }));

    expect(error).toBeInstanceOf(AuthoringError);
  });
});

describe("E-48: Findings over the ceiling are cut to fit", () => {
  const BIG = "m".repeat(300000);
  const big = (rule: string, severity: Severity, path?: string) => finding(rule, path, severity, BIG);

  it("keeps errors before warnings, then the order of L-10, and says how many were kept", async () => {
    const { error, result } = await resultOf(() => ({
      items: [big("w-2", "warning", "src/a.ts"), big("e-2", "error", "src/z.ts"), big("w-1", "warning", "src/a.ts"), big("e-1", "error", "src/b.ts"), big("w-3", "warning", "src/c.ts")],
    }));

    expect(error).toBeUndefined();
    const { items, truncated } = result as { items: Array<{ rule: string }>; truncated: unknown };
    expect(items.map((each) => each.rule)).toEqual(["w-1", "e-1", "e-2"]);
    expect(truncated).toEqual({ findingsTotal: 5, findingsReported: 3 });
  });

  it("cuts the same way whatever order the factory reported them in", async () => {
    const { result } = await resultOf(() => ({
      items: [big("e-1", "error", "src/b.ts"), big("e-2", "error", "src/z.ts"), big("w-1", "warning", "src/a.ts"), big("w-2", "warning", "src/a.ts"), big("w-3", "warning", "src/c.ts")],
    }));

    expect((result as { items: Array<{ rule: string }> }).items.map((each) => each.rule)).toEqual(["w-1", "e-1", "e-2"]);
  });

  it("keeps a finding without a path ahead of the findings with one", async () => {
    const { result } = await resultOf(() => ({
      items: [big("e-1", "error", "src/a.ts"), big("e-2", "error", "src/b.ts"), big("e-3", "error", "src/c.ts"), big("e-0", "error")],
    }));

    expect((result as { items: Array<{ rule: string }> }).items.map((each) => each.rule)).toEqual(["e-0", "e-1", "e-2"]);
  });

  it("keeps findings that tie in the order they were reported", async () => {
    const same = (rule: string, order: number) => ({ ...big(rule, "error", "src/a.ts"), message: `${order}${BIG}` });
    const { result } = await resultOf(() => ({ items: [same("r", 1), same("r", 2), same("r", 3), same("r", 4)] }));

    const { items } = result as { items: Array<{ message: string }> };
    expect(items.map((each) => each.message[0])).toEqual(["1", "2", "3"]);
  });

  it("does not cut a Result that fits", async () => {
    const { result } = await resultOf(() => ({ items: [big("e-1", "error", "src/b.ts"), big("w-1", "warning", "src/a.ts")] }));

    expect(Object.keys(result as object)).toEqual(["items"]);
    expect((result as { items: Array<{ rule: string }> }).items.map((each) => each.rule)).toEqual(["e-1", "w-1"]);
  });

  it("keeps the unchecked list whole while it fits, and cuts it last, in path order", async () => {
    const seed: Record<string, string> = {};
    for (let i = 0; i < 6; i++) seed[`f${i}.png`] = BINARY;
    const longPaths = Object.keys(seed);
    const { result } = await resultOf(
      async () => {
        for (const path of longPaths) await skip(path);
        return { items: [big("e-1", "error", "src/a.ts")] };
      },
      { seed }
    );
    expect((result as { unchecked: unknown[] }).unchecked).toHaveLength(6);
    expect((result as { truncated?: unknown }).truncated).toBeUndefined();

    const many: Record<string, string> = {};
    for (let i = 0; i < 12000; i++) many[`dir/${String(i).padStart(6, "0")}-${"x".repeat(60)}.png`] = BINARY;
    const wide = await resultOf(
      async () => {
        for (const path of Object.keys(many)) await skip(path);
        return { items: [big("e-1", "error", "src/a.ts")] };
      },
      { seed: many }
    );
    const { items, unchecked, truncated } = wide.result as {
      items: unknown[];
      unchecked: Array<{ path: string }>;
      truncated: { findingsTotal: number; findingsReported: number; uncheckedTotal: number; uncheckedReported: number };
    };
    expect(items).toHaveLength(0);
    expect(truncated.findingsTotal).toBe(1);
    expect(truncated.findingsReported).toBe(0);
    expect(truncated.uncheckedTotal).toBe(12000);
    expect(truncated.uncheckedReported).toBe(unchecked.length);
    expect(unchecked.length).toBeLessThan(12000);
    expect(unchecked.map((entry) => entry.path)).toEqual(Object.keys(many).sort().slice(0, unchecked.length));
    expect(Buffer.byteLength(JSON.stringify(wide.result))).toBeLessThanOrEqual(1048576);
  });
});

describe("E-47: a refusal delivered when the evaluation returns", () => {
  it("lists the file of an op the factory did not await and keeps the returned findings", async () => {
    const { error, result } = await resultOf(
      async () => {
        void typescript.find("broken.ts").addImport("y", "./y");
        return { items: [finding("r-1", "src/a.ts")] };
      },
      { seed: { ...SEED, "broken.ts": "const r = /unterminated" } }
    );

    expect(error).toBeUndefined();
    const { items, unchecked } = result as { items: Array<{ rule: string }>; unchecked: Array<{ path: string; cause: string; stopped?: boolean }> };
    expect(items.map((item) => item.rule)).toEqual(["r-1"]);
    expect(unchecked).toMatchObject([{ path: "broken.ts", cause: "unparsable" }]);
    expect(unchecked[0]!.stopped).toBeUndefined();
  });
});

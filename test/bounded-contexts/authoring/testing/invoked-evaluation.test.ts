/**
 * A-120/A-121 through invoke: an invoked evaluation schematic returns its Findings to the parent
 * as its Result, an `error` finding is not a child failure, and a finding the parent passes on
 * keeps the `source` of the child that produced it. The child runs in a read-only Frame (E-24):
 * its edits never reach the parent.
 */
import { describe, expect, it } from "bun:test";
import { runFactoryForTest, type ChildSchematic } from "../../../../src/testing/index.ts";
import { AuthoringError, ChildFailedError, create, invoke } from "../../../../src/commons/index.ts";

const SEED = { "src/a.ts": "export const a = 1;" };
const finding = (rule: string, severity: "error" | "warning", path = "src/a.ts") => ({ rule, message: `${rule} reported`, severity, path });

const portCheck: ChildSchematic = { role: "evaluation", factory: () => ({ items: [finding("port-exists", "error")] }) };

type Findings = { items: Array<{ [key: string]: unknown }> };

describe("a generator invoking an evaluation schematic", () => {
  it("receives its Findings as the Result, each with the child's source, and no child failure", async () => {
    let received: unknown;
    const { error } = await runFactoryForTest(async () => void (received = await invoke("app:port-check")), undefined, {
      seed: SEED,
      children: { "app:port-check": portCheck },
    });

    expect(error).toBeUndefined();
    expect(received).toEqual({ items: [{ ...finding("port-exists", "error"), source: "app:port-check" }] });
  });

  it("never sees the evaluation child's edits: its Frame is read-only", async () => {
    const editing: ChildSchematic = {
      role: "evaluation",
      factory: () => {
        create("probe.txt", { template: "x", options: {} });
        return { items: [] };
      },
    };
    const { error, tree } = await runFactoryForTest(async () => void (await invoke("app:editing")), undefined, {
      seed: SEED,
      children: { "app:editing": editing },
    });

    expect(error).toBeUndefined();
    expect(tree.has("probe.txt")).toBe(false);
  });
});

describe("an evaluation that composes a child evaluation", () => {
  const ARCHITECTURE = { role: "evaluation", name: "app:architecture", seed: SEED, children: { "app:port-check": portCheck } } as const;

  it("passes the child's findings on with the child's source, and sources its own", async () => {
    const { error, result } = await runFactoryForTest(
      async () => {
        const child = (await invoke("app:port-check")) as Findings;
        return { items: [...child.items, finding("layers", "warning")] };
      },
      undefined,
      ARCHITECTURE
    );

    expect(error).toBeUndefined();
    expect((result as Findings).items.map((each) => [each.rule, each.source])).toEqual([
      ["port-exists", "app:port-check"],
      ["layers", "app:architecture"],
    ]);
  });

  it("passes on a copy of a child's finding as well", async () => {
    const { error, result } = await runFactoryForTest(
      async () => ({ items: ((await invoke("app:port-check")) as Findings).items.map((each) => ({ ...each })) }),
      undefined,
      ARCHITECTURE
    );

    expect(error).toBeUndefined();
    expect((result as Findings).items[0]?.source).toBe("app:port-check");
  });

  it("rejects a child's finding whose source or content the parent rewrote", async () => {
    const rewrites: Array<(each: { [key: string]: unknown }) => { [key: string]: unknown }> = [
      (each) => ({ ...each, source: "app:other" }),
      (each) => ({ ...each, severity: "warning" }),
    ];
    for (const rewrite of rewrites) {
      const { error } = await runFactoryForTest(
        async () => ({ items: ((await invoke("app:port-check")) as Findings).items.map(rewrite) }),
        undefined,
        ARCHITECTURE
      );
      expect(error).toBeInstanceOf(AuthoringError);
      expect((error as AuthoringError).message).toContain("source is set by the SDK");
    }
  });

  it("rejects a child's finding the parent changed in place", async () => {
    const { error } = await runFactoryForTest(
      async () => {
        const child = (await invoke("app:port-check")) as Findings;
        for (const each of child.items) each.severity = "warning";
        return child;
      },
      undefined,
      ARCHITECTURE
    );
    expect(error).toBeInstanceOf(AuthoringError);
    expect((error as AuthoringError).message).toContain("source is set by the SDK");
  });

  it("still rejects a finding whose author sets a source no child produced", async () => {
    const { error } = await runFactoryForTest(() => ({ items: [{ ...finding("layers", "error"), source: "app:port-check" }] }), undefined, ARCHITECTURE);
    expect(error).toBeInstanceOf(AuthoringError);
  });
});

describe("previous behaviour of children", () => {
  it("a child without a role still joins its edits to the run", async () => {
    const writer: ChildSchematic = { factory: () => void create("out.txt", { template: "x", options: {} }) };
    const { tree } = await runFactoryForTest(async () => void (await invoke("app:writer")), undefined, { children: { "app:writer": writer } });
    expect(tree.get("out.txt")).toBe("x");
  });

  it("an evaluation child that fails is still a child failure", async () => {
    const broken: ChildSchematic = { role: "evaluation", factory: () => ({ items: [{ rule: "r" }] }) };
    const { error } = await runFactoryForTest(async () => void (await invoke("app:broken")), undefined, { children: { "app:broken": broken } });
    expect(error).toBeInstanceOf(ChildFailedError);
    expect((error as ChildFailedError).reason).toBe("invalid-result");
  });
});

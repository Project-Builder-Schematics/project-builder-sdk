/**
 * A-9: invoking a child schematic. Before Invoke the parent's Session is flushed, so the child sees
 * the parent's edits; after it, each handle of an older epoch re-reads its file on its next op and
 * re-parses only if the content changed. A failed child arrives as a typed error the parent can
 * recover from, and recovering leaves the Session usable.
 */
import { describe, expect, it } from "bun:test";
import type { InvokeInputs } from "../../../../../../src/bounded-contexts/authoring/domain/ports/engine-client.ts";
import type { FunctionDeclaration } from "ts-morph";
import { defineFactory } from "../../../../../../src/bounded-contexts/authoring/application/usecases/run-factory/context.ts";
import { ContractFake } from "../../../../../support/contract-fake.ts";
import { ChildFailedError, invoke } from "../../../../../../src/commons/index.ts";
import * as ts from "../../../../../../src/dialects/typescript/index.ts";

type Child = (tree: ContractFake) => Promise<unknown>;

/** An engine double: each invoke runs the named child on the fake's tree, counting the parent's reads per path. */
class ChildHost extends ContractFake {
  readonly reads = new Map<string, number>();
  readonly invoked: Array<{ name: string; inputs: unknown }> = [];
  readonly #children: Record<string, Child>;

  constructor(children: Record<string, Child>, seed: Record<string, string>) {
    super({ seed });
    this.#children = children;
  }

  override async read(path: string): Promise<string | undefined> {
    this.reads.set(path, (this.reads.get(path) ?? 0) + 1);
    return super.read(path);
  }

  override async invoke(name: string, inputs?: InvokeInputs): Promise<unknown> {
    this.invoked.push({ name, inputs });
    const child = this.#children[name];
    if (child === undefined) throw new Error(`no child ${name}`);
    return child(this);
  }
}

const modify = (tree: ContractFake, path: string, content: string) =>
  tree.emit({ protocolVersion: 1, force: false, instructions: [{ op: "modify", modify: { path, content } }] });

async function runParent(host: ChildHost, fn: () => Promise<unknown>): Promise<{ error: unknown }> {
  try {
    await defineFactory(fn)(undefined, { client: host });
    return { error: undefined };
  } catch (error) {
    return { error };
  }
}

describe("invoke (A-9)", () => {
  it("passes the name and inputs and resolves the child's Result", async () => {
    const host = new ChildHost({ "lib:reader": async () => ({ count: 2 }), "lib:quiet": async () => undefined }, {});

    let results: unknown[] = [];
    await runParent(host, async () => void (results = [await invoke("lib:reader", { mode: "fast" }), await invoke("lib:quiet")]));

    expect(results).toEqual([{ count: 2 }, undefined]);
    expect(host.invoked).toEqual([
      { name: "lib:reader", inputs: { mode: "fast" } },
      { name: "lib:quiet", inputs: undefined },
    ]);
  });

  it("flushes the parent's pending edits first, so the child sees them", async () => {
    const host = new ChildHost({ "lib:reader": async (tree) => tree.read("a.ts") }, { "a.ts": "export const routes = [];" });

    let seen: unknown;
    await runParent(host, async () => {
      void ts.find("a.ts").addImport("x", "./x");
      seen = await invoke("lib:reader");
    });

    expect(seen).toContain("./x");
  });

  it("keeps the child's work when the parent edits the same file afterwards", async () => {
    const host = new ChildHost(
      { "lib:adder": (tree) => modify(tree, "a.ts", 'import { c } from "./c";\nexport const routes = [];') },
      { "a.ts": "export const routes = [];" }
    );

    const { error } = await runParent(host, async () => {
      const a = ts.find("a.ts");
      await a.addImport("x", "./x");
      await invoke("lib:adder");
      await a.addImport("y", "./y");
    });

    expect(error).toBeUndefined();
    const content = host.committedTree().get("a.ts") as string;
    expect(content).toContain("./c");
    expect(content).toContain("./y");
  });

  it("a node kept before invoke is stale once the child changed its file", async () => {
    const host = new ChildHost(
      { "lib:adder": (tree) => modify(tree, "a.ts", 'import { c } from "./c";\nexport function main() {}') },
      { "a.ts": "export function main() {}" }
    );
    let kept: FunctionDeclaration | undefined;

    const { error } = await runParent(host, async () => {
      const a = ts.find("a.ts");
      await a.modify((sf) => void (kept = sf.getFunctionOrThrow("main")));
      await invoke("lib:adder");
      await a.addImport("y", "./y");
      await a.modify(() => void kept?.rename("primary"));
    });

    expect(String(error)).toContain("look the node up again inside .modify()");
  });

  it("a node kept before invoke stays usable when the child left its file unchanged", async () => {
    const host = new ChildHost(
      { "lib:adder": (tree) => modify(tree, "b.ts", 'import { c } from "./c";\nexport const b = 1;') },
      { "a.ts": "export function main() {}", "b.ts": "export const b = 1;" }
    );
    let kept: FunctionDeclaration | undefined;

    const { error } = await runParent(host, async () => {
      const a = ts.find("a.ts");
      await a.modify((sf) => void (kept = sf.getFunctionOrThrow("main")));
      await invoke("lib:adder");
      await a.addImport("y", "./y");
      await a.modify(() => void kept?.rename("primary"));
    });

    expect(error).toBeUndefined();
    expect(host.committedTree().get("a.ts")).toContain("function primary");
    expect(host.committedTree().get("a.ts")).toContain("./y");
  });

  it("only handles used again after invoke read their file again", async () => {
    const host = new ChildHost(
      { "lib:adder": (tree) => modify(tree, "a.ts", 'import { c } from "./c";\nexport const a = 1;') },
      { "a.ts": "export const a = 1;", "b.ts": "export const b = 1;" }
    );

    await runParent(host, async () => {
      const a = ts.find("a.ts");
      const b = ts.find("b.ts");
      await a.addImport("x", "./x");
      await b.addImport("x", "./x");
      await invoke("lib:adder");
      await a.addImport("z", "./z");
    });

    expect(host.reads.get("b.ts")).toBe(1);
    expect(host.reads.get("a.ts")).toBe(2);
  });

  it("an edit left unawaited after invoke still lands at the run's end", async () => {
    const host = new ChildHost({ "lib:quiet": async () => undefined }, { "a.ts": "export const a = 1;" });

    const { error } = await runParent(host, async () => {
      const a = ts.find("a.ts");
      void a.addImport("x", "./x");
      await invoke("lib:quiet");
      void a.addImport("z", "./z");
    });

    expect(error).toBeUndefined();
    expect(host.committedTree().get("a.ts")).toContain("./x");
    expect(host.committedTree().get("a.ts")).toContain("./z");
  });

  it("rejects outside a run", async () => {
    expect(await invoke("lib:quiet").catch((err: unknown) => (err as { reason?: string }).reason)).toBe("outside-session");
  });

  it("a child failure the parent catches leaves the Session usable", async () => {
    const host = new ChildHost(
      { "lib:broken": async () => Promise.reject(new ChildFailedError("lib:broken", "exception", "boom")) },
      { "a.ts": "export const routes = [];" }
    );

    const { error } = await runParent(host, async () => {
      const caught = await invoke("lib:broken").catch((err: unknown) => err);
      expect(caught).toBeInstanceOf(ChildFailedError);
      await ts.find("a.ts").addImport("x", "./x");
    });

    expect(error).toBeUndefined();
    expect(host.committedTree().get("a.ts")).toContain("./x");
  });

  it("a child failure the parent does not catch fails the parent and commits nothing", async () => {
    const host = new ChildHost(
      { "lib:broken": async () => Promise.reject(new ChildFailedError("lib:broken", "exception", "boom")) },
      { "a.ts": "export const routes = [];" }
    );

    const { error } = await runParent(host, async () => {
      await invoke("lib:broken");
    });

    expect(error).toBeInstanceOf(ChildFailedError);
    expect((error as ChildFailedError).child).toBe("lib:broken");
    expect(host.committedTree().size).toBe(0);
  });

  it("an op issued while invoke settles the handles is not lost", async () => {
    const host = new ChildHost({ "lib:quiet": async () => undefined }, { "a.ts": "export const a = 1;" });
    const { error } = await runParent(host, async () => {
      const a = ts.find("a.ts");
      await a.addImport("x", "./x");
      await Promise.all([invoke("lib:quiet"), a.addImport("y", "./y")]);
    });
    expect(error).toBeUndefined();
    expect(host.committedTree().get("a.ts")).toContain("./x");
    expect(host.committedTree().get("a.ts")).toContain("./y");
  });
});

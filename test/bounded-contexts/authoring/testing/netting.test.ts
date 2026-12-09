/**
 * E-3/E-4/X2 (engine#227): the ContractFake nets out what has one meaning and rejects only what
 * is impossible on the tree as it is now. A path the Run created is a free destination (the last
 * claim wins); a workspace file stays protected by the default strategy; an Instruction on an
 * absent path is `not-found`.
 */
import { describe, expect, it } from "bun:test";
import { ContractFake } from "../../../support/contract-fake.ts";
import { EmitRejection } from "../../../../src/bounded-contexts/authoring/domain/ports/emit-rejection.ts";
import type { Directive } from "../../../../src/bounded-contexts/authoring/domain/valueobjects/wire.ts";
import { batchOf, copyInOp, copyOp, createOp, deleteOp, modifyOp, moveOp, renameOp } from "./directive-builders.ts";

async function staged(seed: Record<string, string>, ...ops: Directive[]): Promise<ContractFake> {
  const fake = new ContractFake({ seed });
  for (const op of ops) await fake.emit(batchOf(op));
  return fake;
}

async function rejection(fake: ContractFake, op: Directive): Promise<EmitRejection> {
  const caught = await fake.emit(batchOf(op)).catch((err: unknown) => err);
  expect(caught).toBeInstanceOf(EmitRejection);
  return caught as EmitRejection;
}

async function committed(fake: ContractFake): Promise<ReadonlyMap<string, string>> {
  await fake.commit();
  return fake.committedTree();
}

describe("E-3 — what has one meaning nets out, the last claim winning", () => {
  it("a create onto a path the Run created replaces it", async () => {
    const fake = await staged({}, createOp("a.ts", "first"), createOp("a.ts", "second"));
    expect(await fake.read("a.ts")).toBe("second");
  });

  it("a move or a rename onto a path the Run created lands on it", async () => {
    const moved = await staged({ "a.ts": "A" }, createOp("lib/a.ts", "created"), moveOp("a.ts", "lib"));
    expect(await moved.read("lib/a.ts")).toBe("A");
    expect(await moved.read("a.ts")).toBeUndefined();

    const renamed = await staged({ "a.ts": "A" }, createOp("b.ts", "created"), renameOp("a.ts", "b.ts"));
    expect(await renamed.read("b.ts")).toBe("A");
  });

  it("a move onto a workspace file the Run deleted lands on it", async () => {
    const fake = await staged({ "a.ts": "A", "b.ts": "B" }, deleteOp("b.ts"), renameOp("a.ts", "b.ts"));
    expect(await fake.read("b.ts")).toBe("A");
    expect(await fake.read("a.ts")).toBeUndefined();
  });

  it("a copy onto a path the Run created or deleted lands on it", async () => {
    const onCreated = await staged({ "a.ts": "A" }, createOp("b.ts", "created"), copyOp("a.ts", "b.ts"));
    expect(await onCreated.read("b.ts")).toBe("A");

    const onDeleted = await staged({ "a.ts": "A", "b.ts": "B" }, deleteOp("b.ts"), copyOp("a.ts", "b.ts"));
    expect(await onDeleted.read("b.ts")).toBe("A");
  });

  it("two modifies of one path leave the last", async () => {
    const fake = await staged({ "a.ts": "A" }, modifyOp("a.ts", "one"), modifyOp("a.ts", "two"));
    expect(await committed(fake)).toEqual(new Map([["a.ts", "two"]]));
  });

  it("a create then a delete leaves nothing", async () => {
    const fake = await staged({}, createOp("a.ts", "x"), deleteOp("a.ts"));
    expect(await fake.read("a.ts")).toBeUndefined();
    expect((await committed(fake)).size).toBe(0);
  });

  it("a move then a delete of its destination leaves both paths gone", async () => {
    const fake = await staged({ "a.ts": "A" }, moveOp("a.ts", "lib"), deleteOp("lib/a.ts"));
    expect(await fake.read("a.ts")).toBeUndefined();
    expect(await fake.read("lib/a.ts")).toBeUndefined();
  });
});

describe("E-4 — a workspace file keeps its origin, and the default strategy protects it", () => {
  it("a create, copy or move onto a workspace file is a collision", async () => {
    const seed = { "a.ts": "A", "b.ts": "B" };
    expect((await rejection(await staged(seed), createOp("a.ts", "x"))).code).toBe("collision");
    expect((await rejection(await staged(seed), copyOp("b.ts", "a.ts"))).code).toBe("collision");
    expect((await rejection(await staged(seed), renameOp("b.ts", "a.ts"))).code).toBe("collision");
  });

  it("a modify, an overwriting copy or an overwriting copyIn over a workspace file keeps it workspace-owned", async () => {
    const seed = { "a.ts": "A", "b.ts": "B" };
    for (const over of [modifyOp("a.ts", "edited"), copyOp("b.ts", "a.ts", "overwrite"), copyInOp("tpl/a.ts", "a.ts", "overwrite")]) {
      const fake = await staged(seed, over);
      expect((await rejection(fake, createOp("a.ts", "x"))).code).toBe("collision");
    }
  });

  it("a claim on a workspace file the Run deleted or moved away makes it the Run's: the last claim wins", async () => {
    const deleted = await staged({ "a.ts": "A" }, deleteOp("a.ts"), createOp("a.ts", "one"), createOp("a.ts", "two"));
    expect(await deleted.read("a.ts")).toBe("two");

    const movedAway = await staged({ "a.ts": "A" }, moveOp("a.ts", "lib"), createOp("a.ts", "one"), createOp("a.ts", "two"));
    expect(await movedAway.read("a.ts")).toBe("two");
    expect(await movedAway.read("lib/a.ts")).toBe("A");
  });

  it("conflict overwrite replaces a workspace file", async () => {
    const fake = await staged({ "a.ts": "A" }, createOp("a.ts", "forced", "overwrite"));
    expect(await fake.read("a.ts")).toBe("forced");
  });
});

describe("X2 — an Instruction on an absent path is not-found", () => {
  const absent = {
    "never existed": () => staged({}),
    deleted: () => staged({ "a.ts": "A" }, deleteOp("a.ts")),
    "moved away": () => staged({ "a.ts": "A" }, moveOp("a.ts", "lib")),
  };

  for (const [state, make] of Object.entries(absent)) {
    it(`a modify, delete, move or copy source of a path that is ${state} is not-found`, async () => {
      for (const op of [modifyOp("a.ts", "x"), deleteOp("a.ts"), moveOp("a.ts", "dst"), renameOp("a.ts", "z.ts"), copyOp("a.ts", "c.ts")]) {
        const caught = await rejection(await make(), op);
        expect(caught.code).toBe("not-found");
        expect(caught.failedIndex).toBe(0);
      }
    });
  }

  it("a copy whose source a move just landed on is a collision (COPY-SRC-MOVE-DST)", async () => {
    const fake = await staged({ "a.ts": "A" }, moveOp("a.ts", "lib"));
    expect((await rejection(fake, copyOp("lib/a.ts", "c.ts"))).code).toBe("collision");
  });

  it("a copy of a moved file the Run then edited is accepted", async () => {
    const fake = await staged({ "a.ts": "A" }, moveOp("a.ts", "lib"), modifyOp("lib/a.ts", "edited"), copyOp("lib/a.ts", "c.ts"));
    expect(await fake.read("c.ts")).toBe("edited");
  });
});

describe("E-4 — a swap cycle between two workspace files is refused on the Instruction that closes it", () => {
  it("through copies", async () => {
    const fake = await staged({ "a.ts": "A", "b.ts": "B" }, copyOp("a.ts", "tmp.ts"), copyOp("b.ts", "a.ts", "overwrite"));
    const caught = await rejection(fake, copyOp("tmp.ts", "b.ts", "overwrite"));
    expect(caught.code).toBe("collision");
    expect(await fake.read("b.ts")).toBe("B");
  });

  it("through renames", async () => {
    const fake = await staged({ "a.ts": "A", "b.ts": "B" }, renameOp("a.ts", "tmp.ts"), renameOp("b.ts", "a.ts"));
    const caught = await rejection(fake, renameOp("tmp.ts", "b.ts"));
    expect(caught.code).toBe("collision");
    expect(await fake.read("tmp.ts")).toBe("A");
    expect(await fake.read("b.ts")).toBeUndefined();
  });

  it("copying a file back where it came from is no cycle", async () => {
    const fake = await staged({ "a.ts": "A", "b.ts": "B" }, copyOp("a.ts", "b.ts", "overwrite"), copyOp("b.ts", "a.ts", "overwrite"));
    expect(await fake.read("a.ts")).toBe("A");
    expect(await fake.read("b.ts")).toBe("A");
  });
});

describe("a child's claim on a path its parent vacated survives absorb", () => {
  it("a child renaming back the file its parent renamed away restores it in the parent", async () => {
    const parent = await staged({ "a.ts": "A" }, renameOp("a.ts", "tmp.ts"));
    const child = parent.fork();
    await child.emit(batchOf(renameOp("tmp.ts", "a.ts")));
    parent.absorb(child);

    expect(await parent.read("a.ts")).toBe("A");
    expect(await parent.read("tmp.ts")).toBeUndefined();
  });

  it("a child copying back the file its parent deleted restores it in the parent", async () => {
    const parent = await staged({ "a.ts": "A" }, copyOp("a.ts", "b.ts"), deleteOp("a.ts"));
    const child = parent.fork();
    await child.emit(batchOf(copyOp("b.ts", "a.ts")));
    parent.absorb(child);

    expect(await parent.read("a.ts")).toBe("A");
    expect(await parent.read("b.ts")).toBe("A");
  });
});

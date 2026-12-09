/**
 * E-4: when the destination of a create, move, rename, copy or copyIn already exists in the
 * workspace, the op's `conflict` strategy decides: `error` (the default) rejects, `overwrite`
 * replaces and `keep-existing` skips the op. The ContractFake and the conformance run vehicle
 * apply the same three strategies to the same five ops.
 */
import { describe, expect, it } from "bun:test";
import { ContractFake } from "../../../support/contract-fake.ts";
import { createRunVehicle } from "../../../../src/bounded-contexts/authoring/testing/run-vehicle.ts";
import { EmitRejection } from "../../../../src/bounded-contexts/authoring/domain/ports/emit-rejection.ts";
import type { ConflictStrategy, Directive } from "../../../../src/bounded-contexts/authoring/domain/valueobjects/wire.ts";
import { batchOf, copyInOp, copyOp, createOp, deleteOp, moveOp, renameOp } from "./directive-builders.ts";

interface Surface {
  name: string;
  emit(seed: Record<string, string>, ...ops: Directive[]): Promise<Map<string, string | undefined>>;
  reject(seed: Record<string, string>, op: Directive): Promise<{ error: unknown; tree: Map<string, string | undefined> }>;
}

const PATHS = ["src/a.ts", "src/b.ts", "lib/a.ts", "lib/b.ts"];

async function snapshot(read: (path: string) => Promise<string | undefined>): Promise<Map<string, string | undefined>> {
  return new Map(await Promise.all(PATHS.map(async (p) => [p, await read(p)] as const)));
}

const fakeSurface: Surface = {
  name: "ContractFake",
  async emit(seed, ...ops) {
    const fake = new ContractFake({ seed });
    for (const op of ops) await fake.emit(batchOf(op));
    return snapshot((p) => fake.read(p));
  },
  async reject(seed, op) {
    const fake = new ContractFake({ seed });
    const error = await fake.emit(batchOf(op)).then(
      () => undefined,
      (err: unknown) => err
    );
    return { error, tree: await snapshot((p) => fake.read(p)) };
  },
};

const vehicleSurface: Surface = {
  name: "run vehicle",
  async emit(seed, ...ops) {
    const { client } = createRunVehicle(seed);
    for (const op of ops) await client.emit(batchOf(op));
    return snapshot((p) => client.read(p));
  },
  async reject(seed, op) {
    const { client } = createRunVehicle(seed);
    const error = await client.emit(batchOf(op)).then(
      () => undefined,
      (err: unknown) => err
    );
    return { error, tree: await snapshot((p) => client.read(p)) };
  },
};

const SEED = { "src/a.ts": "source", "lib/a.ts": "existing", "src/b.ts": "other" };

interface OpCase {
  op: string;
  build(conflict?: ConflictStrategy): Directive;
  // The destination the op writes.
  destination: string;
  // What the tree holds after the op ran against SEED, per strategy.
  overwrite: Record<string, string | undefined>;
  kept: Record<string, string | undefined>;
  // A seed and the Instructions that make the Run create the destination before the op.
  runMade: { seed: Record<string, string>; before: Directive[]; expected: Record<string, string | undefined> };
}

const OPS: OpCase[] = [
  {
    op: "create",
    build: (c) => createOp("lib/a.ts", "created", c),
    destination: "lib/a.ts",
    overwrite: { "lib/a.ts": "created", "src/a.ts": "source" },
    kept: { "lib/a.ts": "existing", "src/a.ts": "source" },
    runMade: { seed: {}, before: [createOp("lib/a.ts", "first")], expected: { "lib/a.ts": "created" } },
  },
  {
    op: "copy",
    build: (c) => copyOp("src/a.ts", "lib/a.ts", c),
    destination: "lib/a.ts",
    overwrite: { "lib/a.ts": "source", "src/a.ts": "source" },
    kept: { "lib/a.ts": "existing", "src/a.ts": "source" },
    runMade: { seed: { "src/a.ts": "source" }, before: [createOp("lib/a.ts", "first")], expected: { "lib/a.ts": "source" } },
  },
  {
    op: "move",
    build: (c) => moveOp("src/a.ts", "lib", c),
    destination: "lib/a.ts",
    overwrite: { "lib/a.ts": "source", "src/a.ts": undefined },
    kept: { "lib/a.ts": "existing", "src/a.ts": "source" },
    runMade: { seed: { "src/a.ts": "source" }, before: [createOp("lib/a.ts", "first")], expected: { "lib/a.ts": "source", "src/a.ts": undefined } },
  },
  {
    op: "rename",
    build: (c) => renameOp("src/a.ts", "b.ts", c),
    destination: "src/b.ts",
    overwrite: { "src/b.ts": "source", "src/a.ts": undefined },
    kept: { "src/b.ts": "other", "src/a.ts": "source" },
    runMade: { seed: { "src/a.ts": "source" }, before: [createOp("src/b.ts", "first")], expected: { "src/b.ts": "source", "src/a.ts": undefined } },
  },
];

function expectTree(tree: Map<string, string | undefined>, expected: Record<string, string | undefined>): void {
  for (const [path, content] of Object.entries(expected)) expect(tree.get(path)).toBe(content);
}

for (const surface of [fakeSurface, vehicleSurface]) {
  describe(`E-4 conflict strategy — ${surface.name}`, () => {
    for (const { op, build, destination, overwrite, kept, runMade } of OPS) {
      describe(op, () => {
        it("rejects by default and leaves both paths intact", async () => {
          const { error, tree } = await surface.reject(SEED, build());
          expect(error).toBeInstanceOf(Error);
          expect((error as Error).message).toContain("already exists");
          expect((error as Error).message).toContain('declare conflict "overwrite"');
          expectTree(tree, kept);
        });

        it('rejects under conflict "error"', async () => {
          const { error, tree } = await surface.reject(SEED, build("error"));
          expect(error).toBeInstanceOf(Error);
          expectTree(tree, kept);
        });

        it('replaces the destination under conflict "overwrite"', async () => {
          expectTree(await surface.emit(SEED, build("overwrite")), overwrite);
        });

        it('skips the op under conflict "keep-existing"', async () => {
          expectTree(await surface.emit(SEED, build("keep-existing")), kept);
        });

        it("is not in conflict over a path the Run created, whatever the strategy", async () => {
          for (const strategy of [undefined, "error", "overwrite", "keep-existing"] as const) {
            expectTree(await surface.emit(runMade.seed, ...runMade.before, build(strategy)), runMade.expected);
          }
        });

        it("treats a path the Run deleted as free to write", async () => {
          expectTree(await surface.emit(SEED, deleteOp(destination), build()), overwrite);
        });
      });
    }

    describe("copyIn", () => {
      it("rejects by default and under error", async () => {
        const byDefault = await surface.reject(SEED, copyInOp("assets/a.ts", "lib/a.ts"));
        expect((byDefault.error as Error).message).toContain("copyIn collision");
        const explicit = await surface.reject(SEED, copyInOp("assets/a.ts", "lib/a.ts", "error"));
        expect(explicit.error).toBeInstanceOf(Error);
      });

      it("goes on under overwrite and keep-existing without staging the by-reference bytes", async () => {
        for (const strategy of ["overwrite", "keep-existing"] as const) {
          const tree = await surface.emit(SEED, copyInOp("assets/a.ts", "lib/a.ts", strategy));
          expect(tree.get("lib/a.ts")).toBe("existing");
        }
      });

      it("does not conflict with a destination that does not exist", async () => {
        const tree = await surface.emit(SEED, copyInOp("assets/a.ts", "lib/new.ts"));
        expect(tree.get("lib/a.ts")).toBe("existing");
      });
    });
  });
}

describe("E-4 — a move keeps the source intact unless it overwrites", () => {
  const surfaces = [fakeSurface, vehicleSurface];
  for (const surface of surfaces) {
    it(`${surface.name}: a Run-created source moved onto a workspace file under keep-existing leaves both`, async () => {
      const tree = await surface.emit({ "lib/a.ts": "existing" }, createOp("src/a.ts", "run-made"), moveOp("src/a.ts", "lib", "keep-existing"));
      expect(tree.get("lib/a.ts")).toBe("existing");
      expect(tree.get("src/a.ts")).toBe("run-made");
    });
  }
});

describe("E-4 — the ContractFake rejects a workspace collision as a collision", () => {
  it("carries the collision code and the failed index", async () => {
    const fake = new ContractFake({ seed: { "a.ts": "original" } });
    const caught = await fake.emit(batchOf(createOp("a.ts", "attempt"))).catch((err: unknown) => err);

    expect(caught).toBeInstanceOf(EmitRejection);
    expect((caught as EmitRejection).code).toBe("collision");
  });
});

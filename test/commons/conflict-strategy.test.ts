/**
 * E-4 at the author surface: every verb that can meet an existing destination takes
 * `conflict`, the strategy lands on that one directive and is absent from the wire when the
 * author declares none, and a value outside the three strategies, or a leftover `force`,
 * rejects as `invalid-input` instead of reaching the engine.
 */
import { describe, it, expect } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runFactoryForTest } from "../../src/testing/index.ts";
import { AuthoringError, copy, copyIn, create, find, move, rename, scaffold } from "../../src/commons/index.ts";
import type { ConflictStrategy } from "../../src/commons/index.ts";
import { scratchDirFactory } from "../support/scratch-dir.ts";

const scratchDir = scratchDirFactory("conflict-strategy-");
const STRATEGIES: ConflictStrategy[] = ["error", "overwrite", "keep-existing"];

function packageWith(files: Record<string, string>): string {
  const dir = scratchDir();
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content, "utf-8");
  }
  return dir;
}

async function wireOf(run: () => void, seed: Record<string, string> = {}, packageDir?: string) {
  const result = await runFactoryForTest(run, {}, { seed, ...(packageDir === undefined ? {} : { packageDir }) });
  expect(result.error).toBeUndefined();
  return result.emitted.flatMap((batch) => batch.instructions);
}

describe("E-4 — the strategy reaches the wire on every op that can meet an existing destination", () => {
  for (const strategy of STRATEGIES) {
    it(`create, rename, move, copy and copyIn carry conflict "${strategy}"`, async () => {
      const dir = packageWith({ "assets/logo.svg": "<svg/>" });
      const directives = await wireOf(
        () => {
          create("a.ts", { template: "x", options: {}, conflict: strategy });
          rename("s/r.ts", "r2.ts", { conflict: strategy });
          move("s/m.ts", "lib", { conflict: strategy });
          copy("s/c.ts", "c2.ts", { conflict: strategy });
          copyIn("assets/logo.svg", "logo.svg", { conflict: strategy });
        },
        { "s/r.ts": "r", "s/m.ts": "m", "s/c.ts": "c" },
        dir
      );

      expect(directives.map((d) => [d.op, (d as unknown as Record<string, { conflict?: string }>)[d.op]!.conflict])).toEqual([
        ["create", strategy],
        ["rename", strategy],
        ["move", strategy],
        ["copy", strategy],
        ["copyIn", strategy],
      ]);
    });
  }

  it("handle rename, move and copy carry it too", async () => {
    const directives = await wireOf(
      () => {
        find("s/r.ts").rename("r2.ts", { conflict: "overwrite" });
        find("s/m.ts").move("lib", { conflict: "keep-existing" });
        create("n.ts", { template: "x", options: {} }).copy("n2.ts", { conflict: "overwrite" });
      },
      { "s/r.ts": "r", "s/m.ts": "m" }
    );

    expect(directives.map((d) => (d as unknown as Record<string, { conflict?: string }>)[d.op]!.conflict)).toEqual([
      "overwrite",
      "keep-existing",
      undefined,
      "overwrite",
    ]);
  });

  it("omits the key when the author declares none, and the envelope has no force", async () => {
    const dir = packageWith({ "assets/logo.svg": "<svg/>" });
    const result = await runFactoryForTest(
      () => {
        create("a.ts", { template: "x", options: {} });
        rename("s/r.ts", "r2.ts");
        move("s/m.ts", "lib");
        copy("s/c.ts", "c2.ts");
        copyIn("assets/logo.svg", "logo.svg");
      },
      {},
      { seed: { "s/r.ts": "r", "s/m.ts": "m", "s/c.ts": "c" }, packageDir: dir }
    );

    expect(result.error).toBeUndefined();
    for (const batch of result.emitted) {
      expect("force" in batch).toBe(false);
      for (const d of batch.instructions) expect("conflict" in (d as unknown as Record<string, object>)[d.op]!).toBe(false);
    }
  });

  it("scaffold passes its one strategy to every create and copyIn it emits", async () => {
    const dir = packageWith({ "files/a.ts.template": "a", "files/b.png": "binary" });
    const directives = await wireOf(
      () => scaffold({ from: "files", to: "out", binary: ["b.png"], conflict: "keep-existing" }),
      {},
      dir
    );

    expect(directives.map((d) => d.op).sort()).toEqual(["copyIn", "create"]);
    for (const d of directives) expect((d as unknown as Record<string, { conflict?: string }>)[d.op]!.conflict).toBe("keep-existing");
  });
});

describe("E-4 — an invalid strategy rejects as invalid-input at the call", () => {
  const run = (call: () => void) => async () => (await runFactoryForTest(call, {}, { seed: { "s/x.ts": "x" } })).error;

  const calls: Record<string, () => void> = {
    create: () => create("a.ts", { template: "x", options: {}, conflict: "replace" as never }),
    rename: () => rename("s/x.ts", "y.ts", { conflict: "replace" as never }),
    move: () => move("s/x.ts", "lib", { conflict: "replace" as never }),
    copy: () => copy("s/x.ts", "y.ts", { conflict: "replace" as never }),
    "handle move": () => find("s/x.ts").move("lib", { conflict: "replace" as never }),
    "boolean true": () => move("s/x.ts", "lib", { conflict: true as never }),
  };

  for (const [name, call] of Object.entries(calls)) {
    it(`${name} names the option and the three strategies`, async () => {
      const error = await run(call)();

      expect(error).toBeInstanceOf(AuthoringError);
      expect((error as AuthoringError).reason).toBe("invalid-input");
      expect((error as AuthoringError).message).toContain('the option "conflict" takes "error", "overwrite" or "keep-existing"');
    });
  }

  it("copyIn rejects it too, and never echoes the value", async () => {
    const dir = packageWith({ "assets/logo.svg": "<svg/>" });
    const result = await runFactoryForTest(() => copyIn("assets/logo.svg", "logo.svg", { conflict: "CANARY-164" as never }), {}, { packageDir: dir });

    expect((result.error as AuthoringError).reason).toBe("invalid-input");
    expect((result.error as AuthoringError).message).not.toContain("CANARY-164");
  });
});

describe("E-4 — force is gone from create", () => {
  it("a leftover force key rejects as invalid-input naming it, and nothing is emitted", async () => {
    const result = await runFactoryForTest(() => create("a.ts", { template: "x", options: {}, force: true } as never), {});

    expect(result.error).toBeInstanceOf(AuthoringError);
    expect((result.error as AuthoringError).reason).toBe("invalid-input");
    expect((result.error as AuthoringError).message).toBe(
      'invalid input: create("a.ts"): the option "force" is not one create accepts; it takes "template" or "templateFile", "options" and "conflict"'
    );
    expect(result.emitted).toEqual([]);
  });
});

/**
 * ADR-0017 self-move amendment: a move or rename whose destination is its own source is a no-op.
 * The engine refuses such an Instruction (E8) and leaves the no-op filter to the SDK, so the verb
 * sends nothing.
 */
import { describe, expect, it } from "bun:test";
import { runFactoryForTest } from "../../../../../../src/testing/index.ts";
import { move, rename, replaceContent } from "../../../../../../src/commons/index.ts";

describe("a move or rename onto its own path sends nothing", () => {
  for (const [label, self] of [
    ["move into the file's own directory", () => move("src/a.ts", "src")],
    ["move with a trailing slash", () => move("src/a.ts", "src/")],
    ["move of a root file to the root", () => move("a.ts", ".")],
    ["rename to the file's own name", () => rename("src/a.ts", "a.ts")],
  ] as const) {
    it(label, async () => {
      const path = label.includes("root") ? "a.ts" : "src/a.ts";
      const { error, emitted, tree } = await runFactoryForTest(async () => void self(), undefined, { seed: { [path]: "A" } });

      expect(error).toBeUndefined();
      expect(emitted.flatMap((batch) => batch.instructions)).toEqual([]);
      expect(tree.size).toBe(0);
    });
  }

  it("the handle a self-move returns still edits the file", async () => {
    const { error, tree } = await runFactoryForTest(
      async () => void (await move("src/a.ts", "src").read()),
      undefined,
      { seed: { "src/a.ts": "A" } }
    );
    expect(error).toBeUndefined();
    expect(tree.size).toBe(0);

    const edited = await runFactoryForTest(async () => {
      move("src/a.ts", "src");
      replaceContent("src/a.ts", "edited");
    }, undefined, { seed: { "src/a.ts": "A" } });
    expect(edited.tree.get("src/a.ts")).toBe("edited");
  });

  it("a move to another directory is still sent", async () => {
    const { emitted } = await runFactoryForTest(async () => void move("src/a.ts", "lib"), undefined, { seed: { "src/a.ts": "A" } });
    expect(emitted.flatMap((batch) => batch.instructions).map((i) => i.op)).toEqual(["move"]);
  });
});

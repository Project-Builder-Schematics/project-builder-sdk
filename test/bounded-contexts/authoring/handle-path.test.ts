/**
 * Every handle carries the workspace-relative path it addresses, so an evaluation can put a
 * finding's `path` without listing files outside the SDK.
 */
import { describe, expect, it } from "bun:test";
import { runFactoryForTest } from "../../../src/testing/index.ts";
import { copy, create, find, glob, move, rename, replaceContent } from "../../../src/commons/index.ts";
import * as typescript from "../../../src/dialects/typescript/index.ts";

const SEED = { "src/a.ts": "export const a = 1;", "src/a.test.ts": "export const t = 1;", "lib/b.ts": "export const b = 1;", "README.md": "# r" };

async function collected(run: () => Promise<unknown>): Promise<unknown> {
  let value: unknown;
  const result = await runFactoryForTest(async () => {
    value = await run();
  }, {}, { seed: SEED });
  expect(result.error).toBeUndefined();
  return value;
}

describe("a handle's path", () => {
  it("is each listed path on the handles glob opens, through commons and a Dialect", async () => {
    expect(await collected(async () => (await glob("**/*.ts")).map((h) => h.path))).toEqual(["lib/b.ts", "src/a.test.ts", "src/a.ts"]);
    expect(await collected(async () => (await typescript.glob("**/*")).map((h) => h.path))).toEqual(["lib/b.ts", "src/a.test.ts", "src/a.ts"]);
  });

  it("lets an evaluation report a finding on the file a handle addresses", async () => {
    const run = async () => ({
      items: (await typescript.glob("src/**")).map((h) => ({ rule: "seen", message: "seen", severity: "warning", path: h.path })),
    });
    const result = await runFactoryForTest(run, { exclude: ["**/*.test.ts"] }, { role: "evaluation", name: "app:paths", seed: SEED });
    expect(result.error).toBeUndefined();
    expect(result.result as unknown).toEqual({ items: [{ rule: "seen", message: "seen", severity: "warning", path: "src/a.ts", source: "app:paths" }] });
  });

  it("is the path find was given, on commons and a Dialect", async () => {
    expect(await collected(async () => [find("src/a.ts").path, typescript.find("src/a.ts").path])).toEqual(["src/a.ts", "src/a.ts"]);
  });

  it("is the result path on the handle a commons write verb returns", async () => {
    const paths = await collected(async () => [
      create("src/new.ts", { template: "x", options: {} }).path,
      replaceContent("src/a.ts", "y").path,
      rename("lib/b.ts", "c.ts").path,
      move("README.md", "docs").path,
      copy("src/a.test.ts", "copy/t.ts").path,
      find("src/new.ts").rename("renamed.ts").path,
    ]);
    expect(paths).toEqual(["src/new.ts", "src/a.ts", "lib/c.ts", "docs/README.md", "copy/t.ts", "src/renamed.ts"]);
  });

  it("leaves the handle's verbs as they were: read still returns the file", async () => {
    expect(await collected(async () => [await find("src/a.ts").read(), await typescript.find("src/a.ts").read()])).toEqual([SEED["src/a.ts"], SEED["src/a.ts"]]);
  });
});

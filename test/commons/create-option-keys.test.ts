/**
 * SDK #306: Bun runs a factory without a typecheck, so a mistyped `create` option must be
 * rejected at the call, naming the key, instead of reaching the engine as `unknown`.
 */
import { describe, it, expect } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { runFactoryForTest } from "../../src/testing/index.ts";
import { create, AuthoringError } from "../../src/commons/index.ts";
import { scratchDirFactory } from "../support/scratch-dir.ts";
import { collectOps } from "../support/spy-client.ts";

const scratchDir = scratchDirFactory("create-option-keys-");

async function rejectionOf(opts: unknown): Promise<{ error: unknown; creates: number }> {
  const run = (): void => {
    create("src/x.ts", opts as never);
  };
  const result = await runFactoryForTest(run, {});
  return { error: result.error, creates: collectOps(result.emitted, "create").length };
}

describe("SDK #306 — create() checks its option keys", () => {
  it("an unknown option is rejected as invalid-input naming it, and nothing is emitted", async () => {
    const { error, creates } = await rejectionOf({ content: "x", options: {} });

    expect(error).toBeInstanceOf(AuthoringError);
    expect((error as AuthoringError).reason).toBe("invalid-input");
    expect((error as AuthoringError).message).toBe(
      'invalid input: create("src/x.ts"): the option "content" is not one create accepts; it takes "template" or "templateFile", "options" and "conflict"'
    );
    expect(creates).toBe(0);
  });

  it("every unknown option is named", async () => {
    const { error } = await rejectionOf({ template: "x", options: {}, src: "a", overwrite: true });

    expect((error as AuthoringError).message).toBe(
      'invalid input: create("src/x.ts"): the option "src" is not one create accepts; the option "overwrite" is not one create accepts; it takes "template" or "templateFile", "options" and "conflict"'
    );
  });

  it("neither template nor templateFile is rejected naming both", async () => {
    const { error, creates } = await rejectionOf({ options: {} });

    expect((error as AuthoringError).reason).toBe("invalid-input");
    expect((error as AuthoringError).message).toBe(
      'invalid input: create("src/x.ts"): create needs exactly one of "template" and "templateFile"'
    );
    expect(creates).toBe(0);
  });

  it("no options object at all is rejected the same way", async () => {
    const { error } = await rejectionOf(undefined);

    expect((error as AuthoringError).message).toBe(
      'invalid input: create("src/x.ts"): create needs exactly one of "template" and "templateFile"'
    );
  });

  it("template and templateFile together are rejected", async () => {
    const { error, creates } = await rejectionOf({ template: "x", templateFile: "x.template", options: {} });

    expect((error as AuthoringError).message).toBe(
      'invalid input: create("src/x.ts"): create needs exactly one of "template" and "templateFile"'
    );
    expect(creates).toBe(0);
  });

  it("the value of an unknown option is never echoed", async () => {
    const { error } = await rejectionOf({ template: "x", options: {}, secret: "CANARY-306" });

    expect((error as AuthoringError).message).not.toContain("CANARY-306");
  });

  it("valid inline and templateFile calls, with and without conflict, are still emitted", async () => {
    const dir = scratchDir();
    writeFileSync(join(dir, "b.txt.template"), "b", "utf-8");
    const run = (): void => {
      create("a.txt", { template: "a", options: {}, conflict: "overwrite" });
      create("b.txt", { templateFile: "b.txt.template", options: {} });
    };

    const result = await runFactoryForTest(run, undefined, { packageDir: dir });

    expect(result.error).toBeUndefined();
    expect(collectOps(result.emitted, "create").map((d) => d.create.pathTemplate)).toEqual(["a.txt", "b.txt"]);
  });
});

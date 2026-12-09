// A-169, A-172 / CA-47, CA-48: the runner takes what the schematic declared it requires from
// `--requires`, lets a factory that declared `types` ask for them, and reports the modules that
// shipped none with its commit.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runRunner } from "../../../../../src/bounded-contexts/runner-hosting/infrastructure/in/runner.ts";
import { enterBridge } from "../../../../../src/bounded-contexts/runner-hosting/infrastructure/in/bootstrap-bridge.ts";
import { BRIDGE_CONTRACT_VERSION } from "../../../../../src/shared-kernel/wire-protocol.ts";
import { makeInProcessHost } from "../../../../support/in-process-host.ts";

const ROOT = resolve(import.meta.dir, "../../../../..");
const FIXTURE_DIR = join(ROOT, `test/fixtures/requires-flag/run-${process.pid}`);
const POINTER = pathToFileURL(join(FIXTURE_DIR, "factory.js")).href;
const SHAPE = 'pbuilder-runner: --requires must be a JSON object that maps a dialect to a list of capabilities, such as {"typescript":["types"]}\n';
const REQUIRES = JSON.stringify({ typescript: ["types"] });
const SEED = {
  "tsconfig.json": "{}",
  "a.ts": "import { f } from 'untyped';\nimport { pad } from 'pad';\nexport const total: number = 1;\n",
  "node_modules/untyped/package.json": '{ "name": "untyped", "main": "index.js" }',
  "node_modules/untyped/index.js": "module.exports = {};",
  "node_modules/pad/package.json": '{ "name": "pad", "types": "index.d.ts" }',
  "node_modules/pad/index.d.ts": "export declare function pad(s: string): string;",
};

beforeAll(() => {
  mkdirSync(FIXTURE_DIR, { recursive: true });
  writeFileSync(
    join(FIXTURE_DIR, "factory.js"),
    `import * as ts from ${JSON.stringify(pathToFileURL(join(ROOT, "src/dialects/typescript/index.ts")).href)};
export default async function ask() {
  const view = await ts.find("a.ts").types();
  await ts.find("a.ts").replaceContent(JSON.stringify(view));
}
`
  );
});

afterAll(() => rmSync(FIXTURE_DIR, { recursive: true, force: true }));

describe("runner --requires (A-169, CA-47)", () => {
  it("lets a factory whose schematic declared types ask for them, and reports the modules without types with its commit", async () => {
    const host = makeInProcessHost({ seed: SEED });
    host.sendReady();
    expect(await runRunner(["--factory", POINTER, "--input", "{}", "--requires", REQUIRES], host.io)).toEqual(0);
    const view = JSON.parse(host.fake.committedTree().get("a.ts")!);
    expect(view).toEqual({ path: "a.ts", types: { f: "any", pad: "(s: string) => string", total: "number" } });
    expect(host.requests.find((request) => request.method === "ir.commit")?.params).toEqual({ modulesWithoutTypes: ["untyped"] });
  });

  it("refuses a factory that asks for types without the flag, naming the missing declaration", async () => {
    const host = makeInProcessHost({ seed: SEED });
    host.sendReady();
    expect(await runRunner(["--factory", POINTER, "--input", "{}"], host.io)).not.toEqual(0);
    expect(host.stderrText()).toContain('the requirement "types" of the dialect "typescript"');
    expect(host.requests.some((request) => request.method === "ir.commit")).toBe(false);
  });

  it("sends a commit with no report when no module lacks types", async () => {
    const host = makeInProcessHost({ seed: { ...SEED, "a.ts": "export const total: number = 1;\n" } });
    host.sendReady();
    expect(await runRunner(["--factory", POINTER, "--input", "{}", "--requires", REQUIRES], host.io)).toEqual(0);
    expect(host.requests.find((request) => request.method === "ir.commit")?.params).toEqual({});
  });

  it.each(["", "[]", '"types"', '{"typescript":"types"}', '{"typescript":[1]}', "{"])("refuses the value %p", async (value) => {
    const host = makeInProcessHost({ seed: SEED });
    host.sendReady();
    expect(await runRunner(["--factory", POINTER, "--input", "{}", "--requires", value], host.io)).toEqual(1);
    expect(host.stderrText()).toEqual(SHAPE);
  });

  it("carries the requirements of the bridge through the same flag", async () => {
    const host = makeInProcessHost({ seed: SEED });
    host.sendReady();
    const exitCode = await enterBridge(
      BRIDGE_CONTRACT_VERSION,
      { factory: POINTER, input: { kind: "inline", json: "{}" }, requires: { typescript: ["types"] } },
      { input: host.io.input, writeStderr: host.io.writeStderr },
      { captureFrameWriter: () => host.io.writeFrame, redirectConsole: () => {} }
    );
    expect(exitCode).toEqual(0);
  });
});

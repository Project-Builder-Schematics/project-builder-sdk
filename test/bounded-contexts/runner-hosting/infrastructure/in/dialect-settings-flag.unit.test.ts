// CA-40 — the runner takes the dialect settings layers of its Frame from `--dialect-settings` and
// the SDK resolves them for each file a handle opens. Absent, every dialect reads with its defaults.

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runRunner, type RunnerIo } from "../../../../../src/bounded-contexts/runner-hosting/infrastructure/in/runner.ts";
import { enterBridge } from "../../../../../src/bounded-contexts/runner-hosting/infrastructure/in/bootstrap-bridge.ts";
import { BRIDGE_CONTRACT_VERSION } from "../../../../../src/shared-kernel/wire-protocol.ts";
import { makeInProcessHost } from "../../../../support/in-process-host.ts";

const ROOT = resolve(import.meta.dir, "../../../../..");
// Inside this package, so the factory resolves this repo's SDK (REQ-SEC-07); a folder no scan has seen.
const FIXTURE_DIR = join(ROOT, `test/fixtures/dialect-settings/run-${process.pid}`);
const POINTER = pathToFileURL(join(FIXTURE_DIR, "factory.js")).href;
const SHAPE =
  'pbuilder-runner: --dialect-settings must be a JSON object with the optional keys "workspace", "overrides" and "schematic": ' +
  "a layer maps a dialect to its settings, and an override is {files: [patterns], dialects: layer}\n";

// The factory reports the language version its handle read the file with, by writing it.
beforeAll(() => {
  mkdirSync(FIXTURE_DIR, { recursive: true });
  writeFileSync(
    join(FIXTURE_DIR, "factory.js"),
    `import * as ts from ${JSON.stringify(pathToFileURL(join(ROOT, "src/dialects/typescript/index.ts")).href)};
export default async function reportVersion() {
  const version = await ts.find("a.ts").inspect((ast) => ast.getLanguageVersion());
  await ts.find("a.ts").replaceContent(\`export const version = \${version};\\n\`);
}
`
  );
});

afterAll(() => rmSync(FIXTURE_DIR, { recursive: true, force: true }));

async function versionRead(...flag: string[]): Promise<string | undefined> {
  const host = makeInProcessHost({ seed: { "a.ts": "export const x = 1;\n" } });
  host.sendReady();
  expect(await runRunner(["--factory", POINTER, "--input", "{}", ...flag], host.io)).toEqual(0);
  expect(host.stderrText()).toEqual("");
  return host.fake.committedTree().get("a.ts");
}

describe("runner --dialect-settings (CA-40)", () => {
  it("reads with the defaults of the dialects when the flag is absent", async () => {
    expect(await versionRead()).toBe("export const version = 99;\n");
  });

  it("resolves the workspace layer for the file a handle opens", async () => {
    const flag = JSON.stringify({ workspace: { typescript: { target: "es5" } } });
    expect(await versionRead("--dialect-settings", flag)).toBe("export const version = 1;\n");
  });

  it("lets the schematic layer win over an override that matches, and an override over the workspace layer", async () => {
    const flag = JSON.stringify({
      workspace: { typescript: { target: "es5" } },
      overrides: [{ files: ["a.ts"], dialects: { typescript: { target: "es2015" } } }],
    });
    expect(await versionRead("--dialect-settings", flag)).toBe("export const version = 2;\n");
    const withSchematic = JSON.stringify({ ...JSON.parse(flag), schematic: { typescript: { target: "es2022" } } });
    expect(await versionRead("--dialect-settings", withSchematic)).toBe("export const version = 9;\n");
  });

  it("carries the bridge's settings through the same flag", async () => {
    const host = makeInProcessHost({ seed: { "a.ts": "export const x = 1;\n" } });
    host.sendReady();
    const exitCode = await enterBridge(
      BRIDGE_CONTRACT_VERSION,
      { factory: POINTER, input: { kind: "inline", json: "{}" }, dialectSettings: { workspace: { typescript: { target: "es5" } } } },
      { input: host.io.input, writeStderr: host.io.writeStderr },
      { captureFrameWriter: () => host.io.writeFrame, redirectConsole: () => {} }
    );
    expect(exitCode).toEqual(0);
    expect(host.fake.committedTree().get("a.ts")).toBe("export const version = 1;\n");
  });

  function unreachedIo(): RunnerIo & { stderrText(): string } {
    let stderr = "";
    return {
      input: (async function* () {})(),
      writeFrame(): void {
        throw new Error("writeFrame called — an argv gate should have rejected first");
      },
      writeStderr(text: string): void {
        stderr += text;
      },
      stderrText: () => stderr,
    };
  }

  for (const [label, value] of [
    ["not JSON", "{"],
    ["not an object", "[]"],
    ["an object with an unknown key", JSON.stringify({ global: {} })],
    ["a workspace layer whose dialect is not an object", JSON.stringify({ workspace: { typescript: "es5" } })],
    ["overrides that are not a list", JSON.stringify({ overrides: {} })],
    ["an override without files", JSON.stringify({ overrides: [{ dialects: {} }] })],
    ["an override whose files are not text", JSON.stringify({ overrides: [{ files: [1], dialects: {} }] })],
    ["an override without a layer", JSON.stringify({ overrides: [{ files: ["a"] }] })],
    ["a schematic layer that is a list", JSON.stringify({ schematic: [] })],
  ] as const) {
    it(`rejects --dialect-settings that is ${label} before the handshake, without echoing it`, async () => {
      const io = unreachedIo();
      expect(await runRunner(["--factory", POINTER, "--input", "{}", "--dialect-settings", value], io)).toEqual(1);
      expect(io.stderrText()).toEqual(SHAPE);
    });
  }
});

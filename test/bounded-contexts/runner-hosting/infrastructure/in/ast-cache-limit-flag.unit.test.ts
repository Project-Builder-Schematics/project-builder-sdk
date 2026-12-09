// A-168 / CA-43: the runner takes the AST cache limit Launch resolved from `--ast-cache-limit`;
// absent, it keeps every AST for every role, because only Launch knows the defaults.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runRunner } from "../../../../../src/bounded-contexts/runner-hosting/infrastructure/in/runner.ts";
import { enterBridge } from "../../../../../src/bounded-contexts/runner-hosting/infrastructure/in/bootstrap-bridge.ts";
import { BRIDGE_CONTRACT_VERSION } from "../../../../../src/shared-kernel/wire-protocol.ts";
import { makeInProcessHost } from "../../../../support/in-process-host.ts";

const ROOT = resolve(import.meta.dir, "../../../../..");
const FIXTURE_DIR = join(ROOT, `test/fixtures/ast-cache-limit/run-${process.pid}`);
const POINTER = pathToFileURL(join(FIXTURE_DIR, "factory.js")).href;
const SHAPE = 'pbuilder-runner: --ast-cache-limit must be a positive integer or "unbounded"\n';
const MANY = 20;
const MANY_SEED = Object.fromEntries(Array.from({ length: MANY }, (_, i) => [`f${i}.ts`, `export const f${i} = 1;\n`]));
const SEED = { "a.ts": "export const a = 1;\n", "b.ts": "export const b = 1;\n", "c.ts": "export const c = 1;\n" };

// The factory writes how many of its three handles still hold a live AST after it used each once.
beforeAll(() => {
  mkdirSync(FIXTURE_DIR, { recursive: true });
  writeFileSync(
    join(FIXTURE_DIR, "factory.js"),
    `import * as ts from ${JSON.stringify(pathToFileURL(join(ROOT, "src/dialects/typescript/index.ts")).href)};
import { cacheStateOf } from ${JSON.stringify(pathToFileURL(join(ROOT, "src/bounded-contexts/authoring/domain/entities/dialect-handle.ts")).href)};
export default async function report() {
  const handles = ["a.ts", "b.ts", "c.ts"].map((path) => ts.find(path));
  for (const handle of handles) await handle.inspect((ast) => ast.getFullText());
  const live = handles.filter((handle) => cacheStateOf(handle).live).length;
  await ts.find("a.ts").replaceContent(\`export const live = \${live};\\n\`);
}
`
  );
  writeFileSync(
    join(FIXTURE_DIR, "many.js"),
    `import * as ts from ${JSON.stringify(pathToFileURL(join(ROOT, "src/dialects/typescript/index.ts")).href)};
import { cacheStateOf } from ${JSON.stringify(pathToFileURL(join(ROOT, "src/bounded-contexts/authoring/domain/entities/dialect-handle.ts")).href)};
export default async function report() {
  const handles = Array.from({ length: ${MANY} }, (_, i) => ts.find(\`f\${i}.ts\`));
  for (const handle of handles) await handle.inspect((ast) => ast.getFullText());
  const live = handles.filter((handle) => cacheStateOf(handle).live).length;
  if (live !== ${MANY}) throw new Error(\`only \${live} of ${MANY} ASTs are live\`);
  return { items: [] };
}
`
  );
});

afterAll(() => rmSync(FIXTURE_DIR, { recursive: true, force: true }));

async function liveAsts(...flag: string[]): Promise<string | undefined> {
  const host = makeInProcessHost({ seed: SEED });
  host.sendReady();
  expect(await runRunner(["--factory", POINTER, "--input", "{}", ...flag], host.io)).toEqual(0);
  expect(host.stderrText()).toEqual("");
  return host.fake.committedTree().get("a.ts");
}

describe("runner --ast-cache-limit (A-168, CA-43)", () => {
  it("keeps every AST of an evaluation when the flag is absent", async () => {
    const host = makeInProcessHost({ seed: MANY_SEED });
    host.sendReady();
    const argv = ["--factory", pathToFileURL(join(FIXTURE_DIR, "many.js")).href, "--input", "{}", "--role", "evaluation", "--name", "app:check"];
    expect(await runRunner(argv, host.io)).toEqual(0);
  });


  it("keeps every AST of a generator when the flag is absent", async () => {
    expect(await liveAsts()).toBe("export const live = 3;\n");
  });

  it("bounds the live ASTs by the number it carries", async () => {
    expect(await liveAsts("--ast-cache-limit", "2")).toBe("export const live = 2;\n");
  });

  it("keeps every AST when the limit is unbounded", async () => {
    expect(await liveAsts("--ast-cache-limit", "unbounded")).toBe("export const live = 3;\n");
  });

  it.each(["0", "-1", "1.5", "many", ""])("refuses the limit %p", async (value) => {
    const host = makeInProcessHost({ seed: SEED });
    host.sendReady();
    expect(await runRunner(["--factory", POINTER, "--input", "{}", "--ast-cache-limit", value], host.io)).toEqual(1);
    expect(host.stderrText()).toEqual(SHAPE);
  });

  it("carries the limit of the bridge through the same flag", async () => {
    const host = makeInProcessHost({ seed: SEED });
    host.sendReady();
    const exitCode = await enterBridge(
      BRIDGE_CONTRACT_VERSION,
      { factory: POINTER, input: { kind: "inline", json: "{}" }, astCacheLimit: 1 },
      { input: host.io.input, writeStderr: host.io.writeStderr },
      { captureFrameWriter: () => host.io.writeFrame, redirectConsole: () => {} }
    );
    expect(exitCode).toEqual(0);
    expect(host.fake.committedTree().get("a.ts")).toBe("export const live = 1;\n");
  });
});

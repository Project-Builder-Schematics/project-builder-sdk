// CA-41 — `--describe-dialect` loads one author-defined dialect and prints the settings schema it
// declares, in the shape of `dialectSettings` in the runner manifest. It runs no factory.

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { RUNNER } from "../../../../../src/acceptance/shared/runner-process.ts";

const ROOT = resolve(import.meta.dir, "../../../../..");
const DEFINE = pathToFileURL(join(ROOT, "src/bounded-contexts/authoring/domain/services/define-dialect.ts")).href;
const TIMEOUT_MS = 30_000;
let scratch: string;

function dialectSource(name: string, settings: string, marker = ""): string {
  return `import { defineDialect } from ${JSON.stringify(DEFINE)};
${marker}
export const dialect = defineDialect({
  name: ${JSON.stringify(name)},
  extensions: [".ini"],
  ast: { parse: (text) => text, print: (ast) => ast },
  ops: {},
  ${settings}
});
`;
}

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), "pbuilder-describe-"));
  const files: Record<string, string> = {
    "with-settings.js": dialectSource(
      "ini",
      `settings: { dialect: "ini", schema: { lenient: { values: ["true", "false"], default: "false" }, width: { type: "number", default: 2 }, config: { workspaceFile: true } } },`
    ),
    "no-settings.js": dialectSource("ini", ""),
    "no-dialect.js": "export const answer = 42;\n",
    "other-name.js": dialectSource("other", ""),
    "throws.js": `throw new Error("boom from the dialect at " + import.meta.url);\n`,
    "syntax-error.js": "export const = ;\n",
    "bad-declaration.js": dialectSource("ini", `settings: { dialect: "ini", schema: { lenient: { type: "string" } } },`),
    "prints.js": dialectSource("ini", "", `console.log("noise on stdout");\nprocess.stdout.write("more noise\\n");`),
  };
  for (const [file, source] of Object.entries(files)) writeFileSync(join(scratch, file), source);
  const published = join(scratch, "node_modules/@company/ini-dialect");
  mkdirSync(published, { recursive: true });
  writeFileSync(join(published, "package.json"), JSON.stringify({ name: "@company/ini-dialect", version: "1.0.0", main: "index.js" }));
  writeFileSync(join(published, "index.js"), dialectSource("@company/ini-dialect", `settings: { dialect: "ini", schema: { lenient: { values: ["true", "false"], default: "false" } } },`));
  mkdirSync(join(scratch, "outside"));
  writeFileSync(join(scratch, "outside", "elsewhere.js"), dialectSource("ini", ""));
});

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

async function describeDialect(entry: unknown, ...more: string[]): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const runner = Bun.spawn(["bun", RUNNER, "--describe-dialect", JSON.stringify(entry), "--project-root", scratch, ...more], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([new Response(runner.stdout).text(), new Response(runner.stderr).text()]);
  return { exitCode: await runner.exited, stdout, stderr };
}

const local = (file: string, name = "ini", root = scratch) => ({ kind: "local", name, root, path: join(root, file) });

describe("runner --describe-dialect (CA-41)", () => {
  it("prints the settings schema a dialect declares, as one JSON document, with the shape of the runner manifest", async () => {
    const result = await describeDialect(local("with-settings.js"));
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    expect(result.stdout.endsWith("\n")).toBe(true);
    expect(JSON.parse(result.stdout)).toEqual({
      dialect: "ini",
      settings: {
        lenient: { values: ["true", "false"], default: "false", workspaceFile: false },
        width: { type: "number", default: 2, workspaceFile: false },
        config: { type: "string", workspaceFile: true },
      },
    });
  }, TIMEOUT_MS);

  it("prints an empty settings object for a dialect that declares none", async () => {
    const result = await describeDialect(local("no-settings.js"));
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ dialect: "ini", settings: {} });
  }, TIMEOUT_MS);

  it("keeps whatever the dialect prints while it loads off stdout", async () => {
    const result = await describeDialect(local("prints.js"));
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ dialect: "ini", settings: {} });
    expect(result.stderr).toContain("noise on stdout");
  }, TIMEOUT_MS);

  it("describes a published dialect, resolved by its name from the package the Lock pins", async () => {
    const result = await describeDialect({ name: "@company/ini-dialect", version: "1.0.0", root: join(scratch, "node_modules/@company/ini-dialect") });
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toEqual({
      dialect: "@company/ini-dialect",
      settings: { lenient: { values: ["true", "false"], default: "false", workspaceFile: false } },
    });
  }, TIMEOUT_MS);

  it("fails, naming the dialect, when a published dialect does not resolve inside its package", async () => {
    const result = await describeDialect({ name: "@company/absent", version: "1.0.0", root: join(scratch, "node_modules/@company/ini-dialect") });
    expect(result.stdout).toBe("");
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('pbuilder-runner: dialect "@company/absent" could not be loaded: it does not resolve inside the package the Lock pins\n');
  }, TIMEOUT_MS);

  it("fails, naming the dialect, when the entry does not load", async () => {
    const result = await describeDialect(local("missing.js"));
    expect(result.stdout).toBe("");
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('pbuilder-runner: dialect "ini" could not be loaded: its base file is missing or outside its folder\n');
  }, TIMEOUT_MS);

  it("fails, naming the dialect, when the entry has a syntax error", async () => {
    const result = await describeDialect(local("syntax-error.js"));
    expect(result.stdout).toBe("");
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('pbuilder-runner: dialect "ini" could not be resolved or loaded\n');
  }, TIMEOUT_MS);

  it("fails with the scrubbed message when the entry throws while it loads", async () => {
    const result = await describeDialect(local("throws.js"));
    expect(result.stdout).toBe("");
    expect(result.exitCode).toBe(4);
    expect(result.stderr).toStartWith('pbuilder-runner: dialect "ini" threw while it loaded: boom from the dialect at file://');
    expect(result.stderr).not.toContain(scratch);
  }, TIMEOUT_MS);

  it("fails with the reason when the dialect declares a settings schema A-165 refuses", async () => {
    const result = await describeDialect(local("bad-declaration.js"));
    expect(result.stdout).toBe("");
    expect(result.exitCode).toBe(4);
    expect(result.stderr).toContain('the setting "lenient" of the dialect "ini" declares no default');
  }, TIMEOUT_MS);

  it("fails, naming the dialect, when the entry exports no dialect", async () => {
    const result = await describeDialect(local("no-dialect.js"));
    expect(result.stdout).toBe("");
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('pbuilder-runner: dialect "ini": its entry exports no dialect with that name\n');
  }, TIMEOUT_MS);

  it("fails when the entry exports a dialect under another name", async () => {
    const result = await describeDialect(local("other-name.js"));
    expect(result.stdout).toBe("");
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('pbuilder-runner: dialect "ini": its entry exports no dialect with that name\n');
  }, TIMEOUT_MS);

  it("fails when the base file of a local dialect lies outside its folder", async () => {
    const result = await describeDialect({ kind: "local", name: "ini", root: join(scratch, "outside"), path: join(scratch, "with-settings.js") });
    expect(result.stdout).toBe("");
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('pbuilder-runner: dialect "ini" could not be loaded: its base file is missing or outside its folder\n');
  }, TIMEOUT_MS);

  it("rejects an entry that is not a dialect entry, without echoing it", async () => {
    const result = await describeDialect({ name: "ini" });
    expect(result.stdout).toBe("");
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe(
      'pbuilder-runner: --describe-dialect must be one JSON {name, version, root} or {kind: "local", name, root, path} string\n'
    );
  }, TIMEOUT_MS);

  it("refuses a flag that belongs to a factory run", async () => {
    const result = await describeDialect(local("no-settings.js"), "--factory", "file:///x.js#default");
    expect(result.stdout).toBe("");
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe("pbuilder-runner: unrecognized flag --factory\n");
  }, TIMEOUT_MS);
});

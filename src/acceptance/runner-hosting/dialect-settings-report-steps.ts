import { expect } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { StepDefinition, World } from "../runner/steps.ts";
import { PROJECT_ROOT, RUNNER } from "../shared/runner-process.ts";
import { scratchDirectory } from "../shared/scratch.ts";

const DEFINE_DIALECT = pathToFileURL(join(PROJECT_ROOT, "src/bounded-contexts/authoring/domain/services/define-dialect.ts")).href;

interface Authored {
  readonly name: string;
  readonly folder: string;
}

interface Asked {
  readonly argv: readonly string[];
  readonly exitCode: number;
  readonly stdout: string;
}

function author(world: World, name: string, settings: string): void {
  const folder = scratchDirectory("dialect-");
  writeFileSync(
    join(folder, "index.js"),
    `import { defineDialect } from ${JSON.stringify(DEFINE_DIALECT)};
export const dialect = defineDialect({
  name: ${JSON.stringify(name)},
  extensions: [".ini"],
  ast: { parse: (text) => text, print: (ast) => ast },
  ops: {},
  ${settings}
});
`
  );
  world.authored = { name, folder } satisfies Authored;
}

function asked(world: World): Asked {
  const answer = world.settingsReport as Asked | undefined;
  if (answer === undefined) throw new Error("the runner was not asked for a settings schema");
  return answer;
}

function reported(world: World, dialect: string): Record<string, { values?: string[]; default?: unknown }> {
  const answer = asked(world);
  expect(answer.exitCode).toBe(0);
  const document = JSON.parse(answer.stdout) as { dialect: string; settings: Record<string, { values?: string[]; default?: unknown }> };
  expect(document.dialect).toBe(dialect);
  return document.settings;
}

export const DIALECT_SETTINGS_REPORT_STEPS: readonly StepDefinition[] = [
  {
    phrase: 'a dialect "{dialect}" that declares the setting "{setting}" with the allowed values "{values}" and the default "{default}"',
    run: (world, [dialect, setting, values, fallback]) => {
      const allowed = (values as string).split(", ");
      author(
        world,
        dialect as string,
        `settings: { dialect: ${JSON.stringify(dialect)}, schema: { ${JSON.stringify(setting)}: { values: ${JSON.stringify(allowed)}, default: ${JSON.stringify(fallback)} } } },`
      );
    },
  },
  {
    phrase: 'a dialect "{dialect}" that declares no settings schema',
    run: (world, [dialect]) => author(world, dialect as string, ""),
  },
  {
    phrase: 'the runner is asked for the settings schema of the dialect "{dialect}"',
    run: async (world, [dialect]) => {
      const { name, folder } = world.authored as Authored;
      expect(name).toBe(dialect as string);
      const entry = { kind: "local", name, root: folder, path: join(folder, "index.js") };
      const argv = ["--describe-dialect", JSON.stringify(entry), "--project-root", folder];
      const runner = Bun.spawn(["bun", RUNNER, ...argv], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      const [stdout, stderr] = await Promise.all([new Response(runner.stdout).text(), new Response(runner.stderr).text()]);
      const exitCode = await runner.exited;
      if (exitCode !== 0) throw new Error(`the runner exited ${exitCode}: ${stderr}`);
      world.settingsReport = { argv, exitCode, stdout } satisfies Asked;
    },
  },
  {
    phrase: 'the runner reports for the dialect "{dialect}" the setting "{setting}" with the allowed values "{values}" and the default "{default}"',
    run: (world, [dialect, setting, values, fallback]) => {
      const declared = reported(world, dialect as string)[setting as string];
      expect(declared?.values).toEqual((values as string).split(", "));
      expect(declared?.default).toBe(fallback as string);
    },
  },
  {
    phrase: 'the runner reports for the dialect "{dialect}" no settings',
    run: (world, [dialect]) => expect(reported(world, dialect as string)).toEqual({}),
  },
  {
    // The mode takes no factory pointer, and its stdout is one document: a factory run would have framed the wire.
    phrase: "no factory runs",
    run: (world) => {
      const { argv, stdout } = asked(world);
      expect(argv).not.toContain("--factory");
      expect(() => JSON.parse(stdout)).not.toThrow();
    },
  },
];

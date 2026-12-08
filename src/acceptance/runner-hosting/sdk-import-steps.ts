import { expect } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { StepDefinition, World } from "../runner/steps.ts";
import { factoryRun } from "../shared/factory-run.ts";
import { PROJECT_ROOT } from "../shared/runner-process.ts";
import { scratchDirectory } from "../shared/scratch.ts";

/**
 * R-13 / R-14: one factory in a scratch folder, started by the runner as the engine starts it:
 * `NODE_PATH` is a pointer folder with one package per SDK entry point, each pointing into the
 * runner's own SDK. A step that routes an import does it through the factory's `tsconfig.json`
 * or a `node_modules` beside it, which the factory's resolution tries before `NODE_PATH`.
 */
interface ImportingFactory {
  imports: string[];
  named?: { export: string; from: string };
  throws?: string;
  paths: Record<string, string>;
  copies: Array<{ specifier: string; route: string }>;
  /** A folder inside the runner's own package that the run removes. */
  inside?: string;
}

const KEY = "importingFactory";
export const STARTED_MARKER = "pbuilder-acceptance: the factory started";

/** Where the pointer of each SDK entry point leads: the runner's own sources, so a factory can load them. */
function ownSdkEntries(): Record<string, string> {
  const exports = (JSON.parse(readFileSync(join(PROJECT_ROOT, "package.json"), "utf-8")) as { exports: Record<string, unknown> }).exports;
  const entries: Record<string, string> = {};
  for (const key of Object.keys(exports)) {
    if (key === "./package.json") continue;
    entries[key === "." ? "@pbuilder/sdk" : `@pbuilder/sdk/${key.slice(2)}`] = join(PROJECT_ROOT, "src/index.ts");
  }
  entries["@pbuilder/sdk/commons"] = join(PROJECT_ROOT, "src/bounded-contexts/authoring/infrastructure/in/commons/index.ts");
  return entries;
}

/** The engine's pointer folder (ADR-0064): a package per entry point whose `main` is the real file. */
function pointerFolder(at: string): string {
  for (const [specifier, target] of Object.entries(ownSdkEntries())) {
    const pkg = join(at, specifier);
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ type: "module", main: relative(pkg, target) }));
  }
  return at;
}

function importing(world: World): ImportingFactory {
  return (world[KEY] ??= { imports: [], paths: {}, copies: [] }) as ImportingFactory;
}

export function hasImportingFactory(world: World): boolean {
  return world[KEY] !== undefined;
}

/** The runner's failure names no absolute path and no path that climbs out with `../`. */
export function expectNoPathInFailure(world: World): void {
  const message = (factoryRun(world).result?.error as Error).message;
  expect(message).not.toContain("../");
  expect(message).not.toMatch(/(^|[\s'"(])\//);
}

/** An installation of `@pbuilder/sdk` that is not the runner's, with its own version. */
function otherCopy(at: string): void {
  mkdirSync(join(at, "dist/commons"), { recursive: true });
  writeFileSync(
    join(at, "package.json"),
    JSON.stringify({ name: "@pbuilder/sdk", version: "0.0.0-other", exports: { ".": "./dist/index.js", "./commons": "./dist/commons/index.js" } })
  );
  writeFileSync(join(at, "dist/index.js"), "export const copy = 'other';\n");
  writeFileSync(join(at, "dist/commons/index.js"), "export const copy = 'other';\n");
}

/** Writes the factory and returns what the runner is started with. */
export function writeImportingFactory(world: World): { factory: string; dialects: string; dirs: string[]; env: Record<string, string> } {
  const spec = importing(world);
  const dir = realpathSync(scratchDirectory("sdk-imports-"));
  const paths: Record<string, string[]> = {};
  for (const [specifier, target] of Object.entries(spec.paths)) paths[specifier] = [target === "" ? join(dir, "missing.js") : target];
  for (const { specifier, route } of spec.copies) {
    if (route === "tsconfig.json paths") {
      otherCopy(join(dir, "other-sdk"));
      paths[specifier] = [join(dir, "other-sdk", specifier === "@pbuilder/sdk" ? "dist/index.js" : "dist/commons/index.js")];
    } else {
      otherCopy(join(dir, "node_modules/@pbuilder/sdk"));
    }
  }
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { paths } }));
  const lines = spec.imports.map((specifier, i) => `import * as m${i} from "${specifier}";\nvoid m${i};`);
  if (spec.named !== undefined) lines.push(`import { ${spec.named.export} } from "${spec.named.from}";\nexport const used = ${spec.named.export};`);
  if (spec.throws !== undefined) lines.push(`throw new Error(${JSON.stringify(spec.throws)});`);
  lines.push(`export default function factory() {\n  console.error(${JSON.stringify(STARTED_MARKER)});\n}`);
  mkdirSync(join(dir, "schematic"));
  writeFileSync(join(dir, "schematic/factory.ts"), `${lines.join("\n")}\n`);
  return {
    factory: join(dir, "schematic/factory.ts"),
    dialects: "[]",
    dirs: spec.inside === undefined ? [dir] : [dir, spec.inside],
    env: { NODE_PATH: pointerFolder(join(dir, "pointers")) },
  };
}

function refusal(world: World): string {
  const run = factoryRun(world);
  run.failureExpected = true;
  expect(run.ran).toBe(0);
  const error = run.result?.error;
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).not.toContain(STARTED_MARKER);
  return (error as Error).message;
}

export const SDK_IMPORT_STEPS: readonly StepDefinition[] = [
  { phrase: 'the factory imports "{import}"', run: (world, [specifier]) => void importing(world).imports.push(specifier as string) },
  {
    // The routed module lies inside the runner's own package, so R-13 lets it through and only
    // the missing export can stop the load. The factory uses the import in an export, because
    // Bun drops a named import whose only use is `void`.
    phrase: 'the factory imports the export "{export}" from "{import}", which does not export it',
    run: (world, [name, specifier]) => {
      const spec = importing(world);
      spec.named = { export: name as string, from: specifier as string };
      const dir = join(PROJECT_ROOT, "node_modules/.pbuilder-acceptance", `sdk-imports-${process.pid}-${Date.now()}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "commons.js"), "export const other = 1;\n");
      spec.paths[specifier as string] = join(dir, "commons.js");
      spec.inside = dir;
    },
  },
  {
    phrase: 'the import "{import}" resolves from the factory through "{route}" to a copy of the SDK other than the one the runner runs from',
    run: (world, [specifier, route]) => {
      expect(["tsconfig.json paths", "node_modules"]).toContain(route as string);
      importing(world).copies.push({ specifier: specifier as string, route: route as string });
    },
  },
  {
    phrase: 'the import "{import}" resolves from the factory through "{route}" to the SDK the runner runs from',
    run: (world, [specifier, route]) => {
      expect(route).toBe("tsconfig.json paths");
      importing(world).paths[specifier as string] = ownSdkEntries()[specifier as string] as string;
    },
  },
  {
    phrase: 'the import "{import}" resolves from the factory through "{route}" to no file',
    run: (world, [specifier, route]) => {
      expect(route).toBe("tsconfig.json paths");
      importing(world).paths[specifier as string] = "";
    },
  },
  { phrase: 'no module resolves from the factory for "{import}"', run: (_world, [specifier]) => void expect(specifier as string).not.toStartWith("@pbuilder/sdk") },
  {
    phrase: 'the top-level code of the factory module throws an error with the message "{message}"',
    run: (world, [message]) => void (importing(world).throws = message as string),
  },
  {
    phrase: 'the factory does not start because the import "{import}" resolves to a copy of the SDK other than the one the runner runs from',
    run: (world, [specifier]) => {
      const message = refusal(world);
      expect(message).toContain(
        `the factory does not start because the import "${specifier as string}" resolves to a copy of the SDK other than the one the runner runs from (version 0.0.0-other)`
      );
    },
  },
  {
    phrase: "the failure gives both exits: point the resolution at the SDK that runs, or give the copy it reaches as the SDK root",
    run: (world) => {
      const message = (factoryRun(world).result?.error as Error).message;
      expect(message).toContain("Point that resolution at the SDK that runs");
      expect(message).toContain("or give the copy it reaches as the SDK root");
    },
  },
  {
    phrase: "the factory starts",
    run: (world) => void expect((factoryRun(world).result?.error as Error).message).toContain(STARTED_MARKER),
  },
  {
    phrase: "the factory does not start, and the failure carries the module loader's message, which names the export \"{export}\"",
    run: (world, [name]) => {
      const message = refusal(world);
      expect(message).toContain("factory module could not be resolved or loaded: ");
      expect(message).toContain(name as string);
    },
  },
  {
    phrase: "the factory does not start, and the failure carries the module loader's message, which names the import \"{import}\"",
    run: (world, [specifier]) => {
      const message = refusal(world);
      expect(message).toContain("factory module could not be resolved or loaded: ");
      expect(message).toContain(specifier as string);
    },
  },
  {
    phrase: 'the factory does not start, and the failure carries the message "{message}"',
    run: (world, [text]) => {
      const message = refusal(world);
      expect(message).toContain(`factory module's top-level code threw during import: ${text as string}`);
    },
  },
];

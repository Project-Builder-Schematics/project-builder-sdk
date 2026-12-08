import { expect } from "bun:test";
// The settings a handle read its file with are not part of the handle's public surface (A-166: the
// factory cannot reach them), so the steps read them through the one internal accessor.
import { settingsReadBy } from "../../bounded-contexts/authoring/domain/services/define-dialect.ts";
import type { StepDefinition, World } from "../runner/steps.ts";
import { factoryRun, ranRun } from "../shared/factory-run.ts";

type Mutable = { workspace?: Record<string, Record<string, unknown>>; overrides?: { files: string[]; dialects: Record<string, Record<string, unknown>> }[]; schematic?: Record<string, Record<string, unknown>> };

function layers(world: World): Mutable {
  const run = factoryRun(world);
  run.dialectSettings ??= {};
  return run.dialectSettings as Mutable;
}

function setIn(layer: Record<string, Record<string, unknown>> | undefined, dialect: string, setting: string, value: string): Record<string, Record<string, unknown>> {
  const target = layer ?? {};
  (target[dialect] ??= {})[setting] = value;
  return target;
}

async function readSettings(world: World, handle: string): Promise<Readonly<Record<string, unknown>>> {
  const opened = (await ranRun(world)).handles.get(handle);
  if (opened === undefined) throw new Error(`no handle "${handle}" is open`);
  const settings = settingsReadBy(opened as object);
  if (settings === undefined) throw new Error(`the Dialect handle "${handle}" read its file with no settings`);
  return settings;
}

export const DIALECT_SETTINGS_STEPS: readonly StepDefinition[] = [
  {
    // The cascade belongs to Catalog (CA-35); what the Run hands a handle for one file is, to the
    // SDK, a level that matches that file and nothing else.
    phrase: 'the Run resolves the setting "{setting}" of the dialect "{dialect}" as "{value}" for the file "{path}"',
    run: (world, [setting, dialect, value, path]) => {
      const run = layers(world);
      const own = (run.overrides ??= []).find((override) => override.files.length === 1 && override.files[0] === path);
      const override = own ?? { files: [path as string], dialects: {} };
      if (own === undefined) run.overrides!.push(override);
      setIn(override.dialects, dialect as string, setting as string, value as string);
    },
  },
  {
    phrase: 'the runner of the factory receives the workspace setting "{setting}" of the dialect "{dialect}" as "{value}"',
    run: (world, [setting, dialect, value]) => {
      const run = layers(world);
      run.workspace = setIn(run.workspace, dialect as string, setting as string, value as string);
    },
  },
  {
    phrase: 'the runner of the factory receives the override for the files "{patterns}" with the setting "{setting}" of the dialect "{dialect}" as "{value}"',
    run: (world, [patterns, setting, dialect, value]) => {
      const dialects = setIn(undefined, dialect as string, setting as string, value as string);
      (layers(world).overrides ??= []).push({ files: (patterns as string).split(","), dialects });
    },
  },
  {
    phrase: 'the runner of the factory receives the schematic setting "{setting}" of the dialect "{dialect}" as "{value}"',
    run: (world, [setting, dialect, value]) => {
      const run = layers(world);
      run.schematic = setIn(run.schematic, dialect as string, setting as string, value as string);
    },
  },
  {
    phrase: 'the Dialect handle "{handle}" reads the file with the setting "{setting}" of the dialect "{dialect}" as "{value}"',
    run: async (world, [handle, setting, , value]) => {
      expect((await readSettings(world, handle as string))[setting as string]).toBe(value as string);
    },
  },
  {
    phrase: 'the Dialect handle "{handle}" reads the file with no setting "{setting}" of the dialect "{dialect}"',
    run: async (world, [handle, setting]) => {
      expect(Object.hasOwn(await readSettings(world, handle as string), setting as string)).toBe(false);
    },
  },
];

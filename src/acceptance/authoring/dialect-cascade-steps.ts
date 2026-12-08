import { expect } from "bun:test";
import { settingsReadBy, type ResolvedSettings } from "../../bounded-contexts/authoring/domain/services/define-dialect.ts";
import * as react from "../../dialects/react/index.ts";
import * as typescript from "../../dialects/typescript/index.ts";
import { runFactoryForTest } from "../../testing/index.ts";
import type { StepDefinition, World } from "../runner/steps.ts";
import { factoryRun } from "../shared/factory-run.ts";

type RunDialectSettings = NonNullable<Parameters<typeof runFactoryForTest>[2]>["dialectSettings"];

type Layer = Record<string, Record<string, unknown>>;

/** Where each level of CA-33 is written. The SDK reads no Manifest, so the steps keep them apart. */
interface Manifests {
  workspace: Layer;
  overrides: { files: string[]; dialects: Layer }[];
  /** The Collection definition and schematic entries, by scope: "" is the workspace, else a library. */
  collections: Map<string, Layer>;
  entries: Map<string, Layer>;
  /** The collection each schematic is registered in, by scope and schematic. */
  homes: Map<string, string>;
  /** What a library's own Manifest still holds: Launch never hands it to a Run (CA-38). */
  libraryManifests: Map<string, Layer>;
  resolved?: { settings: ResolvedSettings | undefined; handed: RunDialectSettings };
}

const MANIFESTS = "dialectManifests";
const key = (scope: string, ...parts: string[]): string => [scope, ...parts].join("\u0000");

function manifests(world: World): Manifests {
  return ((world[MANIFESTS] as Manifests | undefined) ??= {
    workspace: {},
    overrides: [],
    collections: new Map(),
    entries: new Map(),
    homes: new Map(),
    libraryManifests: new Map(),
  });
}

function set(layer: Layer, dialect: string, setting: string, value: unknown): void {
  (layer[dialect] ??= {})[setting] = value;
}

function layerOf(map: Map<string, Layer>, id: string): Layer {
  let layer = map.get(id);
  if (layer === undefined) map.set(id, (layer = {}));
  return layer;
}

/** The scope and collection a qualified name reaches: a library's schematics sit in its own scope (CA-5). */
function locate(m: Manifests, name: string): { scope: string; collection: string; schematic: string } {
  const at = name.lastIndexOf(":");
  const owner = name.slice(0, at);
  const schematic = name.slice(at + 1);
  const scope = [...m.homes.keys()].some((id) => id.startsWith(`${owner}\u0000`)) ? owner : "";
  const collection = scope === "" ? owner : (m.homes.get(key(scope, schematic)) as string);
  return { scope, collection, schematic };
}

/**
 * CA-40: what Launch hands the runner of one schematic. The workspace layer and the overrides come
 * from the workspace Manifest; the schematic layer merges the Collection definition of its
 * collection with its schematic entry key by key, the entry winning. A library's own Manifest is
 * never handed (CA-38), so it appears nowhere here.
 */
function handedToRunner(m: Manifests, name: string): RunDialectSettings {
  const { scope, collection, schematic } = locate(m, name);
  const schematicLayer: Layer = {};
  for (const level of [m.collections.get(key(scope, collection)), m.entries.get(key(scope, collection, schematic))]) {
    for (const [dialect, settings] of Object.entries(level ?? {})) schematicLayer[dialect] = { ...schematicLayer[dialect], ...settings };
  }
  const levels = [m.workspace, ...m.overrides.map((o) => o.dialects), schematicLayer];
  // When no level sets a dialect setting, Launch hands the Run none at all.
  if (levels.every((level) => Object.keys(level).length === 0)) return undefined;
  return { workspace: m.workspace, overrides: m.overrides, schematic: schematicLayer };
}

/** Opens the file with the real typescript handle and returns the settings it read with. */
async function readWith(seed: Record<string, string>, handed: RunDialectSettings, path: string): Promise<ResolvedSettings | undefined> {
  let read: ResolvedSettings | undefined;
  const result = await runFactoryForTest(
    async () => {
      // React reads .tsx with the settings of its base dialect, the one the scenarios configure (A-163).
      const handle = path.endsWith("x") ? react.find(path) : typescript.find(path);
      await (handle as PromiseLike<void>);
      read = settingsReadBy(handle);
    },
    undefined,
    { seed: { [path]: "", ...seed }, dialectSettings: handed }
  );
  if (result.error !== undefined) throw result.error;
  return read;
}

/** The defaults of the dialect: a level that names a dialect with no key resolves every default. */
const defaultsOf = async (): Promise<ResolvedSettings> => (await readWith({}, { workspace: { typescript: {} } }, "defaults.ts")) ?? {};

function register(m: Manifests, scope: string, collection: string, schematic: string): void {
  m.homes.set(key(scope, schematic), collection);
}

function entryOf(m: Manifests, schematic: string): Layer {
  const collection = m.homes.get(key("", schematic));
  if (collection === undefined) throw new Error(`the schematic "${schematic}" is not registered`);
  return layerOf(m.entries, key("", collection, schematic));
}

function resolved(m: Manifests): NonNullable<Manifests["resolved"]> {
  if (m.resolved === undefined) throw new Error("the dialect settings have not been resolved yet");
  return m.resolved;
}

export const DIALECT_CASCADE_STEPS: readonly StepDefinition[] = [
  {
    phrase: 'a Manifest with the schematic "{schematic}" in the collection "{collection}"',
    run: (world, [schematic, collection]) => register(manifests(world), "", collection as string, schematic as string),
  },
  {
    phrase: 'a Manifest with the external "{library}" at range "{range}"',
    run: () => {},
  },
  {
    phrase: 'a library "{library}" publishing the collection "{collection}" with the schematic "{schematic}"',
    run: (world, [library, collection, schematic]) => register(manifests(world), library as string, collection as string, schematic as string),
  },
  {
    phrase: 'a Manifest that sets the setting "{setting}" of the dialect "{dialect}" to "{value}"',
    run: (world, [setting, dialect, value]) => set(manifests(world).workspace, dialect as string, setting as string, value),
  },
  {
    phrase: 'a Manifest with an override for the files "{patterns}" that sets the setting "{setting}" of the dialect "{dialect}" to "{value}"',
    run: (world, [patterns, setting, dialect, value]) => {
      const dialects: Layer = {};
      set(dialects, dialect as string, setting as string, value);
      manifests(world).overrides.push({ files: (patterns as string).split(","), dialects });
    },
  },
  {
    phrase: 'the collection "{collection}" sets the setting "{setting}" of the dialect "{dialect}" to "{value}"',
    run: (world, [collection, setting, dialect, value]) =>
      set(layerOf(manifests(world).collections, key("", collection as string)), dialect as string, setting as string, value),
  },
  {
    phrase: 'the schematic "{schematic}" sets the setting "{setting}" of the dialect "{dialect}" to "{value}"',
    run: (world, [schematic, setting, dialect, value]) => set(entryOf(manifests(world), schematic as string), dialect as string, setting as string, value),
  },
  {
    phrase: 'the collection "{collection}" of the library "{library}" sets the setting "{setting}" of the dialect "{dialect}" to "{value}"',
    run: (world, [collection, library, setting, dialect, value]) =>
      set(layerOf(manifests(world).collections, key(library as string, collection as string)), dialect as string, setting as string, value),
  },
  {
    phrase: 'the library "{library}" carries the setting "{setting}" of the dialect "{dialect}" in its own Manifest with the value "{value}"',
    run: (world, [library, setting, dialect, value]) =>
      set(layerOf(manifests(world).libraryManifests, library as string), dialect as string, setting as string, value),
  },
  {
    phrase: 'the dialect settings of the name "{name}" are resolved for the file "{path}"',
    run: async (world, [name, path]) => {
      const m = manifests(world);
      const handed = handedToRunner(m, name as string);
      m.resolved = { handed, settings: await readWith(factoryRun(world).seed, handed, path as string) };
    },
  },
  {
    phrase: 'the setting "{setting}" of the dialect "{dialect}" resolves to "{value}"',
    run: (world, [setting, , value]) => expect(resolved(manifests(world)).settings?.[setting as string]).toBe(value),
  },
  {
    phrase: 'the setting "{setting}" of the dialect "{dialect}" resolves to its default',
    run: async (world, [setting]) => {
      const defaults = await defaultsOf();
      expect(defaults[setting as string]).toBeDefined();
      expect(resolved(manifests(world)).settings?.[setting as string] ?? defaults[setting as string]).toBe(defaults[setting as string]);
    },
  },
  {
    phrase: 'the dialect "{dialect}" resolves no setting "{setting}"',
    run: async (world, [, setting]) => {
      const defaults = await defaultsOf();
      expect(resolved(manifests(world)).settings?.[setting as string] ?? defaults[setting as string]).toBe(defaults[setting as string]);
    },
  },
];

// Dialect settings (A-163 to A-167, CA-35, CA-40): what a dialect declares about them, and how
// the settings of one file resolve from the layers the runner received.

import { dialectError } from "../valueobjects/dialect-error.ts";
import { globMatcher } from "./glob-match.ts";

export type SettingValue = string | number | boolean;

/**
 * One setting a dialect declares. `values` lists the allowed text values; without it `type`
 * says what the value is. Every setting has a `default` (A-165) except one that names a file of
 * the workspace, which has none: its absence means no file is read.
 */
export interface SettingDeclaration {
  readonly values?: readonly string[];
  readonly type?: "string" | "number" | "boolean";
  readonly default?: SettingValue;
  /** The value is a workspace-relative path; the dialect reads values from that file (CA-36, A-166). */
  readonly workspaceFile?: boolean;
}

export type SettingsSchema = Readonly<Record<string, SettingDeclaration>>;

/** Reads one file of the workspace through the Session; `undefined` when it does not exist. */
export type ReadWorkspaceFile = (path: string) => Promise<string | undefined>;

/**
 * The settings of a dialect. `dialect` is the key they are written under, the base dialect's name;
 * it defaults to the name of an author-defined dialect, and a composed dialect repeats its base
 * dialect's declaration to read with the same settings (A-163).
 */
export interface DialectSettings {
  readonly dialect?: string;
  readonly schema: SettingsSchema;
  /** The values a workspace file gives other settings, beneath every explicit level (A-166). */
  readonly fromFile?: (setting: string, path: string, read: ReadWorkspaceFile) => Promise<Readonly<Record<string, SettingValue>>>;
}

/** `settings.dialects` of one level: the settings of each dialect, under its name. */
export type SettingsLayer = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

/** What the runner received (CA-40): the workspace layer, the overrides in order, the schematic layer. */
export interface RunDialectSettings {
  readonly workspace?: SettingsLayer;
  readonly overrides?: readonly { readonly files: readonly string[]; readonly dialects: SettingsLayer }[];
  readonly schematic?: SettingsLayer;
}

export type ResolvedSettings = Readonly<Record<string, unknown>>;

/** The key a declaration's settings are written under. */
export function settingsKey(declaration: DialectSettings, name: string | undefined): string | undefined {
  return declaration.dialect ?? name;
}

function typeOf(setting: SettingDeclaration): string {
  return setting.values !== undefined ? "string" : (setting.type ?? "string");
}

function accepts(setting: SettingDeclaration, value: unknown): boolean {
  return setting.values !== undefined ? setting.values.includes(value as string) : typeof value === typeOf(setting);
}

/**
 * Throws, at composition, when a declaration breaks A-165: a setting without a default that does
 * not name a workspace file, or with a default its own schema does not allow.
 */
export function assertDeclaration(declaration: DialectSettings, name: string | undefined): void {
  const key = settingsKey(declaration, name);
  if (key === undefined) throw new Error("defineDialect failed: settings need the dialect they belong to, in settings.dialect.");
  for (const [setting, schema] of Object.entries(declaration.schema)) {
    const label = `the setting "${setting}" of the dialect "${key}"`;
    if (schema.default === undefined && schema.workspaceFile !== true) {
      throw new Error(`defineDialect failed: ${label} declares no default (A-165).`);
    }
    if (schema.default !== undefined && !accepts(schema, schema.default)) {
      throw new Error(`defineDialect failed: the default of ${label} is not one its schema allows.`);
    }
  }
}

function validated(declaration: DialectSettings, key: string, explicit: Readonly<Record<string, unknown>>): void {
  for (const [setting, value] of Object.entries(explicit)) {
    const schema = declaration.schema[setting];
    if (schema === undefined) {
      throw dialectError(`the dialect "${key}" declares no setting "${setting}".`);
    }
    if (!accepts(schema, value)) {
      const allowed = schema.values !== undefined ? `one of ${schema.values.map((v) => JSON.stringify(v)).join(", ")}` : `a ${typeOf(schema)}`;
      throw dialectError(`the setting "${setting}" of the dialect "${key}" must be ${allowed}, not ${JSON.stringify(value)}.`);
    }
  }
}

/** Whether any level of the run sets a setting of this dialect, so a handle has settings to resolve. */
export function runSetsDialect(run: RunDialectSettings | undefined, key: string): boolean {
  if (run === undefined) return false;
  return [run.workspace, ...(run.overrides ?? []).map((override) => override.dialects), run.schematic].some(
    (layer) => layer?.[key] !== undefined
  );
}

/**
 * The settings of one file, in the order of CA-35: the dialect's defaults, the values read from the
 * file a setting names (A-166), the workspace layer, each matching override in order, the
 * schematic layer; merged key by key. A key set at any level wins over the value read from a file.
 */
export async function resolveSettings(
  declaration: DialectSettings,
  key: string,
  run: RunDialectSettings | undefined,
  path: string,
  read: ReadWorkspaceFile
): Promise<ResolvedSettings> {
  const matching = (run?.overrides ?? []).filter((override) => override.files.some((pattern) => globMatcher(pattern)(path)));
  let explicit: Record<string, unknown> = {};
  for (const layer of [run?.workspace, ...matching.map((override) => override.dialects), run?.schematic]) {
    explicit = { ...explicit, ...layer?.[key] };
  }
  validated(declaration, key, explicit);

  let resolved: Record<string, unknown> = {};
  for (const [setting, schema] of Object.entries(declaration.schema)) {
    if (schema.default !== undefined) resolved[setting] = schema.default;
  }
  for (const [setting, schema] of Object.entries(declaration.schema)) {
    const file = explicit[setting];
    if (schema.workspaceFile === true && typeof file === "string" && declaration.fromFile !== undefined) {
      resolved = { ...resolved, ...(await declaration.fromFile(setting, file, read)) };
    }
  }
  return { ...resolved, ...explicit };
}

/** One declared setting as the runner manifest publishes it, for the CLI to check the Manifest before a Run (CA-34). */
export interface PublishedSetting {
  readonly values?: readonly string[];
  readonly type?: "string" | "number" | "boolean";
  readonly default?: SettingValue;
  readonly workspaceFile: boolean;
}

/** The manifest entry of a dialect's settings, by setting name. */
export function publishedSettings(declaration: DialectSettings): Readonly<Record<string, PublishedSetting>> {
  return Object.fromEntries(
    Object.entries(declaration.schema).map(([setting, schema]) => [
      setting,
      {
        ...(schema.values !== undefined ? { values: schema.values } : { type: schema.type ?? "string" }),
        ...(schema.default !== undefined ? { default: schema.default } : {}),
        workspaceFile: schema.workspaceFile === true,
      },
    ])
  );
}

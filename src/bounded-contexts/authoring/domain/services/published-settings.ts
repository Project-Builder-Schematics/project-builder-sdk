// The settings schema of a dialect as it leaves the SDK: in the runner manifest for the dialects of
// the SDK, and from `--describe-dialect` for an author-defined one (CA-34, CA-41). The runner
// closure loads this file, so it is written with the statements its capability admission allows.

import type { DialectSettings, SettingValue } from "./dialect-settings.ts";

/** One declared setting as the CLI decodes it to check the Manifest before a Run (CA-34). */
export interface PublishedSetting {
  readonly values?: readonly string[];
  readonly type?: "string" | "number" | "boolean";
  readonly default?: SettingValue;
  readonly workspaceFile: boolean;
}

/** The published entry of a dialect's settings, by setting name. */
export function publishedSettings(declaration: DialectSettings): Readonly<Record<string, PublishedSetting>> {
  const published: Record<string, PublishedSetting> = {};
  for (const [setting, schema] of Object.entries(declaration.schema)) {
    published[setting] = {
      ...(schema.values !== undefined ? { values: schema.values } : { type: schema.type ?? "string" }),
      ...(schema.default !== undefined ? { default: schema.default } : {}),
      workspaceFile: schema.workspaceFile === true,
    };
  }
  return published;
}

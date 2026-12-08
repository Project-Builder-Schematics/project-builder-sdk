import type { DialectSettings } from "../../../../domain/services/dialect-settings.ts";

/** How the YAML dialect reads a file (A-164): the version of the language, which decides what a plain scalar such as `yes` resolves to. */
export const YAML_SETTINGS: DialectSettings = {
  dialect: "yaml",
  schema: {
    version: { values: ["1.1", "1.2"], default: "1.2" },
  },
};

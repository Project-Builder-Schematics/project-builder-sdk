// CA-41: what `--describe-dialect` prints. The runner loads the dialect module; this file finds the
// dialect in it and renders the settings schema it declares, with the per-setting shape of
// `dialectSettings` in the runner manifest, so the CLI reads both with one decoder.

import type { DialectSettings } from "../../../domain/services/dialect-settings.ts";
import { publishedSettings } from "../../../domain/services/published-settings.ts";

interface DialectShape {
  readonly name?: unknown;
  readonly settings?: DialectSettings;
}

function isDialect(value: unknown): value is DialectShape {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    Array.isArray(candidate.extensions) &&
    typeof candidate.find === "function" &&
    typeof candidate.ops === "object" &&
    typeof candidate.ast === "object"
  );
}

/** The settings document of the dialect `name` that the module exports, or undefined when it exports none. */
export function describeSettings(moduleNamespace: Record<string, unknown>, name: string): string | undefined {
  for (const key of Object.keys(moduleNamespace)) {
    const dialect = moduleNamespace[key];
    if (isDialect(dialect) && dialect.name === name) {
      const settings = dialect.settings === undefined ? {} : publishedSettings(dialect.settings);
      return `${JSON.stringify({ dialect: name, settings })}\n`;
    }
  }
  return undefined;
}

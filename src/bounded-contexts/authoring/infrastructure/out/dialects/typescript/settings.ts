// The reading settings of the TypeScript dialect (A-164): how its files are read, never how they
// are printed. The React, Angular and NestJS dialects read with these same settings (A-163).

import { parse as parseJsonc } from "jsonc-parser";
import { posix } from "node:path";
import { ts, type CompilerOptions } from "ts-morph";
import type { DialectSettings, ReadWorkspaceFile, SettingValue } from "../../../../domain/services/dialect-settings.ts";

const JSX = {
  preserve: ts.JsxEmit.Preserve,
  react: ts.JsxEmit.React,
  "react-native": ts.JsxEmit.ReactNative,
  "react-jsx": ts.JsxEmit.ReactJSX,
  "react-jsxdev": ts.JsxEmit.ReactJSXDev,
} as const;

const TARGET = {
  es5: ts.ScriptTarget.ES5,
  es2015: ts.ScriptTarget.ES2015,
  es2016: ts.ScriptTarget.ES2016,
  es2017: ts.ScriptTarget.ES2017,
  es2018: ts.ScriptTarget.ES2018,
  es2019: ts.ScriptTarget.ES2019,
  es2020: ts.ScriptTarget.ES2020,
  es2021: ts.ScriptTarget.ES2021,
  es2022: ts.ScriptTarget.ES2022,
  es2023: ts.ScriptTarget.ES2023,
  es2024: ts.ScriptTarget.ES2024,
  es2025: ts.ScriptTarget.ES2025,
  esnext: ts.ScriptTarget.ESNext,
} as const;

const isKey = <T extends object>(table: T, key: unknown): key is keyof T & string => typeof key === "string" && Object.hasOwn(table, key);

/** The `compilerOptions` of the ts-morph Project for resolved settings; none when a caller has none (an op's snippet). */
export function compilerOptionsOf(settings: Readonly<Record<string, unknown>> | undefined): CompilerOptions {
  if (settings === undefined) return {};
  const { jsx, target } = settings;
  return { jsx: isKey(JSX, jsx) ? JSX[jsx] : undefined, target: isKey(TARGET, target) ? TARGET[target] : undefined };
}

const MAX_EXTENDS_DEPTH = 16;

interface Tsconfig {
  extends?: unknown;
  compilerOptions?: { jsx?: unknown; target?: unknown };
}

const lowercase = (value: unknown): unknown => (typeof value === "string" ? (value === "ES6" ? "es2015" : value.toLowerCase()) : value);

// Follows `extends` through the tree, nearest file last so it wins. A package name cannot be read
// from the workspace tree, so only relative paths are followed; a file that is missing or does not
// parse gives nothing, since Launch refused the Run before it started for those (CA-36).
async function readChain(path: string, read: ReadWorkspaceFile, seen: readonly string[]): Promise<Record<string, unknown>> {
  if (seen.includes(path) || seen.length >= MAX_EXTENDS_DEPTH) return {};
  const text = await read(path);
  if (text === undefined) return {};
  const config = parseJsonc(text, [], { allowTrailingComma: true }) as Tsconfig | undefined;
  if (typeof config !== "object" || config === null) return {};
  const bases = typeof config.extends === "string" ? [config.extends] : Array.isArray(config.extends) ? config.extends : [];
  let merged: Record<string, unknown> = {};
  for (const base of bases) {
    if (typeof base !== "string" || !base.startsWith(".")) continue;
    const target = posix.normalize(`${path.slice(0, path.lastIndexOf("/") + 1)}${base}`);
    if (target.startsWith("..")) continue;
    merged = { ...merged, ...(await readChain(target.endsWith(".json") ? target : `${target}.json`, read, [...seen, path])) };
  }
  const own = config.compilerOptions ?? {};
  return { ...merged, ...(own.jsx === undefined ? {} : { jsx: lowercase(own.jsx) }), ...(own.target === undefined ? {} : { target: lowercase(own.target) }) };
}

// A value the schema does not allow, such as `"target": "es3"`, is left out so the default stands.
async function fromTsconfig(setting: string, path: string, read: ReadWorkspaceFile): Promise<Record<string, SettingValue>> {
  if (setting !== "tsconfig") return {};
  const options = await readChain(path, read, []);
  const taken: Record<string, SettingValue> = {};
  if (isKey(JSX, options.jsx)) taken.jsx = options.jsx;
  if (isKey(TARGET, options.target)) taken.target = options.target;
  return taken;
}

export const TYPESCRIPT_SETTINGS: DialectSettings = {
  dialect: "typescript",
  schema: {
    jsx: { values: Object.keys(JSX), default: "preserve" },
    target: { values: Object.keys(TARGET), default: "esnext" },
    tsconfig: { type: "string", workspaceFile: true },
  },
  fromFile: fromTsconfig,
};

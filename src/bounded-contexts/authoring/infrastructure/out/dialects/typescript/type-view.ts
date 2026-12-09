// A-169 to A-172: the type-aware program of a Run and the type view of one file.
//
// The compiler host reads synchronously and every read of the workspace goes through the engine,
// so the program is built by a fixpoint: the host answers from what it has read, records each path
// it was asked for and did not have, and the loop reads those paths through the tree and builds
// the program again. It ends when a build asks for nothing new. Parsed files are kept between
// rounds, so only module resolution repeats.

import { getLibFiles } from "@ts-morph/common";
import { parse as parseJsonc } from "jsonc-parser";
import { posix } from "node:path";
import { ts } from "ts-morph";
import type { TypesRequest } from "../../../../domain/services/define-dialect.ts";
import { dialectError } from "../../../../domain/valueobjects/dialect-error.ts";

/**
 * The read-only type view of one file: the type of every name it declares or imports at the top
 * level, written as the compiler prints it. It is plain data, so a schematic can return it.
 *
 * @example
 * const view = await ts.find("src/a.ts").types();
 * view.types.total; // "number"
 */
export interface TypeView {
  readonly path: string;
  readonly types: Readonly<Record<string, string>>;
}

const VIRTUAL_LIB_DIR = "/.pbuilder-lib";
const SCRIPT_EXTENSIONS = ["ts", "tsx", "mts", "cts"];
const JS_EXTENSIONS = ["js", "jsx", "mjs", "cjs"];
const UNTYPED_EXTENSIONS = new Set<string>([ts.Extension.Js, ts.Extension.Jsx, ts.Extension.Mjs, ts.Extension.Cjs]);
const MAX_EXTENDS_DEPTH = 16;

let libTexts: Map<string, string> | undefined;

// The TypeScript lib files ship inside the SDK, never read from the workspace or the disk of the run.
function libFile(name: string): string | undefined {
  libTexts ??= new Map(getLibFiles().map(({ fileName, text }) => [fileName, text]));
  return libTexts.get(name);
}

const treePath = (file: string): string => (file.startsWith("/") ? file.slice(1) : file);
const isLib = (file: string): boolean => file.startsWith(`${VIRTUAL_LIB_DIR}/`);

interface Config {
  options: ts.CompilerOptions;
  files?: { dir: string; list: string[] };
  include?: { dir: string; list: string[] };
  exclude?: { dir: string; list: string[] };
}

type Read = (path: string) => Promise<string | undefined>;

const strings = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string") ? (value as string[]) : undefined;

function candidatesFor(dir: string, base: string): string[] {
  if (base.startsWith(".") || base.startsWith("/")) {
    const target = posix.normalize(posix.join(dir, base));
    return target.endsWith(".json") ? [target] : [`${target}.json`, `${target}/tsconfig.json`];
  }
  return base.endsWith(".json") ? [`node_modules/${base}`] : [`node_modules/${base}.json`, `node_modules/${base}/tsconfig.json`];
}

// Follows `extends` through the tree: the nearest file wins, and the file lists come from the
// nearest file that has them, relative to that file.
async function readConfig(path: string, read: Read, seen: readonly string[]): Promise<Config> {
  const text = seen.length >= MAX_EXTENDS_DEPTH || seen.includes(path) ? undefined : await read(path);
  const raw = text === undefined ? undefined : (parseJsonc(text, [], { allowTrailingComma: true }) as Record<string, unknown> | undefined);
  if (typeof raw !== "object" || raw === null) return { options: {} };
  const dir = posix.dirname(path) === "." ? "" : posix.dirname(path);
  const bases = typeof raw.extends === "string" ? [raw.extends] : (strings(raw.extends) ?? []);
  let merged: Config = { options: {} };
  for (const base of bases) {
    for (const candidate of candidatesFor(dir, base)) {
      if ((await read(candidate)) === undefined) continue;
      const parent = await readConfig(candidate, read, [...seen, path]);
      merged = { ...merged, ...parent, options: { ...merged.options, ...parent.options } };
      break;
    }
  }
  const own = ts.convertCompilerOptionsFromJson(raw.compilerOptions ?? {}, `/${dir}`).options;
  const listed = (key: "files" | "include" | "exclude"): Config[typeof key] => {
    const list = strings(raw[key]);
    return list === undefined ? undefined : { dir, list };
  };
  return {
    options: { ...merged.options, ...own },
    files: listed("files") ?? merged.files,
    include: listed("include") ?? merged.include,
    exclude: listed("exclude") ?? merged.exclude,
  };
}

const hasWildcard = (segment: string): boolean => /[*?{]/.test(segment);

// The patterns of the tree's listing (E-37) for one `include` entry of a tsconfig.
function includePattern(dir: string, entry: string, extensions: readonly string[]): string {
  const pattern = posix.normalize(posix.join(dir, entry));
  const last = pattern.slice(pattern.lastIndexOf("/") + 1);
  const list = `{${extensions.join(",")}}`;
  if (last === "**") return `${pattern}/*.${list}`;
  if (last === "*") return `${pattern.slice(0, -1)}*.${list}`;
  if (!hasWildcard(last) && !last.includes(".")) return `${pattern}/**/*.${list}`;
  return pattern;
}

function excludePatterns(dir: string, entry: string): string[] {
  const pattern = posix.normalize(posix.join(dir, entry));
  return hasWildcard(pattern.slice(pattern.lastIndexOf("/") + 1)) ? [pattern] : [pattern, `${pattern}/**`];
}

// A-170: the tsconfig the settings name (never an override, which is per file), else the root one.
function tsconfigPath(request: TypesRequest): string {
  const layers = request.dialectSettings;
  const named = { ...layers?.workspace?.typescript, ...layers?.schematic?.typescript }.tsconfig;
  return typeof named === "string" ? named : "tsconfig.json";
}

async function rootFiles(config: Config, list: TypesRequest["list"]): Promise<string[]> {
  const extensions = config.options.allowJs === true ? [...SCRIPT_EXTENSIONS, ...JS_EXTENSIONS] : SCRIPT_EXTENSIONS;
  const ignore = [
    "**/node_modules/**",
    ...(config.exclude === undefined ? ["**/bower_components/**", "**/jspm_packages/**"] : config.exclude.list.flatMap((entry) => excludePatterns(config.exclude!.dir, entry))),
  ];
  const found = new Set<string>(config.files === undefined ? [] : config.files.list.map((entry) => posix.normalize(posix.join(config.files!.dir, entry))));
  const includes = config.include?.list.map((entry) => includePattern(config.include!.dir, entry, extensions));
  for (const pattern of includes ?? (config.files === undefined ? [`**/*.{${extensions.join(",")}}`] : [])) {
    for (const path of await list(pattern, ignore)) found.add(path);
  }
  return [...found].sort();
}

interface BuiltProgram {
  readonly program: ts.Program;
  readonly checker: ts.TypeChecker;
}

// The package a bare module specifier names: `@scope/name` or `name`.
function packageOf(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
}

async function build(request: TypesRequest): Promise<BuiltProgram> {
  const read: Read = (path) => request.run.original(path, request.read);
  const config = await readConfig(tsconfigPath(request), read, []);
  const roots = await rootFiles(config, request.list);
  // TypeScript 6 stopped including every `@types` package on its own; the workspace may still
  // compile with a release that does, so the program includes them unless `types` says otherwise.
  const automatic = config.options.types === undefined ? (await request.list("node_modules/@types/*/package.json")).map((path) => path.split("/")[2]!) : undefined;
  const options: ts.CompilerOptions = { ...config.options, ...(automatic === undefined ? {} : { types: automatic }), noEmit: true };

  const cache = new Map<string, string | undefined>();
  const fetch = async (paths: Iterable<string>): Promise<void> => {
    await Promise.all([...paths].map(async (path) => void cache.set(path, await read(path))));
  };
  await fetch(roots);

  let missing = new Set<string>();
  const lookup = (file: string): string | undefined => {
    const path = treePath(file);
    if (!cache.has(path)) missing.add(path);
    return cache.get(path);
  };
  const parsed = new Map<string, { text: string; version: ts.ScriptTarget; file: ts.SourceFile }>();
  const host: ts.CompilerHost = {
    getSourceFile(file, languageVersionOrOptions) {
      const text = isLib(file) ? libFile(file.slice(VIRTUAL_LIB_DIR.length + 1)) : lookup(file);
      if (text === undefined) return undefined;
      const version = typeof languageVersionOrOptions === "number" ? languageVersionOrOptions : languageVersionOrOptions.languageVersion;
      const known = parsed.get(file);
      if (known?.text === text && known.version === version) return known.file;
      const created = ts.createSourceFile(file, text, languageVersionOrOptions);
      parsed.set(file, { text, version, file: created });
      return created;
    },
    getDefaultLibFileName: (compilerOptions) => `${VIRTUAL_LIB_DIR}/${ts.getDefaultLibFileName(compilerOptions)}`,
    getDefaultLibLocation: () => VIRTUAL_LIB_DIR,
    writeFile: () => undefined,
    getCurrentDirectory: () => "/",
    getCanonicalFileName: (file) => file,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (file) => (isLib(file) ? libFile(file.slice(VIRTUAL_LIB_DIR.length + 1)) !== undefined : lookup(file) !== undefined),
    readFile: (file) => (isLib(file) ? libFile(file.slice(VIRTUAL_LIB_DIR.length + 1)) : lookup(file)),
  };

  for (;;) {
    missing = new Set();
    const program = ts.createProgram({ rootNames: roots.map((path) => `/${path}`), options, host });
    const untyped = new Set<string>();
    for (const file of program.getSourceFiles()) {
      if (program.isSourceFileDefaultLibrary(file) || program.isSourceFileFromExternalLibrary(file) || file.fileName.includes("/node_modules/")) continue;
      for (const { fileName: specifier } of ts.preProcessFile(file.text, true, true).importedFiles) {
        if (specifier.startsWith(".") || specifier.startsWith("/")) continue;
        const resolved = ts.resolveModuleName(specifier, file.fileName, options, host).resolvedModule;
        if (resolved !== undefined && UNTYPED_EXTENSIONS.has(resolved.extension)) untyped.add(packageOf(specifier));
      }
    }
    if (missing.size === 0) {
      for (const name of untyped) request.run.modulesWithoutTypes.add(name);
      request.run.builds++;
      return { program, checker: program.getTypeChecker() };
    }
    await fetch(missing);
  }
}

function namesOf(statement: ts.Statement): ts.Identifier[] {
  const names: ts.Identifier[] = [];
  const collect = (name: ts.BindingName): void => {
    if (ts.isIdentifier(name)) names.push(name);
    else for (const element of name.elements) if (ts.isBindingElement(element)) collect(element.name);
  };
  if (ts.isImportDeclaration(statement)) {
    const clause = statement.importClause;
    if (clause?.name !== undefined) names.push(clause.name);
    const bindings = clause?.namedBindings;
    if (bindings !== undefined && ts.isNamespaceImport(bindings)) names.push(bindings.name);
    else if (bindings !== undefined) for (const element of bindings.elements) names.push(element.name);
  } else if (ts.isVariableStatement(statement)) {
    for (const declaration of statement.declarationList.declarations) collect(declaration.name);
  } else if (ts.isImportEqualsDeclaration(statement)) {
    names.push(statement.name);
  } else if (
    (ts.isFunctionDeclaration(statement) ||
      ts.isClassDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isEnumDeclaration(statement)) &&
    statement.name !== undefined
  ) {
    names.push(statement.name);
  }
  return names;
}

/** The type view of `request.path` from the program of the Run, which the first ask builds (A-170). */
export async function typesOf(request: TypesRequest): Promise<TypeView> {
  const pending = (request.run.program ??= build(request).catch((error: unknown) => {
    request.run.program = undefined;
    throw error;
  })) as Promise<BuiltProgram>;
  const { program, checker } = await pending;
  const file = program.getSourceFile(`/${request.path}`);
  if (file === undefined) {
    throw dialectError(`"${request.path}" is not part of the type-aware program of this run — the tsconfig does not include it, or the run created it`);
  }
  const types: Record<string, string> = {};
  for (const statement of file.statements) {
    for (const name of namesOf(statement)) types[name.text] = checker.typeToString(checker.getTypeAtLocation(name), undefined, ts.TypeFormatFlags.NoTruncation);
  }
  return Object.freeze({ path: request.path, types: Object.freeze(types) });
}

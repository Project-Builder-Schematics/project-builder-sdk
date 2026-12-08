// S-002: ts-morph parse/print pair for the TypeScript dialect (REQ-TSD-02, design §4.4).
// FROZEN ManipulationSettings + an explicit, CONTENT-DERIVED newLineKind and quoteKind (never host-OS) —
// a fresh `Project` per parse so the setting can vary per source, never a module-level
// singleton. No language-service formatter is ever invoked (REQ-TSD-02.3): this module calls
// no `.formatText()`/language-service API anywhere.

import { Node, Project, NewLineKind, QuoteKind, IndentationText, type SourceFile } from "ts-morph";
import { compilerOptionsOf } from "./settings.ts";

// In-memory-only path fed to ts-morph's virtual file system — never a real disk path; the
// dialect handle (src/core/dialect-handle.ts) owns the AUTHOR-FACING path, this is purely an
// internal identifier ts-morph's Project API requires.
const VIRTUAL_STEM = "dialect-source";

const BOM = "﻿";

// ts-morph's `SourceFile#getFullText()` does NOT round-trip a leading UTF-8 BOM (verified
// empirically against the pinned ts-morph@28.0.0 — the design's "preserved by ts-morph
// independently" prose assumption does not hold for this version): a BOM survives ts-morph's
// OWN internal text but is stripped from every printed string. REQ-TSD-03.6 requires
// byte-exact BOM preservation across a round-trip, so this module owns that: a private
// per-SourceFile flag (WeakMap, invisible to the frozen `Ast = SourceFile` type) remembers
// whether the ORIGINAL source started with a BOM, and `print` re-prepends it. This is
// implementation-internal to this module only — it does not touch the frozen
// `ast.parse(source): Ast` / `ast.print(ast): string` signatures.
const hadBom = new WeakMap<SourceFile, boolean>();

type ScriptExtension = ".ts" | ".js" | ".tsx" | ".jsx";

/** What a handle hands `parse` (the settings resolved for the file), and the script kind of a snippet. */
interface FileOptions {
  readonly path?: string;
  readonly settings?: Readonly<Record<string, unknown>>;
  readonly extension?: ScriptExtension;
}

/**
 * Detects the dominant newline convention IN the source content itself — never the host OS
 * (REQ-TSD-02.2). `crlf` = count of `"\r\n"` pairs; `lf` = count of bare `"\n"` (every `\n`
 * minus the ones already counted inside a `\r\n` pair). CRLF wins strictly on `crlf > lf`;
 * a tie (including the empty/no-newline case, `0 > 0` = false) falls back to LF — the
 * deterministic default for indeterminate content.
 *
 * @example
 * detectNewLineKind("a\r\nb\r\n"); // NewLineKind.CarriageReturnLineFeed
 * detectNewLineKind("a\nb\n");     // NewLineKind.LineFeed
 */
export function detectNewLineKind(source: string): NewLineKind {
  const crlf = countOccurrences(source, "\r\n");
  const totalLf = countOccurrences(source, "\n");
  const bareLf = totalLf - crlf;
  return crlf > bareLf ? NewLineKind.CarriageReturnLineFeed : NewLineKind.LineFeed;
}

function countOccurrences(source: string, needle: string): number {
  return source.split(needle).length - 1;
}

// The quote kind of the file's own module specifiers; single wins only on a strict majority,
// so a file with no specifiers (or a tie) keeps the double-quote default.
function detectQuoteKind(sourceFile: SourceFile): QuoteKind {
  const specifiers = [...sourceFile.getImportDeclarations(), ...sourceFile.getExportDeclarations()].flatMap((decl) => {
    const specifier = decl.getModuleSpecifier();
    return specifier === undefined ? [] : [specifier.getQuoteKind()];
  });
  const single = specifiers.filter((kind) => kind === QuoteKind.Single).length;
  return single > specifiers.length - single ? QuoteKind.Single : QuoteKind.Double;
}

/**
 * Parses TypeScript source into a live ts-morph `SourceFile` — the dialect's `Ast` (design
 * §4.4). Constructs a FRESH `Project` per call (never a module-level singleton) whose
 * `manipulationSettings.newLineKind` is derived from THIS source's own content
 * (`detectNewLineKind`) — the frozen determinism pin (REQ-TSD-02). The quote kind is likewise
 * derived from the source's own module specifiers (`detectQuoteKind`, double when the source
 * shows no preference); indentation is a frozen constant. Neither reads the host.
 *
 * Failure posture (REQ-TSD-04.1 / REQ-DG-05.2): ts-morph's parser is deliberately
 * FAULT-TOLERANT — it does not natively throw on malformed syntax, it records diagnostics.
 * This function surfaces that as a genuine parse failure by throwing when the freshly-parsed
 * file carries at least one SYNTACTIC diagnostic (a real syntax error) — a file with only
 * semantic/type diagnostics (e.g. a type mismatch) is syntactically valid and does NOT throw.
 * The caller (`src/core/dialect-handle.ts`) wraps any throw from this function with the
 * frozen contained-error prefix; this function's own thrown message is never surfaced
 * directly to the author.
 *
 * `how` is the script kind, for author code parsed as the file it goes into would be, or the
 * options a handle passes: the settings resolved for the file, which become the Project's
 * `compilerOptions`. A caller with no settings, such as an op parsing a snippet, gets the defaults
 * of the library.
 *
 * Row-139 (stage-5b, executor-latitude, no REQ of its own): classification below reads off
 * `getSyntacticDiagnostics()`'s own diagnostic objects — never an assumption about a caught
 * error's own-enumerable-properties or call-stack shape. Verified already in this shape; no
 * heuristic-based classification exists in this function to sweep out.
 */
export function parse(source: string, how: ScriptExtension | FileOptions = ".ts"): SourceFile {
  const extension = typeof how === "string" ? how : (how.extension ?? ".ts");
  const settings = typeof how === "string" ? undefined : how.settings;
  const startsWithBom = source.startsWith(BOM);
  const body = startsWithBom ? source.slice(BOM.length) : source;
  const project = new Project({
    useInMemoryFileSystem: true,
    // Names resolve within the file only, so the lib declarations are never needed; loading them
    // costs tens of milliseconds on the first symbol lookup of every file.
    skipLoadingLibFiles: true,
    // Without allowJs a JavaScript file stays out of the program, so its identifiers get no
    // symbol and the queries cannot follow a const to its initializer.
    compilerOptions: { allowJs: true, noLib: true, ...compilerOptionsOf(settings) },
    manipulationSettings: {
      indentationText: IndentationText.TwoSpaces,
      quoteKind: QuoteKind.Double,
      newLineKind: detectNewLineKind(body),
      usePrefixAndSuffixTextForRename: false,
    },
  });
  const sourceFile = project.createSourceFile(`${VIRTUAL_STEM}${extension}`, body);
  project.manipulationSettings.set({ quoteKind: detectQuoteKind(sourceFile) });
  if (startsWithBom) hadBom.set(sourceFile, true);

  if (hasSyntaxErrors(project, sourceFile)) {
    throw new Error("syntactically invalid TypeScript source");
  }
  return sourceFile;
}

// The file's own parse diagnostics are its syntax errors, read with the settings it was parsed
// with. Type syntax in a JavaScript file is the exception: the parser accepts it and only the
// Program reports it, so those files ask the Project's own Program.
function hasSyntaxErrors(project: Project, sourceFile: SourceFile): boolean {
  const node = sourceFile.compilerNode as unknown as { parseDiagnostics: readonly unknown[] };
  if (node.parseDiagnostics.length > 0) return true;
  return /\.jsx?$/.test(sourceFile.getFilePath()) && project.getProgram().getSyntacticDiagnostics(sourceFile).length > 0;
}

/** `parse` for `.js`, `.mjs` and `.cjs` files: `ScriptKind.JS`, which rejects type syntax. */
export function parseJs(source: string, options?: FileOptions): SourceFile {
  return parse(source, options === undefined ? ".js" : { ...options, extension: ".js" });
}

/**
 * Prints the live AST back to a string — the ONLY serialization point (ADR-0006's "serialize
 * once at flush", realised by the dialect handle's memoized lazy getter). Re-prepends a BOM
 * if the original parse observed one (see `hadBom` above) — ts-morph's own `getFullText()`
 * does not carry it.
 */
export function print(ast: SourceFile): string {
  const text = ast.getFullText();
  return hadBom.get(ast) === true ? BOM + text : text;
}

// Inserted statements keep the file's statement-terminating semicolon style: ts-morph always
// prints one, so it is dropped only when the file's terminable top-level statements mostly
// omit it (a file with no such statements, or a tie, keeps it).
export function omitsSemicolons(ast: SourceFile): boolean {
  const terminable = ast
    .getStatements()
    .filter(
      (statement) =>
        Node.isImportDeclaration(statement) ||
        Node.isExportDeclaration(statement) ||
        Node.isExportAssignment(statement) ||
        Node.isVariableStatement(statement) ||
        Node.isExpressionStatement(statement) ||
        Node.isTypeAliasDeclaration(statement)
    );
  const terminated = terminable.filter((statement) => statement.getText().endsWith(";")).length;
  return terminable.length - terminated > terminated;
}

/** Forgets a tree the handle re-parsed away from, so every node kept from it throws when used (A-8). */
export function retire(ast: SourceFile): void {
  ast.forget();
}

// S-000: ts-morph parse/print pair for the React dialect (REQ-RXD-03, design §4.4, ADR-01).
// DUPLICATES (does not import) typescript/ast.ts's four fidelity primitives — BOM
// re-prepend, content-derived newline and quote detection, a frozen per-parse ManipulationSettings,
// and the syntactic-diagnostic throw — so `typescript/ast.ts` stays untouched and ts-morph
// stays leaf-isolated to one importer per dialect (fit-38 guards this repo-wide). A fresh
// `Project` per parse, never a module-level singleton, so the newLineKind setting can vary
// per source.

import { Project, NewLineKind, QuoteKind, IndentationText, type SourceFile } from "ts-morph";
import { compilerOptionsOf } from "../typescript/settings.ts";

// In-memory-only path fed to ts-morph's virtual file system — never a real disk path. The
// `.tsx` extension is what engages `ScriptKind.Tsx` (ts-morph infers script kind from the
// extension, verified empirically against ts-morph@28.0.0 — no explicit scriptKind option
// needed, mirroring typescript/ast.ts's "the extension drives it" shape).
const TSX_PATH = "dialect-source.tsx";
const JSX_PATH = "dialect-source.jsx";

const BOM = "﻿";

// ts-morph@28's `getFullText()` does not round-trip a leading UTF-8 BOM (same finding as
// typescript/ast.ts, same pinned ts-morph version) — a private per-SourceFile flag remembers
// whether the ORIGINAL source started with a BOM, and `print` re-prepends it. Invisible to
// the frozen `Ast = SourceFile` type; implementation-internal to this module only.
const hadBom = new WeakMap<SourceFile, boolean>();

/**
 * Detects the dominant newline convention IN the source content itself — never the host OS.
 * Identical algorithm to typescript/ast.ts's `detectNewLineKind` (duplicated per ADR-01, not
 * exported here — the React dialect's frozen signatures are `parse`/`print` only).
 */
function detectNewLineKind(source: string): NewLineKind {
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
 * Parses TSX source into a live ts-morph `SourceFile` — the React dialect's `Ast` (design
 * §4.4). Constructs a FRESH `Project` per call (never a module-level singleton) whose
 * `manipulationSettings.newLineKind` is derived from THIS source's own content
 * (`detectNewLineKind`), and whose quote kind follows its module specifiers (`detectQuoteKind`).
 * Indentation is a frozen constant.
 *
 * Failure posture (REQ-RXD-03.5 / REQ-DG-05.2): ts-morph's parser is fault-tolerant — it
 * records diagnostics rather than throwing natively. This function surfaces a genuine parse
 * failure by throwing whenever the freshly-parsed file carries at least one SYNTACTIC
 * diagnostic. `const x = <string>y;` is the canonical proof: a legal angle-bracket cast under
 * `.ts` semantics, but an unclosed JSX element under `ScriptKind.Tsx` (2 syntactic
 * diagnostics, spike-confirmed) — the SAME source parses cleanly through the TypeScript
 * dialect's `parse`, and that divergence is what proves `ScriptKind.Tsx` is actually engaged,
 * not silently defaulted. The caller (`src/core/dialect-handle.ts`) wraps any throw from this
 * function with the frozen contained-error prefix; this function's own thrown message is
 * never surfaced directly to the author.
 */
export function parse(source: string, options?: FileOptions): SourceFile {
  return parseAs(source, TSX_PATH, options);
}

/** `parse` for `.jsx` files: `ScriptKind.JSX`, so `<div>` is always JSX, never a cast. */
export function parseJsx(source: string, options?: FileOptions): SourceFile {
  return parseAs(source, JSX_PATH, options);
}

/** What a handle hands `parse`: the settings resolved for the file, which the TypeScript dialect owns (A-163). */
interface FileOptions {
  readonly settings?: Readonly<Record<string, unknown>>;
}

function parseAs(source: string, virtualPath: string, options: FileOptions | undefined): SourceFile {
  const startsWithBom = source.startsWith(BOM);
  const body = startsWithBom ? source.slice(BOM.length) : source;
  const project = new Project({
    useInMemoryFileSystem: true,
    // Names resolve within the file only, so the lib declarations are never needed; loading them
    // costs tens of milliseconds on the first symbol lookup of every file.
    skipLoadingLibFiles: true,
    // Without allowJs a .jsx file stays out of the program and its identifiers get no symbol.
    compilerOptions: { allowJs: true, noLib: true, ...compilerOptionsOf(options?.settings) },
    manipulationSettings: {
      indentationText: IndentationText.TwoSpaces,
      quoteKind: QuoteKind.Double,
      newLineKind: detectNewLineKind(body),
      usePrefixAndSuffixTextForRename: false,
    },
  });
  const sourceFile = project.createSourceFile(virtualPath, body);
  project.manipulationSettings.set({ quoteKind: detectQuoteKind(sourceFile) });
  if (startsWithBom) hadBom.set(sourceFile, true);

  if (hasSyntaxErrors(project, sourceFile)) {
    throw new Error("syntactically invalid JSX source");
  }
  return sourceFile;
}


// The file's own parse diagnostics are its syntax errors, read with the settings it was parsed
// with. Type syntax in a .jsx file is the exception: the parser accepts it and only the Program
// reports it, so a .jsx file asks the Project's own Program.
function hasSyntaxErrors(project: Project, sourceFile: SourceFile): boolean {
  const node = sourceFile.compilerNode as unknown as { parseDiagnostics: readonly unknown[] };
  if (node.parseDiagnostics.length > 0) return true;
  return sourceFile.getFilePath().endsWith(".jsx") && project.getProgram().getSyntacticDiagnostics(sourceFile).length > 0;
}

/**
 * Prints the live AST back to a string — the ONLY serialization point for a React handle's
 * flush. Re-prepends a BOM if the original parse observed one (see `hadBom` above) — ts-morph's
 * own `getFullText()` does not carry it.
 */
export function print(ast: SourceFile): string {
  const text = ast.getFullText();
  return hadBom.get(ast) === true ? BOM + text : text;
}

/** Forgets a tree the handle re-parsed away from, so every node kept from it throws when used (A-8). */
export function retire(ast: SourceFile): void {
  ast.forget();
}

/**
 * A file its Dialect cannot parse (A-162). Catching it leaves the Session usable: the factory can
 * skip the file and its other handles and writes still work. Uncaught, it fails the factory and
 * nothing is written.
 *
 * @example
 * for (const file of await ts.glob("src/**\/*.ts")) {
 *   try {
 *     items.push(...(await file.calls("crypto.createHash")));
 *   } catch (error) {
 *     if (!(error instanceof DialectParseError)) throw error;
 *   }
 * }
 */
export class DialectParseError extends Error {
  /** The file, workspace-relative. */
  readonly path: string;
  override readonly cause = "unparsable" as const;
  /** Where the first syntax error starts, counted from 1. Set only by the tree-sitter Dialects, and only when the tree shows an error. */
  declare readonly line?: number;
  declare readonly column?: number;

  constructor(path: string, message: string, position?: { line: number; column: number }) {
    super(message);
    this.name = "DialectParseError";
    this.path = path;
    // Bun gives every Error its own `line` and `column` (where it was thrown); they must not pass for a position.
    delete (this as { line?: number }).line;
    delete (this as { column?: number }).column;
    if (position !== undefined) {
      this.line = position.line;
      this.column = position.column;
    }
  }
}

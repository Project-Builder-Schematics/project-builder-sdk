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

  constructor(path: string, message: string) {
    super(message);
    this.name = "DialectParseError";
    this.path = path;
  }
}

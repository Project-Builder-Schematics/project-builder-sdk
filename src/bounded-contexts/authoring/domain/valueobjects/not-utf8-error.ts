/**
 * A read of a file whose content is not valid UTF-8 text (E-46). It names the path and carries no
 * bytes. Catching it leaves the Session usable: the factory can skip the file and its other writes
 * still commit. Uncaught, it fails the factory and nothing is written, except in an evaluation,
 * where the file is listed as unchecked (E-47).
 *
 * @example
 * try {
 *   await find("assets/logo.png").read();
 * } catch (error) {
 *   if (!(error instanceof NotUtf8Error)) throw error;
 *   create("report.txt", { template: `skipped ${error.path}`, options: {} });
 * }
 */
export class NotUtf8Error extends Error {
  /** The file, workspace-relative. */
  readonly path: string;
  override readonly cause = "not-utf8" as const;

  constructor(path: string) {
    super(`the file "${path}" is not valid UTF-8 text`);
    this.name = "NotUtf8Error";
    this.path = path;
  }
}

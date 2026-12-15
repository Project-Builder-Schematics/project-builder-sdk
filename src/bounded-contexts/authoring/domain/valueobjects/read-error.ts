/**
 * A read of a file larger than the engine's read limit (8 MiB). Catching it leaves the Session
 * usable: the factory can skip the file and its other writes still commit. Uncaught, it fails
 * the factory and nothing is written.
 *
 * @example
 * try {
 *   await find("dist/bundle.js").read();
 * } catch (error) {
 *   if (!(error instanceof ReadTooLargeError)) throw error;
 *   create("report.txt", { template: `skipped ${error.path}`, options: {} });
 * }
 */
export class ReadTooLargeError extends Error {
  readonly path: string;
  override readonly cause = "read-ceiling" as const;
  /** The file's size in bytes. */
  readonly size: number;
  /** The largest file a read serves, in bytes. */
  readonly limit: number;

  constructor(path: string, size: number, limit: number) {
    super(`the file "${path}" is ${size} bytes, over the read limit of ${limit} bytes`);
    this.name = "ReadTooLargeError";
    this.path = path;
    this.size = size;
    this.limit = limit;
  }
}

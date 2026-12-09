// A-169 to A-172: what one Run shares about the type-aware program. The program itself belongs to
// the TypeScript dialect; the Run only keeps it, counts its builds and gathers the modules that
// resolved to `any`.

/** The capabilities a schematic declared per dialect (CA-44), as the runner received them (CA-47). */
export type Requirements = Readonly<Record<string, readonly string[]>>;

/** Whether the schematic declared the capability of the dialect. */
export function declares(requires: Requirements | undefined, dialect: string, capability: string): boolean {
  return requires !== undefined && Object.hasOwn(requires, dialect) && listed(requires[dialect], capability);
}

/** Whether the schematic declared any capability of any dialect. */
export function hasRequirements(requires: Requirements | undefined): boolean {
  return requires !== undefined && Object.keys(requires).length > 0;
}

const listed = (capabilities: readonly string[] | undefined, capability: string): boolean => capabilities?.includes(capability) === true;

export class TypeRun {
  /** How many times the Run built the program (A-170). */
  builds = 0;
  /** The modules that shipped no types, each once (A-172). */
  readonly modulesWithoutTypes = new Set<string>();
  /** The program, kept by the dialect that builds it on the first ask; cleared when a build fails. */
  program: Promise<unknown> | undefined;
  #tracking = false;
  readonly #start = new Map<string, Promise<string | undefined>>();

  /**
   * From now on the Run remembers each path as it was before the Run first wrote it, so a program
   * built later describes the code as it was when the Run started (A-170).
   */
  track(): void {
    this.#tracking = true;
  }

  /** Called when a directive is buffered for `path`, before anything of it can reach the engine. */
  touched(path: string, read: (path: string) => Promise<string | undefined>): void {
    if (!this.#tracking || this.#start.has(path)) return;
    const original = read(path);
    original.catch(() => undefined);
    this.#start.set(path, original);
  }

  /** The content `path` had when the Run started, `undefined` when it did not exist. */
  original(path: string, read: (path: string) => Promise<string | undefined>): Promise<string | undefined> {
    const known = this.#start.get(path);
    if (known !== undefined) return known;
    const original = read(path);
    original.catch(() => undefined);
    this.#start.set(path, original);
    return original;
  }
}

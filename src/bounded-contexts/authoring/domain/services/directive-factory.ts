// KIT-03: pure args→Directive; never renders templates, never touches AST.

import type { ConflictStrategy, Directive, JsonValue } from "../valueobjects/wire.ts";
import { AuthoringError } from "../valueobjects/authoring-error.ts";
import type { AuthoringVerb } from "../valueobjects/authoring-error.ts";

export interface CreateArgs {
  pathTemplate: string;
  template: string;
  options: JsonValue;
  conflict?: ConflictStrategy;
}

export interface ModifyArgs {
  path: string;
  content: string;
}

export interface RemoveArgs {
  path: string;
}

export interface RenameArgs {
  path: string;
  newName: string;
  conflict?: ConflictStrategy;
}

export interface MoveArgs {
  path: string;
  toDir: string;
  conflict?: ConflictStrategy;
}

export interface CopyArgs {
  from: string;
  to: string;
  conflict?: ConflictStrategy;
}

export interface CopyInArgs {
  from: string;
  to: string;
  conflict?: ConflictStrategy;
}

const CONFLICT_STRATEGIES: readonly string[] = ["error", "overwrite", "keep-existing"];

// Key-omission semantics are spec-pinned: `"conflict" in directive === false` when undefined —
// never emit `conflict: undefined`. Bun runs factories without a typecheck, so a value outside
// the three strategies is rejected here instead of reaching the engine as an unclassified error.
export function conflictEntry(
  conflict: ConflictStrategy | undefined,
  verb: AuthoringVerb,
  path: string
): { conflict?: ConflictStrategy } {
  if (conflict === undefined) return {};
  if (!CONFLICT_STRATEGIES.includes(conflict)) {
    throw new AuthoringError({
      verb,
      path,
      reason: "invalid-input",
      appliedCount: 0,
      message: `invalid input: ${verb}(${JSON.stringify(path)}): the option "conflict" takes "error", "overwrite" or "keep-existing"`,
    });
  }
  return { conflict };
}

// REQ-TOE-01: top-level composite (array/plain-object) values are copied as native JSON;
// everything else passes through verbatim. Assembly uses Object.defineProperty (never spread/`result[k]=`)
// per REQ-TOE-05 — enumerable:true is load-bearing, defineProperty defaults it to false and an
// unenumerable key silently drops from JSON.stringify at the wire boundary.
// REQ-TOE-01.5: a null-prototype object (Object.create(null)) is a plain, dict-like data
// container and is copied like any other plain object — only a prototype OUTSIDE
// {Object.prototype, null} (Date/Map/class instances) is non-plain (REQ-TOE-04, S-002).
function isPlainObject(v: unknown): v is { [key: string]: JsonValue } {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

// REQ-TOE-04: names the offending value's kind for the reject message. Date/Map get their
// own recognizable name; everything else non-plain (custom class instances) is generic.
function kindOf(value: object): string {
  if (value instanceof Date) return "Date";
  if (value instanceof Map) return "Map";
  return "a class instance";
}

// REQ-TOE-04: an `invalid-input` AuthoringError on the `create` that carries the options.
// Message template pinned verbatim (slices.md Executor Context, TW-F1): names the top-level
// offending key, the offending kind + a dotted/indexed location, and echoes docs §8's allowed
// set for actionability. NEVER raw serializer text (no "Do not know how to serialize a
// BigInt", no "Converting circular structure to JSON").
class OptionRejection extends Error {}

function rejectOption(optionKey: string, detail: string): never {
  throw new OptionRejection(
    `option "${optionKey}" is not a plain-JSON value the engine can render (${detail}). ` +
      "Options must be strings, numbers, booleans, null, arrays, or plain objects."
  );
}

// A getter or proxy trap that throws, or nesting deep enough to overflow the walk, would
// otherwise surface its own error; it rejects like any other value the engine cannot render,
// without echoing what it threw.
function encodeOption(value: unknown, optionKey: string): JsonValue {
  try {
    return assertEncodable(value, optionKey);
  } catch (err) {
    if (err instanceof OptionRejection) throw err;
    return rejectOption(optionKey, err instanceof RangeError ? `a value nested too deeply at ${optionKey}` : `a value that could not be read at ${optionKey}`);
  }
}

// REQ-TOE-04: recursively rejects any value (top-level or nested inside a composite) that
// is undefined, a function, a symbol, a BigInt, a circular reference, or a non-plain object
// (Date/Map/class instance) — never a silent drop (JSON.stringify's own undefined/function
// behavior) and never a raw serializer TypeError.
// ARCH-F2 (design §4.3): `ancestors` is an ANCESTOR-PATH set — added on descent, removed on
// ascent (add-recurse-delete, scoped per top-level call via the default parameter) — never a
// global "ever-visited" set. Only a value that is its own ancestor (a true cycle) rejects; an
// acyclic SHARED reference (`const s = {x:1}; {a:s,b:s}`) is revisited from a clean ancestor
// path each time and is copied normally, matching native JSON.stringify.
// Returns a structural copy of a valid value: composites are rebuilt (plain-object keys via
// Object.defineProperty, REQ-TOE-05), scalars are returned as they are.
function assertEncodable(
  value: unknown,
  optionKey: string,
  ancestors: Set<object> = new Set(),
  path: string = optionKey
): JsonValue {
  if (value === undefined) rejectOption(optionKey, `undefined at ${path}`);
  if (typeof value === "function") rejectOption(optionKey, `function at ${path}`);
  if (typeof value === "symbol") rejectOption(optionKey, `symbol at ${path}`);
  if (typeof value === "bigint") rejectOption(optionKey, `BigInt at ${path}`);
  if (value === null || typeof value !== "object") {
    // A nested -0 inside the old JSON-string form became 0; keep that, or the round-trip
    // guard rejects it (-0 === 0, so this also catches -0). A top-level -0 was never encoded, so it is left alone.
    return value === 0 && path !== optionKey ? 0 : (value as JsonValue);
  }

  if (Array.isArray(value) || isPlainObject(value)) {
    if (ancestors.has(value)) rejectOption(optionKey, `a circular reference at ${path}`);
    // JSON.stringify would call it, but options are plain data: code that runs to produce them is not.
    if (typeof (value as { toJSON?: unknown }).toJSON === "function") rejectOption(optionKey, `an object with a toJSON method at ${path}`);
    ancestors.add(value);
    try {
      if (Array.isArray(value)) {
        return value.map((item, i) => assertEncodable(item, optionKey, ancestors, `${path}[${i}]`));
      }
      return copyEntries(value, ([k, v]) => assertEncodable(v, optionKey, ancestors, `${path}.${k}`));
    } finally {
      ancestors.delete(value);
    }
  }

  return rejectOption(optionKey, `${kindOf(value)} at ${path}`);
}

function copyEntries(
  source: { [key: string]: JsonValue },
  copy: (entry: [string, JsonValue]) => JsonValue
): { [key: string]: JsonValue } {
  const result: { [key: string]: JsonValue } = {};
  for (const entry of Object.entries(source)) {
    Object.defineProperty(result, entry[0], { value: copy(entry), enumerable: true, writable: true, configurable: true });
  }
  return result;
}

// ADR-0082: composites reach the wire as native JSON. The copy snapshots the author's value
// at scheduling time and keeps nested non-finite numbers, so the flush-time round-trip
// guard sees them (REQ-TOE-03.3).
export function encodeOptions(options: JsonValue, pathTemplate?: string): JsonValue {
  try {
    if (!isPlainObject(options)) return options;
    return copyEntries(options, ([key, value]) => encodeOption(value, key));
  } catch (err) {
    if (!(err instanceof OptionRejection)) throw err;
    throw new AuthoringError({ verb: "create", path: pathTemplate, reason: "invalid-input", appliedCount: 0, message: err.message });
  }
}

export class DirectiveFactory {
  create(a: CreateArgs): Directive {
    return {
      op: "create",
      create: {
        pathTemplate: a.pathTemplate,
        template: a.template,
        options: encodeOptions(a.options, a.pathTemplate),
        ...conflictEntry(a.conflict, "create", a.pathTemplate),
      },
    };
  }

  modify(a: ModifyArgs): Directive {
    return { op: "modify", modify: { path: a.path, content: a.content } };
  }

  // Author verb `remove` lowers to wire op `delete` — ADR-0013 vocabulary; they deliberately differ.
  remove(a: RemoveArgs): Directive {
    return { op: "delete", delete: { path: a.path } };
  }

  rename(a: RenameArgs): Directive {
    return {
      op: "rename",
      rename: {
        path: a.path,
        newName: a.newName,
        ...conflictEntry(a.conflict, "rename", a.path),
      },
    };
  }

  move(a: MoveArgs): Directive {
    return {
      op: "move",
      move: {
        path: a.path,
        toDir: a.toDir,
        ...conflictEntry(a.conflict, "move", a.path),
      },
    };
  }

  // `copy` emits the ADR-0013 shape only — apply behaviour is deferred to vNext.
  copy(a: CopyArgs): Directive {
    return {
      op: "copy",
      copy: {
        from: a.from,
        to: a.to,
        ...conflictEntry(a.conflict, "copy", a.from),
      },
    };
  }

  // `copyIn` mirrors `copy` exactly (ADR-0043) — the distinction is entirely in the `op`
  // name (package-read trust domain, REQ-BRC-02) and what the engine does with `from` at
  // apply time (resolves against packageDir, not tree-relative).
  copyIn(a: CopyInArgs): Directive {
    return {
      op: "copyIn",
      copyIn: {
        from: a.from,
        to: a.to,
        ...conflictEntry(a.conflict, "copyIn", a.from),
      },
    };
  }
}

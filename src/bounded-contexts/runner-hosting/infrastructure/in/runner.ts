// The runner composition root (design § 4.2, ADR-01): lives in src/bounded-contexts/runner-hosting/infrastructure/in/ — NOT bin/ —
// so BOTH entry paths (argv spawn via src/bin/pbuilder-runner.ts, in-process bridge in S-003)
// share this ONE validation-gate chokepoint (FIT-15 bars src/->bin/ imports).
//
// ADR-07: this file is the sanctioned production `defineFactory` caller — fit-29's
// allow-list names exactly this FILE. `context.ts`'s @internal note names "the future
// production runner" as the legitimate wrapper of that seam; this is that runner. The
// import is direct from ../core/context.ts (the sanctioned-caller idiom), never the barrel.
//
// S-002 closes the gate scope: RUN-01 (argv XOR), RUN-02 (factory URL scheme+host, via
// factory-pointer.ts), RUN-03/RUN-06 (export resolution + double-wrap, factory-pointer.ts),
// RUN-04 (input-file size-cap + fail-closed parse), RUN-07 (import-failure classification),
// SEC-07 (single-instance probe, before import), and EXC-01/02 (exit-code taxonomy via
// exit-codes.ts). RUN-05/RUN-08/SEC-02 are S-000/S-003 territory, unchanged here.

import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync, statSync } from "node:fs";
import { defineFactory, describeFactory, type AstCacheLimit, type Requirements, type RunDialectSettings, type SettingsLayer } from "../../../authoring/application/usecases/run-factory/context.ts";
import { describeSettings } from "../../../authoring/application/usecases/describe-dialect/describe-settings.ts";
import { authoringOrigin, describeJsonSyntaxError, refusalFault } from "../../../authoring/application/usecases/run-factory/driving.ts";
import { FrameReader, FrameFault } from "../../../../acl/irwire/frame-reader.ts";
import { WIRE_PROTOCOL_VERSION, isStructurallyValidGreeting, versionMatches } from "../../../../shared-kernel/wire-protocol.ts";
import {
  StdioEngineClient,
  TransportFault,
  IntentRejectedError,
  ReadTooLargeError,
  NotUtf8Error,
  OverlappingRunError,
  type FrameChannel,
} from "../../../../acl/irwire/stdio-engine-client.ts";
import { boundMessage, composeWithToken, scrubAbsolutePaths, toProjectRelativePath } from "../../../../platform/error-text.ts";
import { parseFactoryPointer, validateFactoryUrl, resolveFactoryExport } from "./factory-pointer.ts";
import { declaredDialectFile, probeDeclaredDialects, probeSingleInstance, type DeclaredDialect } from "./single-instance-probe.ts";
import { classifyExitCode } from "./exit-codes.ts";

import { nodePackageFilesUnder } from "../../../authoring/infrastructure/out/fs/package-files.ts";

export interface RunnerIo {
  /** Raw inbound byte stream (stdin on the spawned path; injectable for in-process tests). */
  input: AsyncIterable<Uint8Array>;
  /** Writes one outbound frame VALUE; encoding is the caller's captured-fd-1 writer (framing.ts). */
  writeFrame: (value: unknown) => void;
  /** Bounded operator-visible notes (stderr on the spawned path). Never the wire. */
  writeStderr: (text: string) => void;
  /** Writes the document `--describe-dialect` prints (stdout on the spawned path). */
  writeText?: (text: string) => void;
  /** How long to wait for the host's `ready` frame; `GREETING_TIMEOUT_MS` when absent. */
  greetingTimeoutMs?: number;
}

/** The greeting's own bound: the client's per-call timeout only exists once the greeting is in. */
export const GREETING_TIMEOUT_MS = 30_000;

const GREETING_TIMED_OUT = Symbol("greeting timed out");

// REQ-RUN-04: the SDK-chosen input-file size cap — same provenance posture as SEC-05's
// timeout bound and WPS-06's BATCH_CAP_BYTES (pending engine-side confirmation).
export const INPUT_FILE_SIZE_CAP_BYTES = 10 * 1024 * 1024; // 10 MiB

function note(io: RunnerIo, text: string): void {
  io.writeStderr(`${boundMessage(text)}\n`);
}

type ParsedInput = { kind: "inline"; json: string } | { kind: "file"; path: string };

interface ParsedArgv {
  factory: string;
  input: ParsedInput;
  dialects: DeclaredDialect[];
  dialectSettings?: RunDialectSettings;
  astCacheLimit?: AstCacheLimit;
  requires?: Requirements;
  role?: string;
  name?: string;
  projectRoot: string;
}

const DIALECTS_SHAPE =
  'pbuilder-runner: --dialects must be a JSON array of {name, version, root} or {kind: "local", name, root, path} strings';

const DIALECT_SETTINGS_SHAPE =
  'pbuilder-runner: --dialect-settings must be a JSON object with the optional keys "workspace", "overrides" and "schematic": ' +
  'a layer maps a dialect to its settings, and an override is {files: [patterns], dialects: layer}';

const AST_CACHE_LIMIT_SHAPE = 'pbuilder-runner: --ast-cache-limit must be a positive integer or "unbounded"';

const isStringList = (value: unknown): boolean => Array.isArray(value) && value.every((entry) => typeof entry === "string");

const REQUIRES_SHAPE =
  'pbuilder-runner: --requires must be a JSON object that maps a dialect to a list of capabilities, such as {"typescript":["types"]}';

// CA-47: what the schematic of this Frame declared it requires of each dialect.
function parseRequires(value: string): Requirements | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return undefined;
  }
  const valid = isObject(parsed) && Object.keys(parsed).every((dialect) => isStringList(parsed[dialect]));
  return valid ? (parsed as Requirements) : undefined;
}

// CA-42: the limit Launch resolved for the schematic of this Run.
function parseAstCacheLimit(value: string): AstCacheLimit | undefined {
  if (value === "unbounded") return value;
  // At most 15 digits keeps the number exact.
  return /^[1-9]\d{0,14}$/.test(value) ? Number(value) : undefined;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function isLayer(value: unknown): value is SettingsLayer {
  return isObject(value) && Object.keys(value).every((dialect) => isObject(value[dialect]));
}

// CA-40: the layers Launch hands the Run, which the SDK resolves per file when a handle opens it.
function parseDialectSettings(value: string): RunDialectSettings | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (!isObject(parsed) || Object.keys(parsed).some((key) => key !== "workspace" && key !== "overrides" && key !== "schematic")) return undefined;
  const { workspace, overrides, schematic } = parsed;
  if (workspace !== undefined && !isLayer(workspace)) return undefined;
  if (schematic !== undefined && !isLayer(schematic)) return undefined;
  if (overrides !== undefined) {
    const valid =
      Array.isArray(overrides) &&
      overrides.every((entry) => isObject(entry) && Array.isArray(entry.files) && entry.files.every((file) => typeof file === "string") && isLayer(entry.dialects));
    if (!valid) return undefined;
  }
  return parsed as RunDialectSettings;
}

function fields(entry: unknown, keys: readonly string[]): Record<string, string> | undefined {
  if (typeof entry !== "object" || entry === null) return undefined;
  const record = entry as Record<string, unknown>;
  const picked: Record<string, string> = {};
  for (const key of keys) {
    const field = record[key];
    if (typeof field !== "string" || field === "") return undefined;
    picked[key] = field;
  }
  return picked;
}

// A-16 / CA-5 / CA-18: the dialects the Frame's library declares, as the engine read them from the
// Lock. An entry without `kind` is a published dialect. The value is never echoed: it holds
// absolute paths.
function parseDialectEntry(entry: unknown): DeclaredDialect | undefined {
  const kind = typeof entry === "object" && entry !== null ? (entry as { kind?: unknown }).kind : undefined;
  if (kind === "local") {
    const local = fields(entry, ["name", "root", "path"]);
    return local === undefined ? undefined : { kind: "local", name: local.name!, root: local.root!, path: local.path! };
  }
  if (kind !== undefined) return undefined;
  const published = fields(entry, ["name", "version", "root"]);
  return published === undefined ? undefined : { name: published.name!, version: published.version!, root: published.root! };
}

function parseDialects(value: string): DeclaredDialect[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) return undefined;
  const dialects: DeclaredDialect[] = [];
  for (const entry of parsed) {
    const dialect = parseDialectEntry(entry);
    if (dialect === undefined) return undefined;
    dialects.push(dialect);
  }
  return dialects;
}

const DESCRIBE_SHAPE =
  'pbuilder-runner: --describe-dialect must be one JSON {name, version, root} or {kind: "local", name, root, path} string';

interface DescribeRequest {
  dialect: DeclaredDialect;
  projectRoot: string;
}

// CA-41: `--describe-dialect <json>`, one entry shaped like an item of `--dialects`, is a mode of its
// own. It takes only `--project-root` besides, and any other flag fails closed. Undefined when the
// flag is absent, so argv goes on to parseArgv.
function parseDescribeArgv(argv: string[]): DescribeRequest | { error: string } | undefined {
  if (!argv.some((arg, i) => i % 2 === 0 && arg === "--describe-dialect")) return undefined;
  let dialect: DeclaredDialect | undefined;
  let projectRoot: string | undefined;
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i]!;
    const value = argv[i + 1];
    if (value === undefined) return { error: `pbuilder-runner: missing value for flag "${flag}"` };
    if (flag === "--describe-dialect") {
      try {
        dialect = parseDialectEntry(JSON.parse(value));
      } catch {
        dialect = undefined;
      }
      if (dialect === undefined) return { error: DESCRIBE_SHAPE };
    } else if (flag === "--project-root") {
      if (!isAbsolute(value)) return { error: "pbuilder-runner: --project-root must be an absolute path" };
      projectRoot = value;
    } else {
      return { error: composeWithToken("pbuilder-runner: unrecognized flag ", flag) };
    }
  }
  return { dialect: dialect!, projectRoot: projectRoot ?? process.cwd() };
}

// REQ-RUN-01: `--factory <url>#<export>` required; exactly one of `--input <json>` XOR
// `--input-file <path>`; `--dialects <json>` optional, absent meaning none declared;
// `--dialect-settings <json>` optional, absent meaning every dialect reads with its defaults;
// `--requires <json>` optional, absent meaning the schematic requires nothing (CA-47);
// `--ast-cache-limit <n|unbounded>` optional, absent meaning every AST stays (CA-43); `--role`
// and `--name` optional, the root's role and qualified name (CA-19), `--name` also naming a
// factory outside the project root in the failure note;
// `--project-root` optional, the absolute path every message names paths relative to; any
// unrecognized flag fails closed.
function parseArgv(argv: string[]): ParsedArgv | { error: string } {
  let factory: string | undefined;
  let inputJson: string | undefined;
  let inputFile: string | undefined;
  let dialects: DeclaredDialect[] = [];
  let dialectSettings: RunDialectSettings | undefined;
  let astCacheLimit: AstCacheLimit | undefined;
  let requires: Requirements | undefined;
  let role: string | undefined;
  let name: string | undefined;
  let projectRoot: string | undefined;

  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === undefined || value === undefined) {
      return { error: `pbuilder-runner: missing value for flag "${flag ?? ""}"` };
    }
    if (flag === "--factory") factory = value;
    else if (flag === "--input") inputJson = value;
    else if (flag === "--input-file") inputFile = value;
    else if (flag === "--dialects") {
      const declared = parseDialects(value);
      if (declared === undefined) return { error: DIALECTS_SHAPE };
      dialects = declared;
    } else if (flag === "--dialect-settings") {
      dialectSettings = parseDialectSettings(value);
      if (dialectSettings === undefined) return { error: DIALECT_SETTINGS_SHAPE };
    } else if (flag === "--ast-cache-limit") {
      astCacheLimit = parseAstCacheLimit(value);
      if (astCacheLimit === undefined) return { error: AST_CACHE_LIMIT_SHAPE };
    } else if (flag === "--requires") {
      requires = parseRequires(value);
      if (requires === undefined) return { error: REQUIRES_SHAPE };
    } else if (flag === "--role") role = value;
    else if (flag === "--name") name = value;
    else if (flag === "--project-root") {
      if (!isAbsolute(value)) return { error: "pbuilder-runner: --project-root must be an absolute path" };
      projectRoot = value;
    }
    else return { error: composeWithToken("pbuilder-runner: unrecognized flag ", flag) };
  }

  if (factory === undefined) return { error: "pbuilder-runner: --factory is required" };
  if (inputJson !== undefined && inputFile !== undefined) {
    return { error: "pbuilder-runner: --input and --input-file are mutually exclusive — pass exactly one" };
  }
  if (inputJson === undefined && inputFile === undefined) {
    return { error: "pbuilder-runner: exactly one of --input or --input-file is required" };
  }
  if (role === "evaluation" && name === undefined) {
    return { error: "pbuilder-runner: --role evaluation needs --name, the qualified name collection:schematic" };
  }
  return {
    factory,
    dialects,
    dialectSettings,
    astCacheLimit,
    requires,
    role,
    name,
    // Engines older than --project-root start the runner in the workspace, so there the
    // working directory is the project root. Drop this once the engine's SDK floor passes it.
    projectRoot: projectRoot ?? process.cwd(),
    input: inputJson !== undefined ? { kind: "inline", json: inputJson } : { kind: "file", path: inputFile as string },
  };
}

type ResolvedInput = { ok: true; value: unknown } | { ok: false; message: string };

// REQ-RUN-04: size-cap check BEFORE reading contents; fail-closed on any JSON parse error,
// reporting ONLY the parse failure's line/column (never raw file content — mirrors
// the codegen adapter's `formatParseError`).
function resolveInput(input: ParsedInput, projectRoot: string): ResolvedInput {
  if (input.kind === "inline") {
    try {
      return { ok: true, value: JSON.parse(input.json) };
    } catch {
      return { ok: false, message: "pbuilder-runner: --input is not valid JSON" };
    }
  }

  // REQ-WPS-07 (judgment-day F9): fixed text + a project-relative path — NEVER the raw OS
  // error message, which embeds the absolute path (`ENOENT: ..., stat '/abs/path'`).
  const unreadable = (): ResolvedInput => ({
    ok: false,
    message: `pbuilder-runner: --input-file could not be read — ${toProjectRelativePath(input.path, projectRoot)} is not a readable file`,
  });

  let size: number;
  try {
    const stat = statSync(input.path);
    if (!stat.isFile()) return unreadable();
    size = stat.size;
  } catch {
    return unreadable();
  }
  if (size > INPUT_FILE_SIZE_CAP_BYTES) {
    return { ok: false, message: `pbuilder-runner: --input-file exceeds the ${INPUT_FILE_SIZE_CAP_BYTES}-byte cap` };
  }

  // Same fail-closed shape for the read itself (judgment-day F4): a stat that succeeded does
  // not guarantee a readable file (permissions, TOCTOU) — a throw here must never escape as
  // an uncaught rejection.
  let raw: string;
  try {
    raw = readFileSync(input.path, "utf-8");
  } catch {
    return unreadable();
  }
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false, message: `pbuilder-runner: --input-file is not valid JSON ${describeJsonSyntaxError(raw)}` };
  }
}

// REQ-RUN-07: classifies a factory-module `import()` failure into RUN-07's form 1 — the
// module "cannot be found or loaded" (exits 1) — vs. an author top-level throw (exits 4).
// Form 1 covers BOTH resolution failures (`ERR_MODULE_NOT_FOUND`, Bun's `ResolveMessage`)
// AND load-time parse/build failures (judgment-day F13): a syntactically invalid module
// never RAN, so "its top-level code threw" would be factually false. Verified empirically
// in this Bun version: a syntax-error import rejects with an `AggregateError` whose
// `errors` are `BuildMessage`s (or a single bare `BuildMessage`); neither `BuildMessage`
// nor `ResolveMessage` is an `Error` instance, so the checks read `name`/`code` directly
// off any object shape (never `instanceof`-gated). `SyntaxError` covers Node's shape for
// the same failure. An author-thrown AggregateError of plain Errors matches none of these
// and still classifies as a top-level throw (exit 4).
// R-14: the cause the loader or the author's code gave. A `BuildMessage` or `ResolveMessage` is
// no `Error` but carries a `message`, and a parse failure arrives as an AggregateError of them.
function loaderMessage(err: unknown): string {
  const { message, errors } = (typeof err === "object" && err !== null ? err : {}) as { message?: unknown; errors?: unknown };
  if (Array.isArray(errors) && errors.length > 0) return errors.map(loaderMessage).join("; ");
  return typeof message === "string" ? message : String(err);
}

function isModuleLoadFailure(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const candidate = err as { code?: unknown; name?: unknown; errors?: unknown };
  if (candidate.code === "ERR_MODULE_NOT_FOUND") return true;
  if (candidate.name === "ResolveMessage" || candidate.name === "BuildMessage") return true;
  if (err instanceof SyntaxError) return true;
  if (Array.isArray(candidate.errors)) {
    return candidate.errors.some((inner) => isModuleLoadFailure(inner));
  }
  return false;
}

// SANCTIONED-FACTORY-IMPORT — the ONE dynamic import() Constraint 2 permits in the runner
// closure, and the deliberate author-code boundary: the factory, and the dialect that
// `--describe-dialect` loads. The sanction is per-SITE, not per-file: a second import()
// anywhere, including in this file, fails the build (fit-42).
async function importAuthorModule(url: string): Promise<Record<string, unknown>> {
  return (await import(url)) as Record<string, unknown>;
}

// REQ-SEC-02: the composition root's own reentrancy guard. A single spawned process (the
// direct-argv path) only ever calls runRunner once by construction; the bridge is the
// realistic reentrant caller (a single long-lived engine process CAN dynamic-import and
// invoke the bridge more than once). module-level, not per-instance: "each process runs
// exactly one factory" (WPS-09) — the guard's scope is the PROCESS, matching that.
let runInFlight = false;

/**
 * Runs one factory over the framed wire: parses/validates argv and input (RUN-01/04),
 * awaits versioned `ready` (WPS-02, fail-at-greeting), probes the single-instance SDK
 * pin (SEC-07), validates + resolves the factory pointer (RUN-02/03/06/07), then
 * `defineFactory`-wraps it with `packageDir = dirname(factory)` (RUN-05) and serves the
 * run's reverse callbacks through `StdioEngineClient`. Returns the process exit code
 * (EXC-01 taxonomy).
 *
 * REQ-SEC-02: a second invocation while one is already in flight in this process REJECTS
 * immediately (never resolves to an exit code — overlap is NOT part of the EXC-01 taxonomy,
 * it never reaches the wire) with a stable `OverlappingRunError` identity, touching NEITHER
 * `io.writeFrame` NOR `io.writeStderr` — there is nothing to send over the wire for an
 * attempt that never left the process, and the first in-flight run's own io/state is
 * entirely untouched by the rejected attempt.
 */
export async function runRunner(argv: string[], io: RunnerIo): Promise<number> {
  if (runInFlight) {
    throw new OverlappingRunError(
      "pbuilder-runner: a run is already in flight in this process — overlapping run rejected"
    );
  }
  runInFlight = true;
  const opened: { reader?: FrameReader } = {};
  try {
    return await runRunnerBody(argv, io, opened);
  } finally {
    // A read still parked when the run ends must not take the bytes of a later run (#167).
    opened.reader?.close();
    runInFlight = false;
  }
}

// CA-41: loads one dialect and prints the settings schema it declares. It runs no factory and
// reads no wire; the failure names the dialect and what went wrong, never a path or the entry.
async function describeDialect({ dialect, projectRoot }: DescribeRequest, io: RunnerIo): Promise<number> {
  const fail = (code: number, cause: string): number => {
    note(io, composeWithToken("pbuilder-runner: dialect ", JSON.stringify(dialect.name), cause));
    return code;
  };
  if (io.writeText === undefined) {
    note(io, "pbuilder-runner: --describe-dialect needs a writer for stdout");
    return 1;
  }
  const anchor = join(dialect.root, "package.json");
  if (!probeDeclaredDialects(anchor, [dialect]).ok) {
    return fail(
      1,
      dialect.kind === "local"
        ? " could not be loaded: its base file is missing or outside its folder"
        : " could not be loaded: it does not resolve inside the package the Lock pins"
    );
  }
  const file = new URL("file:///");
  file.pathname = declaredDialectFile(dialect, anchor);
  const url = file.href;

  let moduleNamespace: Record<string, unknown>;
  try {
    moduleNamespace = await importAuthorModule(url);
  } catch (err) {
    if (isModuleLoadFailure(err)) return fail(1, " could not be resolved or loaded");
    const reason = err instanceof Error ? scrubAbsolutePaths(err.message, projectRoot) : "a value that is not an error";
    return fail(4, ` threw while it loaded: ${reason}`);
  }
  const document = describeSettings(moduleNamespace, dialect.name);
  if (document === undefined) return fail(1, ": its entry exports no dialect with that name");
  io.writeText(document);
  return 0;
}

async function runRunnerBody(argv: string[], io: RunnerIo, opened: { reader?: FrameReader }): Promise<number> {
  const describe = parseDescribeArgv(argv);
  if (describe !== undefined) {
    if ("error" in describe) {
      note(io, describe.error);
      return 1;
    }
    return await describeDialect(describe, io);
  }

  const parsed = parseArgv(argv);
  if ("error" in parsed) {
    note(io, parsed.error);
    return 1;
  }

  const resolvedInput = resolveInput(parsed.input, parsed.projectRoot);
  if (!resolvedInput.ok) {
    note(io, resolvedInput.message);
    return 1;
  }

  const { url: moduleUrl, exportName } = parseFactoryPointer(parsed.factory);
  const urlValidation = validateFactoryUrl(moduleUrl);
  if (!urlValidation.ok) {
    note(io, `pbuilder-runner: ${urlValidation.message}`);
    return 1;
  }

  const reader = new FrameReader(io.input);
  opened.reader = reader;
  const frames = reader.frames();

  // WPS-02: fail at greeting, BEFORE any reverse callback can dispatch — the client is not
  // even constructed until the greeting is accepted. A TRANSPORT fault at greeting time
  // (judgment-day F4) — an oversize/0x80000000 length prefix (thrown, WPS-04.2/.4), EOF
  // mid-frame (thrown), or a malformed greeting body (yielded as a FrameFault) — classifies
  // exit 3 with a bounded note (EXC-01, WPS-07), never an uncaught rejection's raw stack.
  // A structurally-wrong-but-valid frame stays exit 1 (WPS-02.3); a clean EOF before any frame
  // is the host gone (exit 3, below).
  // A host that never greets, or that is gone before it greets, is a transport fault (exit 3).
  // These two notes are plain stderr, never the `pbuilder-runner: ` sentinel: the engine gives
  // a sentinel note precedence over the exit code and would read them as a developer error.
  const greetingTimeoutMs = io.greetingTimeoutMs ?? GREETING_TIMEOUT_MS;
  let first: IteratorResult<unknown> | typeof GREETING_TIMED_OUT;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    first = await Promise.race([
      frames.next(),
      new Promise<typeof GREETING_TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(GREETING_TIMED_OUT), greetingTimeoutMs);
      }),
    ]);
  } catch (err) {
    note(
      io,
      `pbuilder-runner: ${err instanceof TransportFault ? err.message : "transport fault while awaiting the greeting"}`
    );
    return classifyExitCode(err);
  } finally {
    clearTimeout(timer);
  }
  if (first === GREETING_TIMED_OUT) {
    note(
      io,
      `the host never sent {method:"ready"} within ${greetingTimeoutMs} ms; check that the engine started the runner ` +
        "with the expected protocol and is not blocked"
    );
    return 3;
  }
  if (first.done) {
    note(io, 'the host closed stdin before sending {method:"ready"}; the engine process probably exited or crashed, see its log');
    return 3;
  }
  if (first.value instanceof FrameFault) {
    note(io, `pbuilder-runner: ${first.value.fault.message}`);
    return classifyExitCode(first.value.fault);
  }
  if (!isStructurallyValidGreeting(first.value)) {
    note(io, `pbuilder-runner: invalid greeting — expected {method:"ready", protocolVersion:<integer>}`);
    return 1;
  }
  if (!versionMatches(first.value)) {
    note(
      io,
      `pbuilder-runner: wire protocol version mismatch — host sent ${first.value.protocolVersion}, ` +
        `runner expects ${WIRE_PROTOCOL_VERSION}`
    );
    return 1;
  }

  // REQ-SEC-07: handshake-time, resolution-only, BEFORE the factory import proceeds.
  const probe = probeSingleInstance(moduleUrl);
  if (!probe.ok) {
    note(io, `pbuilder-runner: ${probe.message}`);
    return 1;
  }
  const dialectProbe = probeDeclaredDialects(moduleUrl, parsed.dialects);
  if (!dialectProbe.ok) {
    note(io, `pbuilder-runner: ${dialectProbe.message}`);
    return 1;
  }

  let moduleNamespace: Record<string, unknown>;
  try {
    moduleNamespace = await importAuthorModule(moduleUrl);
  } catch (err) {
    const cause = scrubAbsolutePaths(loaderMessage(err), parsed.projectRoot, undefined, "placeholder");
    if (isModuleLoadFailure(err)) {
      note(io, `pbuilder-runner: factory module could not be resolved or loaded: ${cause}`);
      return 1;
    }
    note(io, `pbuilder-runner: factory module's top-level code threw during import: ${cause}`);
    return 4;
  }

  const exportResolution = resolveFactoryExport(moduleNamespace, exportName);
  if (!exportResolution.ok) {
    switch (exportResolution.kind) {
      case "missing-default-export":
        note(io, "pbuilder-runner: factory module has no default export");
        return 1;
      case "missing-named-export":
        note(io, composeWithToken("pbuilder-runner: factory module has no export named ", exportResolution.exportName));
        return 1;
      case "not-callable":
        note(
          io,
          composeWithToken(
            "pbuilder-runner: resolved factory export is not a function — malformed factory export: ",
            exportResolution.exportName ?? "default"
          )
        );
        return 1;
      case "double-wrapped":
        note(
          io,
          "pbuilder-runner: resolved factory export is already wrapped by defineFactory — export the BARE " +
            "factory function instead, the runner wraps it internally"
        );
        return 1;
    }
  }

  // RUN-05: wrap through the SAME defineFactory seam runFactoryForTest uses, anchored to
  // the factory's own directory — schema-derived validation and reserved-name checks apply
  // identically on both vehicles.
  const packageDir = dirname(fileURLToPath(new URL(moduleUrl)));
  const packageFiles = nodePackageFilesUnder(parsed.projectRoot);
  const run = defineFactory(exportResolution.fn, {
    packageDir,
    packageFiles,
    declaredDialects: parsed.dialects.map(({ name }) => name),
  });

  const channel: FrameChannel = {
    write: io.writeFrame,
    writeStderr: io.writeStderr,
    async read(): Promise<unknown> {
      const next = await frames.next();
      // REQ-SEC-08.3: a clean EOF (frames() completes with nothing buffered) while a
      // reverse callback is pending is itself a fault — the reader only ever gets asked
      // to read again when a callback IS pending (StdioEngineClient's routing loop).
      if (next.done) throw new TransportFault("eof", "wire closed while a response was pending");
      // REQ-SEC-08.1: a malformed frame body rejects THIS read (the sole pending call,
      // attributed structurally) — the reader itself stays alive for subsequent calls.
      if (next.value instanceof FrameFault) throw next.value.fault;
      return next.value;
    },
  };
  const client = new StdioEngineClient(channel);

  try {
    await run(resolvedInput.value, { client, role: parsed.role, name: parsed.name, dialectSettings: parsed.dialectSettings, astCacheLimit: parsed.astCacheLimit, requires: parsed.requires });
    return 0;
  } catch (err) {
    // EXC-01/02: classification reads ONLY err's own identity — a double-fault `.cause`
    // (context.ts's discard-after-throw path) never overrides E1's class. IntentRejectedError
    // (judgment-day F3): the host's refusal message surfaces — bounded by note() — instead
    // of being swallowed into a generic "run failed".
    const label =
      err instanceof Error &&
      (authoringOrigin(err) !== undefined ||
        err instanceof TransportFault ||
        err instanceof IntentRejectedError ||
        err instanceof ReadTooLargeError ||
        err instanceof NotUtf8Error)
        ? err.message
        : err instanceof Error
          ? scrubAbsolutePaths(err.message, parsed.projectRoot)
          : "run failed";
    // The engine parses this line, so it is never bounded: a cut would break the JSON. The path of
    // a read refusal is the engine's own -32007 and -32009 data, so it goes back unscrubbed.
    const fault = refusalFault(err);
    if (fault !== undefined) io.writeStderr(`pbuilder-runner-fault: ${JSON.stringify(fault)}\n`);
    note(io, `pbuilder-runner: ${describeFactory({ files: packageFiles, dir: packageDir, name: parsed.name })} failed: ${label}`);
    return classifyExitCode(err);
  }
}

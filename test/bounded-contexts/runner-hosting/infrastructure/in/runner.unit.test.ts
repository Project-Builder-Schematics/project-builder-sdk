// REQ-RUN-01 (argv XOR), REQ-RUN-04 (input-file size cap + line/col parse),
// REQ-RUN-07 (import-failure classification split 1-vs-4): the runner's pre-run gates,
// driven through the public `runRunner` entry with a minimal injectable io — no subprocess
// (spawn-dependent legs are S-002.6's e2e matrix).

import { describe, it, expect, afterEach } from "bun:test";
import { SOURCE_READ_CAP_BYTES } from "../../../../../src/shared-kernel/batch-cap.ts";
import { mkdtempSync, writeFileSync, truncateSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { encodeFrame } from "../../../../../src/shared-kernel/framing.ts";
import { WIRE_PROTOCOL_VERSION } from "../../../../../src/shared-kernel/wire-protocol.ts";
import { runRunner, type RunnerIo } from "../../../../../src/bounded-contexts/runner-hosting/infrastructure/in/runner.ts";
import { OverlappingRunError } from "../../../../../src/acl/irwire/stdio-engine-client.ts";
import { MESSAGE_CEILING_CHARS } from "../../../../../src/platform/error-text.ts";
import { makeInProcessHost } from "../../../../support/in-process-host.ts";

const HAPPY_FIXTURE_DIR = new URL("../../../../fixtures/frame-runner/happy/", import.meta.url).pathname;
const HAPPY_POINTER = `file://${HAPPY_FIXTURE_DIR}factory.ts`;
const DEEP_NESTING_JSON = new URL("../../../../fixtures/red/schema/deep-nesting/schema.json", import.meta.url).pathname;
const IMPORT_CRASH_POINTER = `file://${new URL("../../../../fixtures/frame-runner/import-crash/", import.meta.url).pathname}factory.ts`;
const SYNTAX_ERROR_POINTER = `file://${new URL("../../../../fixtures/red/frame-runner-syntax-error/", import.meta.url).pathname}factory.ts`;
const PLAIN_ERROR_POINTER = `file://${new URL("../../../../fixtures/frame-runner/plain-error/", import.meta.url).pathname}factory.ts`;
const READ_CEILING_POINTER = `file://${new URL("../../../../fixtures/frame-runner/read-ceiling/", import.meta.url).pathname}factory.ts`;
const THROW_NON_ERROR_POINTER = `file://${new URL("../../../../fixtures/frame-runner/throw-non-error/", import.meta.url).pathname}factory.ts`;
const CURATED_AUTHORING_POINTER = `file://${new URL("../../../../fixtures/frame-runner/curated-authoring/", import.meta.url).pathname}factory.ts`;
const CURATED_TRANSPORT_POINTER = `file://${new URL("../../../../fixtures/frame-runner/curated-transport/", import.meta.url).pathname}factory.ts`;
const CURATED_INTENT_POINTER = `file://${new URL("../../../../fixtures/frame-runner/curated-intent/", import.meta.url).pathname}factory.ts`;
const LONG_PLAIN_ERROR_POINTER = `file://${new URL("../../../../fixtures/frame-runner/long-plain-error/", import.meta.url).pathname}factory.ts`;
const SECRET_ERROR_POINTER = `file://${new URL("../../../../fixtures/frame-runner/secret-error/", import.meta.url).pathname}factory.ts`;
// A failing factory is named by its folder relative to the project root, the working directory here.
const failed = (fixture: string) => `pbuilder-runner: factory at test/fixtures/frame-runner/${fixture} failed: `;

// Stub io whose `writeFrame` always throws `guard`: every gate under test must reject
// before the runner ever writes a frame.
function stubIo(input: AsyncIterable<Uint8Array>, guard: string): RunnerIo & { stderrText(): string } {
  let stderr = "";
  return {
    input,
    writeFrame(): void {
      throw new Error(guard);
    },
    writeStderr(text: string): void {
      stderr += text;
    },
    stderrText: () => stderr,
  };
}

// Never-consulted io: the argv/input-file gates under test all reject BEFORE the greeting
// is ever awaited, so `input` yields nothing and `writeFrame` must never be called.
function unreachedIo(): RunnerIo & { stderrText(): string } {
  return stubIo(
    (async function* () {})(),
    "unreachedIo: writeFrame called — a pre-greeting gate should have rejected first"
  );
}

// A greeting-accepting io whose stdin ends immediately after — used for RUN-07's
// import-failure legs, which run AFTER the handshake (SEC-07's probe sits between the
// greeting and the import, so these fixtures self-reference this repo's own SDK copy —
// matching SEC-07.1, never triggering a split).
function greetedIo(): RunnerIo & { stderrText(): string } {
  return stubIo(
    (async function* () {
      yield encodeFrame({ method: "ready", protocolVersion: WIRE_PROTOCOL_VERSION });
    })(),
    "greetedIo: writeFrame called — an import-failure gate should have rejected first"
  );
}

describe("REQ-RUN-01 — argv contract", () => {
  it("Scenario REQ-RUN-01.1: both --input and --input-file rejected — exit 1 before any factory import", async () => {
    const io = unreachedIo();
    const exitCode = await runRunner(
      ["--factory", HAPPY_POINTER, "--input", "{}", "--input-file", "/tmp/x.json"],
      io
    );
    expect(exitCode).toEqual(1);
    expect(io.stderrText()).toContain("--input");
    expect(io.stderrText()).toContain("--input-file");
  });

  it("Scenario REQ-RUN-01.2: an unknown flag fails closed, naming the flag, never silently continuing", async () => {
    const io = unreachedIo();
    const exitCode = await runRunner(["--factory", HAPPY_POINTER, "--unsafe-mode", "1"], io);
    expect(exitCode).toEqual(1);
    expect(io.stderrText()).toContain("--unsafe-mode");
  });

  it("Scenario REQ-RUN-01.3: neither --input nor --input-file supplied — exit 1 naming exactly one is required", async () => {
    const io = unreachedIo();
    const exitCode = await runRunner(["--factory", HAPPY_POINTER], io);
    expect(exitCode).toEqual(1);
    expect(io.stderrText()).toContain("--input");
  });

  it("--factory omitted entirely — exit 1", async () => {
    const io = unreachedIo();
    const exitCode = await runRunner(["--input", "{}"], io);
    expect(exitCode).toEqual(1);
    expect(io.stderrText()).toContain("--factory");
  });
});

describe("REQ-RUN-04 — input-file size cap + fail-closed parse", () => {
  let dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    dirs = [];
  });

  function scratchFile(name: string): string {
    const dir = mkdtempSync(join(tmpdir(), "run-04-"));
    dirs.push(dir);
    return join(dir, name);
  }

  // The locator is recursive; a deeply nested document must degrade to "(position unknown)"
  // like a schema.json does, never escape as a raw RangeError.
  it("an input-file nested too deeply to locate its JSON error is still an input error", async () => {
    const io = unreachedIo();
    const exitCode = await runRunner(["--factory", HAPPY_POINTER, "--input-file", DEEP_NESTING_JSON], io);

    expect(exitCode).toEqual(1);
    expect(io.stderrText()).toEqual("pbuilder-runner: --input-file is not valid JSON (position unknown)\n");
  });

  it("an input-file that is not valid JSON is rejected, naming where it breaks", async () => {
    const path = scratchFile("broken.json");
    writeFileSync(path, "{\n  \"a\": oops\n}\n");

    const io = unreachedIo();
    const exitCode = await runRunner(["--factory", HAPPY_POINTER, "--input-file", path], io);

    expect(exitCode).toEqual(1);
    expect(io.stderrText()).toEqual("pbuilder-runner: --input-file is not valid JSON (line 2, column 8)\n");
  });

  it("Scenario REQ-RUN-04.1: an input-file over the 10 MiB cap is rejected before its contents are read", async () => {
    const path = scratchFile("oversized.json");
    // Sparse file: logical size over the cap, written instantly (no 10MB of real I/O). If
    // the cap check were skipped and the (zero-byte) content were parsed, the failure would
    // be a JSON parse error naming a line/column — DISTINCT wording from the cap message,
    // so the assertion below discriminates "rejected by size" from "rejected by parse".
    writeFileSync(path, "");
    truncateSync(path, 10 * 1024 * 1024 + 1);

    const io = unreachedIo();
    const exitCode = await runRunner(["--factory", HAPPY_POINTER, "--input-file", path], io);

    expect(exitCode).toEqual(1);
    expect(io.stderrText()).toEqual("pbuilder-runner: --input-file exceeds the 10485760-byte cap\n");
    expect(io.stderrText()).not.toContain("line");
    expect(io.stderrText()).not.toContain("column");
  });

  it("an input-file exactly AT the 10 MiB cap is NOT rejected by the size gate (boundary)", async () => {
    const path = scratchFile("exact-cap.json");
    // Real content this time — valid JSON padded to EXACTLY the cap's byte length, so a
    // genuine JSON.parse succeeds if the size gate correctly admits it.
    const template = (pad: string): string => `{"a":"${pad}"}`;
    const overheadBytes = Buffer.byteLength(template(""), "utf-8");
    const capBytes = 10 * 1024 * 1024;
    const payload = template("x".repeat(capBytes - overheadBytes));
    expect(Buffer.byteLength(payload, "utf-8")).toEqual(capBytes);
    writeFileSync(path, payload);

    const io = unreachedIo();
    const exitCode = await runRunner(["--factory", HAPPY_POINTER, "--input-file", path], io);

    // Past the size gate, the empty stdin ends before any greeting (#167: exit 3).
    expect(exitCode).toEqual(3);
    expect(io.stderrText()).toEqual('the host closed stdin before sending {method:"ready"}; the engine process probably exited or crashed, see its log\n');
  });

  for (const mode of ["absolute", "relative", "outside-cwd symlink"] as const) {
    it(`accepts valid regular input through an ${mode} path and commits`, async () => {
      const target = scratchFile("input.json");
      writeFileSync(target, "{}");
      let path = mode === "relative" ? relative(process.cwd(), target) : target;
      if (mode === "outside-cwd symlink") {
        path = scratchFile("input-link.json");
        symlinkSync(target, path, "file");
      }
      const host = makeInProcessHost({ seed: { "seed.txt": "regular-input" } });
      host.sendReady();
      expect(await runRunner(["--factory", HAPPY_POINTER, "--input-file", path], host.io)).toEqual(0);
      expect(host.fake.committedTree().get("out.txt")).toEqual("read:regular-input");
    });
  }

  it("rejects a directory as unreadable before validating the factory URL", async () => {
    const path = dirname(scratchFile("unused"));
    const io = unreachedIo();
    expect(await runRunner(["--factory", "https://invalid.example/factory.ts", "--input-file", path], io)).toEqual(1);
    expect(io.stderrText()).toEqual(
      `pbuilder-runner: --input-file could not be read — ${relative(process.cwd(), path)} is not a readable file\n`
    );
  });

  it("REQ-WPS-07 (judgment-day F9): a missing --input-file never leaks the raw OS error or an absolute path to stderr", async () => {
    const missing = join(tmpdir(), "run-04-definitely-missing-dir", "input.json");

    const io = unreachedIo();
    const exitCode = await runRunner(["--factory", HAPPY_POINTER, "--input-file", missing], io);

    expect(exitCode).toEqual(1);
    // The raw errno message ("ENOENT: ..., stat '/abs/path'") must never be interpolated.
    expect(io.stderrText()).not.toContain("ENOENT");
    // No ABSOLUTE path: the composed message renders the path project-relative ("../..."),
    // never with a bare leading "/" (the probe test's own assertion idiom).
    expect(io.stderrText()).not.toMatch(/— \//);
    expect(io.stderrText()).not.toMatch(/'\//);
    expect(io.stderrText()).toContain("--input-file could not be read — ");
    expect(io.stderrText()).toContain(" is not a readable file\n");
  });

  it("Scenario REQ-RUN-04.2: malformed JSON in an under-cap input-file fails closed, reporting ONLY line/column — never the raw content", async () => {
    const path = scratchFile("malformed.json");
    const marker = "THIS-EXACT-TEXT-MUST-NEVER-BE-ECHOED";
    writeFileSync(path, `{"a": ${marker}, }`);

    const io = unreachedIo();
    const exitCode = await runRunner(["--factory", HAPPY_POINTER, "--input-file", path], io);

    expect(exitCode).toEqual(1);
    expect(io.stderrText()).not.toContain(marker);
    expect(io.stderrText()).toMatch(/line \d+, column \d+|position unknown/);
  });
});

describe("REQ-RUN-02 — factory URL scheme + host allowlist (runtime no-import proof)", () => {
  // Carried forward from S-002's verify-in-loop-3 WARNING (test-depth gap, not a functional
  // defect): validateFactoryUrl's pure-function classification was already unit-tested, but
  // the scenario's own literal claim — "no author code from that URL executes" — lacked a
  // runtime proof. Mirrors the unreachedIo() + throw-on-import fixture pattern RUN-07/SEC-07
  // already use: IMPORT_CRASH_POINTER's factory throws unconditionally at module top level,
  // so if the runner ever actually reached `import()` for it, the run would crash (exit 4,
  // proven by REQ-RUN-07.2 above) instead of the pre-import gate's exit 1.
  const importCrashUrl = new URL("../../../../fixtures/frame-runner/import-crash/", import.meta.url).pathname;

  it("Scenario REQ-RUN-02.2: a non-file scheme pointing at a throw-on-import fixture never imports it", async () => {
    const nonFilePointer = `https://evil.example${importCrashUrl}factory.ts`;
    const io = unreachedIo();
    const exitCode = await runRunner(["--factory", nonFilePointer, "--input", "{}"], io);

    // Not 4 (the import-crash fixture's own exit code, REQ-RUN-07.2) — proving the fixture's
    // unconditional top-level throw never ran.
    expect(exitCode).toEqual(1);
    expect(io.stderrText()).not.toContain("threw");
  });

  it("Scenario REQ-RUN-02.3: a non-empty-host file: pointer at a throw-on-import fixture never imports it", async () => {
    const nonEmptyHostPointer = `file://host${importCrashUrl}factory.ts`;
    const io = unreachedIo();
    const exitCode = await runRunner(["--factory", nonEmptyHostPointer, "--input", "{}"], io);

    expect(exitCode).toEqual(1);
    expect(io.stderrText()).not.toContain("threw");
  });
});

describe("REQ-RUN-07 — factory module import failure classification", () => {
  it("Scenario REQ-RUN-07.1: module-not-found exits 1, bounded/project-relative stderr, no raw resolution stack", async () => {
    const missingPointer = `file://${HAPPY_FIXTURE_DIR}does-not-exist.ts`;
    const io = greetedIo();
    const exitCode = await runRunner(["--factory", missingPointer, "--input", "{}"], io);

    expect(exitCode).toEqual(1);
    expect(io.stderrText()).not.toContain(HAPPY_FIXTURE_DIR.replace(/\/$/, ""));
    expect(io.stderrText().length).toBeLessThanOrEqual(2000);
  });

  it("Scenario REQ-RUN-07.2: an author top-level throw during import exits 4, bounded/no-echo stderr", async () => {
    const io = greetedIo();
    const exitCode = await runRunner(["--factory", IMPORT_CRASH_POINTER, "--input", "{}"], io);

    expect(exitCode).toEqual(4);
    expect(io.stderrText()).not.toContain("at ");
    expect(io.stderrText().length).toBeLessThanOrEqual(2000);
  });

  it("Scenario REQ-RUN-07.1 (judgment-day F13): a factory module that fails to PARSE exits 1 with a truthful could-not-be-loaded message — never 4 with the false top-level-throw message", async () => {
    const io = greetedIo();
    const exitCode = await runRunner(["--factory", SYNTAX_ERROR_POINTER, "--input", "{}"], io);

    expect(exitCode).toEqual(1);
    expect(io.stderrText()).toContain("loaded");
    expect(io.stderrText()).not.toContain("top-level code threw");
    expect(io.stderrText().length).toBeLessThanOrEqual(2000);
  });
});

describe("REQ-SEC-02 — single in-flight run, sequential fail-loud on overlap", () => {
  it("Scenario REQ-SEC-02.1: a second run-entry invocation while the first is in flight rejects OverlappingRunError immediately, touching neither writeFrame nor writeStderr; the first run is unaffected and completes", async () => {
    const first = makeInProcessHost({ seed: { "seed.txt": "sec-02" } });
    // Deliberately do NOT call first.sendReady() yet — the first run is now genuinely "in
    // flight": runRunner is suspended awaiting its greeting.
    const firstPromise = runRunner(["--factory", HAPPY_POINTER, "--input", "{}"], first.io);

    let secondIoTouched = false;
    const secondIo: RunnerIo = {
      input: (async function* () {})(),
      writeFrame: () => {
        secondIoTouched = true;
      },
      writeStderr: () => {
        secondIoTouched = true;
      },
    };

    let caught: unknown;
    try {
      await runRunner(["--factory", HAPPY_POINTER, "--input", "{}"], secondIo);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(OverlappingRunError);
    expect(secondIoTouched).toBe(false);

    // The FIRST in-flight run continues and completes unaffected (SC-8).
    first.sendReady();
    const exitCode = await firstPromise;
    expect(exitCode).toEqual(0);
    expect(first.fake.committedTree().get("out.txt")).toEqual("read:sec-02");
  });

  it("a third invocation, attempted AFTER the first has already completed, is NOT rejected — the guard clears once the in-flight run finishes", async () => {
    const first = makeInProcessHost({ seed: { "seed.txt": "sec-02-clears" } });
    first.sendReady();
    const firstExitCode = await runRunner(["--factory", HAPPY_POINTER, "--input", "{}"], first.io);
    expect(firstExitCode).toEqual(0);

    const second = makeInProcessHost({ seed: { "seed.txt": "sec-02-clears-again" } });
    second.sendReady();
    const secondExitCode = await runRunner(["--factory", HAPPY_POINTER, "--input", "{}"], second.io);
    expect(secondExitCode).toEqual(0);
    expect(second.fake.committedTree().get("out.txt")).toEqual("read:sec-02-clears-again");
  });
});

describe("REQ-RUN-09 — terminal catch routes every thrown-value shape to its correct note branch", () => {
  it("Scenario REQ-RUN-09.1: a plain Error's message reaches the note verbatim, exit 4", async () => {
    const host = makeInProcessHost({});
    host.sendReady();

    const exitCode = await runRunner(["--factory", PLAIN_ERROR_POINTER, "--input", "{}"], host.io);

    expect(exitCode).toEqual(4);
    expect(host.stderrText()).toEqual(
      `${failed("plain-error")}Could not locate the imports array closing in src/app.module.ts\n`
    );
  });

  it("Scenario REQ-RUN-09.2: a non-Error thrown value keeps the fixed fallback literal, never a stringified coercion", async () => {
    const host = makeInProcessHost({});
    host.sendReady();

    const exitCode = await runRunner(["--factory", THROW_NON_ERROR_POINTER, "--input", "{}"], host.io);

    expect(exitCode).toEqual(4);
    expect(host.stderrText()).toEqual(`${failed("throw-non-error")}run failed\n`);
  });

  it("Scenario REQ-RUN-09.3: an AuthoringError note stays byte-identical to err.message, unscrubbed", async () => {
    const host = makeInProcessHost({});
    host.sendReady();

    const exitCode = await runRunner(["--factory", CURATED_AUTHORING_POINTER, "--input", "{}"], host.io);

    expect(host.stderrText()).toEqual(`${failed("curated-authoring")}curated-authoring fixture: known AuthoringError message\n`);
    expect(exitCode).toEqual(1);
  });

  it("Scenario REQ-RUN-09.3: a TransportFault note stays byte-identical to err.message, unscrubbed", async () => {
    const host = makeInProcessHost({});
    host.sendReady();

    const exitCode = await runRunner(["--factory", CURATED_TRANSPORT_POINTER, "--input", "{}"], host.io);

    expect(host.stderrText()).toEqual(`${failed("curated-transport")}curated-transport fixture: known TransportFault message\n`);
    expect(exitCode).toEqual(3);
  });

  it("Scenario REQ-RUN-09.3: an IntentRejectedError note stays byte-identical to err.message, unscrubbed", async () => {
    const host = makeInProcessHost({});
    host.sendReady();

    const exitCode = await runRunner(["--factory", CURATED_INTENT_POINTER, "--input", "{}"], host.io);

    expect(host.stderrText()).toEqual(`${failed("curated-intent")}curated-intent fixture: known IntentRejectedError message\n`);
    expect(exitCode).toEqual(2);
  });

  it("engine#382: an uncaught read over the read limit exits 2, naming the path and the limit, and commits nothing", async () => {
    const host = makeInProcessHost({ seed: { "big.txt": "a".repeat(SOURCE_READ_CAP_BYTES + 1) } });
    host.sendReady();

    const exitCode = await runRunner(["--factory", READ_CEILING_POINTER, "--input", "{}"], host.io);

    expect(host.stderrText()).toEqual(
      'pbuilder-runner-fault: {"kind":"read_ceiling_exceeded","path":"big.txt","size":8388609,"limit":8388608}\n' +
        `${failed("read-ceiling")}the file "big.txt" is 8388609 bytes, over the read limit of 8388608 bytes\n`
    );
    expect(exitCode).toEqual(2);
    expect(host.fake.committedTree().has("report.txt")).toBe(false);
  });

  it("cli#281: an unawaited dialect edit over the read limit writes one fault line when the run ends", async () => {
    const host = makeInProcessHost({ seed: { "big.ts": "a".repeat(SOURCE_READ_CAP_BYTES + 2) } });
    host.sendReady();

    const exitCode = await runRunner(["--factory", READ_CEILING_POINTER, "--input", '{"path":"big.ts","dialect":true}'], host.io);

    const faults = host.stderrText().split("\n").filter((line) => line.startsWith("pbuilder-runner-fault: "));
    expect(faults).toEqual(['pbuilder-runner-fault: {"kind":"read_ceiling_exceeded","path":"big.ts","size":8388610,"limit":8388608}']);
    expect(exitCode).toEqual(2);
    expect(host.fake.committedTree().has("report.txt")).toBe(false);
  });

  it("cli#281: the fault line stays one line and round-trips a path with a quote, a newline and a backslash", async () => {
    const path = 'we"ird\nname\\x.txt';
    const host = makeInProcessHost({ seed: { [path]: "a".repeat(SOURCE_READ_CAP_BYTES + 1) } });
    host.sendReady();

    const exitCode = await runRunner(["--factory", READ_CEILING_POINTER, "--input", JSON.stringify({ path })], host.io);

    const faults = host.stderrText().split("\n").filter((line) => line.startsWith("pbuilder-runner-fault: "));
    expect(faults).toHaveLength(1);
    expect(JSON.parse(faults[0]!.slice("pbuilder-runner-fault: ".length))).toEqual({
      kind: "read_ceiling_exceeded",
      path,
      size: SOURCE_READ_CAP_BYTES + 1,
      limit: SOURCE_READ_CAP_BYTES,
    });
    expect(exitCode).toEqual(2);
  });

  it("cli#281: a read over the read limit the factory caught writes no fault line", async () => {
    const host = makeInProcessHost({ seed: { "big.txt": "a".repeat(SOURCE_READ_CAP_BYTES + 1) } });
    host.sendReady();

    const exitCode = await runRunner(["--factory", READ_CEILING_POINTER, "--input", '{"caught":true}'], host.io);

    expect(host.stderrText()).toEqual(`${failed("read-ceiling")}gave up after the read\n`);
    expect(exitCode).toEqual(4);
    expect(host.fake.committedTree().has("report.txt")).toBe(false);
  });

  it("Scenario REQ-RUN-09.4: cap discipline applies to the whole composed note for an uncurated Error", async () => {
    const host = makeInProcessHost({});
    host.sendReady();

    const exitCode = await runRunner(["--factory", LONG_PLAIN_ERROR_POINTER, "--input", "{}"], host.io);

    expect(exitCode).toEqual(4);
    // Bounded text (MESSAGE_CEILING_CHARS) + the trailing "\n" note() always appends.
    expect(host.stderrText().length).toEqual(MESSAGE_CEILING_CHARS + 1);
  });

  it("Scenario REQ-WPS-07.5 (in-process pin): a plain Error's secret-shaped, non-path content reaches the note verbatim — the documented residual, not a regression", async () => {
    const host = makeInProcessHost({});
    host.sendReady();

    const exitCode = await runRunner(["--factory", SECRET_ERROR_POINTER, "--input", "{}"], host.io);

    expect(exitCode).toEqual(4);
    expect(host.stderrText()).toEqual(
      `${failed("secret-error")}configuration rejected: DB_PASSWORD=hunter2 failed validation\n`
    );
  });
});

// #167: the greeting has its own bound, and a host gone before it is a transport fault. Both
// notes are plain stderr: the engine gives a `pbuilder-runner: ` note precedence over the exit
// code, which would turn this system fault into a developer error.
describe("the greeting — timeout and EOF before it (#167)", () => {
  const SENTINEL = "pbuilder-runner: ";

  it("a host that never sends ready times the runner out: exit 3, a plain note naming the bound", async () => {
    const io = { ...stubIo((async function* () { await new Promise(() => {}); })(), "timeout: no frame expected"), greetingTimeoutMs: 50 };
    const exitCode = await runRunner(["--factory", HAPPY_POINTER, "--input", "{}"], io);
    expect(exitCode).toBe(3);
    expect(io.stderrText()).toBe(
      'the host never sent {method:"ready"} within 50 ms; check that the engine started the runner with the expected protocol and is not blocked\n'
    );
    expect(io.stderrText().startsWith(SENTINEL)).toBe(false);
  });

  it("a host that closes stdin before ready: exit 3, a plain note that the host is gone", async () => {
    const io = stubIo((async function* () {})(), "eof: no frame expected");
    const exitCode = await runRunner(["--factory", HAPPY_POINTER, "--input", "{}"], io);
    expect(exitCode).toBe(3);
    expect(io.stderrText()).toBe(
      'the host closed stdin before sending {method:"ready"}; the engine process probably exited or crashed, see its log\n'
    );
    expect(io.stderrText().startsWith(SENTINEL)).toBe(false);
  });

  it("a frame that arrives but is not a greeting still exits 1 with the invalid-greeting note", async () => {
    const io = stubIo(
      (async function* () {
        yield encodeFrame({ method: "hello" });
      })(),
      "invalid: no frame expected"
    );
    expect(await runRunner(["--factory", HAPPY_POINTER, "--input", "{}"], io)).toBe(1);
    expect(io.stderrText()).toBe('pbuilder-runner: invalid greeting — expected {method:"ready", protocolVersion:<integer>}\n');
  });
});

/**
 * Stands for one stdin stream shared by sequential runs: every pending read, from any
 * iterator, takes the next chunk in order, as a Node stream's async iterators do.
 */
function sharedStream(): { input: AsyncIterable<Uint8Array>; push(chunk: Uint8Array): void } {
  const chunks: Uint8Array[] = [];
  const readers: Array<(result: IteratorResult<Uint8Array>) => void> = [];
  return {
    input: {
      [Symbol.asyncIterator]: () => ({
        next: () =>
          new Promise<IteratorResult<Uint8Array>>((resolve) => {
            const chunk = chunks.shift();
            if (chunk !== undefined) resolve({ value: chunk, done: false });
            else readers.push(resolve);
          }),
        return: async () => ({ value: undefined, done: true }),
      }),
    },
    push(chunk) {
      const reader = readers.shift();
      if (reader !== undefined) reader({ value: chunk, done: false });
      else chunks.push(chunk);
    },
  };
}

describe("sequential runs over one input (#167 item 3)", () => {
  it("a read left parked by a run that ended never takes the bytes of the next run", async () => {
    const stream = sharedStream();
    const first = { ...stubIo(stream.input, "first: no frame expected"), greetingTimeoutMs: 20 };
    expect(await runRunner(["--factory", HAPPY_POINTER, "--input", "{}"], first)).toBe(3);

    const second = { ...stubIo(stream.input, "second: no frame expected"), greetingTimeoutMs: 2000 };
    const secondRun = runRunner(["--factory", HAPPY_POINTER, "--input", "{}"], second);
    stream.push(encodeFrame({ method: "hello" }));
    expect(await secondRun).toBe(1);
    expect(second.stderrText()).toBe('pbuilder-runner: invalid greeting — expected {method:"ready", protocolVersion:<integer>}\n');
  });
});

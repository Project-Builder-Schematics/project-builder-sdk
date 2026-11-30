// REQ-EXC-01.2/.3 (S-002.6, trio completed S-003.5): the spawned runner's exit-code
// taxonomy, proven over REAL stdio — the four mutually-distinct failure classes (1/2/3/4)
// plus the handshake-time legs that all classify as 1 (validation-failure), indistinguishable
// by exit code, only by message text.
//
// REQ-EXC-01.3's handshake trio is now COMPLETE: S-002 covered WPS-02 mismatch + SEC-07
// probe split (a documented duo at the time, since bootstrap-bridge.ts did not exist yet);
// S-003 adds the third leg (BRB-01 bridge contract version mismatch) below, now that
// bootstrap-bridge.ts and its e2e stub (test/fixtures/bridge-bootstrap-stub.ts) exist.

import { describe, it, expect } from "bun:test";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { frameHostFactory } from "../../../support/frame-host.ts";
import { serveSpawnedRunner } from "./fake-engine-harness.ts";
import { ContractFake } from "../../../../src/bounded-contexts/authoring/testing/contract-fake.ts";
import { encodeFrame } from "../../../../src/shared-kernel/framing.ts";
import { FrameReader } from "../../../../src/acl/irwire/frame-reader.ts";
import { WIRE_PROTOCOL_VERSION, BRIDGE_CONTRACT_VERSION } from "../../../../src/shared-kernel/wire-protocol.ts";
import { OUTSIDE_PROJECT_TOKEN } from "../../../../src/platform/error-text.ts";
import { canaryToken } from "../../../support/canary.ts";
import { posixCanaryPath, posixSpaceCanaryPath, projectGluedMessage } from "../../../fixtures/frame-runner/canary-path-leak/factory.ts";

const PROJECT_ROOT = new URL("../../../../", import.meta.url).pathname;
const RUNNER_BIN = new URL("../../../../src/bin/pbuilder-runner.ts", import.meta.url).pathname;
const BRIDGE_STUB = new URL("../../../fixtures/bridge-bootstrap-stub.ts", import.meta.url).pathname;
const HAPPY_POINTER = `file://${new URL("../../../fixtures/frame-runner/happy/", import.meta.url).pathname}factory.ts`;
const DEEP_NESTING_JSON = new URL("../../../fixtures/red/schema/deep-nesting/schema.json", import.meta.url).pathname;
const COLLIDE_POINTER = `file://${new URL("../../../fixtures/frame-runner/collide/", import.meta.url).pathname}factory.ts`;
const CRASH_POINTER = `file://${new URL("../../../fixtures/frame-runner/crash/", import.meta.url).pathname}factory.ts`;
const SECRET_ERROR_POINTER = `file://${new URL("../../../fixtures/frame-runner/secret-error/", import.meta.url).pathname}factory.ts`;
const CANARY_PATH_LEAK_POINTER = `file://${new URL("../../../fixtures/frame-runner/canary-path-leak/", import.meta.url).pathname}factory.ts`;
const UNC_PATH_LEAK_POINTER = `file://${new URL("../../../fixtures/frame-runner/unc-path-leak/", import.meta.url).pathname}factory.ts`;
// A failing factory is named by its folder relative to the project root the runner starts in.
const failed = (fixture: string) => `pbuilder-runner: factory at test/fixtures/frame-runner/${fixture} failed: `;

const spawnFrameHost = frameHostFactory();

function spawnRunner(args: string[]) {
  return spawnFrameHost("bun", ["run", RUNNER_BIN, ...args], { cwd: PROJECT_ROOT });
}

function spawnBridge(bridgeVersion: number, args: string[]) {
  return spawnFrameHost("bun", ["run", BRIDGE_STUB, "--bridge-version", String(bridgeVersion), ...args], {
    cwd: PROJECT_ROOT,
  });
}

describe("REQ-EXC-01.2 — four failure classes map to four distinct exit codes", () => {
  it("(a) --input and --input-file together: exit 1, before any factory import", async () => {
    const host = spawnRunner(["--factory", HAPPY_POINTER, "--input", "{}", "--input-file", "/tmp/x.json"]);
    host.sendReady();
    const { code } = await host.waitExit();
    expect(code).toEqual(1);
    expect(host.stderrText()).toContain("--input-file");
  });

  it("(a2) an --input-file nested too deeply to locate its JSON error: exit 1, not a crash", async () => {
    const host = spawnRunner(["--factory", HAPPY_POINTER, "--input-file", DEEP_NESTING_JSON]);
    host.sendReady();
    const { code } = await host.waitExit();
    expect(code).toEqual(1);
    expect(host.stderrText()).toContain("pbuilder-runner: --input-file is not valid JSON (position unknown)");
  });

  it("(b) a factory write collision: exit 2 (emit-rejection)", async () => {
    const fake = new ContractFake({ seed: { "out.txt": "workspace" } });
    const host = spawnRunner(["--factory", COLLIDE_POINTER, "--input", "{}"]);
    const run = await serveSpawnedRunner(host, fake);
    expect(run.exitCode).toEqual(2);
  });

  it("(c) a corrupted length prefix mid-run (host sends a frame whose declared body doesn't parse as JSON): exit 3 (transport-fault)", async () => {
    // FrameHost (test/support/frame-host.ts) only ever writes VALID frames (encodeFrame) —
    // by design, every other e2e test speaks real frames. This leg needs to write
    // deliberately INVALID bytes, so it spawns its own raw child directly rather than
    // extending the shared helper's contract for one negative case.
    const child = spawn("bun", ["run", RUNNER_BIN, "--factory", HAPPY_POINTER, "--input", "{}"], {
      cwd: PROJECT_ROOT,
      stdio: ["pipe", "pipe", "pipe"],
    });
    try {
      child.stdin.write(encodeFrame({ method: "ready", protocolVersion: WIRE_PROTOCOL_VERSION }));

      // Wait for the happy fixture's first reverse callback (tree.read) to arrive on
      // stdout before replying — proves the corruption lands MID-RUN, not at the greeting.
      // Uses the SAME FrameReader the production client relies on (not a raw "data" event,
      // which could fire on a partial chunk) — reliable framing, still a raw child process.
      const reader = new FrameReader(child.stdout);
      const frames = reader.frames();
      const request = (await frames.next()).value as { method: string };
      expect(request.method).toEqual("tree.read");

      // frame-reader.ts (S-001) classifies an undecodable body as
      // TransportFault{kind:"malformed"}; it propagates UNWRAPPED to the runner's catch,
      // classified by exit-codes.ts as code 3 — on the read path here, and equally on the
      // flush path (Session.flush passes transport-class faults through untranslated —
      // REQ-SEC-08.3, proven by the ir.emit-pending legs below).
      const garbage = Buffer.from("not-json");
      const corruptFrame = Buffer.alloc(4 + garbage.length);
      corruptFrame.writeUInt32BE(garbage.length, 0);
      garbage.copy(corruptFrame, 4);
      child.stdin.write(corruptFrame);

      // Re-anchored with REQ-SEC-08.1 recovery (judgment-day F6, ruling R1): the connection
      // is NOT torn down by the malformed frame, so a conformant host keeps serving — the
      // error-unwind's ir.discard gets a real acknowledgment over the SAME reader (the
      // "remains usable for subsequent calls" clause, proven e2e) and the runner still
      // exits 3 for the ORIGINAL fault. (Pre-F6 the reader died and the discard failed
      // fast as eof; a silent host here would now park the discard until the SEC-05 bound.)
      void (async () => {
        for (;;) {
          const next = await frames.next();
          if (next.done) return;
          const followUp = next.value as { id?: string; method?: string };
          if (followUp.method === "ir.discard") {
            child.stdin.write(encodeFrame({ type: "response", id: followUp.id, result: {} }));
          }
        }
      })().catch(() => {});

      const [code] = (await Promise.race([
        once(child, "exit"),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timed out waiting for exit")), 5000)),
      ])) as [number | null];

      expect(code).toEqual(3);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
  }, 30_000);

  it("(d) a plain author TypeError thrown mid-run: exit 4 (crash)", async () => {
    const fake = new ContractFake({ seed: {} });
    const host = spawnRunner(["--factory", CRASH_POINTER, "--input", "{}"]);
    const run = await serveSpawnedRunner(host, fake);
    expect(run.exitCode).toEqual(4);
    expect(run.stderr).toContain("frame-runner crash fixture: author code throws mid-run");
  });
});

// Judgment-day F1 (REQ-SEC-08.3 + REQ-EXC-01): a transport fault while `ir.emit` is PENDING
// must exit 3 — Session.flush must pass the TransportFault through untranslated, never
// degrade it to AuthoringError{unknown} (which would exit 2). Raw child processes, same
// rationale as leg (c): these legs need deliberately invalid bytes / an abrupt EOF.
describe("REQ-SEC-08.3/REQ-EXC-01 — transport fault while ir.emit is pending exits 3, never degraded by Session.flush", () => {
  async function driveToEmitPending(mutilate: (child: ChildProcessWithoutNullStreams) => void): Promise<number | null> {
    const child = spawn("bun", ["run", RUNNER_BIN, "--factory", HAPPY_POINTER, "--input", "{}"], {
      cwd: PROJECT_ROOT,
      stdio: ["pipe", "pipe", "pipe"],
    });
    try {
      child.stdin.write(encodeFrame({ method: "ready", protocolVersion: WIRE_PROTOCOL_VERSION }));

      const reader = new FrameReader(child.stdout);
      const frames = reader.frames();
      const first = (await frames.next()).value as { id: string; method: string };
      expect(first.method).toEqual("tree.read");
      child.stdin.write(encodeFrame({ type: "response", id: first.id, result: { content: "seed" } }));

      const second = (await frames.next()).value as { method: string };
      expect(second.method).toEqual("ir.emit"); // the flush's emit is NOW pending

      mutilate(child);

      // SEC-08.1 posture (see leg (c) above): the connection survives a malformed frame, so
      // a conformant host still acknowledges the unwind's ir.discard; the exit code must
      // reflect the ORIGINAL TransportFault, not the discard's outcome (EXC-02). On the EOF
      // leg stdin is already closed — the pump ends at once.done and writes nothing.
      void (async () => {
        for (;;) {
          const next = await frames.next();
          if (next.done) return;
          const followUp = next.value as { id?: string; method?: string };
          if (followUp.method === "ir.discard" && !child.stdin.destroyed && child.stdin.writable) {
            child.stdin.write(encodeFrame({ type: "response", id: followUp.id, result: {} }));
          }
        }
      })().catch(() => {});

      const [code] = (await Promise.race([
        once(child, "exit"),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timed out waiting for exit")), 5000)),
      ])) as [number | null];
      return code;
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
  }

  it("a corrupt frame while ir.emit is pending: exit 3 (transport-fault), not 2", async () => {
    const code = await driveToEmitPending((child) => {
      const garbage = Buffer.from("not-json");
      const corruptFrame = Buffer.alloc(4 + garbage.length);
      corruptFrame.writeUInt32BE(garbage.length, 0);
      garbage.copy(corruptFrame, 4);
      child.stdin.write(corruptFrame);
    });
    expect(code).toEqual(3);
  });

  it("EOF while ir.emit is pending: exit 3 (transport-fault), not 2", async () => {
    const code = await driveToEmitPending((child) => {
      child.stdin.end();
    });
    expect(code).toEqual(3);
  });
});

// Judgment-day F4 (REQ-EXC-01, REQ-WPS-04.2/.4, REQ-WPS-07): transport faults AT GREETING
// TIME classify as exit 3 with bounded stderr — never an uncaught rejection's raw stack
// trace with absolute paths and a default exit 1.
describe("REQ-EXC-01/REQ-WPS-07 — transport faults at greeting time exit 3 with bounded, stack-free stderr", () => {
  async function runWithRawGreeting(bytes: Buffer): Promise<{ code: number | null; stderr: string }> {
    const child = spawn("bun", ["run", RUNNER_BIN, "--factory", HAPPY_POINTER, "--input", "{}"], {
      cwd: PROJECT_ROOT,
      stdio: ["pipe", "pipe", "pipe"],
    });
    try {
      let stderr = "";
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf-8");
      });
      child.stdin.write(bytes);

      const [code] = (await Promise.race([
        once(child, "exit"),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timed out waiting for exit")), 5000)),
      ])) as [number | null];
      return { code, stderr };
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
  }

  it("a malformed greeting BODY (undecodable JSON): exit 3, no stack frames, no absolute paths", async () => {
    const garbage = Buffer.from("definitely-not-a-greeting");
    const corrupt = Buffer.alloc(4 + garbage.length);
    corrupt.writeUInt32BE(garbage.length, 0);
    garbage.copy(corrupt, 4);

    const { code, stderr } = await runWithRawGreeting(corrupt);

    expect(code).toEqual(3);
    expect(stderr).not.toContain("    at ");
    expect(stderr).not.toContain(PROJECT_ROOT);
  });

  it("a greeting length prefix of 0x80000000 (WPS-04.4 signed-read triangulation): exit 3, no stack, no absolute paths", async () => {
    const prefix = Buffer.alloc(4);
    prefix.writeUInt32BE(0x80000000, 0);

    const { code, stderr } = await runWithRawGreeting(prefix);

    expect(code).toEqual(3);
    expect(stderr).not.toContain("    at ");
    expect(stderr).not.toContain(PROJECT_ROOT);
  });
});

describe("REQ-EXC-01.3 — handshake-time failures all classify as code 1 (trio: WPS-02 + SEC-07 + BRB-01)", () => {
  it("WPS-02 protocolVersion mismatch: exit 1, zero reverse callbacks dispatched", async () => {
    const fake = new ContractFake({ seed: {} });
    const host = spawnRunner(["--factory", HAPPY_POINTER, "--input", "{}"]);
    const run = await serveSpawnedRunner(host, fake, { readyVersion: WIRE_PROTOCOL_VERSION + 1 });
    expect(run.exitCode).toEqual(1);
    expect(run.requests).toEqual([]);
  });

  it("SEC-07 single-instance probe split: exit 1, zero reverse callbacks dispatched, the factory's own code never imported", async () => {
    // A factory OUTSIDE this repo with its own node_modules/@pbuilder/sdk — a genuinely
    // different package instance than the spawned runner ships as (mirrors
    // single-instance-probe.unit.test.ts's split fixture). The package's index.js throws
    // at top level: if the probe ever imported it, that throw would surface distinctly.
    const dir = mkdtempSync(join(tmpdir(), "exit-matrix-split-"));
    try {
      const sdkDir = join(dir, "node_modules", "@pbuilder", "sdk");
      mkdirSync(sdkDir, { recursive: true });
      writeFileSync(join(sdkDir, "package.json"), JSON.stringify({ name: "@pbuilder/sdk", version: "0.0.0", main: "index.js" }));
      writeFileSync(join(sdkDir, "index.js"), 'throw new Error("split SDK copy executed");');
      writeFileSync(join(dir, "factory.ts"), 'throw new Error("factory module executed — SEC-07 should have blocked this");');

      const fake = new ContractFake({ seed: {} });
      const host = spawnRunner(["--factory", `file://${dir}/factory.ts`, "--input", "{}"]);
      const run = await serveSpawnedRunner(host, fake);

      expect(run.exitCode).toEqual(1);
      expect(run.requests).toEqual([]);
      expect(run.stderr).not.toContain("factory module executed");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("BRB-01 bridge contract version mismatch: exit 1, naming both versions, zero reverse callbacks dispatched, factory never imported", async () => {
    const mismatchedVersion = BRIDGE_CONTRACT_VERSION + 1;
    // CRASH_POINTER's factory throws unconditionally at import — real proof (not inference)
    // that a version mismatch rejects BEFORE any factory-related code runs: if the mismatch
    // check were ever bypassed, this run would surface the crash fixture's own throw instead.
    // No greeting is ever sent — the mismatch check runs before ANY stdin read, so nothing
    // here depends on the wire's handshake at all.
    const host = spawnBridge(mismatchedVersion, ["--factory", CRASH_POINTER, "--input", "{}"]);
    const { code } = await host.waitExit();

    expect(code).toEqual(1);
    expect(host.stderrText()).toContain(String(mismatchedVersion));
    expect(host.stderrText()).toContain(String(BRIDGE_CONTRACT_VERSION));
    expect(host.stderrText()).not.toContain("frame-runner crash fixture");
  });
});

// REQ-WPS-07.4/.5/.6 — disclosure rule holds, proven live over the REAL spawned
// runner bin, for every platform shape the scrub claims to close. Windows/UNC/WSL route
// unconditionally to `<outside-project>` (ADR-02) — NOTHING of the seeded canary survives,
// proven below by strict non-containment. POSIX is DIFFERENT and deliberately so: it
// renders as a `../`-relative chain per REQ-WPS-07's own text ("the project-relative form
// MUST be expressed as a ../-relative path"), and that chain's tail — everything below the
// common ancestor of the project root and the outside path — survives verbatim BY DESIGN
// (it is the diagnostic signal, same rationale as REQ-WPS-07.5's secret-content residual).
// A canary seeded INTO that tail therefore cannot be asserted absent without contradicting
// the spec's own decided behavior; the dedicated "disclosure decision" case below proves
// the POSIX shape honestly instead — the exact ../-relative form, tail and depth included,
// and the absence of the ORIGINAL ABSOLUTE path (the one property POSIX scrubbing DOES
// guarantee: REQ-WPS-07.2, "never falls back to absolute").
describe("REQ-WPS-07.4/.5/.6 (e2e, canary-seeded) — the disclosure rule holds over a real spawned run", () => {
  it("windows: a canary-seeded Windows drive-letter path never reaches stderr raw", async () => {
    const canary = canaryToken("windows-leak");
    const fake = new ContractFake({ seed: {} });
    const host = spawnRunner(["--factory", CANARY_PATH_LEAK_POINTER, "--input", JSON.stringify({ canary, style: "windows" })]);
    const run = await serveSpawnedRunner(host, fake);

    expect(run.exitCode).toEqual(4);
    expect(run.stderr).toContain(`${failed("canary-path-leak")}ENOENT: no such file, open '${OUTSIDE_PROJECT_TOKEN}'\n`);
    expect(run.stderr).not.toContain(canary);
  });

  // The existing canary-seeded cases above never exercise the whitespace-in-a-path-segment
  // bypass: `canaryToken()` is `[a-z0-9]`-only, so the canary itself can never contain a
  // space, and every fixture path here was previously space-free too — a real gap, since a
  // space mid-path (macOS "Application Support", Windows "Program Files") is a default OS
  // shape, not an exotic one. These two seed the canary AFTER a literal space-bearing
  // segment, live over the real spawned bin, so a truncated match would leak the canary raw.
  it("windows: a canary-seeded Windows drive-letter path with a space in a directory segment ('Program Files'-style) never reaches stderr raw", async () => {
    const canary = canaryToken("windows-space-leak");
    const fake = new ContractFake({ seed: {} });
    const host = spawnRunner([
      "--factory",
      CANARY_PATH_LEAK_POINTER,
      "--input",
      JSON.stringify({ canary, style: "windows-space" }),
    ]);
    const run = await serveSpawnedRunner(host, fake);

    expect(run.exitCode).toEqual(4);
    expect(run.stderr).toContain(`${failed("canary-path-leak")}ENOENT: no such file, open '${OUTSIDE_PROJECT_TOKEN}'\n`);
    expect(run.stderr).not.toContain(canary);
  });

  it("posix: a canary-seeded path with a space in a directory segment ('Application Support'-style) is scrubbed in full — the space never truncates the match, proven by the same depth/tail self-verification as the plain disclosure-decision case below", async () => {
    const canary = canaryToken("posix-space-leak");
    const absolutePath = posixSpaceCanaryPath(canary);
    const expectedRelative = relative(PROJECT_ROOT, absolutePath);
    const fake = new ContractFake({ seed: {} });
    const host = spawnRunner([
      "--factory",
      CANARY_PATH_LEAK_POINTER,
      "--input",
      JSON.stringify({ canary, style: "posix-space" }),
    ]);
    const run = await serveSpawnedRunner(host, fake);

    expect(run.exitCode).toEqual(4);
    // POSIX intentionally discloses the ../-relative tail (REQ-WPS-07.2) — the canary
    // legitimately survives IN that tail, same disclosure decision as the plain case below.
    // What this proves instead: the space did not truncate the match into two independently
    // re-relativized fragments (the exact bug this fix closes) — the ORIGINAL ABSOLUTE path
    // is what must never survive, and the composed note must match the single coherent
    // ../-relative form byte-for-byte, not a garbled "Support../<canary>" split.
    expect(run.stderr).toContain(`${failed("canary-path-leak")}ENOENT: no such file, open '${expectedRelative}'\n`);
    expect(run.stderr).not.toContain(absolutePath);
  });

  it("unc: a canary-seeded UNC path never reaches stderr raw", async () => {
    const canary = canaryToken("unc-leak");
    const fake = new ContractFake({ seed: {} });
    const host = spawnRunner(["--factory", UNC_PATH_LEAK_POINTER, "--input", JSON.stringify({ canary, style: "unc" })]);
    const run = await serveSpawnedRunner(host, fake);

    expect(run.exitCode).toEqual(4);
    expect(run.stderr).toContain(`${failed("unc-path-leak")}EACCES: permission denied, open '${OUTSIDE_PROJECT_TOKEN}'\n`);
    expect(run.stderr).not.toContain(canary);
  });

  it("wsl: a canary-seeded WSL-interop path never reaches stderr raw", async () => {
    const canary = canaryToken("wsl-leak");
    const fake = new ContractFake({ seed: {} });
    const host = spawnRunner(["--factory", UNC_PATH_LEAK_POINTER, "--input", JSON.stringify({ canary, style: "wsl" })]);
    const run = await serveSpawnedRunner(host, fake);

    expect(run.exitCode).toEqual(4);
    expect(run.stderr).toContain(`${failed("unc-path-leak")}EACCES: permission denied, open '${OUTSIDE_PROJECT_TOKEN}'\n`);
    expect(run.stderr).not.toContain(canary);
  });

  it("project-glued: an absolute project path with no separator before it is anchored to <project-root> live", async () => {
    const canary = canaryToken("project-glued");
    const fake = new ContractFake({ seed: {} });
    const host = spawnRunner(["--factory", CANARY_PATH_LEAK_POINTER, "--input", JSON.stringify({ canary, style: "project-glued" })]);
    const run = await serveSpawnedRunner(host, fake);

    expect(run.exitCode).toEqual(4);
    expect(run.stderr).toContain(`${failed("canary-path-leak")}Cannot resolve module<project-root>/${canary}/secret.json\n`);
    expect(run.stderr).not.toContain(projectGluedMessage(canary, PROJECT_ROOT.replace(/\/$/, "")));
  });

  it("REQ-WPS-07.5 (e2e): secret-shaped, non-path content in a real spawned run reaches stderr verbatim — documented residual, proven live", async () => {
    const fake = new ContractFake({ seed: {} });
    const host = spawnRunner(["--factory", SECRET_ERROR_POINTER, "--input", "{}"]);
    const run = await serveSpawnedRunner(host, fake);

    expect(run.exitCode).toEqual(4);
    // .toContain, not .toEqual: a real spawned run also prints defineFactory's own
    // "no schema.json found" warning straight to the child's stderr (console.warn,
    // bypassing the runner's `io` abstraction — unrelated noise, not this slice's concern).
    expect(run.stderr).toContain(`${failed("secret-error")}configuration rejected: DB_PASSWORD=hunter2 failed validation\n`);
  });

  it("disclosure decision, pinned live: a POSIX path outside this real (deeply-nested worktree) project root renders the FULL ../-relative chain — depth and tail both survive, exactly as REQ-WPS-07's own ../-relative mandate specifies, not a weaker 'no leading slash' check that would let the depth/tail leak silently", async () => {
    const canary = canaryToken("depth-proof");
    const absolutePath = posixCanaryPath(canary);
    // Computed via the SAME `relative()` the production scrub calls (against this test's
    // own PROJECT_ROOT, which is the literal `cwd` the runner is spawned with below) — a
    // self-verifying expectation, not a hand-counted guess at how many "../" segments a
    // real, deeply-nested worktree checkout produces.
    const expectedRelative = relative(PROJECT_ROOT, absolutePath);

    const fake = new ContractFake({ seed: {} });
    const host = spawnRunner(["--factory", CANARY_PATH_LEAK_POINTER, "--input", JSON.stringify({ canary, style: "posix" })]);
    const run = await serveSpawnedRunner(host, fake);

    expect(run.exitCode).toEqual(4);
    // .toContain (not .toEqual) for the same schema-warning-noise reason as above — but the
    // contained string is the FULL composed note, so this is still an exact-form proof: the
    // depth (../ count) and the tail (secret-dir/app.module.ts, canary included) both
    // survive verbatim, and the ORIGINAL ABSOLUTE canary path never appears anywhere.
    expect(run.stderr).toContain(`${failed("canary-path-leak")}ENOENT: no such file, open '${expectedRelative}'\n`);
    expect(expectedRelative.split("/").filter((seg) => seg === "..").length).toBeGreaterThan(1);
    expect(expectedRelative).toContain(`${canary}-secret-dir/app.module.ts`);
    expect(run.stderr).not.toContain(absolutePath);
  });
});

describe("#167 — a host gone before the greeting, over real stdio", () => {
  it("stdin closed before any frame: exit 3, with a plain note the engine classifies by the code", async () => {
    const child = spawn("bun", ["run", RUNNER_BIN, "--factory", HAPPY_POINTER, "--input", "{}"], { cwd: PROJECT_ROOT });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.stdin.end();
    const [code] = await once(child, "exit");
    expect(code).toBe(3);
    expect(stderr).toContain('the host closed stdin before sending {method:"ready"}');
    expect(stderr.split("\n").some((line) => line.startsWith("pbuilder-runner: "))).toBe(false);
  }, 30_000);
});

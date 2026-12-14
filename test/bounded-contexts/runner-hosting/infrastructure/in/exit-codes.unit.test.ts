// REQ-EXC-01/EXC-02: the terminal-error classifier. Classification reads ONLY the error's
// own identity (instanceof AuthoringError / TransportFault) — never a `.cause` chain, so a
// double-fault (EXC-02) can never override the original error's (E1's) class.

import { describe, it, expect } from "bun:test";
import { classifyExitCode } from "../../../../../src/bounded-contexts/runner-hosting/infrastructure/in/exit-codes.ts";
import { AuthoringError } from "../../../../../src/bounded-contexts/authoring/domain/valueobjects/authoring-error.ts";
import { TransportFault, IntentRejectedError } from "../../../../../src/acl/irwire/stdio-engine-client.ts";
import { DialectParseError, NotUtf8Error, ReadTooLargeError } from "../../../../../src/commons/index.ts";
import { refusalFault } from "../../../../../src/bounded-contexts/authoring/application/usecases/run-factory/driving.ts";
import { BridgeVersionMismatchError } from "../../../../../src/bounded-contexts/runner-hosting/infrastructure/in/bootstrap-bridge.ts";

describe("REQ-EXC-01 — exit code taxonomy", () => {
  describe("Scenario REQ-EXC-01.2/.3: four failure classes map to four distinct codes", () => {
    it("an authoring-rejected AuthoringError (SDK-side misuse) classifies as 1 (validation-failure)", () => {
      const err = new AuthoringError({ verb: undefined, path: undefined, reason: "outside-session", appliedCount: 0 });
      expect(err.origin).toEqual("authoring-rejected");
      expect(classifyExitCode(err)).toEqual(1);
    });

    it("a write-rejected AuthoringError (host refused the write) classifies as 2 (emit-rejection)", () => {
      const err = new AuthoringError({ verb: "create", path: "a.ts", reason: "path-collision", appliedCount: 0 });
      expect(err.origin).toEqual("write-rejected");
      expect(classifyExitCode(err)).toEqual(2);
    });

    it("a TransportFault classifies as 3 (transport-fault), regardless of its kind", () => {
      expect(classifyExitCode(new TransportFault("malformed", "bad json"))).toEqual(3);
      expect(classifyExitCode(new TransportFault("timeout", "hung"))).toEqual(3);
      expect(classifyExitCode(new TransportFault("eof", "closed early"))).toEqual(3);
    });

    it("an IntentRejectedError (host refused a commit/discard/read intent) classifies as 2 — EXC-01's 'host refused a write or an advisory commit/discard intent'", () => {
      expect(classifyExitCode(new IntentRejectedError("run not resolved"))).toEqual(2);
    });

    it("a BridgeVersionMismatchError classifies as 1 — EXC-01 code-1's 'bridge contract version mismatch (BRB-01.2)' row lives in the PRODUCT classifier, not in a test fixture", () => {
      expect(classifyExitCode(new BridgeVersionMismatchError(2, 1))).toEqual(1);
    });

    it("an unclassified plain Error (an author crash) classifies as 4 (crash)", () => {
      expect(classifyExitCode(new TypeError("boom"))).toEqual(4);
    });

    it("a non-Error thrown value also classifies as 4 (crash) — never throws while classifying", () => {
      expect(classifyExitCode("a string was thrown")).toEqual(4);
      expect(classifyExitCode(undefined)).toEqual(4);
    });
  });
});

describe("REQ-EXC-02 — double-fault never overrides the original error's classification", () => {
  it("Scenario REQ-EXC-02.1: E1's class survives even when a DIFFERENT-classing E2 is attached as .cause", () => {
    // E1 is an unclassified crash (TypeError); E2 (attached as .cause, mirroring context.ts's
    // double-fault preservation) is a TransportFault — a class that would classify as 3 if
    // read directly. The classifier must read E1's OWN identity only, never `.cause`.
    const e1 = new TypeError("factory crashed mid-run");
    const e2 = new TransportFault("malformed", "discard ack itself failed");
    e1.cause = e2;

    expect(classifyExitCode(e1)).toEqual(4);
  });

  it("the inverse: E1 a TransportFault with an AuthoringError E2 as .cause still classifies as 3", () => {
    const e1 = new TransportFault("timeout", "original timeout");
    const e2 = new AuthoringError({ verb: undefined, path: undefined, reason: "unknown", appliedCount: 0 });
    e1.cause = e2;

    expect(classifyExitCode(e1)).toEqual(3);
  });
});

describe("engine#382 — a read over the read limit", () => {
  it("a ReadTooLargeError classifies as 2, the host refusing a read", () => {
    expect(classifyExitCode(new ReadTooLargeError("big.txt", 8388609, 8388608))).toEqual(2);
  });
});

describe("E-46, R-16 — a file refusal nothing caught", () => {
  it("a NotUtf8Error classifies as 2, as a read over the limit does", () => {
    expect(classifyExitCode(new NotUtf8Error("logo.png"))).toEqual(2);
  });

  it("the fault line carries the kind with underscores, the path and, for the ceiling, the size and the limit", () => {
    expect(refusalFault(new NotUtf8Error("logo.png"))).toEqual({ kind: "not_utf8", path: "logo.png" });
    expect(refusalFault(new DialectParseError("broken.ts", "could not parse"))).toEqual({ kind: "unparsable", path: "broken.ts" });
    expect(refusalFault(new ReadTooLargeError("big.txt", 8388609, 8388608))).toEqual({
      kind: "read_ceiling_exceeded",
      path: "big.txt",
      size: 8388609,
      limit: 8388608,
    });
    expect(refusalFault(new Error("boom"))).toBeUndefined();
  });
});

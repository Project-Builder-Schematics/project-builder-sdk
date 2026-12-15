/** E-47: what a parent carries from the unchecked list an invoked child returned. */
import { describe, expect, it } from "bun:test";
import { receivedUnchecked } from "../../../../../src/bounded-contexts/authoring/domain/services/evaluation.ts";

describe("receivedUnchecked", () => {
  it("keeps the well-formed entries with their known keys", () => {
    const entries = receivedUnchecked({
      items: [],
      unchecked: [
        { path: "a.bin", cause: "not-utf8", message: "m", stopped: true, extra: 1 },
        { path: "b.ts", cause: "unparsable", message: "m", stopped: "yes" },
      ],
    });

    expect(entries).toEqual([
      { path: "a.bin", cause: "not-utf8", message: "m", stopped: true },
      { path: "b.ts", cause: "unparsable", message: "m" },
    ]);
  });

  it("drops an entry whose cause this SDK does not know or that misses a field", () => {
    const entries = receivedUnchecked({
      items: [],
      unchecked: [{ path: "c", cause: "too-deep", message: "m" }, { path: "d", cause: "not-utf8" }, "e", null],
    });

    expect(entries).toEqual([]);
  });

  it("carries nothing from a Result without an unchecked list", () => {
    expect(receivedUnchecked({ items: [] })).toEqual([]);
    expect(receivedUnchecked(undefined)).toEqual([]);
  });
});

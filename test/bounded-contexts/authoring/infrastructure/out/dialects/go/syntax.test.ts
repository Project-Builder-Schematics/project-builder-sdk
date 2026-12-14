import { describe, it, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as go from "../../../../../../../src/dialects/go/index.ts";

const dir = join(import.meta.dir, "fixtures/syntax");
const verdicts = JSON.parse(readFileSync(join(dir, "verdicts.json"), "utf-8")) as Record<string, { gofmt: "accepted" | "rejected"; divergence?: string }>;

describe("isValidGo agrees with the verdicts `gofmt -e` gave the samples (A-205)", () => {
  it.each(Object.entries(verdicts))("%s", (name, { gofmt, divergence }) => {
    const accepted = gofmt === "accepted";
    expect(go.isValidGo(readFileSync(join(dir, name), "utf-8"))).toBe(divergence === undefined ? accepted : !accepted);
  });

  it("records a reason for every divergence", () => {
    for (const { divergence } of Object.values(verdicts)) expect(divergence === undefined || divergence.length > 0).toBe(true);
    expect(Object.entries(verdicts).filter(([, v]) => v.divergence !== undefined).map(([name]) => name)).toEqual(["func-type-value.go", "type-assertion-outside-switch.go"]);
  });

  it("keeps an empty file valid and a non-empty file without a package clause invalid", () => {
    expect(go.isValidGo("")).toBe(true);
    expect(go.isValidGo("func f() {}\n")).toBe(false);
  });
});

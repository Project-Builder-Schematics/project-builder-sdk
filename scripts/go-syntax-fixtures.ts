/**
 * Regenerates `verdicts.json` for the Go syntax samples with `gofmt -e`. It needs a Go toolchain,
 * so it is run by hand and is never part of a package script, a test or CI:
 *
 *   bun scripts/go-syntax-fixtures.ts
 *
 * A sample whose verdict `isValidGo` is known to flip keeps its `divergence` note from the
 * previous run; a new sample has none.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const dir = "test/bounded-contexts/authoring/infrastructure/out/dialects/go/fixtures/syntax";
const file = join(dir, "verdicts.json");
const previous: Record<string, { divergence?: string }> = existsSync(file) ? JSON.parse(readFileSync(file, "utf-8")) : {};
const verdicts: Record<string, { gofmt: "accepted" | "rejected"; divergence?: string }> = {};
for (const name of readdirSync(dir).filter((entry) => entry.endsWith(".go")).sort()) {
  const accepted = spawnSync("gofmt", ["-e", join(dir, name)], { encoding: "utf-8" }).status === 0;
  const divergence = previous[name]?.divergence;
  verdicts[name] = { gofmt: accepted ? "accepted" : "rejected", ...(divergence === undefined ? {} : { divergence }) };
}
writeFileSync(file, `${JSON.stringify(verdicts, null, 2)}\n`);
console.log(`${Object.keys(verdicts).length} samples written to ${file}`);

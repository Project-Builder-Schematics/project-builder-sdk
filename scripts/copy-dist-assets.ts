// Copies the files tsc does not emit (DIST_ASSETS, DIST_NOTICES, BUILTIN_ASSETS) from src/ to the same dist/ path.
//
// usage: bun scripts/copy-dist-assets.ts [packageRoot]
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DIST_ASSETS, DIST_DIR_NAME, DIST_NOTICES, SRC_DIR_NAME } from "./derive-runner-closure.ts";

// SDK built-in schematics (CA-27) ship beside the compiled factory. They stay out of DIST_ASSETS:
// the runner never loads them, so they must not enter runner-manifest.json.
const BUILTIN_ASSETS = ["builtins/environment/schema.json"];

const packageRoot = process.argv[2] ?? fileURLToPath(new URL("../", import.meta.url));

for (const path of [...DIST_ASSETS, ...DIST_NOTICES, ...BUILTIN_ASSETS]) {
  const target = join(packageRoot, DIST_DIR_NAME, path);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(join(packageRoot, SRC_DIR_NAME, path), target);
}
process.stdout.write(`dist-assets: ${DIST_ASSETS.length + DIST_NOTICES.length + BUILTIN_ASSETS.length} files copied\n`);

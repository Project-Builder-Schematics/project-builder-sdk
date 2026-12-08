/** CA-28: pbuilder-build copies the workspace Manifest into the package, rebased and stripped. */
import { afterEach, expect, it } from "bun:test";
import { existsSync, mkdirSync, symlinkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { buildPackage } from "../../src/bounded-contexts/authoring/infrastructure/in/codegen/package-build.ts";

const bin = resolve(import.meta.dir, "../../bin/pbuilder-build.ts");
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

const MANIFEST = {
  version: 1,
  $schema: "./project-builder.schema.json",
  collections: {
    app: { path: "./schematics/app/collection.json" },
    direct: { "add-page": { path: "schematics/add-page" } },
  },
  dialects: { ini: { path: "./dialects/ini/index.ts", conformance: "./dialects/ini/conformance.ts" } },
  externals: { "@company/ui": { registry: "npm", range: "^2.0.0" } },
  settings: { schematicCollections: ["app"], other: true },
  glob: { exclude: ["dist/**"] },
  sdk: { root: "../sdk", version: "^0.27.0" },
};

function workspace(manifest: object = MANIFEST): { root: string; library: string; manifest: string } {
  const root = mkdtempSync(join(tmpdir(), "pbuilder-build-"));
  roots.push(root);
  write(join(root, "project-builder.json"), JSON.stringify(manifest));
  write(join(root, "schematics/app/collection.json"), JSON.stringify({ schematics: { page: { factory: "./page/factory.ts#default" } } }));
  write(join(root, "schematics/app/page/factory.ts"), "export default () => {};");
  write(join(root, "schematics/app/page/schema.json"), "{}");
  write(join(root, "schematics/app/page/files/a.txt"), "a");
  write(join(root, "schematics/add-page/factory.ts"), "export default () => {};");
  write(join(root, "schematics/add-page/schema.json"), "{}");
  const library = join(root, "library");
  write(join(library, "package.json"), JSON.stringify({ name: "lib", pbuilder: { manifest: "../project-builder.json" } }));
  return { root, library, manifest: join(root, "project-builder.json") };
}

const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));

it("keeps version, $schema, collections, dialects and externals", () => {
  const { library } = workspace();
  buildPackage(library);
  const built = read(join(library, "project-builder.json"));
  expect(Object.keys(built)).toEqual(expect.arrayContaining(["version", "$schema", "collections", "dialects", "externals"]));
  expect(built.externals).toEqual(MANIFEST.externals);
  expect(built.dialects).toEqual(MANIFEST.dialects);
});

it("strips settings.schematicCollections, glob.exclude and sdk.root, keeping the rest", () => {
  const { library } = workspace();
  buildPackage(library);
  const built = read(join(library, "project-builder.json"));
  expect(built.settings).toEqual({ other: true });
  expect(built.glob).toBeUndefined();
  expect(built.sdk).toEqual({ version: "^0.27.0" });
});

it("strips every dialect setting and every override of the workspace (CA-28)", () => {
  const { library } = workspace({
    ...MANIFEST,
    settings: {
      dialects: { typescript: { jsx: "react-jsx", tsconfig: "tsconfig.json" } },
      overrides: [{ files: ["apps/web/**"], dialects: { typescript: { jsx: "preserve" } } }],
      other: true,
    },
  });
  buildPackage(library);
  expect(read(join(library, "project-builder.json")).settings).toEqual({ other: true });
});

it("keeps the dialect settings of an inline Collection definition (CA-28)", () => {
  const direct = { "add-page": { path: "schematics/add-page", settings: { dialects: { typescript: { jsx: "react-jsx" } } } } };
  const { library } = workspace({ ...MANIFEST, collections: { ...MANIFEST.collections, direct } });
  buildPackage(library);
  expect(read(join(library, "project-builder.json")).collections.direct["add-page"].settings).toEqual(direct["add-page"].settings);
});

it("rebases every collection path to a file inside the package and copies the non-TS assets", () => {
  const { library } = workspace();
  buildPackage(library);
  const built = read(join(library, "project-builder.json"));
  expect(built.collections.app.path).toBe("./dist/schematics/app/collection.json");
  expect(built.collections.direct["add-page"].path).toBe("./dist/schematics/add-page");
  expect(existsSync(join(library, built.collections.app.path))).toBe(true);
  expect(existsSync(join(library, "dist/schematics/app/page/schema.json"))).toBe(true);
  expect(existsSync(join(library, "dist/schematics/app/page/files/a.txt"))).toBe(true);
  expect(existsSync(join(library, "dist/schematics/app/page/factory.ts"))).toBe(false);
  expect(read(join(library, "dist/schematics/app/collection.json")).schematics.page.factory).toBe("./page/factory.js#default");
});

it("leaves the workspace Manifest as it was", () => {
  const { library, manifest } = workspace();
  const before = readFileSync(manifest, "utf8");
  buildPackage(library);
  expect(readFileSync(manifest, "utf8")).toBe(before);
});

it("refuses a package that does not reference a Manifest", () => {
  const { library } = workspace();
  write(join(library, "package.json"), "{}");
  expect(() => buildPackage(library)).toThrow('"pbuilder.manifest"');
});

it("refuses a collection path that leaves the workspace", () => {
  const { library } = workspace({ collections: { app: { path: "../outside/collection.json" } } });
  expect(() => buildPackage(library)).toThrow("inside the workspace");
});

it("refuses to overwrite the workspace Manifest when the package is the workspace root", () => {
  const { root } = workspace();
  write(join(root, "package.json"), JSON.stringify({ pbuilder: { manifest: "./project-builder.json" } }));
  expect(() => buildPackage(root)).toThrow("overwrite");
});

it("never copies dotfiles or dot-directories into dist", () => {
  const { root, library } = workspace();
  write(join(root, "schematics/app/.env"), "SECRET=1");
  write(join(root, "schematics/app/.npmrc"), "x");
  write(join(root, "schematics/app/.secret/key.json"), "{}");
  buildPackage(library);
  for (const hidden of [".env", ".npmrc", ".secret"]) expect(existsSync(join(library, "dist/schematics/app", hidden))).toBe(false);
  expect(existsSync(join(library, "dist/schematics/app/page/schema.json"))).toBe(true);
});

it("refuses a symlink that leaves the workspace, as a collection directory or inside one", () => {
  const outside = mkdtempSync(join(tmpdir(), "pbuilder-outside-"));
  roots.push(outside);
  write(join(outside, "data.txt"), "outside");
  const direct = workspace({ collections: { c: { x: { path: "schematics/lnk" } } } });
  symlinkSync(outside, join(direct.root, "schematics/lnk"));
  expect(() => buildPackage(direct.library)).toThrow("leaves the workspace");
  expect(existsSync(join(direct.library, "dist/schematics/lnk"))).toBe(false);

  const inner = workspace();
  symlinkSync(outside, join(inner.root, "schematics/app/lnk"));
  expect(() => buildPackage(inner.library)).toThrow("leaves the workspace");
  expect(existsSync(join(inner.library, "dist/schematics/app/lnk/data.txt"))).toBe(false);
});

it("refuses a path that names the workspace itself with a clean error", () => {
  const { library } = workspace({ collections: { app: { path: "." } } });
  expect(() => buildPackage(library)).toThrow("inside the workspace");
});

it("runs as the pbuilder-build bin from the library folder", () => {
  const { library } = workspace();
  const run = Bun.spawnSync(["bun", bin], { cwd: library });
  expect(run.exitCode).toBe(0);
  expect(existsSync(join(library, "project-builder.json"))).toBe(true);
  const failed = Bun.spawnSync(["bun", bin], { cwd: tmpdir() });
  expect(failed.exitCode).toBe(1);
}, 30_000);

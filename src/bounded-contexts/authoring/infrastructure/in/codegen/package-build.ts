import { cpSync, lstatSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isPlainObject } from "../../../domain/valueobjects/schema-model.ts";
import { readObject } from "./project-codegen.ts";

export const PACKAGE_OUT_DIR = "dist";
const PACKAGE_MANIFEST = "project-builder.json";

type Json = { [key: string]: unknown };

function dropKey(manifest: Json, section: string, key: string): void {
  const value = manifest[section];
  if (!isPlainObject(value)) return;
  delete value[key];
  if (Object.keys(value).length === 0) delete manifest[section];
}

// CA-28: copies the workspace Manifest into the package at `packageRoot`, rebased and stripped.
export function buildPackage(packageRoot: string): void {
  const reference = readObject(join(packageRoot, "package.json")).pbuilder;
  const manifestRef = isPlainObject(reference) ? reference.manifest : undefined;
  if (typeof manifestRef !== "string") throw new Error('package.json must set "pbuilder.manifest" to the workspace Manifest');
  const source = resolve(packageRoot, manifestRef);
  const target = join(packageRoot, PACKAGE_MANIFEST);
  if (source === target) throw new Error("the package Manifest would overwrite the workspace Manifest");

  const workspace = dirname(source);
  const manifest = readObject(source);
  dropKey(manifest, "settings", "schematicCollections");
  dropKey(manifest, "settings", "dialects");
  dropKey(manifest, "settings", "overrides");
  dropKey(manifest, "glob", "exclude");
  dropKey(manifest, "sdk", "root");

  const real = realpathSync(workspace);
  const leaves = (path: string): boolean => {
    const inside = relative(real, realpathSync(path));
    return inside.startsWith("..") || isAbsolute(inside);
  };

  // Copies what tsc does not emit (everything but .ts and dotfiles) next to the compiled code, and returns the rebased path.
  const rebase = (path: string): string => {
    const absolute = resolve(workspace, path);
    const inside = relative(workspace, absolute);
    if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) throw new Error(`a path must name a file or directory inside the workspace: ${JSON.stringify(path)}`);
    if (leaves(absolute)) throw new Error(`a path leaves the workspace through a symlink: ${JSON.stringify(path)}`);
    const assets = statSync(absolute).isDirectory() ? absolute : dirname(absolute);
    const copied = join(packageRoot, PACKAGE_OUT_DIR, relative(workspace, assets));
    cpSync(assets, copied, {
      recursive: true,
      filter: (src) => {
        const here = resolve(src);
        if (here === packageRoot || ["node_modules", ".git"].includes(basename(here))) return false;
        if (here !== assets && basename(here).startsWith(".")) return false;
        if (lstatSync(here).isSymbolicLink() && leaves(here)) throw new Error(`a symlink leaves the workspace: ${JSON.stringify(relative(workspace, here))}`);
        return statSync(here).isDirectory() || !here.endsWith(".ts");
      },
    });
    if (!statSync(absolute).isDirectory()) {
      // The compiled factory is the .js beside the source one.
      const file = join(copied, basename(absolute));
      const collection = readObject(file);
      if (isPlainObject(collection.schematics)) {
        for (const entry of Object.values(collection.schematics)) {
          if (isPlainObject(entry) && typeof entry.factory === "string") entry.factory = entry.factory.replace(/\.ts#/, ".js#");
        }
      }
      writeFileSync(file, `${JSON.stringify(collection, null, 2)}\n`);
    }
    return `./${PACKAGE_OUT_DIR}/${inside.split(sep).join("/")}`;
  };

  // A collection's own `path` is its Collection definition file; a direct registration's is a schematic directory.
  const collections = isPlainObject(manifest.collections) ? manifest.collections : {};
  for (const collection of Object.values(collections)) {
    if (!isPlainObject(collection)) continue;
    for (const entry of Object.values(collection)) {
      if (isPlainObject(entry) && typeof entry.path === "string") entry.path = rebase(entry.path);
    }
    if (typeof collection.path === "string") collection.path = rebase(collection.path);
  }
  writeFileSync(target, `${JSON.stringify(manifest, null, 2)}\n`);
}

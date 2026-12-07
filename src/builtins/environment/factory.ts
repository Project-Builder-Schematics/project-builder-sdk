import { readFileSync } from "node:fs";
import { posix } from "node:path";
import { create, find } from "../../index.ts";

type Registry = "npm" | "github" | "codeartifact" | "custom";
type Input = {
  name?: string;
  directory?: string;
  registry?: Registry;
  domain?: string;
  domainOwner?: string;
  region?: string;
  repository?: string;
  url?: string;
};

const GITHUB_REGISTRY = "https://npm.pkg.github.com";
const sdk = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8"));

async function defaultName(): Promise<string> {
  const raw = await find("package.json").read();
  if (raw !== undefined && raw !== "") {
    const name: unknown = JSON.parse(raw).name;
    if (typeof name === "string" && name !== "") return `${name}-schematics`;
  }
  // The runner does not run in the workspace directory, so its name is no fallback.
  throw new Error("the input name is required when the workspace package.json declares no name");
}

function requireInputs(input: Input, registry: Registry, keys: (keyof Input)[]): void {
  const missing = keys.filter((key) => !input[key]);
  if (missing.length > 0) throw new Error(`the registry "${registry}" requires the inputs: ${missing.join(", ")}`);
}

const PACKAGE_NAME = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/;
const IDENTIFIER = /^[\w.-]+$/;

// The URL ends up in .npmrc and package.json, so anything that could add a line, a key or a
// credential is refused; the error never repeats the value.
function registryUrl(raw: string): string {
  let url: URL | undefined;
  try {
    url = /[\s\x00-\x1f@]/.test(raw) ? undefined : new URL(raw);
  } catch {}
  if (url === undefined || !/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("the input url must be an http(s) URL without whitespace, credentials, query or hash");
  }
  return url.origin + url.pathname;
}

// npm keys a token by the registry's host and path, with a trailing slash.
function tokenLine(registryUrl: string): string {
  const { host, pathname } = new URL(registryUrl);
  return `//${host}${pathname.endsWith("/") ? pathname : `${pathname}/`}:_authToken=\${NPM_TOKEN}`;
}

export default async function environment(input: Input): Promise<void> {
  const directory = input.directory || "library";
  const registry = input.registry ?? "github";
  const name = input.name || (await defaultName());
  if (name.length > 214 || !PACKAGE_NAME.test(name)) throw new Error("the input name is not a valid npm package name; pass a valid name");
  const scope = name.startsWith("@") ? name.slice(0, name.indexOf("/")) : undefined;

  let publishConfig: Record<string, string> | undefined;
  let npmrc: string[] = [];
  const scripts: Record<string, string> = {
    build: "tsc -p tsconfig.json && pbuilder-build",
    prepublishOnly: "npm run build",
    release: "npm publish",
  };

  if (registry === "npm") {
    publishConfig = { access: "public" };
    npmrc = [tokenLine("https://registry.npmjs.org/")];
  } else if (registry === "github") {
    publishConfig = { registry: GITHUB_REGISTRY };
    npmrc = [...(scope ? [`${scope}:registry=${GITHUB_REGISTRY}`] : []), tokenLine(GITHUB_REGISTRY)];
  } else if (registry === "custom") {
    requireInputs(input, registry, ["url"]);
    const url = registryUrl(input.url as string);
    publishConfig = { registry: url };
    npmrc = [...(scope ? [`${scope}:registry=${url}`] : []), tokenLine(url)];
  } else {
    const keys = ["domain", "domainOwner", "region", "repository"] as const;
    requireInputs(input, registry, [...keys]);
    for (const key of keys) {
      if (!IDENTIFIER.test(input[key] as string)) throw new Error(`the input ${key} may only hold letters, digits, "_", "." and "-"`);
    }
    scripts.login = `aws codeartifact login --tool npm --domain ${input.domain} --domain-owner ${input.domainOwner} --region ${input.region} --repository ${input.repository}`;
    scripts.release = "npm run login && npm publish";
  }

  const range = `^${sdk.version}`;
  const packageJson = {
    name,
    version: "0.0.0",
    type: "module",
    files: ["dist", "project-builder.json"],
    scripts,
    ...(publishConfig && { publishConfig }),
    pbuilder: { manifest: posix.relative(directory, "project-builder.json") },
    devDependencies: { "@pbuilder/sdk": range, typescript: sdk.devDependencies.typescript },
    peerDependencies: { "@pbuilder/sdk": range },
  };
  const tsconfig = {
    compilerOptions: {
      target: "ES2022",
      // Not NodeNext: it picks CJS or ESM per file from the nearest package.json, and the sources
      // sit under the workspace root, which may declare no "type".
      module: "ES2022",
      moduleResolution: "bundler",
      rewriteRelativeImportExtensions: true,
      rootDir: "..",
      outDir: "dist",
      strict: true,
      skipLibCheck: true,
    },
    include: ["../schematics/**/*.ts"],
    exclude: ["../**/node_modules", "../**/*.test.ts"],
  };

  const write = (file: string, template: string) => create(posix.join(directory, file), { template, options: {} });
  write("package.json", `${JSON.stringify(packageJson, null, 2)}\n`);
  write("tsconfig.json", `${JSON.stringify(tsconfig, null, 2)}\n`);
  write(".gitignore", "dist\nnode_modules\nproject-builder.json\n");
  if (npmrc.length > 0) write(".npmrc", `${npmrc.join("\n")}\n`);
}

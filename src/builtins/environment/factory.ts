import { readFileSync } from "node:fs";
import { basename, posix } from "node:path";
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
  return basename(process.cwd());
}

function requireInputs(input: Input, registry: Registry, keys: (keyof Input)[]): void {
  const missing = keys.filter((key) => !input[key]);
  if (missing.length > 0) throw new Error(`the registry "${registry}" requires the inputs: ${missing.join(", ")}`);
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
    const url = input.url as string;
    publishConfig = { registry: url };
    npmrc = [...(scope ? [`${scope}:registry=${url}`] : []), tokenLine(url)];
  } else {
    requireInputs(input, registry, ["domain", "domainOwner", "region", "repository"]);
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
      module: "NodeNext",
      moduleResolution: "NodeNext",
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

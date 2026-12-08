// A-163, A-166, CA-35, CA-40: a handle reads its file with the settings its run resolved for that
// file, from the layers the runner received.
import { describe, expect, it } from "bun:test";
import { DialectParseError } from "../../../../../src/commons/index.ts";
import { settingsReadBy } from "../../../../../src/bounded-contexts/authoring/domain/services/define-dialect.ts";
import { runFactoryForTest } from "../../../../../src/testing/index.ts";
import * as angular from "../../../../../src/dialects/angular/index.ts";
import * as nestjs from "../../../../../src/dialects/nestjs/index.ts";
import * as react from "../../../../../src/dialects/react/index.ts";
import * as typescript from "../../../../../src/dialects/typescript/index.ts";
import * as yaml from "../../../../../src/dialects/yaml/index.ts";

type Layers = NonNullable<Parameters<typeof runFactoryForTest>[2]>["dialectSettings"];

/** Opens each path with its dialect and returns the settings every handle read with. */
async function settingsOf(opens: Record<string, (path: string) => object>, dialectSettings: Layers, seed: Record<string, string>) {
  const read: Record<string, unknown> = {};
  const result = await runFactoryForTest(
    async () => {
      const handles = Object.entries(opens).map(([path, find]) => [path, find(path)] as const);
      await Promise.all(handles.map(([, handle]) => handle as PromiseLike<void>));
      for (const [path, handle] of handles) read[path] = settingsReadBy(handle);
    },
    undefined,
    { seed, dialectSettings }
  );
  expect(result.error).toBeUndefined();
  return read;
}

describe("a composed dialect reads with the settings of its base dialect (A-163)", () => {
  it("gives a react, an angular, a nestjs and a typescript handle on one file the same settings", async () => {
    const layers: Layers = { workspace: { typescript: { target: "es2022", jsx: "react-jsx" } } };
    const read = await settingsOf(
      { "a.tsx": react.find, "b.ts": angular.find, "c.ts": nestjs.find, "d.ts": typescript.find },
      layers,
      { "a.tsx": "const a = 1;", "b.ts": "const b = 1;", "c.ts": "const c = 1;", "d.ts": "const d = 1;" }
    );
    for (const settings of Object.values(read)) expect(settings).toEqual({ jsx: "react-jsx", target: "es2022" });
  });

  it("reads a .jsx and a .js file with them as well", async () => {
    const read = await settingsOf(
      { "a.jsx": react.find, "b.js": typescript.find },
      { workspace: { typescript: { jsx: "react" } } },
      { "a.jsx": "const a = <div />;", "b.js": "const b = 1;" }
    );
    expect(read["a.jsx"]).toMatchObject({ jsx: "react" });
    expect(read["b.js"]).toMatchObject({ jsx: "react" });
  });
});

describe("the settings of each file (CA-35)", () => {
  it("resolves per file from the workspace layer, the overrides in order and the schematic layer", async () => {
    const layers: Layers = {
      workspace: { typescript: { jsx: "preserve" } },
      overrides: [
        { files: ["apps/**"], dialects: { typescript: { jsx: "react" } } },
        { files: ["apps/web/**"], dialects: { typescript: { jsx: "react-jsx", target: "es2021" } } },
      ],
      schematic: { typescript: { target: "es2020" } },
    };
    const seed = { "apps/web/a.tsx": "const a = 1;", "apps/b.tsx": "const b = 1;", "libs/c.tsx": "const c = 1;" };
    const read = await settingsOf({ "apps/web/a.tsx": react.find, "apps/b.tsx": react.find, "libs/c.tsx": react.find }, layers, seed);
    expect(read["apps/web/a.tsx"]).toEqual({ jsx: "react-jsx", target: "es2020" });
    expect(read["apps/b.tsx"]).toEqual({ jsx: "react", target: "es2020" });
    expect(read["libs/c.tsx"]).toEqual({ jsx: "preserve", target: "es2020" });
  });

  it("gives the defaults of the dialect to a run that received no settings", async () => {
    const result = await runFactoryForTest(
      async () => {
        const handle = typescript.find("a.ts");
        await handle.inspect(() => undefined);
        expect(settingsReadBy(handle)).toEqual({ jsx: "preserve", target: "esnext" });
      },
      undefined,
      { seed: { "a.ts": "const a = 1;" } }
    );
    expect(result.error).toBeUndefined();
  });

  it("takes the values of a tsconfig beneath the cascade, read through the tree", async () => {
    const seed = { "tsconfig.json": '{ "compilerOptions": { "jsx": "react-jsx", "target": "es2022" } }', "a.tsx": "const a = 1;" };
    const read = await settingsOf(
      { "a.tsx": react.find },
      { workspace: { typescript: { tsconfig: "tsconfig.json" } }, schematic: { typescript: { jsx: "preserve" } } },
      seed
    );
    expect(read["a.tsx"]).toEqual({ jsx: "preserve", target: "es2022", tsconfig: "tsconfig.json" });
  });

  it("fails the run on a setting its dialect does not declare, never ignoring it (A-167)", async () => {
    const result = await runFactoryForTest(async () => void (await typescript.find("a.ts").inspect(() => undefined)), undefined, {
      seed: { "a.ts": "const a = 1;" },
      dialectSettings: { workspace: { typescript: { quotes: "single" } } },
    });
    expect((result.error as Error).message).toContain('the dialect "typescript" declares no setting "quotes"');
  });
});

describe("the parse-failure check honours the resolved settings (A-162)", () => {
  const astral = "const 𠮷 = 1;\n";

  it("does not raise DialectParseError for a file the resolved target can hold", async () => {
    const result = await runFactoryForTest(async () => void (await typescript.find("a.ts").inspect(() => undefined)), undefined, {
      seed: { "a.ts": astral },
      dialectSettings: { workspace: { typescript: { target: "es2022" } } },
    });
    expect(result.error).toBeUndefined();
  });

  it("raises it under a target that cannot, naming the path", async () => {
    const result = await runFactoryForTest(async () => void (await typescript.find("a.ts").inspect(() => undefined)), undefined, {
      seed: { "a.ts": astral },
      dialectSettings: { overrides: [{ files: ["a.ts"], dialects: { typescript: { target: "es5" } } }] },
    });
    expect(result.error).toBeInstanceOf(DialectParseError);
    expect((result.error as DialectParseError).path).toBe("a.ts");
  });
});

describe("the YAML version (A-164)", () => {
  const seed = { "a.yaml": "enabled: yes\n" };
  const valueUnder = async (version: string | undefined) => {
    let found: unknown;
    const result = await runFactoryForTest(
      async () => {
        found = (await yaml.find("a.yaml").getValue(["enabled"]))?.value;
      },
      undefined,
      { seed, dialectSettings: version === undefined ? undefined : { workspace: { yaml: { version } } } }
    );
    expect(result.error).toBeUndefined();
    return found;
  };

  it("reads `yes` as a boolean under 1.1 and as text under 1.2, which is the default", async () => {
    expect(await valueUnder("1.1")).toBe(true);
    expect(await valueUnder("1.2")).toBe("yes");
    expect(await valueUnder(undefined)).toBe("yes");
  });

  it("prints a file the version does not touch exactly as it read it", async () => {
    const result = await runFactoryForTest(
      async () => void (await yaml.find("a.yaml").updateValue(["count"], () => 2)),
      undefined,
      { seed: { "a.yaml": "count: 1 # one\nflag: yes\n" }, dialectSettings: { workspace: { yaml: { version: "1.1" } } } }
    );
    expect(result.error).toBeUndefined();
    expect(result.tree.get("a.yaml")).toBe("count: 2 # one\nflag: yes\n");
  });
});

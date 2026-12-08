// CA-35, A-165, A-166: the settings of one file resolve from the layers a runner received, in a
// fixed order and key by key, and a dialect declares a default for every setting.
import { describe, expect, it } from "bun:test";
import {
  assertDeclaration,
  resolveSettings,
  runSetsDialect,
  type DialectSettings,
  type RunDialectSettings,
} from "../../../../../src/bounded-contexts/authoring/domain/services/dialect-settings.ts";
import { publishedSettings } from "../../../../../src/bounded-contexts/authoring/domain/services/published-settings.ts";

const noFiles = async (_path: string): Promise<string | undefined> => undefined;

const declaration: DialectSettings = {
  dialect: "lang",
  schema: {
    jsx: { values: ["preserve", "react", "react-jsx"], default: "preserve" },
    target: { values: ["es5", "es2022"], default: "es2022" },
    config: { type: "string", workspaceFile: true },
  },
  fromFile: async (setting, path, read) => {
    const text = await read(path);
    return setting === "config" && text !== undefined ? (JSON.parse(text) as Record<string, string>) : {};
  },
};

const resolve = (run: RunDialectSettings | undefined, path = "src/a.tsx", read = noFiles) =>
  resolveSettings(declaration, "lang", run, path, read);

describe("resolveSettings (CA-35)", () => {
  it("gives the defaults of the dialect when no level sets anything", async () => {
    expect(await resolve(undefined)).toEqual({ jsx: "preserve", target: "es2022" });
  });

  it("applies workspace, then matching overrides in order, then the schematic layer", async () => {
    const run: RunDialectSettings = {
      workspace: { lang: { jsx: "preserve" } },
      overrides: [
        { files: ["apps/**"], dialects: { lang: { jsx: "react" } } },
        { files: ["apps/web/**"], dialects: { lang: { jsx: "react-jsx" } } },
      ],
      schematic: { lang: { target: "es5" } },
    };
    expect(await resolve(run, "apps/web/a.tsx")).toEqual({ jsx: "react-jsx", target: "es5" });
    expect(await resolve(run, "apps/b.tsx")).toEqual({ jsx: "react", target: "es5" });
    expect(await resolve(run, "libs/c.tsx")).toEqual({ jsx: "preserve", target: "es5" });
  });

  it("lets a later override win over an earlier one that also matches", async () => {
    const run: RunDialectSettings = {
      overrides: [
        { files: ["apps/web/**"], dialects: { lang: { jsx: "react-jsx" } } },
        { files: ["apps/**"], dialects: { lang: { jsx: "react" } } },
      ],
    };
    expect((await resolve(run, "apps/web/a.tsx")).jsx).toBe("react");
  });

  it("lets the schematic layer win over every override", async () => {
    const run: RunDialectSettings = {
      overrides: [{ files: ["**"], dialects: { lang: { jsx: "react" } } }],
      schematic: { lang: { jsx: "react-jsx" } },
    };
    expect((await resolve(run)).jsx).toBe("react-jsx");
  });

  it("merges key by key: a level that sets one key leaves the others as they were", async () => {
    const run: RunDialectSettings = { workspace: { lang: { target: "es5" } }, schematic: { lang: { jsx: "react" } } };
    expect(await resolve(run)).toEqual({ jsx: "react", target: "es5" });
  });

  it("matches an override pattern with the syntax of E-37", async () => {
    const run: RunDialectSettings = { overrides: [{ files: ["src/**/*.{tsx,jsx}"], dialects: { lang: { jsx: "react" } } }] };
    expect((await resolve(run, "src/ui/a.tsx")).jsx).toBe("react");
    expect((await resolve(run, "src/ui/a.ts")).jsx).toBe("preserve");
  });

  it("ignores the settings of other dialects", async () => {
    expect(await resolve({ workspace: { other: { jsx: "nonsense" } } })).toEqual({ jsx: "preserve", target: "es2022" });
  });

  describe("the file a setting names (A-166)", () => {
    const files: Record<string, string> = { "tsconfig.json": JSON.stringify({ jsx: "react-jsx", target: "es5" }) };
    const read = async (path: string) => files[path];

    it("gives its values beneath the whole cascade", async () => {
      expect(await resolve({ workspace: { lang: { config: "tsconfig.json" } } }, "src/a.tsx", read)).toEqual({
        jsx: "react-jsx",
        target: "es5",
        config: "tsconfig.json",
      });
    });

    it("loses to a value set explicitly at any level", async () => {
      const run: RunDialectSettings = {
        workspace: { lang: { config: "tsconfig.json" } },
        overrides: [{ files: ["src/**"], dialects: { lang: { jsx: "preserve" } } }],
        schematic: { lang: { target: "es2022" } },
      };
      expect(await resolve(run, "src/a.tsx", read)).toEqual({ jsx: "preserve", target: "es2022", config: "tsconfig.json" });
    });

    it("reads the file the cascade named for this file, so two files can read different ones", async () => {
      const run: RunDialectSettings = {
        workspace: { lang: { config: "tsconfig.json" } },
        overrides: [{ files: ["apps/web/**"], dialects: { lang: { config: "apps/web/tsconfig.json" } } }],
      };
      const both = async (path: string) => (path === "apps/web/tsconfig.json" ? JSON.stringify({ jsx: "react" }) : files[path]);
      expect((await resolve(run, "apps/web/a.tsx", both)).jsx).toBe("react");
      expect((await resolve(run, "libs/b.tsx", both)).jsx).toBe("react-jsx");
    });

    it("leaves the defaults when the file does not exist", async () => {
      expect(await resolve({ workspace: { lang: { config: "missing.json" } } }, "src/a.tsx", read)).toEqual({
        jsx: "preserve",
        target: "es2022",
        config: "missing.json",
      });
    });
  });

  describe("a setting is never ignored silently (A-167)", () => {
    it("refuses a setting the dialect does not declare", async () => {
      await expect(resolve({ workspace: { lang: { semicolons: "no" } } })).rejects.toThrow(
        'the dialect "lang" declares no setting "semicolons"'
      );
    });

    it("refuses a value outside the allowed values, listing them", async () => {
      await expect(resolve({ workspace: { lang: { jsx: "vue" } } })).rejects.toThrow(
        'the setting "jsx" of the dialect "lang" must be one of "preserve", "react", "react-jsx", not "vue"'
      );
    });
  });
});

describe("assertDeclaration (A-165)", () => {
  it("accepts a declaration whose settings all have a default, a workspace-file setting excepted", () => {
    expect(() => assertDeclaration(declaration, undefined)).not.toThrow();
  });

  it("rejects a setting with no default", () => {
    expect(() => assertDeclaration({ dialect: "lang", schema: { mode: { values: ["a"] } } }, undefined)).toThrow(
      'the setting "mode" of the dialect "lang" declares no default'
    );
  });

  it("rejects a default its own schema does not allow", () => {
    expect(() => assertDeclaration({ dialect: "lang", schema: { mode: { values: ["a"], default: "b" } } }, undefined)).toThrow(
      "is not one its schema allows"
    );
    expect(() => assertDeclaration({ dialect: "lang", schema: { count: { type: "number", default: "1" } } }, undefined)).toThrow(
      "is not one its schema allows"
    );
  });

  it("takes the key from the dialect's own name when the declaration has none", () => {
    expect(() => assertDeclaration({ schema: { mode: { values: ["a"], default: "a" } } }, "@company/x")).not.toThrow();
    expect(() => assertDeclaration({ schema: { mode: { values: ["a"], default: "a" } } }, undefined)).toThrow("settings.dialect");
  });
});

describe("runSetsDialect", () => {
  it("is true only when some level holds a key of that dialect", () => {
    expect(runSetsDialect(undefined, "lang")).toBe(false);
    expect(runSetsDialect({ workspace: { other: { a: 1 } } }, "lang")).toBe(false);
    expect(runSetsDialect({ overrides: [{ files: ["**"], dialects: { lang: {} } }] }, "lang")).toBe(true);
  });
});

describe("publishedSettings (CA-34)", () => {
  it("publishes the values or the type, the default and whether the setting names a workspace file", () => {
    expect(publishedSettings(declaration)).toEqual({
      jsx: { values: ["preserve", "react", "react-jsx"], default: "preserve", workspaceFile: false },
      target: { values: ["es5", "es2022"], default: "es2022", workspaceFile: false },
      config: { type: "string", workspaceFile: true },
    });
  });
});

import { describe, expect, it } from "bun:test";
import { DialectParseError } from "../../../../src/commons/index.ts";
import * as typescript from "../../../../src/dialects/typescript/index.ts";
import { runFactoryForTest } from "../../../../src/testing/index.ts";

const seed = { "broken.ts": "const r = /unterminated", "a.ts": "crypto.createHash('md5');\n" };

describe("a file the dialect cannot parse (A-162)", () => {
  it("lets an evaluation skip the file, report what the other files hold, and list the file as unchecked (E-47)", async () => {
    const run = async () => {
      const items = [];
      for (const file of await typescript.glob("**/*.ts")) {
        try {
          if ((await file.calls("crypto.createHash")).length > 0) {
            items.push({ rule: "weak-hash", message: "weak hash", severity: "warning" as const, path: file.path });
          }
        } catch (error) {
          if (!(error instanceof DialectParseError)) throw error;
        }
      }
      return { items };
    };

    const { error, result } = await runFactoryForTest(run, {}, { seed, role: "evaluation", name: "default:probe" });

    expect(error).toBeUndefined();
    expect(result as unknown).toEqual({
      items: [{ rule: "weak-hash", message: "weak hash", severity: "warning", path: "a.ts", source: "default:probe" }],
      unchecked: [{ path: "broken.ts", cause: "unparsable", message: "could not be parsed" }],
    });
  });

  it("names the file and keeps the dialect error prefix", async () => {
    let outcome: unknown;
    await runFactoryForTest(
      async () => {
        try {
          await typescript.find("broken.ts").addImport("y", "./y");
        } catch (caught) {
          outcome = caught;
        }
      },
      undefined,
      { seed }
    );

    expect(outcome).toBeInstanceOf(DialectParseError);
    expect((outcome as DialectParseError).path).toBe("broken.ts");
    expect((outcome as Error).message).toBe('dialect operation failed: could not parse "broken.ts"');
  });
});

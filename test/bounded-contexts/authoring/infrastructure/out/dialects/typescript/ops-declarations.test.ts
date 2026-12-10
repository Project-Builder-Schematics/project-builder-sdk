/**
 * S-001 — `addFunction` named op (REQ-TSD-09.1–09.8, design §4.4/§4.5 ADR-0039).
 * Every content assertion is byte-exact against a committed golden (constraint 7).
 */
import { describe, it, expect } from "bun:test";
import * as ts from "../../../../../../../src/dialects/typescript/index.ts";
import { makeSpyClient, collectModifies } from "../../../../../../support/spy-client.ts";
import { golden } from "../../../../../../support/golden.ts";
import { defineFactory } from "../../../../../../../src/bounded-contexts/authoring/application/usecases/run-factory/context.ts";

describe("addFunction — REQ-TSD-09", () => {
  it("REQ-TSD-09.1: non-exported function added to an empty file", async () => {
    const { client, emitted } = makeSpyClient({ "a.ts": "" });

    const run = defineFactory<void>(async () => {
      await ts.find("a.ts").addFunction("hi", "(): void {}");
    });
    await run(undefined, { client });

    const modifies = collectModifies(emitted);
    expect(modifies).toHaveLength(1);
    expect(modifies[0]?.modify.content).toBe(golden("add-function-non-exported.txt"));
  });

  it("REQ-TSD-09.2: exported function added (separate export arm)", async () => {
    const { client, emitted } = makeSpyClient({ "a.ts": "" });

    const run = defineFactory<void>(async () => {
      await ts.find("a.ts").addFunction("hi", "(): void {}", { export: true });
    });
    await run(undefined, { client });

    const modifies = collectModifies(emitted);
    expect(modifies).toHaveLength(1);
    expect(modifies[0]?.modify.content).toBe(golden("add-function-exported.txt"));
  });

  it("REQ-TSD-09.3: cross-kind collision (existing const) rejects with the pinned message naming the collision", async () => {
    const { client } = makeSpyClient({ "a.ts": "const foo = 1;\n" });

    const run = defineFactory<void>(async () => {
      await ts.find("a.ts").addFunction("foo", "(): void {}");
    });

    let caught: unknown;
    try {
      await run(undefined, { client });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    const err = caught as Error;
    // Options omitted (the common call form, per the spec's own scenarios): the path
    // channel must not collide with the optional `options` slot — asserted here via the
    // FULL pinned message including the `on "<path>"` clause, not just a loose substring.
    expect(err.message).toBe(
      'dialect operation failed: addFunction("foo") on "a.ts" — a value or import binding named "foo" already ' +
        "exists; TypeScript forbids two value declarations sharing a name. Rename or remove the existing one, " +
        "or edit it with .modify()."
    );
    expect(err.cause).toBeUndefined();
  });

  it("REQ-TSD-09.4: comment-only-file seed — comment preserved byte-exact, function inserted after", async () => {
    const { client, emitted } = makeSpyClient({ "a.ts": golden("add-function-comment-only-before.txt") });

    const run = defineFactory<void>(async () => {
      await ts.find("a.ts").addFunction("hi", "(): void {}");
    });
    await run(undefined, { client });

    const modifies = collectModifies(emitted);
    expect(modifies).toHaveLength(1);
    expect(modifies[0]?.modify.content).toBe(golden("add-function-comment-only-after.txt"));
  });

  it("REQ-TSD-09.5: CRLF newline preservation — inserted declaration matches the file's CRLF convention", async () => {
    const { client, emitted } = makeSpyClient({ "a.ts": golden("add-function-crlf-before.txt") });

    const run = defineFactory<void>(async () => {
      await ts.find("a.ts").addFunction("hi", "(): void {}");
    });
    await run(undefined, { client });

    const modifies = collectModifies(emitted);
    expect(modifies).toHaveLength(1);
    expect(modifies[0]?.modify.content).toBe(golden("add-function-crlf-after.txt"));
    expect(modifies[0]?.modify.content).toContain("\r\n");
  });

  it("REQ-TSD-09.6: run-twice byte-identical — same chain run twice against a fresh Project each time", async () => {
    async function runOnce(): Promise<string> {
      const { client, emitted } = makeSpyClient({ "a.ts": "" });
      const run = defineFactory<void>(async () => {
        await ts.find("a.ts").addFunction("hi", "(): void {}");
      });
      await run(undefined, { client });
      return collectModifies(emitted)[0]?.modify.content ?? "";
    }

    const first = await runOnce();
    const second = await runOnce();
    expect(first).toBe(second);
    expect(first).toBe(golden("add-function-non-exported.txt"));
  });

  it("REQ-TSD-09.7: import-binding collision rejects — an import binding is in the collision namespace", async () => {
    const { client } = makeSpyClient({ "a.ts": 'import { foo } from "m";\n' });

    const run = defineFactory<void>(async () => {
      await ts.find("a.ts").addFunction("foo", "(): void {}");
    });

    let caught: unknown;
    try {
      await run(undefined, { client });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    const err = caught as Error;
    expect(err.message).toContain('addFunction("foo")');
    expect(err.message).toContain('a value or import binding named "foo" already exists');
    expect(err.cause).toBeUndefined();
  });

  const declarationOps = {
    addFunction: (handle: ReturnType<typeof ts.find>) => handle.addFunction("X", "(): void {}"),
    addVariable: (handle: ReturnType<typeof ts.find>) => handle.addVariable("X", "0"),
    addClass: (handle: ReturnType<typeof ts.find>) => handle.addClass("X", ""),
  };
  const defaultOrNamespaceBindings = {
    "default import": 'import X from "m";\n',
    "namespace import": 'import * as X from "m";\n',
  };

  for (const [opName, apply] of Object.entries(declarationOps)) {
    for (const [bindingKind, seed] of Object.entries(defaultOrNamespaceBindings)) {
      it(`${opName} rejects a name already bound by a ${bindingKind} — no modify emitted`, async () => {
        const { client, emitted } = makeSpyClient({ "a.ts": seed });

        const run = defineFactory<void>(async () => {
          await apply(ts.find("a.ts"));
        });

        let caught: unknown;
        try {
          await run(undefined, { client });
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(Error);
        expect((caught as Error).message).toBe(
          `dialect operation failed: ${opName}("X") on "a.ts" — a value or import binding named "X" already exists; ` +
            "TypeScript forbids two value declarations sharing a name. Rename or remove the existing one, or edit it with .modify()."
        );
        expect(collectModifies(emitted)).toHaveLength(0);
      });
    }
  }

  it("final-verify fix (F-2): an existing CLASS declaration collides too — the getClass conjunct in addDeclaration", async () => {
    const { client } = makeSpyClient({ "a.ts": "class Foo {}\n" });

    const run = defineFactory<void>(async () => {
      await ts.find("a.ts").addFunction("Foo", "(): void {}");
    });

    let caught: unknown;
    try {
      await run(undefined, { client });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    const err = caught as Error;
    expect(err.message).toBe(
      'dialect operation failed: addFunction("Foo") on "a.ts" — a value or import binding named "Foo" already ' +
        "exists; TypeScript forbids two value declarations sharing a name. Rename or remove the existing one, " +
        "or edit it with .modify()."
    );
    expect(err.cause).toBeUndefined();
  });

  it("REQ-TSD-09.8: a type-alias declaration under the same name does NOT collide", async () => {
    const { client, emitted } = makeSpyClient({ "a.ts": golden("add-function-type-alias-before.txt") });

    const run = defineFactory<void>(async () => {
      await ts.find("a.ts").addFunction("foo", "(): void {}");
    });
    await run(undefined, { client });

    const modifies = collectModifies(emitted);
    expect(modifies).toHaveLength(1);
    expect(modifies[0]?.modify.content).toBe(golden("add-function-type-alias-after.txt"));
  });

  // Judgment-day round 1, Issue 3: an existing enum/namespace shares TypeScript's VALUE
  // namespace with function/const/class — addDeclaration missed both conjuncts, letting
  // addFunction/addVariable emit invalid TS (TS2451, duplicate identifier). Extends the
  // collision namespace per ADR-0039's own rationale ("TypeScript forbids two value
  // declarations sharing a name"); the pinned message template is unchanged.
  it("an existing ENUM declaration collides too — the getEnum conjunct in addDeclaration", async () => {
    const { client } = makeSpyClient({ "a.ts": "enum Foo { A }\n" });

    const run = defineFactory<void>(async () => {
      await ts.find("a.ts").addFunction("Foo", "(): void {}");
    });

    let caught: unknown;
    try {
      await run(undefined, { client });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    const err = caught as Error;
    expect(err.message).toBe(
      'dialect operation failed: addFunction("Foo") on "a.ts" — a value or import binding named "Foo" already ' +
        "exists; TypeScript forbids two value declarations sharing a name. Rename or remove the existing one, " +
        "or edit it with .modify()."
    );
    expect(err.cause).toBeUndefined();
  });

  it("an existing NAMESPACE declaration collides too — the getModule conjunct in addDeclaration", async () => {
    const { client } = makeSpyClient({ "a.ts": "namespace Foo {}\n" });

    const run = defineFactory<void>(async () => {
      await ts.find("a.ts").addVariable("Foo", "1");
    });

    let caught: unknown;
    try {
      await run(undefined, { client });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    const err = caught as Error;
    expect(err.message).toBe(
      'dialect operation failed: addVariable("Foo") on "a.ts" — a value or import binding named "Foo" already ' +
        "exists; TypeScript forbids two value declarations sharing a name. Rename or remove the existing one, " +
        "or edit it with .modify()."
    );
    expect(err.cause).toBeUndefined();
  });
});

type Handle = ReturnType<typeof ts.find>;

async function runOn(seed: string, apply: (handle: Handle) => PromiseLike<unknown>) {
  const { client, emitted } = makeSpyClient({ "a.ts": seed });
  let caught: unknown;
  try {
    await defineFactory<void>(async () => {
      await apply(ts.find("a.ts"));
    })(undefined, { client });
  } catch (err) {
    caught = err;
  }
  return { caught, modifies: collectModifies(emitted), content: await client.read("a.ts") };
}

describe("a declaration identical to the one already there (A-68)", () => {
  for (const [op, seed, apply] of [
    ["addFunction", "export function foo(): void {}\n", (h: Handle) => h.addFunction("foo", "(): void {}", { export: true })],
    ["addVariable", "const counter = 0;\n", (h: Handle) => h.addVariable("counter", "0")],
    ["addClass", "export class Point {\n  x = 0;\n}\n", (h: Handle) => h.addClass("Point", "  x = 0;", { export: true })],
    ["addVariable, ignoring spacing, comments and the file's semicolon style", "// count\nconst  counter=0\n", (h: Handle) => h.addVariable("counter", "0")],
  ] as const) {
    it(`${op} leaves the file as it is`, async () => {
      const { caught, modifies, content } = await runOn(seed, apply);
      expect(caught).toBeUndefined();
      expect(modifies).toHaveLength(0);
      expect(content).toBe(seed);
    });
  }

  it("addVariable leaves a single-quoted declaration as it is", async () => {
    const seed = "const label = 'x';\n";
    const { caught, modifies, content } = await runOn(seed, (h) => h.addVariable("label", '"x"'));
    expect(caught).toBeUndefined();
    expect(modifies).toHaveLength(0);
    expect(content).toBe(seed);
  });

  it("addVariable still rejects a different string value", async () => {
    const seed = "const label = 'x';\n";
    const { caught, modifies } = await runOn(seed, (h) => h.addVariable("label", '"y"'));
    expect((caught as Error).message).toContain("already exists");
    expect(modifies).toHaveLength(0);
  });

  for (const [what, seed, apply] of [
    ["another body", "export function foo(): void {}\n", (h: Handle) => h.addFunction("foo", "(): number { return 1; }", { export: true })],
    ["another export modifier", "function foo(): void {}\n", (h: Handle) => h.addFunction("foo", "(): void {}", { export: true })],
    ["another kind", "let counter = 0;\n", (h: Handle) => h.addVariable("counter", "0")],
  ] as const) {
    it(`still rejects a declaration of that name with ${what}`, async () => {
      const { caught, modifies, content } = await runOn(seed, apply);
      expect((caught as Error).message).toContain("already exists");
      expect(modifies).toHaveLength(0);
      expect(content).toBe(seed);
    });
  }
});

/**
 * KIT-03: DirectiveFactory.create — pure, ADR-0013 shapes, template unrendered.
 */
import { describe, it, expect } from "bun:test";
import { DirectiveFactory } from "../../src/bounded-contexts/authoring/domain/services/directive-factory.ts";

describe("DirectiveFactory.create", () => {
  it("returns a directive with op:create and the exact provided fields", () => {
    const factory = new DirectiveFactory();
    const directive = factory.create({
      pathTemplate: "src/{= name =}.ts",
      template: "export const {= name =} = 1;",
      options: { name: "foo" },
    });

    expect(directive).toEqual({
      op: "create",
      create: {
        pathTemplate: "src/{= name =}.ts",
        template: "export const {= name =} = 1;",
        options: { name: "foo" },
      },
    });
  });

  it("passes template bytes through unrendered — DSL syntax is preserved verbatim", () => {
    const factory = new DirectiveFactory();
    const template = "<% for (const m of methods) { %>{= m.name =}()<% } %>";
    const directive = factory.create({
      pathTemplate: "out.ts",
      template,
      options: { methods: [{ name: "load" }] },
    });

    expect(directive.op).toEqual("create");
    if (directive.op === "create") {
      expect(directive.create.template).toEqual(template);
    }
  });

  it("includes conflict when provided", () => {
    const factory = new DirectiveFactory();
    const directive = factory.create({
      pathTemplate: "a.ts",
      template: "",
      options: {},
      conflict: "overwrite",
    });

    if (directive.op === "create") {
      expect(directive.create.conflict).toEqual("overwrite");
    }
  });

  it("omits conflict key when not provided", () => {
    const factory = new DirectiveFactory();
    const directive = factory.create({ pathTemplate: "a.ts", template: "", options: {} });

    if (directive.op === "create") {
      expect("conflict" in directive.create).toEqual(false);
    }
  });
});

describe("DirectiveFactory.move (REQ-KIT-03.1 — conflict threading)", () => {
  it("threads conflict overwrite from MoveArgs to the wire directive", () => {
    const factory = new DirectiveFactory();
    const directive = factory.move({ path: "src/foo.ts", toDir: "lib", conflict: "overwrite" });

    expect(directive).toEqual({
      op: "move",
      move: { path: "src/foo.ts", toDir: "lib", conflict: "overwrite" },
    });
  });

  it("omits conflict key when not provided (REQ-KIT-03.3)", () => {
    const factory = new DirectiveFactory();
    const directive = factory.move({ path: "src/foo.ts", toDir: "lib" });

    if (directive.op === "move") {
      expect("conflict" in directive.move).toEqual(false);
    }
  });
});

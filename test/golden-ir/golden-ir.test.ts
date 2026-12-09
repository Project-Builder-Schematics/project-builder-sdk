/**
 * GIR-01 / KIT-03: Golden-IR — each DirectiveFactory op deep-equals a hand-written fixture.
 * Exact keys, no extras. `create` proves template is byte-identical (unrendered DSL survives verbatim).
 * `remove` asserts op:"delete" (author verb ≠ wire op — ADR-0013 vocabulary).
 * `copy` is shape-only; no apply logic.
 */
import { describe, it, expect } from "bun:test";
import { DirectiveFactory } from "../../src/bounded-contexts/authoring/domain/services/directive-factory.ts";
import type { Directive } from "../../src/bounded-contexts/authoring/domain/valueobjects/wire.ts";
import {
  GOLDEN_CREATE,
  GOLDEN_MODIFY,
  GOLDEN_DELETE,
  GOLDEN_RENAME,
  GOLDEN_MOVE,
  GOLDEN_MOVE_OVERWRITE,
  GOLDEN_COPY,
} from "./fixtures.ts";

const factory = new DirectiveFactory();

describe("DirectiveFactory golden-IR", () => {
  it("create — exact keys, template byte-identical (DSL syntax unrendered); composite options stay native at the wire boundary (REQ-TOE-01.1)", () => {
    const directive = factory.create({
      pathTemplate: GOLDEN_CREATE.create.pathTemplate,
      template: GOLDEN_CREATE.create.template,
      options: { name: "userProfile", methods: [{ name: "load" }, { name: "save" }] },
    });
    expect(directive).toEqual(GOLDEN_CREATE);
  });

  it("modify — exact keys { op:\"modify\", modify:{ path, content } }", () => {
    const directive = factory.modify({
      path: GOLDEN_MODIFY.modify.path,
      content: GOLDEN_MODIFY.modify.content,
    });
    expect(directive).toEqual(GOLDEN_MODIFY);
  });

  it("remove — author verb maps to wire op:\"delete\" (ADR-0013 vocabulary)", () => {
    const directive = factory.remove({ path: GOLDEN_DELETE.delete.path });
    expect(directive).toEqual(GOLDEN_DELETE);
  });

  it("rename — exact keys { op:\"rename\", rename:{ path, newName } }", () => {
    const directive = factory.rename({
      path: GOLDEN_RENAME.rename.path,
      newName: GOLDEN_RENAME.rename.newName,
    });
    expect(directive).toEqual(GOLDEN_RENAME);
  });

  it("move — exact keys { op:\"move\", move:{ path, toDir } }", () => {
    const directive = factory.move({
      path: GOLDEN_MOVE.move.path,
      toDir: GOLDEN_MOVE.move.toDir,
    });
    expect(directive).toEqual(GOLDEN_MOVE);
  });

  it("move with conflict overwrite — exact keys { op:\"move\", move:{ path, toDir, conflict } } (ADR-0017 closure — new fixture)", () => {
    const directive = factory.move({
      path: GOLDEN_MOVE_OVERWRITE.move.path,
      toDir: GOLDEN_MOVE_OVERWRITE.move.toDir,
      conflict: "overwrite",
    });
    expect(directive).toEqual(GOLDEN_MOVE_OVERWRITE);
  });

  it("copy — shape-only { op:\"copy\", copy:{ from, to } } (apply deferred to vNext)", () => {
    const directive = factory.copy({
      from: GOLDEN_COPY.copy.from,
      to: GOLDEN_COPY.copy.to,
    });
    expect(directive).toEqual(GOLDEN_COPY);
  });
});

describe("DirectiveFactory optional conflict key — triangulation", () => {
  it("rename includes conflict overwrite when provided", () => {
    const directive = factory.rename({ path: "src/a.ts", newName: "b.ts", conflict: "overwrite" });
    expect(directive).toEqual({ op: "rename", rename: { path: "src/a.ts", newName: "b.ts", conflict: "overwrite" } });
  });

  it("rename omits conflict key when not provided", () => {
    const directive = factory.rename({ path: "src/a.ts", newName: "b.ts" });
    if (directive.op === "rename") {
      expect("conflict" in directive.rename).toEqual(false);
    }
  });

  it("copy includes conflict overwrite when provided", () => {
    const directive = factory.copy({ from: "a/icon.png", to: "b/icon.png", conflict: "overwrite" });
    expect(directive).toEqual({ op: "copy", copy: { from: "a/icon.png", to: "b/icon.png", conflict: "overwrite" } });
  });

  it("copy omits conflict key when not provided", () => {
    const directive = factory.copy({ from: "a/icon.png", to: "b/icon.png" });
    if (directive.op === "copy") {
      expect("conflict" in directive.copy).toEqual(false);
    }
  });

  it("move omits conflict key when not provided", () => {
    const directive = factory.move({ path: "src/a.ts", toDir: "lib/" });
    if (directive.op === "move") {
      expect("conflict" in directive.move).toEqual(false);
    }
  });

  it("create and copyIn include conflict keep-existing when provided", () => {
    expect(factory.create({ pathTemplate: "a.ts", template: "x", options: {}, conflict: "keep-existing" })).toEqual({
      op: "create",
      create: { pathTemplate: "a.ts", template: "x", options: {}, conflict: "keep-existing" },
    });
    expect(factory.copyIn({ from: "assets/a.png", to: "a.png", conflict: "keep-existing" })).toEqual({
      op: "copyIn",
      copyIn: { from: "assets/a.png", to: "a.png", conflict: "keep-existing" },
    });
  });

  it("create and copyIn omit the conflict key when not provided", () => {
    const create = factory.create({ pathTemplate: "a.ts", template: "x", options: {} });
    const copyIn = factory.copyIn({ from: "assets/a.png", to: "a.png" });
    expect("conflict" in (create as Extract<Directive, { op: "create" }>).create).toEqual(false);
    expect("conflict" in (copyIn as Extract<Directive, { op: "copyIn" }>).copyIn).toEqual(false);
  });

  it("the wire carries no force key on any directive", () => {
    const wire = JSON.stringify([
      factory.create({ pathTemplate: "a.ts", template: "x", options: {}, conflict: "overwrite" }),
      factory.rename({ path: "a.ts", newName: "b.ts", conflict: "overwrite" }),
      factory.move({ path: "a.ts", toDir: "lib", conflict: "overwrite" }),
      factory.copy({ from: "a.ts", to: "b.ts", conflict: "overwrite" }),
      factory.copyIn({ from: "a.ts", to: "b.ts", conflict: "overwrite" }),
    ]);
    expect(wire).not.toContain("force");
  });
});

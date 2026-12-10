import { describe, expect, it } from "bun:test";
import { AuthoringError } from "../../../../src/bounded-contexts/authoring/domain/valueobjects/authoring-error.ts";
import { TemplateRenderError } from "../../../../src/bounded-contexts/authoring/testing/template-render/index.ts";
import { runFactoryForTest } from "../../../../src/bounded-contexts/authoring/testing/harness/index.ts";
import { create } from "../../../../src/bounded-contexts/authoring/infrastructure/in/commons/index.ts";

const make = (path: string, template: string, options: Record<string, unknown> = {}) => () => {
  create(path, { template, options });
};

describe("runFactoryForTest render option (A-174)", () => {
  it("without render stores the template and the path as written", async () => {
    const result = await runFactoryForTest(make("src/{= .name | dasherize =}.ts", "{= .name | upper =}", { name: "Ab" }), {});
    expect(result.error).toBeUndefined();
    expect(result.tree.get("src/{= .name | dasherize =}.ts")).toBe("{= .name | upper =}");
  });

  it("with render renders the content and the path", async () => {
    const run = make("src/{= .name | dasherize =}.ts", "{= range .errors =}{= .code =};\n{= end =}", { name: "Line Errors", errors: [{ code: "A" }, { code: "B" }] });
    const result = await runFactoryForTest(run, {}, { render: true });
    expect(result.error).toBeUndefined();
    expect([...result.tree.keys()]).toEqual(["src/line-errors.ts"]);
    expect(result.tree.get("src/line-errors.ts")).toBe("A;\nB;\n");
  });

  it("with render an empty range renders nothing", async () => {
    const result = await runFactoryForTest(make("a.txt", "{= range .xs =}x{= end =}", { xs: [] }), {}, { render: true });
    expect(result.tree.get("a.txt")).toBe("");
  });

  it("rejects a missing key as unrepresentable content and names the key", async () => {
    const result = await runFactoryForTest(make("a.txt", "{= .name =}"), {}, { render: true });
    expect(result.error).toBeInstanceOf(AuthoringError);
    expect((result.error as AuthoringError).reason).toBe("unrepresentable-content");
    const cause = (result.error as AuthoringError).cause as TemplateRenderError;
    expect(cause).toBeInstanceOf(TemplateRenderError);
    expect([cause.kind, cause.field, cause.path, cause.detail.key]).toEqual(["render", "content", "a.txt", "name"]);
    expect(result.tree.size).toBe(0);
  });

  it("rejects a null that reaches the output", async () => {
    const result = await runFactoryForTest(make("a.txt", "{= .v =}", { v: null }), {}, { render: true });
    expect(((result.error as AuthoringError).cause as TemplateRenderError).kind).toBe("null-value");
  });

  it("rejects a pipe on a number", async () => {
    const result = await runFactoryForTest(make("a.txt", "{= .n | upper =}", { n: 3 }), {}, { render: true });
    const cause = (result.error as AuthoringError).cause as TemplateRenderError;
    expect([cause.kind, cause.detail.pipe, cause.detail.kind]).toEqual(["pipe-coercion", "upper", "number"]);
  });

  it("rejects a path that renders over its budget as changes-too-large", async () => {
    const result = await runFactoryForTest(make("{= .name =}", "x", { name: "a".repeat(1100) }), {}, { render: true });
    expect((result.error as AuthoringError).reason).toBe("changes-too-large");
    const cause = (result.error as AuthoringError).cause as TemplateRenderError;
    expect([cause.field, cause.detail.resource]).toEqual(["path", "path"]);
  });
});

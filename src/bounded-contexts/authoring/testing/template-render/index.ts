// The renderer of the test harness: the engine's template renderer ported to TypeScript. The render
// section of the conformance corpus holds the two equal; the engine is the authority, so a case on
// which they differ is a defect here.
import { TemplateRenderError } from "./errors.ts";
import { execute } from "./exec.ts";
import { parse } from "./parse.ts";
import { renderPathTemplate } from "./path.ts";

export { TemplateRenderError, type RenderRejectionDetail, type RenderRejectionKind } from "./errors.ts";

/** The largest template, in bytes, the renderer reads. */
export const MAX_TEMPLATE_BYTES = 1 << 20;
/** The largest output of one content render, in bytes. */
export const MAX_OUTPUT_BYTES = 10 << 20;
/** The largest rendered path, in bytes, that a wire `create` allows. */
export const MAX_PATH_BYTES = 1 << 10;

function checkSize(template: string): void {
  const size = Buffer.byteLength(template, "utf8");
  if (size > MAX_TEMPLATE_BYTES) {
    throw new TemplateRenderError("template-size", `templating: template size exceeded: ${size} > ${MAX_TEMPLATE_BYTES} bytes`);
  }
}

function render(template: string, data: Record<string, unknown>, limit: number, resource: "output" | "path"): string {
  checkSize(template);
  return execute(parse(template), data, limit <= 0 || limit > MAX_OUTPUT_BYTES ? MAX_OUTPUT_BYTES : limit, resource);
}

/**
 * Renders a content template as `builder execute` does: the delimiters are `{=` and `=}`, a key
 * the options lack and a `null` that reaches the output are errors, and the output is bounded.
 *
 * @example
 * renderTemplate("{= range .errors =}{= .code =};\n{= end =}", { errors: [{ code: "A" }] }); // "A;\n"
 */
export function renderTemplate(template: string, options: Record<string, unknown>): string {
  return render(template, options, MAX_OUTPUT_BYTES, "output");
}

/**
 * Renders a path template as the engine does (A-18, A-19): a token whose key is absent keeps its marker text.
 *
 * @example
 * renderPath("src/{= .name | dasherize =}.ts", { name: "UserProfile" }); // "src/user-profile.ts"
 */
export function renderPath(template: string, options: Record<string, unknown>, limit: number = MAX_PATH_BYTES): string {
  const bound = limit <= 0 || limit > MAX_OUTPUT_BYTES ? MAX_OUTPUT_BYTES : limit;
  return renderPathTemplate(template, options, bound, (text) => render(text, options, bound, "path"), checkSize);
}

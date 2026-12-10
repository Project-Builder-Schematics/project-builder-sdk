import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderPath, renderTemplate, TemplateRenderError, type RenderRejectionDetail, type RenderRejectionKind } from "../../testing/index.ts";
import { PROJECT_ROOT } from "./runner-process.ts";

/** What a case expects: the bytes, only their count when they are too many to list, or a rejection. */
export type RenderExpectation =
  | { readonly output: string }
  | { readonly outputBytes: number }
  | { readonly rejection: RenderRejectionKind; readonly detail?: RenderRejectionDetail };

/** One case of the render section of the conformance corpus (`conformance/render/cases.json`). */
export interface RenderCase {
  readonly name: string;
  readonly kind: "content" | "path";
  /** The template, or a text repeated: the template of a budget edge is too long to write out. */
  readonly template: string | { readonly repeat: string; readonly times: number };
  readonly options: Record<string, unknown>;
  readonly expect: RenderExpectation;
}

/** The renderer under check: the template and options of a case in, the bytes out, or a throw. */
export type CaseRenderer = (kase: RenderCase) => string;

export function loadRenderCases(): RenderCase[] {
  return (JSON.parse(readFileSync(join(PROJECT_ROOT, "conformance/render/cases.json"), "utf-8")) as { cases: RenderCase[] }).cases;
}

export const templateOf = (kase: RenderCase): string =>
  typeof kase.template === "string" ? kase.template : kase.template.repeat.repeat(kase.template.times);

export const sdkRenderer: CaseRenderer = (kase) =>
  kase.kind === "path" ? renderPath(templateOf(kase), kase.options) : renderTemplate(templateOf(kase), kase.options);

/**
 * Checks one case against a renderer. The engine is the authority, so a case the renderer
 * disagrees with is a defect of the renderer of the SDK, and the answer says so, naming the case.
 */
export function checkRenderCase(kase: RenderCase, render: CaseRenderer = sdkRenderer): string | undefined {
  const defect = (what: string): string => `render case "${kase.name}": a defect of the renderer of the SDK, which ${what}`;
  let output: string;
  try {
    output = render(kase);
  } catch (error) {
    if (!(error instanceof TemplateRenderError)) throw error;
    if (!("rejection" in kase.expect)) return defect(`rejects as "${error.kind}" (${error.message}) where the case expects bytes`);
    if (error.kind !== kase.expect.rejection) return defect(`rejects as "${error.kind}" where the case expects "${kase.expect.rejection}"`);
    for (const [key, want] of Object.entries(kase.expect.detail ?? {})) {
      const got = (error.detail as Record<string, unknown>)[key];
      if (got !== want) return defect(`names ${key} ${JSON.stringify(got)} where the case expects ${JSON.stringify(want)}`);
    }
    return undefined;
  }
  if ("rejection" in kase.expect) return defect(`renders ${JSON.stringify(output.slice(0, 80))} where the case expects the rejection "${kase.expect.rejection}"`);
  if ("outputBytes" in kase.expect) {
    const size = Buffer.byteLength(output, "utf8");
    return size === kase.expect.outputBytes ? undefined : defect(`renders ${size} bytes where the case expects ${kase.expect.outputBytes}`);
  }
  return output === kase.expect.output ? undefined : defect(`renders ${JSON.stringify(output)} where the case expects ${JSON.stringify(kase.expect.output)}`);
}

/** The kinds of rejection the engine's renderer gives, named as the conformance corpus names them. */
export type RenderRejectionKind =
  | "template-size"
  | "render"
  | "null-value"
  | "unknown-pipe"
  | "pipe-coercion"
  | "output-budget"
  | "path-component"
  | "unsupported";

/** What a rejection names beyond its kind; the engine's typed errors carry these and no more. */
export interface RenderRejectionDetail {
  readonly name?: string;
  readonly pipe?: string;
  readonly kind?: string;
  readonly resource?: "output" | "path";
  readonly rule?: string;
  readonly character?: string;
  /** The key a lookup missed. The engine's error names none; the port adds it to help the author. */
  readonly key?: string;
}

/** A template the renderer refuses. `unsupported` marks syntax the engine accepts and this port does not. */
export class TemplateRenderError extends Error {
  /** Set by the harness: which template of the `create` failed, and the path template of that `create`. */
  field?: "content" | "path";
  path?: string;

  constructor(
    readonly kind: RenderRejectionKind,
    message: string,
    readonly detail: RenderRejectionDetail = {}
  ) {
    super(message);
    this.name = "TemplateRenderError";
  }
}

export const reject = (message: string, detail?: RenderRejectionDetail): TemplateRenderError =>
  new TemplateRenderError("render", `templating: ${message}`, detail);

// m2-create-composition (composition, REQ-CFX-09): default export composes the
// schematic-lowered generated.txt (staged by the engine before spawn) with an in-place
// modify of the seeded existing.txt; createComposite
// (create-composite case, an ADR-0065 case-level factory override) authors this corpus's
// positive wire create — the corpus's ONE sanctioned quarantined create-authoring site, see
// DO-NOT-COPY below.
import { replaceContent, create } from "../../src/index.ts";

export default function m2CreateCompositionFactory(_input: Record<string, never>): void {
  replaceContent("existing.txt", "composed");
}

// DO-NOT-COPY: this is the corpus's ONE sanctioned wire `create` authoring site
// (REQ-CFX-02's sole exception), not a template for future fixtures.
// (a) authoring a `create()` call anywhere OUTSIDE this file's quarantined named-export
//     blocks violates the sanctioned-file quarantine invariant (REQ-CFX-02) and fails fit-40.
// (b) this is the corpus's one wire-create PROBE, not a demonstration of a general create flow.
// (c) do NOT imitate this pattern when authoring a new fixture.
// (d) it creates a path the workspace does not hold; a create onto an existing file is a
//     collision unless it declares a conflict strategy (E-4).
// (e) to author a new fixture, copy the default export's modify/delete/rename/move/copy/copyIn
//     pattern above instead.
// create-composite (REQ-CFX-09.4): the corpus's first POSITIVE wire create, quarantined
// in this file's second named-export block. Composite `tags` array option reaches the
// engine as a native array (REQ-TOE-01, ADR-0082) for the `range` below to render
// (docs/guides/create-templates.md).
export function createComposite(_input: Record<string, never>): void {
  create("create-composite.txt", { template: "composite: {= range .tags =}[{= . =}]{= end =}", options: { tags: ["x", "y"] } });
}

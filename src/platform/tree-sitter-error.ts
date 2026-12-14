import type { Node } from "web-tree-sitter";

/** A 1-based position in the source text. */
export interface SyntaxPosition {
  readonly line: number;
  readonly column: number;
}

/**
 * The start of the first node tree-sitter marks as ERROR or missing, in the order a preorder walk
 * meets them, or `undefined` when the tree holds none.
 */
export function firstSyntaxError(root: Node): SyntaxPosition | undefined {
  if (!root.hasError) return undefined;
  if (root.isError || root.isMissing) return { line: root.startPosition.row + 1, column: root.startPosition.column + 1 };
  for (const child of root.children) {
    const found = child === null ? undefined : firstSyntaxError(child);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * The error a tree-sitter dialect's `parse` throws for a file it refuses. The shared handle reads
 * `position` off it into the typed parse error. The position is not `line`/`column` on the error
 * itself: JavaScriptCore sets those to where the error was thrown.
 */
export function syntaxError(language: string, position: SyntaxPosition | undefined): Error {
  return Object.assign(new Error(`invalid ${language}`), position === undefined ? {} : { position });
}

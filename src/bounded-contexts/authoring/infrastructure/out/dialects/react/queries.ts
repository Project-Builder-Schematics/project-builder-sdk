import { Node, SyntaxKind, type SourceFile } from "ts-morph";
import { placeOf, readValue, type ReadValue } from "../typescript/queries.ts";

export type JsxAttributeEntry = { element: string; line: number; column: number; value?: ReadValue };

/** Every JSX attribute named `name`, on any element; spread attributes are not returned (A-144). */
export function jsxAttributes(ast: SourceFile, name: string): JsxAttributeEntry[] {
  const entries: JsxAttributeEntry[] = [];
  for (const attribute of ast.getDescendantsOfKind(SyntaxKind.JsxAttribute)) {
    if (attribute.getNameNode().getText() !== name) continue;
    const owner = attribute.getParent().getParent();
    if (!Node.isJsxOpeningElement(owner) && !Node.isJsxSelfClosingElement(owner)) continue;
    const initializer = attribute.getInitializer();
    const expression = Node.isJsxExpression(initializer) ? initializer.getExpression() : initializer;
    entries.push({
      element: owner.getTagNameNode().getText(),
      ...placeOf(attribute),
      ...(expression !== undefined && { value: readValue(expression) }),
    });
  }
  return entries;
}

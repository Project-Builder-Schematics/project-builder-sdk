import { Node, SyntaxKind, type Expression, type SourceFile } from "ts-morph";
import { unwrap } from "./array-element.ts";

export type ReadProperty = { name: string; text: string; constant: boolean; value?: string | number };
export type ReadValue = Omit<ReadProperty, "name"> & { properties?: ReadProperty[]; spread?: boolean };
export type CallEntry = { callee: string; line: number; column: number; args: ReadValue[] };
export type AssignmentEntry = { target: string; operator: string; line: number; column: number; value: ReadValue };
export type ImportBinding = { kind: "default" | "namespace" | "named"; name: string; local: string };
export type ImportEntry = { from: string; typeOnly: boolean; line: number; column: number; bindings: ImportBinding[] };

// Keyed by the compiler tree, which an edit replaces, so the scan never outlives the text it read.
const assignedCache = new WeakMap<object, Set<unknown>>();

// One scan per tree: scanning once per declaration made a query quadratic in large files.
function assignedSymbols(file: SourceFile): Set<unknown> {
  const cached = assignedCache.get(file.compilerNode);
  if (cached !== undefined) return cached;
  const assigned = new Set<unknown>();
  for (const binary of file.getDescendantsOfKind(SyntaxKind.BinaryExpression)) {
    const kind = binary.getOperatorToken().getKind();
    const left = binary.getLeft();
    if (kind >= SyntaxKind.FirstAssignment && kind <= SyntaxKind.LastAssignment && Node.isIdentifier(left)) {
      const symbol = left.getSymbol();
      if (symbol !== undefined) assigned.add(symbol.compilerSymbol);
    }
  }
  assignedCache.set(file.compilerNode, assigned);
  return assigned;
}

function reassigned(declaration: Node): boolean {
  const symbol = declaration.getSymbol();
  return symbol !== undefined && assignedSymbols(declaration.getSourceFile()).has(symbol.compilerSymbol);
}

// A shorthand property's name identifier names the property symbol; the variable it reads is the value symbol.
function symbolOf(identifier: Node) {
  const parent = identifier.getParent();
  return Node.isShorthandPropertyAssignment(parent) && parent.getNameNode() === identifier ? parent.getValueSymbol() : identifier.getSymbol();
}

/** Follows parentheses, casts, `!` and same-file variables that hold one value to what they wrap (A-140). */
export function resolve(node: Node, followed: Set<Node> = new Set()): Node {
  if (
    Node.isParenthesizedExpression(node) ||
    Node.isAsExpression(node) ||
    Node.isTypeAssertion(node) ||
    Node.isSatisfiesExpression(node) ||
    Node.isNonNullExpression(node)
  ) {
    return resolve(node.getExpression(), followed);
  }
  if (!Node.isIdentifier(node)) return node;
  for (const declaration of symbolOf(node)?.getDeclarations() ?? []) {
    if (!Node.isVariableDeclaration(declaration)) continue;
    const initializer = declaration.getInitializer();
    const statement = declaration.getVariableStatement();
    if (initializer === undefined || statement === undefined || followed.has(initializer)) continue;
    if (statement.getDeclarationKind() === "const" || !reassigned(declaration)) {
      followed.add(initializer);
      return resolve(initializer, followed);
    }
  }
  return node;
}

function literalValue(node: Node): string | number | undefined {
  if (Node.isStringLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node)) return node.getLiteralValue();
  if (Node.isNumericLiteral(node)) return node.getLiteralValue();
  return undefined;
}

function propertyInitializer(object: Node, name: string): Node | undefined {
  if (!Node.isObjectLiteralExpression(object)) return undefined;
  const property = object.getProperty(name);
  if (Node.isPropertyAssignment(property)) return property.getInitializer();
  if (Node.isShorthandPropertyAssignment(property)) return property.getNameNode();
  return undefined;
}

// `seen` holds the resolved values being expanded, so a value that leads back to itself is not constant.
function isConstant(node: Node, seen: Set<Node>): boolean {
  const value = resolve(node);
  if (seen.has(value)) return false;
  seen.add(value);
  try {
    if (literalValue(value) !== undefined) return true;
    if (Node.isTemplateExpression(value)) return value.getTemplateSpans().every((span) => isConstant(span.getExpression(), seen));
    if (Node.isBinaryExpression(value) && value.getOperatorToken().getKind() === SyntaxKind.PlusToken) {
      return isConstant(value.getLeft(), seen) && isConstant(value.getRight(), seen);
    }
    if (Node.isPropertyAccessExpression(value)) {
      const initializer = propertyInitializer(resolve(value.getExpression()), value.getName());
      return initializer !== undefined && isConstant(initializer, seen);
    }
    return false;
  } finally {
    seen.delete(value);
  }
}

function describe(node: Node): Omit<ReadProperty, "name"> {
  const value = literalValue(resolve(node));
  return { text: node.getText(), constant: isConstant(node, new Set()), ...(value !== undefined && { value }) };
}

function propertyName(name: Node): string | undefined {
  if (Node.isIdentifier(name)) return name.getText();
  if (Node.isStringLiteral(name)) return name.getLiteralValue();
  return undefined;
}

/** The read value of an expression: its text, whether it is constant, and what it resolves to (A-139). */
export function readValue(node: Node): ReadValue {
  const resolved = resolve(node);
  const base = describe(node);
  if (!Node.isObjectLiteralExpression(resolved)) return base;
  const properties: ReadProperty[] = [];
  for (const property of resolved.getProperties()) {
    if (Node.isPropertyAssignment(property)) {
      const name = propertyName(property.getNameNode());
      const initializer = property.getInitializer();
      if (name !== undefined && initializer !== undefined) properties.push({ name, ...describe(initializer) });
    } else if (Node.isShorthandPropertyAssignment(property)) {
      properties.push({ name: property.getName(), ...describe(property.getNameNode()) });
    }
  }
  return { ...base, properties, spread: resolved.getProperties().some((property) => Node.isSpreadAssignment(property)) };
}

const lineStartsCache = new WeakMap<object, number[]>();

// Only "\n" ends a line, as in ts-morph's getLineAndColumnAtPos, which scans the text from the
// start on every call; the compiler's own line map also breaks on a lone "\r".
function lineStarts(file: SourceFile): number[] {
  const cached = lineStartsCache.get(file.compilerNode);
  if (cached !== undefined) return cached;
  const text = file.compilerNode.text;
  const starts = [0];
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) starts.push(at + 1);
  lineStartsCache.set(file.compilerNode, starts);
  return starts;
}

export function placeOf(node: Node): { line: number; column: number } {
  const starts = lineStarts(node.getSourceFile());
  const position = node.getStart();
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (starts[middle]! <= position) low = middle;
    else high = middle - 1;
  }
  return { line: low + 1, column: position - starts[low]! + 1 };
}

export type PlacedValue = ReadValue & { line: number; column: number };

/** A read value together with the place of the node it was read from. */
export function placedValue(node: Node): PlacedValue {
  return { ...readValue(node), ...placeOf(node) };
}

/** The value of the property `name` of an object literal; a shorthand property is its name. */
export function propertyValue(object: Node | undefined, name: string): Node | undefined {
  if (!Node.isObjectLiteralExpression(object)) return undefined;
  const property = object.getProperty(name);
  if (Node.isPropertyAssignment(property)) return property.getInitializer();
  if (Node.isShorthandPropertyAssignment(property)) return property.getNameNode();
  return undefined;
}

/** The elements of the array literal held by property `name` of an object literal; `[]` when there is none. */
export function listElements(object: Node | undefined, name: string): PlacedValue[] {
  const value = propertyValue(object, name);
  const list = value === undefined ? undefined : unwrap(value as Expression);
  return Node.isArrayLiteralExpression(list) ? list.getElements().map(placedValue) : [];
}

/** Every call and `new` expression whose callee is written as `callee`, or every one when omitted (A-141). */
export function calls(ast: SourceFile, callee?: string): CallEntry[] {
  const entries: CallEntry[] = [];
  ast.forEachDescendant((node) => {
    if (!Node.isCallExpression(node) && !Node.isNewExpression(node)) return;
    const text = node.getExpression().getText();
    if (callee !== undefined && text !== callee) return;
    entries.push({ callee: text, ...placeOf(node), args: node.getArguments().map(readValue) });
  });
  return entries;
}

/** Every assignment whose left side is a property access named `property` (A-142). */
export function assignments(ast: SourceFile, property: string): AssignmentEntry[] {
  const entries: AssignmentEntry[] = [];
  ast.forEachDescendant((node) => {
    if (!Node.isBinaryExpression(node)) return;
    const kind = node.getOperatorToken().getKind();
    const left = node.getLeft();
    if (kind < SyntaxKind.FirstAssignment || kind > SyntaxKind.LastAssignment) return;
    if (!Node.isPropertyAccessExpression(left) || left.getName() !== property) return;
    entries.push({
      target: left.getText(),
      operator: node.getOperatorToken().getText(),
      ...placeOf(node),
      value: readValue(node.getRight()),
    });
  });
  return entries;
}

/** Every import declaration with the module it loads and the names it binds (A-143). */
export function getImports(ast: SourceFile): ImportEntry[] {
  return ast.getDescendantsOfKind(SyntaxKind.ImportDeclaration).map((declaration) => {
    const bindings: ImportBinding[] = [];
    const defaultImport = declaration.getDefaultImport();
    if (defaultImport !== undefined) bindings.push({ kind: "default", name: "default", local: defaultImport.getText() });
    const namespaceImport = declaration.getNamespaceImport();
    if (namespaceImport !== undefined) bindings.push({ kind: "namespace", name: "*", local: namespaceImport.getText() });
    for (const specifier of declaration.getNamedImports()) {
      bindings.push({ kind: "named", name: specifier.getName(), local: specifier.getAliasNode()?.getText() ?? specifier.getName() });
    }
    return {
      from: declaration.getModuleSpecifierValue(),
      typeOnly: declaration.isTypeOnly(),
      ...placeOf(declaration),
      bindings,
    };
  });
}

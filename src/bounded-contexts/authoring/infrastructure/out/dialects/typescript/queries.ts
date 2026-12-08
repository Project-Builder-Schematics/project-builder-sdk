import { Node, SyntaxKind, type Expression, type SourceFile, type VariableDeclaration } from "ts-morph";
import { unwrap } from "./array-element.ts";

export type ReadProperty = { name: string; text: string; constant: boolean; value?: string | number };
export type ReadValue = Omit<ReadProperty, "name"> & { properties?: ReadProperty[]; spread?: boolean };
export type CallEntry = { callee: string; line: number; column: number; args: ReadValue[] };
export type AssignmentEntry = { target: string; operator: string; line: number; column: number; value: ReadValue };
export type ImportBinding = { kind: "default" | "namespace" | "named"; name: string; local: string };
export type ImportEntry = { from: string; typeOnly: boolean; line: number; column: number; bindings: ImportBinding[] };

type Names = Map<string, Node[]>;
type Scopes = { full: Map<Node, Names>; parameters: Map<Node, Names> };

// Keyed by the compiler tree, which an edit replaces, so a scan never outlives the text it read.
const scopesCache = new WeakMap<object, Scopes>();
const assignedCache = new WeakMap<object, Set<Node[]>>();

const FUNCTION_SCOPES = new Set<SyntaxKind>([
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.FunctionExpression,
  SyntaxKind.ArrowFunction,
  SyntaxKind.MethodDeclaration,
  SyntaxKind.Constructor,
  SyntaxKind.GetAccessor,
  SyntaxKind.SetAccessor,
  SyntaxKind.ClassStaticBlockDeclaration,
]);
// Statements a `var` can hide in; a function or class body is its own scope and is not entered.
const VAR_CARRIERS = new Set<SyntaxKind>([
  SyntaxKind.Block,
  SyntaxKind.IfStatement,
  SyntaxKind.ForStatement,
  SyntaxKind.ForInStatement,
  SyntaxKind.ForOfStatement,
  SyntaxKind.WhileStatement,
  SyntaxKind.DoStatement,
  SyntaxKind.TryStatement,
  SyntaxKind.CatchClause,
  SyntaxKind.SwitchStatement,
  SyntaxKind.CaseBlock,
  SyntaxKind.CaseClause,
  SyntaxKind.DefaultClause,
  SyntaxKind.LabeledStatement,
  SyntaxKind.WithStatement,
  SyntaxKind.VariableStatement,
  SyntaxKind.VariableDeclarationList,
]);

function declare(names: Names, name: string, declaration: Node): void {
  const list = names.get(name);
  if (list === undefined) names.set(name, [declaration]);
  else list.push(declaration);
}

function declareBinding(names: Names, binding: Node, declaration: Node): void {
  if (Node.isIdentifier(binding)) declare(names, binding.getText(), declaration);
  else if (Node.isObjectBindingPattern(binding) || Node.isArrayBindingPattern(binding)) {
    for (const element of binding.getElements()) if (Node.isBindingElement(element)) declareBinding(names, element.getNameNode(), element);
  }
}

function declareVariables(names: Names, list: Node, blockScoped: boolean): void {
  if (!Node.isVariableDeclarationList(list) || (list.getDeclarationKind() === "var") === blockScoped) return;
  for (const declaration of list.getDeclarations()) declareBinding(names, declaration.getNameNode(), declaration);
}

function declareVars(names: Names, node: Node): void {
  node.forEachChild((child) => {
    if (!VAR_CARRIERS.has(child.getKind())) return;
    declareVariables(names, child, false);
    declareVars(names, child);
  });
}

function declareStatements(names: Names, statements: Node[]): void {
  for (const statement of statements) {
    if (Node.isVariableStatement(statement)) declareVariables(names, statement.getDeclarationList(), true);
    else if (Node.isFunctionDeclaration(statement) || Node.isClassDeclaration(statement) || Node.isEnumDeclaration(statement)) {
      const name = statement.getName();
      if (name !== undefined) declare(names, name, statement);
    } else if (Node.isModuleDeclaration(statement)) declare(names, statement.getName(), statement);
    else if (Node.isImportEqualsDeclaration(statement)) declare(names, statement.getName(), statement);
    else if (Node.isImportDeclaration(statement)) {
      const clause = statement.getImportClause();
      const bound = [clause?.getDefaultImport(), clause?.getNamespaceImport()];
      for (const binding of bound) if (binding !== undefined) declare(names, binding.getText(), statement);
      for (const specifier of clause?.getNamedImports() ?? []) declare(names, (specifier.getAliasNode() ?? specifier.getNameNode()).getText(), statement);
    }
  }
}

// What a scope node declares for code inside it, or undefined when the node is not a scope.
// `parametersOnly` is for code written in a parameter list, which cannot see the body's declarations.
function declaredIn(scope: Node, parametersOnly: boolean): Names | undefined {
  const kind = scope.getKind();
  const names: Names = new Map();
  if (Node.isSourceFile(scope) || Node.isModuleBlock(scope)) {
    declareStatements(names, scope.getStatements());
    declareVars(names, scope);
  } else if (Node.isBlock(scope)) declareStatements(names, scope.getStatements());
  else if (Node.isCaseBlock(scope)) declareStatements(names, scope.getClauses().flatMap((clause) => clause.getStatements()));
  else if (Node.isForStatement(scope)) {
    const initializer = scope.getInitializer();
    if (initializer !== undefined) declareVariables(names, initializer, true);
  } else if (Node.isForInStatement(scope) || Node.isForOfStatement(scope)) declareVariables(names, scope.getInitializer(), true);
  else if (Node.isCatchClause(scope)) {
    const variable = scope.getVariableDeclaration();
    if (variable !== undefined) declareBinding(names, variable.getNameNode(), variable);
  } else if (Node.isClassDeclaration(scope) || Node.isClassExpression(scope)) {
    const name = scope.getName();
    if (name !== undefined) declare(names, name, scope);
  } else if (Node.isEnumDeclaration(scope)) {
    for (const member of scope.getMembers()) declare(names, member.getName(), member);
  } else if (FUNCTION_SCOPES.has(kind)) {
    const fn = scope as Node & { getParameters(): Node[]; getBody?(): Node | undefined };
    if (Node.isFunctionExpression(scope)) {
      const name = scope.getName();
      if (name !== undefined) declare(names, name, scope);
    }
    for (const parameter of fn.getParameters()) {
      if (Node.isParameterDeclaration(parameter)) declareBinding(names, parameter.getNameNode(), parameter);
    }
    const body = fn.getBody?.();
    if (!parametersOnly && body !== undefined && Node.isBlock(body)) declareVars(names, body);
  } else return undefined;
  return names;
}

function scopesOf(file: SourceFile): Scopes {
  let scopes = scopesCache.get(file.compilerNode);
  if (scopes === undefined) {
    scopes = { full: new Map(), parameters: new Map() };
    scopesCache.set(file.compilerNode, scopes);
  }
  return scopes;
}

function namesIn(scope: Node, from: Node, scopes: Scopes): Names | undefined {
  if (FUNCTION_SCOPES.has(scope.getKind()) && (Node.isComputedPropertyName(from) || Node.isDecorator(from))) return undefined;
  const parametersOnly = FUNCTION_SCOPES.has(scope.getKind()) && Node.isParameterDeclaration(from);
  const cache = parametersOnly ? scopes.parameters : scopes.full;
  let names = cache.get(scope);
  if (names === undefined) {
    names = declaredIn(scope, parametersOnly) ?? new Map();
    cache.set(scope, names);
  }
  return names;
}

/**
 * The declarations the name of an identifier read refers to, found through the lexical scopes
 * around it instead of the type checker, which builds a program per file. The same list (by
 * identity) is returned for every read of one name. Undefined when no scope of the file declares it.
 */
function declarationsOf(identifier: Node): Node[] | undefined {
  const parent = identifier.getParent();
  if (
    (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === identifier) ||
    (Node.isPropertyAssignment(parent) && parent.getNameNode() === identifier)
  ) {
    return undefined;
  }
  const scopes = scopesOf(identifier.getSourceFile());
  const name = identifier.getText();
  let from: Node = identifier;
  for (let scope = parent; scope !== undefined; from = scope, scope = scope.getParent()) {
    const found = namesIn(scope, from, scopes)?.get(name);
    if (found !== undefined) return found;
  }
  return undefined;
}

// One scan per tree: scanning once per declaration made a query quadratic in large files.
function assignedDeclarations(file: SourceFile): Set<Node[]> {
  const cached = assignedCache.get(file.compilerNode);
  if (cached !== undefined) return cached;
  const assigned = new Set<Node[]>();
  for (const binary of file.getDescendantsOfKind(SyntaxKind.BinaryExpression)) {
    const kind = binary.getOperatorToken().getKind();
    const left = binary.getLeft();
    if (kind >= SyntaxKind.FirstAssignment && kind <= SyntaxKind.LastAssignment && Node.isIdentifier(left)) {
      const declarations = declarationsOf(left);
      if (declarations !== undefined) assigned.add(declarations);
    }
  }
  assignedCache.set(file.compilerNode, assigned);
  return assigned;
}

function reassigned(declaration: VariableDeclaration): boolean {
  const declarations = declarationsOf(declaration.getNameNode());
  return declarations !== undefined && assignedDeclarations(declaration.getSourceFile()).has(declarations);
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
  for (const declaration of declarationsOf(node) ?? []) {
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

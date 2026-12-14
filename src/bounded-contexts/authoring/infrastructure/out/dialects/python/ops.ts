import type { Node } from "web-tree-sitter";
import { dialectError } from "../../../../domain/valueobjects/dialect-error.ts";
import { isValidPython, withTree, type PythonDocument } from "./ast.ts";
import { assertBase, assertFunction, assertIdentifier, assertMember, assertModule, assertOptions, assertTarget, compact, isIdentifier } from "./names.ts";
import { decoratorsOf, definitionsIn, parameterSlots } from "./queries.ts";

export interface ImportOptions {
  /** Writes `from module import name` instead of `import module`. */
  name?: string;
  /** Adds `as alias` to the import. */
  alias?: string;
}

export interface ParameterOptions {
  /** The annotation of the parameter, as source that parses as one expression. */
  type?: string;
  /** The default value of the parameter, as source that parses as one expression. */
  default?: string;
  /** `"end"` (the default) or `"before:<name>"`, a parameter of the function. */
  position?: string;
}

export interface BaseClassOptions {
  /** The module that defines the base: the op also imports the first name of the base from it. */
  from?: string;
}

const IMPORTS: ReadonlySet<string> = new Set(["import_statement", "import_from_statement", "future_import_statement"]);
const CLASSES: ReadonlySet<string> = new Set(["class_definition"]);
const FUNCTIONS: ReadonlySet<string> = new Set(["function_definition"]);

const lineEnding = (text: string): string => (text.includes("\r\n") ? "\r\n" : "\n");

const splice = (text: string, at: number, end: number, insert: string): string => text.slice(0, at) + insert + text.slice(end);

const lineStart = (text: string, index: number): number => text.lastIndexOf("\n", index - 1) + 1;

/** The whitespace that starts the line holding `index`. */
const indentAt = (text: string, index: number): string => /^[ \t]*/.exec(text.slice(lineStart(text, index)))![0];

/** Whether only whitespace precedes `node` on its line. */
const startsLine = (text: string, node: Node): boolean => /^[ \t\f]*$/.test(text.slice(lineStart(text, node.startIndex), node.startIndex));

/** Where code inserted after `index` goes: past a comment that ends the line, so the comment stays with it. */
function endOf(text: string, index: number): number {
  const newline = text.indexOf("\n", index);
  const rest = text.slice(index, newline === -1 ? text.length : newline).replace(/\r$/, "");
  return /^\s*#.*$/.test(rest) ? index + rest.length : index;
}

const statementsOf = (container: Node): Node[] => container.namedChildren.filter((child) => child.type !== "comment");

/**
 * The indentation unit of the file: the step from the first block header to its first statement
 * on a line of its own, four spaces when the file has none.
 */
function indentUnit(text: string, root: Node): string {
  for (const block of root.descendantsOfType("block")) {
    const first = statementsOf(block!)[0];
    if (first === undefined || !startsLine(text, first)) continue;
    const outer = indentAt(text, block!.parent!.startIndex);
    const inner = indentAt(text, first.startIndex);
    if (inner.startsWith(outer) && inner.length > outer.length) return inner.slice(outer.length);
  }
  return "    ";
}

/**
 * Writes `code` at `indent`: each line keeps its indentation relative to the first, and a line
 * inside a multi-line string keeps its bytes, since its indentation is part of the string.
 */
function indentCode(code: string, indent: string, eol: string): string {
  const inString = withTree(code, (root) => root.descendantsOfType("string").map((node) => [node!.startIndex, node!.endIndex] as const));
  let offset = 0;
  return code
    .split("\n")
    .map((line, index) => {
      const at = offset;
      offset += line.length + 1;
      if (index > 0 && inString.some(([start, end]) => start < at && at < end)) return line;
      return line.trim() === "" ? "" : indent + line;
    })
    .join(eol);
}

/** Replaces the document's text with `next`, refusing a result that is not valid Python. */
function commit(ast: PythonDocument, op: string, next: string): void {
  if (next === ast.text) return;
  if (!isValidPython(next)) throw dialectError(`${op} — the edit would leave the file invalid Python; edit it with .modify()`);
  ast.text = next;
}

/** The one class named `className` at the top level of the module; none or several reject. */
function findClass(root: Node, op: string, className: string): Node {
  const matches = definitionsIn(root, CLASSES)
    .map(({ node }) => node)
    .filter((node) => node.childForFieldName("name")!.text === className);
  if (matches.length === 1) return matches[0]!;
  const why =
    matches.length === 0
      ? `no class named \`${className}\` is defined at the top level of the module`
      : `\`${className}\` names ${matches.length} classes at the top level of the module; edit them with .modify()`;
  throw dialectError(`${op}(${JSON.stringify(className)}) — ${why}`);
}

type Binding = { local: string; target: string };

/** The name a top-level import statement binds, and what it binds it to. */
function importBindings(statement: Node): Binding[] {
  const names = statement.childrenForFieldName("name").filter((child): child is Node => child !== null);
  const pair = (node: Node): [string, string | undefined] =>
    node.type === "aliased_import" ? [compact(node.childForFieldName("name")!.text), node.childForFieldName("alias")!.text] : [compact(node.text), undefined];
  if (statement.type === "import_statement") {
    return names.map((node) => {
      const [module, alias] = pair(node);
      // `import a.b` binds `a` to the package `a`, as `import a` does.
      return alias === undefined ? { local: module.split(".")[0]!, target: `package ${module.split(".")[0]}` } : { local: alias, target: `module ${module}` };
    });
  }
  const from = statement.type === "future_import_statement" ? "__future__" : compact(statement.childForFieldName("module_name")!.text);
  return names.map((node) => {
    const [name, alias] = pair(node);
    return { local: alias ?? name, target: `name ${from} ${name}` };
  });
}

/** The names bound by a top-level statement that is not an import: a definition or an assignment's targets. */
function definedNames(statement: Node): string[] {
  const definition = statement.type === "decorated_definition" ? statement.childForFieldName("definition") : statement;
  if (definition !== null && (definition.type === "function_definition" || definition.type === "class_definition")) {
    return [definition.childForFieldName("name")!.text];
  }
  if (statement.type !== "expression_statement") return [];
  return statement.namedChildren
    .filter((child) => child.type === "assignment" || child.type === "augmented_assignment")
    .flatMap((assignment) => {
      const left = assignment.childForFieldName("left");
      if (left === null) return [];
      return left.type === "identifier" ? [left.text] : left.descendantsOfType("identifier").map((node) => node!.text);
    });
}

/** The docstring of the module: a string expression as its first statement. */
function docstringOf(statements: Node[]): Node | undefined {
  const first = statements[0];
  return first?.type === "expression_statement" && first.namedChildCount === 1 && first.namedChild(0)!.type === "string" ? first : undefined;
}

/** The text after adding `statement` to the module, or the text unchanged when an import already binds the same. */
function planImport(text: string, op: string, module: string, options: ImportOptions): string {
  const name = options.name;
  const local = options.alias ?? name ?? module.split(".")[0]!;
  const target =
    name !== undefined ? `name ${module} ${name}` : options.alias !== undefined ? `module ${module}` : `package ${module.split(".")[0]}`;
  const imported = name === undefined ? module : name;
  const clause = options.alias === undefined ? imported : `${imported} as ${options.alias}`;
  const eol = lineEnding(text);

  return withTree(text, (root) => {
    const statements = statementsOf(root);
    const imports = statements.filter((statement) => IMPORTS.has(statement.type));
    const bound = imports.flatMap(importBindings).filter((binding) => binding.local === local);
    if (bound.some((binding) => binding.target !== target)) {
      throw dialectError(`${op}(${JSON.stringify(module)}) — \`${local}\` is already imported from elsewhere; add an alias`);
    }
    // `import a.b` binds `a` as `import a` does, but only an import of `a.b` itself loads `a.b`.
    const dotted = name === undefined && options.alias === undefined && module.includes(".");
    if (bound.length > 0 && (!dotted || imports.some((statement) => loadsModule(statement, module)))) return text;
    for (const statement of statements) {
      if (!IMPORTS.has(statement.type) && definedNames(statement).includes(local)) {
        throw dialectError(`${op}(${JSON.stringify(module)}) — \`${local}\` is already defined at the top level of the module; add an alias`);
      }
    }

    if (name !== undefined) {
      const merged = mergeInto(text, imports, module, clause, eol);
      if (merged !== undefined) return merged;
    }

    const line = name === undefined ? `import ${clause}` : `from ${module} import ${clause}`;
    if (module === "__future__") return placeFuture(text, statements, line, eol);
    const last = imports.at(-1);
    if (last !== undefined) {
      const at = endOf(text, last.endIndex);
      return splice(text, at, at, eol + line);
    }
    const docstring = docstringOf(statements);
    const first = statements.find((statement) => statement !== docstring);
    if (first !== undefined) {
      const at = lineStart(text, first.startIndex);
      return splice(text, at, at, line + eol + eol);
    }
    return appendLine(text, line, eol);
  });
}

/** Whether an `import` statement loads exactly `module` (with no alias). */
function loadsModule(statement: Node, module: string): boolean {
  if (statement.type !== "import_statement") return false;
  return statement
    .childrenForFieldName("name")
    .some((node) => node !== null && node.type === "dotted_name" && compact(node.text) === module);
}

/** Appends `clause` to the top-level `from module import ...` statement, if there is one without `*`. */
function mergeInto(text: string, imports: Node[], module: string, clause: string, eol: string): string | undefined {
  const statement = imports.find(
    (node) =>
      node.type === "import_from_statement" &&
      compact(node.childForFieldName("module_name")!.text) === module &&
      !node.namedChildren.some((child) => child.type === "wildcard_import")
  );
  if (statement === undefined) return undefined;
  const names = statement.childrenForFieldName("name").filter((child): child is Node => child !== null);
  const last = names.at(-1)!;
  const multiline = names[0]!.startPosition.row !== statement.startPosition.row && startsLine(text, last);
  if (!multiline) return splice(text, last.endIndex, last.endIndex, `, ${clause}`);
  const indent = indentAt(text, last.startIndex);
  const comma = /^[ \t]*,/.exec(text.slice(last.endIndex));
  if (comma !== null) {
    const at = last.endIndex + comma[0].length;
    return splice(text, at, at, `${eol}${indent}${clause},`);
  }
  return splice(text, last.endIndex, last.endIndex, `,${eol}${indent}${clause}`);
}

/** A `__future__` import goes after the docstring and the `__future__` imports, as Python requires. */
function placeFuture(text: string, statements: Node[], line: string, eol: string): string {
  const futures = statements.filter((statement) => statement.type === "future_import_statement");
  if (futures.length > 0) {
    const at = endOf(text, futures.at(-1)!.endIndex);
    return splice(text, at, at, eol + line);
  }
  const docstring = docstringOf(statements);
  const first = statements.find((statement) => statement !== docstring);
  if (first === undefined) return appendLine(text, line, eol);
  const at = lineStart(text, first.startIndex);
  return splice(text, at, at, line + eol + (IMPORTS.has(first.type) ? "" : eol));
}

/** Appends `line` as the file's last line, keeping a final newline when the file has one. */
function appendLine(text: string, line: string, eol: string): string {
  if (text === "") return line + eol;
  return text.endsWith("\n") ? text + line + eol : text + eol + line;
}

/**
 * Adds `import module`, or `from module import name` with `name`, and `as alias` with `alias`
 * (A-179). An import that binds the same name to the same thing changes nothing; a name the
 * module binds to something else rejects.
 */
export function addImport(ast: PythonDocument, module: string, options?: ImportOptions): void {
  const op = "addImport";
  const opts = assertOptions(op, options, ["name", "alias"]);
  assertModule(op, "module", module, opts.name !== undefined);
  if (opts.name !== undefined) assertIdentifier(op, "name", opts.name);
  if (opts.alias !== undefined) assertIdentifier(op, "alias", opts.alias);
  commit(ast, op, planImport(ast.text, op, module, opts as ImportOptions));
}

/**
 * Adds `base` to the bases of the class named `className`, before any keyword argument, once
 * (A-180). With `from`, also imports the first name of `base` from that module.
 */
export function addBaseClass(ast: PythonDocument, className: string, base: string, options?: BaseClassOptions): void {
  const op = "addBaseClass";
  assertIdentifier(op, "className", className);
  assertBase(op, "base", base);
  const opts = assertOptions(op, options, ["from"]);
  if (opts.from !== undefined) assertModule(op, "from", opts.from, true);
  const written = base.trim();
  let next = withTree(ast.text, (root) => {
    const node = findClass(root, op, className);
    const list = node.childForFieldName("superclasses");
    if (list === null) {
      const after = node.childForFieldName("type_parameters") ?? node.childForFieldName("name")!;
      return splice(ast.text, after.endIndex, after.endIndex, `(${written})`);
    }
    const entries = statementsOf(list);
    const positional = entries.filter((entry) => entry.type !== "keyword_argument" && entry.type !== "dictionary_splat");
    if (positional.some((entry) => compact(entry.text) === compact(written))) return ast.text;
    const eol = lineEnding(ast.text);
    const keyword = entries.find((entry) => entry.type === "keyword_argument" || entry.type === "dictionary_splat");
    const multiline = entries.length > 0 && entries.every((entry) => startsLine(ast.text, entry));
    if (keyword !== undefined) {
      const insert = multiline ? `${written},${eol}${indentAt(ast.text, keyword.startIndex)}` : `${written}, `;
      return splice(ast.text, keyword.startIndex, keyword.startIndex, insert);
    }
    const last = positional.at(-1);
    if (last === undefined) return splice(ast.text, list.startIndex + 1, list.startIndex + 1, written);
    if (!multiline) return splice(ast.text, last.endIndex, last.endIndex, `, ${written}`);
    const indent = indentAt(ast.text, last.startIndex);
    const comma = /^[ \t]*,/.exec(ast.text.slice(last.endIndex));
    if (comma !== null) {
      const at = last.endIndex + comma[0].length;
      return splice(ast.text, at, at, `${eol}${indent}${written},`);
    }
    return splice(ast.text, last.endIndex, last.endIndex, `,${eol}${indent}${written}`);
  });
  if (opts.from !== undefined) next = planImport(next, op, opts.from as string, { name: /^[A-Za-z_][A-Za-z0-9_]*/.exec(written)![0] });
  commit(ast, op, next);
}

/**
 * Appends one member to the body of the class named `className` (A-181), at the indentation of
 * the statements already there; a body written on the header line is opened first (A-177). A
 * member with the same text, ignoring whitespace, changes nothing.
 */
export function addMember(ast: PythonDocument, className: string, source: string): void {
  const op = "addMember";
  assertIdentifier(op, "className", className);
  const code = assertMember(op, "source", source);
  const eol = lineEnding(ast.text);
  const opened = withTree(ast.text, (root) => {
    const body = findClass(root, op, className).childForFieldName("body")!;
    const first = statementsOf(body)[0]!;
    if (startsLine(ast.text, first)) return ast.text;
    const header = indentAt(ast.text, body.parent!.startIndex);
    const colon = body.parent!.children.find((child) => child.type === ":")!;
    return splice(ast.text, colon.endIndex, first.startIndex, eol + header + indentUnit(ast.text, root));
  });
  const next = withTree(opened, (root) => {
    const statements = statementsOf(findClass(root, op, className).childForFieldName("body")!);
    if (statements.some((statement) => compact(statement.text) === compact(code))) return opened;
    const last = statements.at(-1)!;
    const indent = indentAt(opened, statements[0]!.startIndex);
    const previous = statements.at(-2);
    let blank: number;
    if (previous === undefined) blank = code.includes("\n") ? 1 : 0;
    else {
      const gap = opened.slice(endOf(opened, previous.endIndex), lineStart(opened, last.startIndex)).split("\n").slice(1, -1);
      blank = gap.filter((line) => line.trim() === "").length;
    }
    const at = endOf(opened, last.endIndex);
    return splice(opened, at, at, eol.repeat(blank + 1) + indentCode(code, indent, eol));
  });
  commit(ast, op, next);
}

/**
 * Appends one function to the end of the module after one blank line, keeping the final newline
 * of the file (A-217). A function of the module with the same name and the same text, ignoring
 * whitespace, changes nothing; one with the same name and another text rejects.
 */
export function addFunction(ast: PythonDocument, source: string): void {
  const op = "addFunction";
  const { code, name, text } = assertFunction(op, "source", source);
  const eol = lineEnding(ast.text);
  const next = withTree(ast.text, (root) => {
    const same = definitionsIn(root, FUNCTIONS).filter(({ node }) => node.childForFieldName("name")!.text === name);
    if (same.some(({ node, decorated }) => compact((decorated ?? node).text) === compact(text))) return ast.text;
    if (same.length > 0) throw dialectError(`${op}(${JSON.stringify(name)}) — the module already defines a function \`${name}\` with another text`);
    const written = code.replace(/\r?\n/g, eol);
    if (ast.text === "") return written + eol;
    const tail = /(\r?\n)*$/.exec(ast.text)![0];
    return ast.text.slice(0, ast.text.length - tail.length) + eol + eol + written + tail;
  });
  commit(ast, op, next);
}

/** `value` as source that parses as exactly one expression in the position `probe` builds, or a rejection of `options`. */
function assertExpression(op: string, field: "type" | "default", value: unknown): string {
  const refusal = dialectError(`${op} — \`options\` must hold \`${field}\` as source that parses as one expression`);
  if (typeof value !== "string") throw refusal;
  const written = value.trim();
  const source = field === "type" ? `def _(x: ${written}):\n    pass\n` : `def _(x=${written}):\n    pass\n`;
  const single =
    written.length > 0 &&
    isValidPython(source) &&
    withTree(source, (root) => {
      const parameters = parameterSlots(root.namedChildren[0]!);
      const only = parameters.length === 1 && parameters[0]!.separator === undefined ? parameters[0]!.parameter : undefined;
      return (field === "type" ? only?.annotation : only?.default) === written;
    });
  if (!single) throw refusal;
  return written;
}

function assertPosition(op: string, value: unknown): string | undefined {
  if (value === undefined || value === "end") return undefined;
  const named = typeof value === "string" && value.startsWith("before:") ? value.slice("before:".length) : undefined;
  if (named === undefined || !isIdentifier(named)) {
    throw dialectError(`${op} — \`options\` must hold a \`position\` that is "end" or "before:<name>", with the name of a parameter`);
  }
  return named;
}

const sameText = (a: string | undefined, b: string | undefined): boolean => (a === undefined ? b === undefined : b !== undefined && compact(a) === compact(b));

/** The one function that `target` names: `f` at the top level of the module, or `Class.method` in the body of a top-level class. */
function findFunction(root: Node, op: string, target: string): { node: Node; decorated: Node | null; method: boolean } {
  const [first, second] = target.split(".") as [string, string | undefined];
  const container = second === undefined ? root : findClass(root, op, first).childForFieldName("body")!;
  const matches = definitionsIn(container, FUNCTIONS).filter(({ node }) => node.childForFieldName("name")!.text === (second ?? first));
  if (matches.length !== 1) {
    const why = matches.length === 0 ? "names no function" : `names ${matches.length} functions; edit them with .modify()`;
    throw dialectError(`${op}(${JSON.stringify(target)}) — \`${target}\` ${why}`);
  }
  return { ...matches[0]!, method: second !== undefined };
}

/**
 * Writes the parameter `name` into the function that `target` names, at the end of the ordinary
 * parameters or before the one `options.position` names (A-221 to A-223). An identical parameter
 * changes nothing; one of the same name that differs, an insertion that breaks the order Python
 * requires and one that displaces the receiver of a method reject.
 */
export function addParameter(ast: PythonDocument, target: string, name: string, options?: ParameterOptions): void {
  const op = "addParameter";
  assertTarget(op, "target", target);
  assertIdentifier(op, "name", name);
  const opts = assertOptions(op, options, ["type", "default", "position"]);
  const annotation = opts.type === undefined ? undefined : assertExpression(op, "type", opts.type);
  const value = opts.default === undefined ? undefined : assertExpression(op, "default", opts.default);
  const before = assertPosition(op, opts.position);
  const written = `${name}${annotation === undefined ? "" : `: ${annotation}`}${value === undefined ? "" : annotation === undefined ? `=${value}` : ` = ${value}`}`;
  const eol = lineEnding(ast.text);
  const reject = (why: string): never => {
    throw dialectError(`${op}(${JSON.stringify(target)}, ${JSON.stringify(name)}) — ${why}`);
  };

  const next = withTree(ast.text, (root) => {
    const { node, decorated, method } = findFunction(root, op, target);
    const slots = parameterSlots(node);
    const present = slots.find((slot) => slot.separator === undefined && slot.parameter.name === name);
    if (present !== undefined && present.separator === undefined) {
      const { kind, annotation: had, default: hadDefault } = present.parameter;
      if (kind !== "var-positional" && kind !== "var-keyword" && sameText(had, annotation) && sameText(hadDefault, value)) return ast.text;
      return reject(`the function already has a parameter \`${name}\` that is not identical`);
    }

    const positional = (index: number): boolean => {
      const slot = slots[index]!;
      return slot.separator === undefined && (slot.parameter.kind === "positional-only" || slot.parameter.kind === "positional-or-keyword");
    };
    let at: number;
    if (before === undefined) {
      const last = slots.findLastIndex((_, index) => positional(index));
      at = last === -1 ? 0 : last + 1;
      if (slots[at]?.separator === "/") at += 1;
    } else {
      at = slots.findIndex((slot) => slot.separator === undefined && slot.parameter.name === before);
      if (at === -1) return reject(`the function has no parameter \`${before}\` to put it before`);
    }

    const receiver = method && !decoratorsOf(decorated).some((decorator) => compact(decorator) === "staticmethod");
    if (receiver && (slots.length === 0 || !positional(0))) return reject("the new parameter would become the receiver of the method");
    if (receiver && at === 0) return reject("the new parameter would displace the receiver of the method");

    const keywordOnly = slots.slice(0, at).some((slot) => slot.separator === "*" || (slot.separator === undefined && slot.parameter.kind === "var-positional"));
    if (!keywordOnly) {
      const defaults = (from: number, to: number) => slots.slice(from, to).flatMap((slot, index) => (positional(from + index) ? [slot.separator === undefined && slot.parameter.default !== undefined] : []));
      const order = [...defaults(0, at), value !== undefined, ...defaults(at, slots.length)];
      if (order.some((has, index) => !has && order.slice(0, index).includes(true))) return reject("a parameter without a default cannot follow one with a default");
    }

    const list = node.childForFieldName("parameters")!;
    if (slots.length === 0) return splice(ast.text, list.startIndex + 1, list.startIndex + 1, written);
    const multiline = slots.every((slot) => startsLine(ast.text, slot.node));
    if (at < slots.length) {
      const index = slots[at]!.node.startIndex;
      return splice(ast.text, index, index, multiline ? `${written},${eol}${indentAt(ast.text, index)}` : `${written}, `);
    }
    const last = slots.at(-1)!.node;
    if (!multiline) return splice(ast.text, last.endIndex, last.endIndex, `, ${written}`);
    const comma = /^[ \t]*,/.exec(ast.text.slice(last.endIndex));
    const line = endOf(ast.text, last.endIndex + (comma?.[0].length ?? 0));
    return (
      ast.text.slice(0, last.endIndex) +
      (comma === null ? "," : "") +
      ast.text.slice(last.endIndex, line) +
      eol +
      indentAt(ast.text, last.startIndex) +
      written +
      (comma === null ? "" : ",") +
      ast.text.slice(line)
    );
  });
  commit(ast, op, next);
}

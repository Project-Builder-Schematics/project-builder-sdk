// A port of the parser the engine's renderer uses: Go's text/template with the delimiters
// `{=` and `=}`, preceded by the engine's whitespace pass. It accepts the syntax Go accepts and
// raises the errors Go raises, in the order Go raises them. `define`, `template` and `block` are
// rejected, as the engine rejects them.
import { reject, TemplateRenderError } from "./errors.ts";

const LEFT = "{=";
const RIGHT = "=}";

export const BUILTINS: ReadonlySet<string> = new Set([
  "and", "or", "not", "len", "index", "slice", "html", "js", "urlquery", "print", "printf", "println", "call",
  "eq", "ne", "lt", "le", "gt", "ge",
]);
export const PIPE_NAMES = ["camelize", "capitalize", "classify", "dasherize", "lower", "underscore", "upper"] as const;
const FUNCTIONS: ReadonlySet<string> = new Set([...BUILTINS, ...PIPE_NAMES]);

export type Arg =
  | { t: "field"; idents: string[] }
  | { t: "var"; idents: string[] }
  | { t: "chain"; node: Arg; fields: string[] }
  | { t: "dot" }
  | { t: "nil" }
  | { t: "bool"; v: boolean }
  | { t: "int"; v: number }
  | { t: "float"; v: number }
  | { t: "string"; v: string }
  | { t: "ident"; name: string }
  | { t: "pipe"; pipe: Pipe };
export interface Pipe {
  decl: string[];
  assign: boolean;
  cmds: Arg[][];
}
interface Control {
  pipe: Pipe;
  list: Node[];
  else?: Node[];
}
export type Node =
  | { t: "text"; text: string }
  | { t: "action"; pipe: Pipe }
  | ({ t: "if" } & Control)
  | ({ t: "with" } & Control)
  | ({ t: "range" } & Control)
  | { t: "break" }
  | { t: "continue" };

// The characters strings.TrimSpace and strings.Fields treat as space (unicode.IsSpace).
const GO_SPACE = "\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const trimGo = (s: string): string => s.replace(new RegExp(`^[${GO_SPACE}]+|[${GO_SPACE}]+$`, "g"), "");
const firstToken = (s: string): string => trimGo(s).split(new RegExp(`[${GO_SPACE}]+`))[0] ?? "";

// The end of the single action that opens a trimmed line, or undefined when none closes it. A
// delimiter inside a comment or a string literal is not a boundary.
function actionEnd(trimmed: string): number | undefined {
  let i = 2;
  if (trimmed.startsWith("/*", i)) {
    const close = trimmed.indexOf("*/", i + 2);
    if (close < 0) return undefined;
    i = close + 2;
    return trimmed.startsWith(RIGHT, i) ? i + 2 : undefined;
  }
  while (i < trimmed.length) {
    if (trimmed.startsWith(RIGHT, i)) return i + 2;
    if (trimmed[i] === '"') {
      let j = i + 1;
      while (j < trimmed.length && trimmed[j] !== '"') {
        if (trimmed[j] === "\\" && j + 1 < trimmed.length) j++;
        j++;
      }
      if (j >= trimmed.length) return undefined;
      i = j + 1;
    } else if (trimmed[i] === "`") {
      const close = trimmed.indexOf("`", i + 1);
      if (close < 0) return undefined;
      i = close + 1;
    } else i++;
  }
  return undefined;
}

const CONTROL = new Set(["range", "if", "else", "end", "with", "define", "template", "block"]);

// A line that holds one control action and nothing else loses its indentation and its newline.
function controlOnlyAction(content: string): string | undefined {
  const trimmed = trimGo(content);
  if (!trimmed.startsWith(LEFT) || actionEnd(trimmed) !== trimmed.length) return undefined;
  const inner = trimGo(trimmed.slice(2, -2));
  if (inner.startsWith("/*")) return "";
  if (inner.startsWith("$") && inner.includes(":=")) return trimmed;
  return CONTROL.has(firstToken(inner)) ? trimmed : undefined;
}

export function cleanupWhitespace(text: string): string {
  let out = "";
  for (const line of text.match(/[^\n]*\n|[^\n]+/g) ?? []) {
    const terminated = line.endsWith("\n");
    const action = controlOnlyAction(terminated ? line.slice(0, -1) : line);
    out += action ?? line;
  }
  return out;
}

type Kind =
  | "text" | "left" | "right" | "space" | "ident" | "field" | "var" | "dot" | "bool" | "nil" | "number" | "char"
  | "string" | "raw" | "pipe" | "declare" | "assign" | "lparen" | "rparen" | "other" | "eof" | "error"
  | "else" | "end" | "if" | "range" | "with" | "break" | "continue" | "define" | "template" | "block";
interface Tok {
  k: Kind;
  v: string;
}

const KEYWORDS = new Set(["else", "end", "if", "range", "with", "break", "continue", "define", "template", "block"]);
const isSp = (c: string | undefined): boolean => c === " " || c === "\t" || c === "\r" || c === "\n";
const isAlnum = (c: string | undefined): boolean => c !== undefined && /^[\p{L}\p{Nd}_]$/u.test(c);
const hasLeftTrim = (s: string, at: number): boolean => s[at] === "-" && isSp(s[at + 1]);
const hasRightTrim = (s: string, at: number): boolean => isSp(s[at]) && s[at + 1] === "-" && s.startsWith(RIGHT, at + 2);
const skipSpaceAt = (s: string, at: number): number => {
  let i = at;
  while (isSp(s[i])) i++;
  return i;
};

function lex(input: string): Tok[] {
  const out: Tok[] = [];
  let pos = 0;
  const fail = (message: string): Tok[] => (out.push({ k: "error", v: message }), out);
  const atTerminator = (at: number): boolean => {
    const c = input[at];
    return c === undefined || isSp(c) || ".,|:)(".includes(c) || input.startsWith(RIGHT, at);
  };
  while (pos < input.length) {
    const x = input.indexOf(LEFT, pos);
    if (x < 0) {
      out.push({ k: "text", v: input.slice(pos) });
      break;
    }
    let textEnd = x;
    if (hasLeftTrim(input, x + 2)) while (textEnd > pos && isSp(input[textEnd - 1])) textEnd--;
    if (textEnd > pos) out.push({ k: "text", v: input.slice(pos, textEnd) });
    pos = x + 2;
    const afterMarker = hasLeftTrim(input, pos) ? 2 : 0;
    if (input.startsWith("/*", pos + afterMarker)) {
      const close = input.indexOf("*/", pos + afterMarker + 2);
      if (close < 0) return fail("unclosed comment");
      pos = close + 2;
      const trim = hasRightTrim(input, pos);
      if (!trim && !input.startsWith(RIGHT, pos)) return fail("comment closed leaving delim still open");
      pos += (trim ? 2 : 0) + 2;
      if (trim) pos = skipSpaceAt(input, pos);
      continue;
    }
    out.push({ k: "left", v: LEFT });
    pos += afterMarker;
    let depth = 0;
    for (;;) {
      const trim = hasRightTrim(input, pos);
      if (trim || input.startsWith(RIGHT, pos)) {
        if (depth !== 0) return fail("unclosed left paren");
        out.push({ k: "right", v: RIGHT });
        pos += (trim ? 2 : 0) + 2;
        if (trim) pos = skipSpaceAt(input, pos);
        break;
      }
      const c = input[pos];
      if (c === undefined) return fail("unclosed action");
      if (isSp(c)) {
        while (isSp(input[pos]) && !hasRightTrim(input, pos)) pos++;
        out.push({ k: "space", v: " " });
        continue;
      }
      const start = pos;
      pos++;
      if (c === ":") {
        if (input[pos] !== "=") return fail("expected :=");
        pos++;
        out.push({ k: "declare", v: ":=" });
      } else if (c === "=") out.push({ k: "assign", v: "=" });
      else if (c === "|") out.push({ k: "pipe", v: "|" });
      else if (c === '"') {
        while (input[pos] !== '"') {
          if (input[pos] === "\\" && input[pos + 1] !== undefined && input[pos + 1] !== "\n") pos++;
          else if (input[pos] === undefined || input[pos] === "\n") return fail("unterminated quoted string");
          pos++;
        }
        pos++;
        out.push({ k: "string", v: input.slice(start, pos) });
      } else if (c === "`") {
        const close = input.indexOf("`", pos);
        if (close < 0) return fail("unterminated raw quoted string");
        pos = close + 1;
        out.push({ k: "raw", v: input.slice(start, pos) });
      } else if (c === "'") {
        while (input[pos] !== "'") {
          if (input[pos] === "\\" && input[pos + 1] !== undefined && input[pos + 1] !== "\n") pos++;
          else if (input[pos] === undefined || input[pos] === "\n") return fail("unterminated character constant");
          pos++;
        }
        pos++;
        out.push({ k: "char", v: input.slice(start, pos) });
      } else if (c === "$" || (c === "." && !(input[pos] !== undefined && input[pos]! >= "0" && input[pos]! <= "9" ))) {
        if (atTerminator(pos)) out.push({ k: c === "$" ? "var" : "dot", v: c });
        else {
          while (isAlnum(input[pos])) pos++;
          if (!atTerminator(pos)) return fail(`bad character ${JSON.stringify(input[pos])}`);
          out.push({ k: c === "$" ? "var" : "field", v: input.slice(start, pos) });
        }
      } else if (c === "+" || c === "-" || c === "." || (c >= "0" && c <= "9")) {
        pos = scanNumber(input, start);
        if (pos < 0) return fail("bad number syntax");
        out.push({ k: "number", v: input.slice(start, pos) });
      } else if (isAlnum(c)) {
        while (isAlnum(input[pos])) pos++;
        const word = input.slice(start, pos);
        if (!atTerminator(pos)) return fail(`bad character ${JSON.stringify(input[pos])}`);
        if (KEYWORDS.has(word)) out.push({ k: word as Kind, v: word });
        else if (word === "nil") out.push({ k: "nil", v: word });
        else if (word === "true" || word === "false") out.push({ k: "bool", v: word });
        else out.push({ k: "ident", v: word });
      } else if (c === "(") {
        depth++;
        out.push({ k: "lparen", v: c });
      } else if (c === ")") {
        if (--depth < 0) return fail("unexpected right paren");
        out.push({ k: "rparen", v: c });
      } else if (c.charCodeAt(0) > 0x20 && c.charCodeAt(0) < 0x7f) out.push({ k: "other", v: c });
      else return fail("unrecognized character in action");
    }
  }
  out.push({ k: "eof", v: "" });
  return out;
}

// Go's scanNumber: the end of the number that starts at `at`, or -1 when it is malformed.
function scanNumber(s: string, at: number): number {
  let i = at;
  const accept = (set: string): boolean => s[i] !== undefined && set.includes(s[i]!) && (i++, true);
  const run = (set: string): void => {
    while (s[i] !== undefined && set.includes(s[i]!)) i++;
  };
  accept("+-");
  let digits = "0123456789_";
  if (accept("0")) {
    if (accept("xX")) digits = "0123456789abcdefABCDEF_";
    else if (accept("oO")) digits = "01234567_";
    else if (accept("bB")) digits = "01_";
  }
  run(digits);
  if (accept(".")) run(digits);
  if (digits.length === 11 && accept("eE")) {
    accept("+-");
    run("0123456789_");
  }
  if (digits.length === 23 && accept("pP")) {
    accept("+-");
    run("0123456789_");
  }
  accept("i");
  return isAlnum(s[i]) ? -1 : i;
}

const ESCAPES: Record<string, string> = { a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", "\\": "\\" };

// strconv.Unquote for an interpreted string (quote `"`) or a character constant (quote `'`).
function unquote(raw: string): string {
  const quote = raw[0]!;
  const body = raw.slice(1, -1);
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c !== "\\") {
      out += c;
      continue;
    }
    const e = body[++i]!;
    if (e in ESCAPES) out += ESCAPES[e];
    else if (e === quote) out += e;
    else if (e === "x" || e === "u" || e === "U") {
      const n = e === "x" ? 2 : e === "u" ? 4 : 8;
      const hex = body.slice(i + 1, i + 1 + n);
      if (!new RegExp(`^[0-9a-fA-F]{${n}}$`).test(hex)) throw reject("invalid syntax in a string literal");
      const code = Number.parseInt(hex, 16);
      if (e === "x" && code >= 0x80) throw new TemplateRenderError("unsupported", "templating: a \\x escape of a byte above 0x7f has no JavaScript string");
      if (code > 0x10ffff || (code >= 0xd800 && code < 0xe000)) throw reject("invalid syntax in a string literal");
      out += String.fromCodePoint(code);
      i += n;
    } else if (/[0-7]/.test(e)) {
      const oct = body.slice(i, i + 3);
      if (!/^[0-7]{3}$/.test(oct) || Number.parseInt(oct, 8) > 255) throw reject("invalid syntax in a string literal");
      if (Number.parseInt(oct, 8) >= 0x80) throw new TemplateRenderError("unsupported", "templating: an octal escape of a byte above 0x7f has no JavaScript string");
      out += String.fromCharCode(Number.parseInt(oct, 8));
      i += 2;
    } else throw reject("invalid syntax in a string literal");
  }
  if (quote === "'" && [...out].length !== 1) throw reject("invalid syntax in a character constant");
  return out;
}

function numberArg(text: string, char: boolean): Arg {
  if (char) return { t: "int", v: unquote(text).codePointAt(0)! };
  if (/i$/.test(text)) throw new TemplateRenderError("unsupported", "templating: complex numbers are not supported");
  const hex = /^[+-]?0[xX]/.test(text);
  if (/[pP]/.test(text) && hex) throw new TemplateRenderError("unsupported", "templating: hexadecimal floating-point numbers are not supported");
  const clean = /^[+-]?0[0-7_]+$/.test(text) && !text.includes(".") ? (text.startsWith("-") ? "-" : "") + `0o${text.replace(/^[+-]?0/, "")}` : text;
  const underscores = clean.includes("_");
  if (underscores && !/^[+-]?(0[xXbBoO])?[0-9a-fA-F]+(_[0-9a-fA-F]+)*$/.test(clean)) throw reject(`bad number syntax: ${JSON.stringify(text)}`);
  const v = Number(clean.replace(/_/g, ""));
  if (Number.isNaN(v)) throw reject(`bad number syntax: ${JSON.stringify(text)}`);
  if (hex || !/[.eE]/.test(text)) {
    if (!Number.isSafeInteger(v)) throw new TemplateRenderError("unsupported", "templating: an integer beyond 2^53 is not supported");
    return { t: "int", v };
  }
  return { t: "float", v };
}

class Parser {
  #i = 0;
  #vars: string[] = ["$"];
  #rangeDepth = 0;
  constructor(readonly toks: Tok[]) {}

  // A lexer error ends the tokens without an eof, so reading past the end yields the last token again.
  #at(j: number): Tok {
    return this.toks[Math.min(j, this.toks.length - 1)]!;
  }
  #peek(): Tok {
    return this.#at(this.#i);
  }
  #next(): Tok {
    return this.#at(this.#i++);
  }
  #peekNonSpace(): Tok {
    let j = this.#i;
    while (this.#at(j).k === "space") j++;
    return this.#at(j);
  }
  #nextNonSpace(): Tok {
    while (this.#peek().k === "space") this.#i++;
    return this.#next();
  }
  #unexpected(t: Tok, context: string): never {
    throw reject(t.k === "error" ? t.v : `unexpected ${t.k === "eof" ? "EOF" : JSON.stringify(t.v)} in ${context}`);
  }
  #expectRight(context: string): void {
    const t = this.#nextNonSpace();
    if (t.k !== "right") this.#unexpected(t, context);
  }

  parse(): Node[] {
    const root: Node[] = [];
    while (this.#peek().k !== "eof") {
      const n = this.#textOrAction();
      if (n === "end" || n === "else") throw reject(`unexpected {{${n}}}`);
      root.push(n);
    }
    return root;
  }

  #textOrAction(): Node | "end" | "else" {
    const t = this.#nextNonSpace();
    if (t.k === "text") return { t: "text", text: t.v };
    if (t.k === "left") return this.#action();
    return this.#unexpected(t, "input");
  }

  #itemList(): { list: Node[]; end: "end" | "else" } {
    const list: Node[] = [];
    while (this.#peekNonSpace().k !== "eof") {
      const n = this.#textOrAction();
      if (n === "end" || n === "else") return { list, end: n };
      list.push(n);
    }
    throw reject("unexpected EOF");
  }

  #action(): Node | "end" | "else" {
    const t = this.#nextNonSpace();
    switch (t.k) {
      case "block":
      case "template":
      case "define":
        throw reject(`${t.k} is not allowed`);
      case "break":
      case "continue":
        if (t.k === "break" && this.#rangeDepth === 0) throw reject("{{break}} outside {{range}}");
        if (t.k === "continue" && this.#rangeDepth === 0) throw reject("{{continue}} outside {{range}}");
        this.#expectRight(t.k);
        return { t: t.k } as Node;
      case "else": {
        const peek = this.#peekNonSpace();
        if (peek.k !== "if" && peek.k !== "with") this.#expectRight("else");
        return "else";
      }
      case "end":
        this.#expectRight("end");
        return "end";
      case "if":
      case "range":
      case "with":
        return this.#control(t.k);
      default: {
        this.#i--;
        return { t: "action", pipe: this.#pipeline("command", "right") };
      }
    }
  }

  #control(context: "if" | "range" | "with"): Node {
    const mark = this.#vars.length;
    try {
      const pipe = this.#pipeline(context, "right");
      if (context === "range") this.#rangeDepth++;
      const body = this.#itemList();
      if (context === "range") this.#rangeDepth--;
      const node = { t: context, pipe, list: body.list } as Node & Control;
      if (body.end === "else") {
        const peek = this.#peekNonSpace();
        if ((context === "if" && peek.k === "if") || (context === "with" && peek.k === "with")) {
          this.#nextNonSpace();
          node.else = [this.#control(context)];
        } else {
          const rest = this.#itemList();
          if (rest.end !== "end") throw reject("expected end; found {{else}}");
          node.else = rest.list;
        }
      }
      return node;
    } finally {
      this.#vars.length = mark;
    }
  }

  #pipeline(context: string, end: "right" | "rparen"): Pipe {
    const pipe: Pipe = { decl: [], assign: false, cmds: [] };
    for (;;) {
      const v = this.#peekNonSpace();
      if (v.k !== "var") break;
      const save = this.#i;
      this.#nextNonSpace();
      const next = this.#peekNonSpace();
      if (next.k === "assign" || next.k === "declare") {
        pipe.assign = next.k === "assign";
        this.#nextNonSpace();
        pipe.decl.push(v.v);
        this.#vars.push(v.v);
        break;
      }
      if (next.k === "other" && next.v === ",") {
        this.#nextNonSpace();
        pipe.decl.push(v.v);
        this.#vars.push(v.v);
        if (context === "range" && pipe.decl.length < 2) {
          const k = this.#peekNonSpace().k;
          if (k === "var" || k === "right" || k === "rparen") continue;
          throw reject("range can only initialize variables");
        }
        throw reject(`too many declarations in ${context}`);
      }
      this.#i = save;
      break;
    }
    for (;;) {
      const t = this.#nextNonSpace();
      if (t.k === end) {
        if (pipe.cmds.length === 0) throw reject(`missing value for ${context}`);
        pipe.cmds.slice(1).forEach((c, i) => {
          if (["bool", "dot", "nil", "int", "float", "string"].includes(c[0]!.t)) throw reject(`non executable command in pipeline stage ${i + 2}`);
        });
        return pipe;
      }
      if (["bool", "char", "dot", "field", "ident", "number", "nil", "raw", "string", "var", "lparen"].includes(t.k)) {
        this.#i--;
        pipe.cmds.push(this.#command());
      } else this.#unexpected(t, context);
    }
  }

  #command(): Arg[] {
    const cmd: Arg[] = [];
    for (;;) {
      while (this.#peek().k === "space") this.#i++;
      const operand = this.#operand();
      if (operand) cmd.push(operand);
      const t = this.#next();
      if (t.k === "space") continue;
      if (t.k === "right" || t.k === "rparen") this.#i--;
      else if (t.k !== "pipe") this.#unexpected(t, "operand");
      break;
    }
    if (cmd.length === 0) throw reject("empty command");
    return cmd;
  }

  #operand(): Arg | undefined {
    const node = this.#term();
    if (!node) return undefined;
    if (this.#peek().k !== "field") return node;
    const fields: string[] = [];
    while (this.#peek().k === "field") fields.push(this.#next().v.slice(1));
    switch (node.t) {
      case "field":
      case "var":
        return { t: node.t, idents: [...node.idents, ...fields] };
      case "bool":
      case "string":
      case "int":
      case "float":
      case "nil":
      case "dot":
        throw reject("unexpected . after term");
      default:
        return { t: "chain", node, fields };
    }
  }

  #term(): Arg | undefined {
    const t = this.#nextNonSpace();
    switch (t.k) {
      case "ident":
        if (!FUNCTIONS.has(t.v)) throw new TemplateRenderError("unknown-pipe", `templating: unknown pipe ${JSON.stringify(t.v)}`, { name: t.v });
        return { t: "ident", name: t.v };
      case "dot":
        return { t: "dot" };
      case "nil":
        return { t: "nil" };
      case "var": {
        if (!this.#vars.includes(t.v)) throw reject(`undefined variable ${JSON.stringify(t.v)}`);
        return { t: "var", idents: [t.v] };
      }
      case "field":
        return { t: "field", idents: [t.v.slice(1)] };
      case "bool":
        return { t: "bool", v: t.v === "true" };
      case "number":
      case "char":
        return numberArg(t.v, t.k === "char");
      case "lparen":
        return { t: "pipe", pipe: this.#pipeline("parenthesized pipeline", "rparen") };
      case "string":
        return { t: "string", v: unquote(t.v) };
      case "raw":
        return { t: "string", v: t.v.slice(1, -1).replace(/\r/g, "") };
      default:
        this.#i--;
        return undefined;
    }
  }
}

export function parse(text: string): Node[] {
  try {
    return new Parser(lex(cleanupWhitespace(text))).parse();
  } catch (error) {
    if (error instanceof RangeError) throw reject("template nesting is too deep");
    throw error;
  }
}

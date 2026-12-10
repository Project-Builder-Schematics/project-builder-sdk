// A port of how the engine's renderer executes a template: Go's text/template over plain JSON
// data, with the closed function set, `missingkey=error` and the incremental output budget. A
// number from the options is a float; a number written in a template is an int unless it has a
// `.` or an exponent, and Go refuses to compare the two kinds, so `eq .n 2` fails and
// `eq .n 2.0` holds. A null is an unprintable value that is truthy, as in the engine.
import { reject, TemplateRenderError } from "./errors.ts";
import { PIPES } from "./pipes.ts";
import type { Arg, Node, Pipe } from "./parse.ts";

class GoInt {
  constructor(readonly v: number) {}
}
class GoFloat {
  constructor(readonly v: number) {}
}
type Val = string | number | boolean | null | undefined | GoInt | GoFloat | Val[] | { [key: string]: Val };
const MISSING = Symbol("missing");
type Final = Val | typeof MISSING;

const BREAK = Symbol("break");
const CONTINUE = Symbol("continue");

const bytes = (s: string): number => Buffer.byteLength(s, "utf8");
const byteOrder = (a: string, b: string): number => Buffer.compare(Buffer.from(a), Buffer.from(b));
const isMap = (v: Val): v is { [key: string]: Val } => typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof GoInt) && !(v instanceof GoFloat);
const unsupported = (what: string): TemplateRenderError => new TemplateRenderError("unsupported", `templating: ${what} is not supported by the SDK renderer`);

// strconv.FormatFloat(n, 'f', -1, 64): the shortest digits that read back as n, never an exponent.
function fixed(n: number): string {
  if (Object.is(n, -0)) return "-0";
  const m = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(String(n));
  if (!m) return String(n);
  const digits = m[2]! + (m[3] ?? "");
  const e = Number(m[4]);
  if (e >= 0) return m[1]! + (digits.length <= e + 1 ? digits.padEnd(e + 1, "0") : `${digits.slice(0, e + 1)}.${digits.slice(e + 1)}`);
  return `${m[1]}0.${"0".repeat(-e - 1)}${digits}`;
}

// fmt's %v of a float64: %g with the shortest digits, an exponent form under 1e-4 and from 1e6.
function general(n: number): string {
  if (n === 0) return Object.is(n, -0) ? "-0" : "0";
  const [mantissa, exp] = n.toExponential().split("e") as [string, string];
  const e = Number(exp);
  if (e < -4 || e >= 6) return `${mantissa}e${e < 0 ? "-" : "+"}${String(Math.abs(e)).padStart(2, "0")}`;
  return fixed(n);
}

// fmt's %v of a value inside a printed collection or an argument of print.
function fmtV(v: Val): string {
  if (typeof v === "string") return v;
  if (typeof v === "boolean") return String(v);
  if (typeof v === "number") return fixed(v);
  if (v instanceof GoInt) return String(v.v);
  if (v instanceof GoFloat) return general(v.v);
  if (Array.isArray(v)) return `[${v.map(fmtV).join(" ")}]`;
  if (isMap(v)) return `map[${Object.keys(v).sort(byteOrder).map((k) => `${k}:${fmtV(v[k])}`).join(" ")}]`;
  throw unsupported("printing a null inside a list or an object");
}

// fmt.Sprint: a space goes between two operands when neither is a string.
function sprint(args: readonly Val[]): string {
  let out = "";
  args.forEach((a, i) => {
    if (i > 0 && typeof a !== "string" && typeof args[i - 1] !== "string") out += " ";
    out += fmtV(a);
  });
  return out;
}

const isTrue = (v: Val): boolean => {
  if (v === undefined) return false;
  if (typeof v === "string") return v !== "";
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  if (v instanceof GoInt || v instanceof GoFloat) return v.v !== 0;
  if (Array.isArray(v)) return v.length > 0;
  if (isMap(v)) return Object.keys(v).length > 0;
  return true;
};

const jsonKind = (v: Val): string =>
  typeof v === "string" ? "string" : typeof v === "boolean" ? "bool" : typeof v === "number" ? "number" : v === null ? "null" : Array.isArray(v) ? "array" : v !== undefined && isMap(v) ? "object" : "unknown";

type Basic = "bool" | "float" | "int" | "string";
const basicKind = (v: Val): Basic | undefined =>
  typeof v === "boolean" ? "bool" : typeof v === "number" || v instanceof GoFloat ? "float" : v instanceof GoInt ? "int" : typeof v === "string" ? "string" : undefined;
const numberOf = (v: Val): number => (v instanceof GoInt || v instanceof GoFloat ? v.v : (v as number));
const badComparison = (): TemplateRenderError => reject("incompatible types for comparison");

function equal(a: Val, rest: readonly Val[]): boolean {
  if (rest.length === 0) throw reject("missing argument for comparison");
  const k1 = basicKind(a);
  let truth = false;
  for (const b of rest) {
    const k2 = basicKind(b);
    if (k1 !== k2) {
      if (a !== undefined && b !== undefined) throw badComparison();
      truth = false;
    } else if (k1 === undefined) {
      if (a === undefined && b === undefined) truth = true;
      else throw reject("non-comparable types");
    } else truth = k1 === "string" || k1 === "bool" ? a === b : numberOf(a) === numberOf(b);
    if (truth) return true;
  }
  return false;
}

function less(a: Val, b: Val): boolean {
  const k1 = basicKind(a);
  const k2 = basicKind(b);
  if (k1 === undefined || k2 === undefined || k1 === "bool" || k2 === "bool") throw reject("invalid type for comparison");
  if (k1 !== k2) throw badComparison();
  return k1 === "string" ? byteOrder(a as string, b as string) < 0 : numberOf(a) < numberOf(b);
}

const lessOrEqual = (a: Val, b: Val): boolean => less(a, b) || equal(a, [b]);

class Writer {
  #parts: string[] = [];
  #n = 0;
  constructor(
    readonly limit: number,
    readonly resource: "output" | "path"
  ) {}
  write(s: string): void {
    const next = this.#n + bytes(s);
    if (next > this.limit) {
      throw new TemplateRenderError("output-budget", `templating: ${this.resource} budget exceeded: ${next} > ${this.limit} bytes`, { resource: this.resource });
    }
    this.#n = next;
    this.#parts.push(s);
  }
  toString(): string {
    return this.#parts.join("");
  }
}

interface Variable {
  name: string;
  value: Val;
}

class Executor {
  #vars: Variable[];
  constructor(
    readonly out: Writer,
    data: Val
  ) {
    this.#vars = [{ name: "$", value: data }];
  }

  walk(dot: Val, nodes: readonly Node[]): void {
    for (const node of nodes) this.#node(dot, node);
  }

  #node(dot: Val, node: Node): void {
    switch (node.t) {
      case "text":
        this.out.write(node.text);
        return;
      case "action": {
        const value = this.#pipeline(dot, node.pipe);
        if (node.pipe.decl.length === 0) this.#print(value);
        return;
      }
      case "break":
        throw BREAK;
      case "continue":
        throw CONTINUE;
      case "range":
        return this.#range(dot, node);
      default: {
        const mark = this.#vars.length;
        try {
          const value = this.#pipeline(dot, node.pipe);
          if (isTrue(value)) this.walk(node.t === "with" ? value : dot, node.list);
          else if (node.else) this.walk(dot, node.else);
        } finally {
          this.#vars.length = mark;
        }
      }
    }
  }

  #range(dot: Val, node: Extract<Node, { t: "range" }>): void {
    const mark = this.#vars.length;
    try {
      const val = this.#commands(dot, node.pipe);
      const decl = node.pipe.decl;
      const iterate = (index: Val, elem: Val): void => {
        this.#vars.length = mark;
        if (decl.length > 0) {
          const names = decl.length > 1 ? [decl[0]!, decl[1]!] : [decl[0]!];
          const values = decl.length > 1 ? [index, elem] : [elem];
          names.forEach((name, i) => (node.pipe.assign ? this.#setVar(name, values[i]) : this.#vars.push({ name, value: values[i] })));
        }
        try {
          this.walk(elem, node.list);
        } catch (signal) {
          if (signal !== CONTINUE) throw signal;
        }
      };
      let ran = false;
      try {
        if (Array.isArray(val)) {
          val.forEach((elem, i) => ((ran = true), iterate(new GoInt(i), elem)));
        } else if (isMap(val)) {
          for (const key of Object.keys(val).sort(byteOrder)) (ran = true), iterate(key, val[key]);
        } else if (val instanceof GoInt) {
          if (decl.length > 1) throw reject("can't use the value to iterate over more than one variable");
          for (let i = 0; i < val.v; i++) (ran = true), iterate(undefined, new GoInt(i));
        } else if (val !== undefined) throw reject("range can't iterate over the value");
      } catch (signal) {
        if (signal !== BREAK) throw signal;
        return;
      }
      if (!ran && node.else) {
        this.#vars.length = mark;
        this.walk(dot, node.else);
      }
    } finally {
      this.#vars.length = mark;
    }
  }

  #setVar(name: string, value: Val): void {
    for (let i = this.#vars.length - 1; i >= 0; i--) {
      if (this.#vars[i]!.name === name) return void (this.#vars[i]!.value = value);
    }
    throw reject("undefined variable");
  }

  #var(name: string): Val {
    for (let i = this.#vars.length - 1; i >= 0; i--) {
      if (this.#vars[i]!.name === name) return this.#vars[i]!.value;
    }
    throw reject("undefined variable");
  }

  #print(v: Val): void {
    if (v === undefined) return this.out.write("<no value>");
    if (v === null) throw new TemplateRenderError("null-value", "templating: null value");
    this.out.write(fmtV(v));
  }

  #pipeline(dot: Val, pipe: Pipe): Val {
    const value = this.#commands(dot, pipe);
    pipe.decl.forEach((name) => (pipe.assign ? this.#setVar(name, value) : this.#vars.push({ name, value })));
    return value;
  }

  #commands(dot: Val, pipe: Pipe): Val {
    let value: Final = MISSING;
    for (const cmd of pipe.cmds) value = this.#command(dot, cmd, value);
    return value as Val;
  }

  #notFunction(args: readonly Arg[], final: Final): void {
    if (args.length > 1 || final !== MISSING) throw reject("can't give argument to non-function");
  }

  #command(dot: Val, cmd: readonly Arg[], final: Final): Val {
    const first = cmd[0]!;
    switch (first.t) {
      case "field":
        return this.#fieldChain(dot, first.idents, cmd, final);
      case "chain":
        return this.#chain(dot, first, cmd, final);
      case "ident":
        return this.#call(dot, first.name, cmd.slice(1), final);
      case "pipe":
        this.#notFunction(cmd, final);
        return this.#pipeline(dot, first.pipe);
      case "var": {
        const value = this.#var(first.idents[0]!);
        if (first.idents.length === 1) {
          this.#notFunction(cmd, final);
          return value;
        }
        return this.#fieldChain(value, first.idents.slice(1), cmd, final);
      }
    }
    this.#notFunction(cmd, final);
    switch (first.t) {
      case "bool":
        return first.v;
      case "dot":
        return dot;
      case "nil":
        throw reject("nil is not a command");
      case "int":
        return new GoInt(first.v);
      case "float":
        return new GoFloat(first.v);
      default:
        return first.v;
    }
  }

  #chain(dot: Val, chain: Extract<Arg, { t: "chain" }>, args: readonly Arg[], final: Final): Val {
    if (chain.node.t === "nil") throw reject("indirection through explicit nil");
    return this.#fieldChain(this.#operand(dot, chain.node), chain.fields, args, final);
  }

  #fieldChain(receiver: Val, idents: readonly string[], args: readonly Arg[], final: Final): Val {
    let r = receiver;
    for (const name of idents.slice(0, -1)) r = this.#field(name, [], MISSING, r);
    return this.#field(idents[idents.length - 1]!, args, final, r);
  }

  #field(name: string, args: readonly Arg[], final: Final, receiver: Val): Val {
    if (receiver === undefined) throw reject(`nil data; no entry for key ${JSON.stringify(name)}`);
    if (typeof receiver === "number" && name === "String") {
      if (args.length > 1 || final !== MISSING) throw reject("wrong number of args for String: want 0");
      return fixed(receiver);
    }
    if (isMap(receiver)) {
      if (args.length > 1 || final !== MISSING) throw reject(`${name} is not a method but has arguments`);
      if (!Object.hasOwn(receiver, name)) throw reject(`map has no entry for key ${JSON.stringify(name)}`, { key: name });
      return receiver[name];
    }
    throw reject(`can't evaluate field ${name}`);
  }

  // An argument is evaluated for itself: a field or variable takes no argument of its own.
  #operand(dot: Val, node: Arg): Val {
    switch (node.t) {
      case "bool":
      case "string":
        return node.v;
      case "dot":
        return dot;
      case "field":
        return this.#fieldChain(dot, node.idents, [node], MISSING);
      case "ident":
        return this.#call(dot, node.name, [], MISSING);
      case "nil":
        throw reject("evalEmptyInterface: nil (can't happen)");
      case "int":
        return new GoInt(node.v);
      case "float":
        return new GoFloat(node.v);
      case "var": {
        const value = this.#var(node.idents[0]!);
        return node.idents.length === 1 ? value : this.#fieldChain(value, node.idents.slice(1), [], MISSING);
      }
      case "pipe":
        return this.#pipeline(dot, node.pipe);
      case "chain":
        return this.#chain(dot, node, [], MISSING);
    }
  }

  #call(dot: Val, name: string, argNodes: readonly Arg[], final: Final): Val {
    const count = argNodes.length + (final === MISSING ? 0 : 1);
    const arity = (min: number, max = min): void => {
      if (count < min || count > max) throw reject(`wrong number of args for ${name}: want ${min === max ? "" : "at least "}${min} got ${count}`);
    };
    const pipe = PIPES[name];
    if (pipe) {
      arity(1);
      const arg = argNodes.length > 0 ? this.#operand(dot, argNodes[0]!) : (final as Val);
      if (typeof arg !== "string") throw new TemplateRenderError("pipe-coercion", `templating: pipe ${JSON.stringify(name)} cannot be applied to a ${jsonKind(arg)} value`, { pipe: name, kind: jsonKind(arg) });
      return pipe(arg);
    }
    if (name === "and" || name === "or") {
      arity(1, Infinity);
      let v: Val = undefined;
      for (const node of argNodes) {
        v = this.#operand(dot, node);
        if (isTrue(v) === (name === "or")) return v;
      }
      return final === MISSING ? v : final;
    }
    const args = [...argNodes.map((node) => this.#operand(dot, node)), ...(final === MISSING ? [] : [final])];
    switch (name) {
      case "not":
        arity(1);
        return !isTrue(args[0]);
      case "len": {
        arity(1);
        const v = args[0];
        if (typeof v === "string") return new GoInt(bytes(v));
        if (Array.isArray(v)) return new GoInt(v.length);
        if (v !== undefined && isMap(v)) return new GoInt(Object.keys(v).length);
        throw reject("len of a value that has no length");
      }
      case "index":
        arity(1, Infinity);
        return args.slice(1).reduce((item, index) => this.#index(item, index), args[0]);
      case "eq":
        arity(1, Infinity);
        return equal(args[0], args.slice(1));
      case "ne":
        arity(2);
        return !equal(args[0], [args[1]]);
      case "lt":
        arity(2);
        return less(args[0], args[1]);
      case "le":
        arity(2);
        return lessOrEqual(args[0], args[1]);
      case "gt":
        arity(2);
        return !lessOrEqual(args[0], args[1]);
      case "ge":
        arity(2);
        return !less(args[0], args[1]);
      case "print":
        return sprint(args);
      case "println":
        return `${args.map((a, i) => (i > 0 ? " " : "") + fmtV(a)).join("")}\n`;
      case "printf":
        return this.#printf(argNodes, final, args);
      case "call":
        throw reject('"call" is disabled');
      case "html":
        return sprint(args).replace(/[&'<>"\0]/g, (c) => ({ "&": "&amp;", "'": "&#39;", "<": "&lt;", ">": "&gt;", '"': "&#34;", "\0": "�" })[c]!);
      case "urlquery":
        return encodeURIComponent(sprint(args)).replace(/%20/g, "+").replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
      default:
        throw unsupported(`the function ${name}`);
    }
  }

  #index(item: Val, index: Val): Val {
    if (item === undefined) throw reject("index of untyped nil");
    if (Array.isArray(item)) {
      if (!(index instanceof GoInt)) throw reject("cannot index slice/array with this type");
      if (index.v < 0 || index.v >= item.length) throw reject(`index out of range: ${index.v}`);
      return item[index.v];
    }
    if (isMap(item)) {
      if (typeof index !== "string") throw reject("value has the wrong type for the key of the map");
      return Object.hasOwn(item, index) ? item[index] : undefined;
    }
    if (typeof item === "string") throw unsupported("indexing a string");
    throw reject("can't index item of this type");
  }

  // The engine refuses a width or a precision before it formats, and takes the format as a literal.
  #printf(argNodes: readonly Arg[], final: Final, args: readonly Val[]): string {
    const literal = argNodes[0];
    const format = literal === undefined ? final : literal.t === "string" ? literal.v : undefined;
    if (typeof format !== "string") throw reject("expected string; found a format that is not a string literal");
    if (/%[^A-Za-z%]*[0-9*]/.test(format.replace(/%%/g, ""))) throw reject("printf format forbids a width or precision specifier");
    const rest = literal === undefined ? [] : args.slice(1);
    let used = 0;
    const out = format.replace(/%(.)/gs, (_, verb: string) => {
      if (verb === "%") return "%";
      if ((verb !== "v" && verb !== "s") || used >= rest.length) throw unsupported(`the printf verb %${verb} here`);
      const arg = rest[used++];
      if (verb === "s" && typeof arg !== "string" && typeof arg !== "number" && !(arg instanceof GoInt) && !(arg instanceof GoFloat)) throw unsupported("printf %s of this value");
      return fmtV(arg);
    });
    if (used !== rest.length) throw unsupported("printf with extra arguments");
    return out;
  }
}

export function execute(nodes: readonly Node[], data: Record<string, unknown>, limit: number, resource: "output" | "path"): string {
  const out = new Writer(limit, resource);
  try {
    new Executor(out, data as Val).walk(data as Val, nodes);
  } catch (error) {
    if (error instanceof RangeError) throw reject("template nesting is too deep");
    throw error;
  }
  return out.toString();
}

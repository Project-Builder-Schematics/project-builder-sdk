// `yaml` parse/print pair for the YAML dialect. The library re-serializes a whole document from
// its node tree, which normalizes spacing, folds, and number spelling, so fidelity is kept per
// document: a document whose serialization still equals the one taken right after parse is
// printed from its original source slice; only touched documents are re-serialized.

import { stringifyString } from "yaml/util";
import { Document, isAlias, isMap, isNode, isPair, isScalar, isSeq, parseAllDocuments, type DocumentOptions, type ParseOptions, type SchemaOptions, type ToStringOptions } from "yaml";

/** The YAML dialect's AST: every document of a file, in order. */
export interface YamlStream {
  documents: Document[];
}

export const DOCUMENT_OPTIONS: ParseOptions & DocumentOptions & SchemaOptions = { merge: true };

const BOM = "﻿";

interface StreamState {
  bom: boolean;
  eol: "\n" | "\r\n";
  preamble: string;
  finalNewline: boolean;
  options: ToStringOptions;
  version: unknown;
}

interface DocumentState {
  slice: string;
  fresh: string;
  marker: boolean;
  options: ToStringOptions;
}

const streamStates = new WeakMap<YamlStream, StreamState>();
const documentStates = new WeakMap<Document, DocumentState>();

function detectEol(source: string): "\n" | "\r\n" {
  const crlf = source.split("\r\n").length - 1;
  const lf = source.split("\n").length - 1 - crlf;
  return crlf > lf ? "\r\n" : "\n";
}

const leadingSpaces = (line: string): number => line.length - line.trimStart().length;

function inferOptions(source: string): ToStringOptions {
  const lines = source.split(/\r?\n/).filter((line) => line.trim() !== "" && !line.trimStart().startsWith("#"));
  const indents = lines.map(leadingSpaces).filter((width) => width > 0);
  const indent = indents.length > 0 ? Math.min(...indents) : 2;
  let indentSeq = true;
  for (let i = 0; i + 1 < lines.length; i++) {
    const parent = lines[i]!;
    const child = lines[i + 1]!;
    if (/:\s*(#.*)?$/.test(parent) && child.trimStart().startsWith("- ")) {
      indentSeq = leadingSpaces(child) > leadingSpaces(parent);
      break;
    }
  }
  const flow = /[[{](\s?)[^\s\]}]/.exec(source);
  return { indent, indentSeq, flowCollectionPadding: flow === null || flow[1] !== "", lineWidth: 0 };
}

// Calls `fn` on every node of `document` in document order, a key before its value, until `fn`
// returns true. The library's visit() copies and freezes the path to each node it visits, which on
// a large file costs more than the walk itself; these walks need no path.
function walk(document: Document, fn: (node: import("yaml").Node) => boolean | void): void {
  const visit = (node: unknown): boolean => {
    if (!isNode(node)) return false;
    if (fn(node) === true) return true;
    if (!isMap(node) && !isSeq(node)) return false;
    for (const item of node.items as unknown[]) {
      if (isPair(item) ? visit(item.key) || visit(item.value) : visit(item)) return true;
    }
    return false;
  };
  visit(document.contents);
}

// The library checks each key of a mapping against every earlier key, which is quadratic in the
// size of the mapping, so the stream is parsed without that check. This linear scan flags every
// key the check would reject (and NaN, which it would not); a flagged stream is parsed again with
// the check so its error is the library's own.
function mayRepeatKey(document: Document): boolean {
  let repeated = false;
  walk(document, (node) => {
    if (!isMap(node)) return false;
    const seen = new Set<unknown>();
    for (const pair of node.items) {
      if (!isScalar(pair.key)) continue;
      if (seen.has(pair.key.value)) {
        repeated = true;
        return true;
      }
      seen.add(pair.key.value);
    }
    return false;
  });
  return repeated;
}

// The library accepts an alias to an undefined anchor at parse time and only fails later.
function assertAliasesDefined(document: Document): void {
  const anchors = new Set<string>();
  walk(document, (node) => {
    if (isAlias(node)) {
      if (!anchors.has(node.source)) throw new Error(`invalid YAML: alias *${node.source} has no preceding anchor`);
    } else if (node.anchor) {
      anchors.add(node.anchor);
    }
  });
}

// The library keeps a comment above the first entry of a block collection on the collection
// itself; moving it onto that entry lets ops read, replace, remove, sort, and move it with the
// entry. Both spellings print the same.
function attachLeadingComments(document: Document): void {
  walk(document, (node) => {
    if (!(isMap(node) || isSeq(node)) || node.flow === true || !node.commentBefore || node.items.length === 0) return;
    const first = node.items[0];
    const holder = isMap(node) ? (first as { key: unknown }).key : first;
    if (!isNode(holder)) return;
    holder.commentBefore = holder.commentBefore ? `${node.commentBefore}\n${holder.commentBefore}` : node.commentBefore;
    node.commentBefore = undefined;
  });
}

// A tag the schema does not know falls back to the string stringifier, which quotes a value
// such as `8080` to keep it a string. The explicit tag already decides how the value resolves,
// so each unknown tag gets a pass-through entry that leaves the scalar's own style alone.
function registerUnknownTags(document: Document): void {
  const known = new Set(document.schema.tags.map((tag) => tag.tag));
  const extra: typeof document.schema.tags = [];
  walk(document, (scalar) => {
    if (!isScalar(scalar) || scalar.tag === undefined || known.has(scalar.tag)) return;
    known.add(scalar.tag);
    extra.push({
      tag: scalar.tag,
      default: false,
      resolve: (source: string) => source,
      stringify: (item, ctx, onComment, onChompKeep) =>
        isScalar(item) && typeof item.value === "string"
          ? stringifyString(item, ctx, onComment, onChompKeep)
          : String((item as { value: unknown }).value),
    });
  });
  if (extra.length > 0) document.schema.tags = [...document.schema.tags, ...extra];
}

/** A document created by an op, sharing the parse options so merge keys resolve alike. */
export function newDocument(value?: unknown): Document {
  if (value === undefined) {
    const document = new Document(null, DOCUMENT_OPTIONS);
    document.contents = null;
    return document;
  }
  return new Document(value, { ...DOCUMENT_OPTIONS, aliasDuplicateObjects: false });
}

/** The options that parse a text again as the stream was parsed, so a query reads what the handle read. */
export function readingAs(ast: YamlStream): { readonly settings: Readonly<Record<string, unknown>> } {
  return { settings: { version: streamStates.get(ast)?.version } };
}

/**
 * Parses YAML source into a `YamlStream`. Throws on the first syntax error of any document; the
 * dialect handle contains it.
 */
export function parse(source: string, options?: { readonly settings: Readonly<Record<string, unknown>> }): YamlStream {
  const bom = source.startsWith(BOM);
  const body = bom ? source.slice(BOM.length) : source;
  const version = options?.settings.version;
  const parseOptions: typeof DOCUMENT_OPTIONS = version === "1.1" || version === "1.2" ? { ...DOCUMENT_OPTIONS, version } : DOCUMENT_OPTIONS;
  let documents = [...parseAllDocuments(body, { ...parseOptions, uniqueKeys: false })];
  if (documents.some((document) => document.errors.length > 0 || mayRepeatKey(document))) {
    documents = [...parseAllDocuments(body, parseOptions)];
  }
  for (const document of documents) {
    if (document.errors.length > 0) throw new Error(`invalid YAML: ${document.errors[0]!.message}`);
    assertAliasesDefined(document);
    attachLeadingComments(document);
  }
  const stream: YamlStream = { documents };
  streamStates.set(stream, {
    bom,
    eol: detectEol(body),
    preamble: documents.length === 0 ? body : "",
    finalNewline: body === "" || body.endsWith("\n"),
    options: inferOptions(body),
    version,
  });
  let start = 0;
  documents.forEach((document, index) => {
    const end = index === documents.length - 1 ? body.length : document.range[2];
    const slice = body.slice(start, end);
    const options = inferOptions(slice);
    documentStates.set(document, {
      slice,
      fresh: (registerUnknownTags(document), document.toString(options)),
      marker: document.directives.docStart === true,
      options,
    });
    start = end;
  });
  return stream;
}

function printDocument(document: Document, position: number, stream: StreamState): string {
  registerUnknownTags(document);
  const state = documentStates.get(document);
  if (state !== undefined && document.toString(state.options) === state.fresh) {
    return position > 0 && !state.marker ? `---${stream.eol}${state.slice}` : state.slice;
  }
  const options = state?.options ?? stream.options;
  const text = document.toString(position > 0 ? { ...options, directives: true } : options);
  return stream.eol === "\n" ? text : text.replace(/\n/g, stream.eol);
}

/** Prints the stream: untouched documents byte-identical, touched ones re-serialized. */
export function print(ast: YamlStream): string {
  const stream = streamStates.get(ast) ?? { bom: false, eol: "\n", preamble: "", finalNewline: true, options: inferOptions(""), version: undefined };
  let out = stream.preamble;
  ast.documents.forEach((document, position) => {
    if (out !== "" && !out.endsWith("\n")) out += stream.eol;
    out += printDocument(document, position, stream);
  });
  if (!stream.finalNewline && out.endsWith(stream.eol)) out = out.slice(0, -stream.eol.length);
  return stream.bom ? BOM + out : out;
}

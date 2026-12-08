// Read-only queries of the YAML dialect.

import { isAlias, isMap, isNode, isScalar, isSeq, type Document, type Node, type YAMLMap } from "yaml";
import { printedForQuery } from "../../../../domain/entities/dialect-handle.ts";
import { parse, print, readingAs, type YamlStream } from "./ast.ts";
import { assertPath, findPair, resolveAlias, selectDocument, toValue, type DocumentOption, type YamlPath, type YamlValue } from "./paths.ts";

export interface YamlNodeInfo {
  value: YamlValue;
  line: number;
  column: number;
  comment?: string;
  inlineComment?: string;
  anchor?: string;
  tag?: string;
}

const BOM = "﻿";

const isMergeKey = (key: unknown): boolean => isScalar(key) && typeof key.value === "symbol";

/** The pair holding `key`, looking through `<<` merge keys when the mapping does not write it. */
function lookupPair(document: Document, map: YAMLMap, key: string, seen = new Set<YAMLMap>()): { map: YAMLMap; pair: ReturnType<typeof findPair> } | undefined {
  if (seen.has(map)) return undefined;
  seen.add(map);
  const own = map.items.find((pair) => !isMergeKey(pair.key) && isScalar(pair.key) && String(pair.key.value) === key);
  if (own !== undefined) return { map, pair: own };
  for (const merge of map.items.filter((pair) => isMergeKey(pair.key))) {
    const value = resolveAlias(document, merge.value as Node | null);
    const sources = isSeq(value) ? value.items.map((item) => resolveAlias(document, item as Node | null)) : [value];
    for (const source of sources) {
      if (!isMap(source)) continue;
      const found = lookupPair(document, source, key, seen);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

interface Located {
  node: Node;
  parent: YAMLMap | null | "other";
  key: Node | null;
}

function locate(document: Document, path: YamlPath): Located | undefined {
  let current: Node | null = (document.contents as Node | null) ?? null;
  let located: Located | undefined = current === null ? undefined : { node: current, parent: null, key: null };
  for (const segment of path) {
    const container = resolveAlias(document, current);
    if (typeof segment === "number") {
      if (!isSeq(container)) return undefined;
      current = (container.items[segment] as Node | undefined) ?? null;
      located = current === null ? undefined : { node: current, parent: "other", key: null };
    } else {
      if (!isMap(container)) return undefined;
      const found = lookupPair(document, container, segment);
      if (found === undefined || found.pair === undefined) return undefined;
      current = (found.pair.value as Node | null) ?? null;
      located = current === null ? undefined : { node: current, parent: found.map, key: found.pair.key as Node };
    }
    if (located === undefined) return undefined;
  }
  return located;
}

// A node's range excludes its anchor and tag, which precede it, possibly on an earlier line.
function propsStart(text: string, node: Node): { start: number; tag?: string } {
  let start = node.range![0];
  let tag: string | undefined;
  let wantAnchor = node.anchor !== undefined && node.anchor !== "";
  let wantTag = node.tag !== undefined;
  while (wantAnchor || wantTag) {
    let end = start;
    while (end > 0 && /\s/.test(text[end - 1]!)) end--;
    let begin = end;
    while (begin > 0 && !/\s/.test(text[begin - 1]!)) begin--;
    const token = text.slice(begin, end);
    if (wantAnchor && token === `&${node.anchor}`) wantAnchor = false;
    else if (wantTag && token.startsWith("!")) {
      wantTag = false;
      tag = token;
    } else break;
    start = begin;
  }
  return tag === undefined ? { start } : { start, tag };
}

const uncomment = (text: string | null | undefined): string | undefined =>
  text ? text.split("\n").map((line) => (line.startsWith(" ") ? line.slice(1) : line)).join("\n") : undefined;

// The stream as it would print now, parsed again so positions match the printed text. Reused while
// the print stays the same, so reads with no op between them parse the file once.
const reparses = new WeakMap<YamlStream, { printed: string; fresh: YamlStream }>();
function reparsed(ast: YamlStream, printed: string): YamlStream {
  const cached = reparses.get(ast);
  if (cached !== undefined && cached.printed === printed) return cached.fresh;
  const fresh = parse(printed, readingAs(ast));
  reparses.set(ast, { printed, fresh });
  return fresh;
}

/**
 * The node at `path` with its data, 1-based position, comments, anchor, and tag; `undefined`
 * when the path holds none. Positions are read from the stream as it would print now, so the
 * query sees the ops chained before it.
 */
export function getValue(ast: YamlStream, path: YamlPath, options?: DocumentOption): YamlNodeInfo | undefined {
  assertPath("getValue", path);
  const index = options?.document ?? 0;
  if (typeof index === "number" && Number.isInteger(index) && index >= ast.documents.length) {
    return undefined;
  }
  const printed = printedForQuery(ast) ?? print(ast);
  const fresh = reparsed(ast, printed);
  const document = selectDocument("getValue", fresh, options);
  const located = locate(document, path);
  if (located === undefined) return undefined;
  const { node, parent, key } = located;
  const text = printed.startsWith(BOM) ? printed.slice(BOM.length) : printed;
  const { start, tag } = propsStart(text, node);
  const before = text.slice(0, start);
  const lastBreak = before.lastIndexOf("\n");
  const info: YamlNodeInfo = {
    value: toValue(document, node) as YamlValue,
    line: before.split("\n").length,
    column: start - lastBreak,
  };

  const holder = parent === null ? document : isNode(key) ? key : node;
  const comment = uncomment(parent === null ? document.commentBefore : holder.commentBefore);
  if (comment !== undefined) info.comment = comment;
  const inline = parent === null ? undefined : uncomment(node.comment);
  if (inline !== undefined) info.inlineComment = inline;
  if (!isAlias(node) && node.anchor) info.anchor = node.anchor;
  if (tag !== undefined) info.tag = tag;
  return info;
}

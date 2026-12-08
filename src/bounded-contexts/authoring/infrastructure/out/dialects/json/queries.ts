import { findNodeAtLocation, getNodeValue } from "jsonc-parser";
import type { JsonPath, JsonValue } from "../../../../domain/valueobjects/json-value.ts";
import type { JsonDocument } from "./ast.ts";
import { assertPath, readTree } from "./ast.ts";

export type ValueEntry = { value: JsonValue; line: number; column: number };

/** Reads the value at `path` with the 1-based position of its first character, or `undefined` when the path holds none. */
export function getValue(doc: JsonDocument, path: JsonPath): ValueEntry | undefined {
  assertPath("getValue", path);
  const root = readTree("getValue", doc.text);
  const node = root && findNodeAtLocation(root, [...path]);
  if (node === undefined) return undefined;
  let line = 1;
  let lineStart = 0;
  for (let at = doc.text.indexOf("\n"); at !== -1 && at < node.offset; at = doc.text.indexOf("\n", at + 1)) {
    line++;
    lineStart = at + 1;
  }
  return { value: getNodeValue(node) as JsonValue, line, column: node.offset - lineStart + 1 };
}

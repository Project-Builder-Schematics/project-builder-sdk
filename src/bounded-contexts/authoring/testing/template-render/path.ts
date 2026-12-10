// Rendering of a path template (A-18, A-19): a port of the engine's RenderPath. A template made
// of literal text and `{= .key | pipe =}` actions, the shape every file-name token translates into,
// renders component by component, and a token whose key the data lacks renders as its marker text.
import { TemplateRenderError } from "./errors.ts";
import { upper } from "./pipes.ts";

// The characters Go's `\s` matches, which are fewer than JavaScript's.
const TOKEN_ACTION = /^[\t\n\f\r ]*\.([A-Za-z][A-Za-z0-9_]*)((?:[\t\n\f\r ]*\|[\t\n\f\r ]*[A-Za-z_][A-Za-z0-9_]*)*)[\t\n\f\r ]*$/;

interface Token {
  key: string;
  filters: string[];
}
type Part = { literal: string; token?: undefined } | { literal?: undefined; token: Token };

const marker = ({ key, filters }: Token): string => `__${key}${filters.map((f) => `@${f}`).join("")}__`;
const action = ({ key, filters }: Token): string => `{= .${key}${filters.map((f) => ` | ${f}`).join("")} =}`;

function parseTokenPath(path: string): Part[][] | undefined {
  const components: Part[][] = [[]];
  const addLiteral = (s: string): void =>
    s.split("/").forEach((seg, i) => {
      if (i > 0) components.push([]);
      if (seg !== "") components[components.length - 1]!.push({ literal: seg });
    });
  let rest = path;
  for (;;) {
    const open = rest.indexOf("{=");
    const literal = open >= 0 ? rest.slice(0, open) : rest;
    if (literal.includes("=}")) return undefined;
    addLiteral(literal);
    if (open < 0) return components;
    const close = rest.indexOf("=}", open + 2);
    if (close < 0) return undefined;
    const m = TOKEN_ACTION.exec(rest.slice(open + 2, close));
    if (!m) return undefined;
    const filters = m[2]!.split("|").slice(1).map((f) => f.trim());
    components[components.length - 1]!.push({ token: { key: m[1]!, filters } });
    rest = rest.slice(close + 2);
  }
}

const hasToken = (parts: readonly Part[]): boolean => parts.some((p) => p.token !== undefined);

const FORBIDDEN: Readonly<Record<string, string>> = {
  "|": "vertical bar",
  '"': "double quote",
  "<": "less-than sign",
  ">": "greater-than sign",
  ":": "colon",
  "?": "question mark",
  "*": "asterisk",
  "\\": "backslash",
};
const RESERVED = new Set(["CON", "PRN", "AUX", "NUL", ...["COM", "LPT"].flatMap((p) => [..."0123456789", "¹", "²", "³"].map((d) => p + d))]);

// The first rule a name breaks among those that make some operating system refuse it.
function portableNameViolation(name: string): { rule: string; character?: string } | undefined {
  for (const ch of name) {
    const code = ch.codePointAt(0)!;
    if (code < 0x20) return { rule: "forbidden character", character: `control character 0x${code.toString(16).toUpperCase().padStart(2, "0")}` };
    if (FORBIDDEN[ch]) return { rule: "forbidden character", character: FORBIDDEN[ch]! };
  }
  if (RESERVED.has(upper(name.split(".")[0]!.replace(/ +$/, "")))) return { rule: "reserved device name" };
  if (name.endsWith(".")) return { rule: "trailing dot" };
  if (name.endsWith(" ")) return { rule: "trailing space" };
  return undefined;
}

function renderedComponentViolation(c: string): { rule: string; character?: string } | undefined {
  if (c === "") return { rule: "empty component" };
  if (/[/\\]/.test(c)) return { rule: "path separator" };
  if (c === "." || c === "..") return { rule: "dot component" };
  return portableNameViolation(c);
}

/**
 * Renders a path template. `renderText` is the content renderer, bound to the path budget; the
 * limit bounds each component and then the whole path.
 */
export function renderPathTemplate(
  path: string,
  data: Record<string, unknown>,
  limit: number,
  renderText: (template: string) => string,
  checkSize: (template: string) => void
): string {
  const components = parseTokenPath(path);
  if (!components || !components.some(hasToken)) return renderText(path);
  checkSize(path);
  const rendered: string[] = [];
  let total = 0;
  components.forEach((parts, i) => {
    const out = renderComponent(parts, data, renderText);
    if (hasToken(parts)) {
      const violation = renderedComponentViolation(out);
      if (violation) {
        const shown = components.map((ps) => ps.map((p) => (p.token ? marker(p.token) : p.literal)).join("")).join("/");
        throw new TemplateRenderError("path-component", `templating: a rendered component of the path ${JSON.stringify(shown)} breaks the rule ${JSON.stringify(violation.rule)}`, violation);
      }
    }
    total += Buffer.byteLength(out, "utf8") + (i > 0 ? 1 : 0);
    if (total > limit) throw new TemplateRenderError("output-budget", `templating: path budget exceeded: ${total} > ${limit} bytes`, { resource: "path" });
    rendered.push(out);
  });
  return rendered.join("/");
}

function renderComponent(parts: readonly Part[], data: Record<string, unknown>, renderText: (template: string) => string): string {
  let template = "";
  let present = false;
  for (const p of parts) {
    if (p.token === undefined) template += p.literal;
    else if (Object.hasOwn(data, p.token.key)) {
      present = true;
      template += action(p.token);
    } else template += marker(p.token);
  }
  return present ? renderText(template) : template;
}

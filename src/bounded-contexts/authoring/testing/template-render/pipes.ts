// The case transforms of the engine's renderer. They work per code point with the simple case
// mappings, as Go's unicode package does, and never with the full mappings JavaScript applies to a
// whole string ("ß".toUpperCase() is "SS", the engine's upper leaves it).
const UPPER = /^\p{Lu}$/u;
const LOWER = /^\p{Ll}$/u;
const DIGIT = /^\p{Nd}$/u;

function mapCodePoint(ch: string, to: "upper" | "lower"): string {
  const mapped = to === "upper" ? ch.toUpperCase() : ch.toLowerCase();
  if ([...mapped].length === 1) return mapped;
  return to === "lower" && ch === "İ" ? "i" : ch;
}

export const upper = (s: string): string => [...s].map((ch) => mapCodePoint(ch, "upper")).join("");
export const lower = (s: string): string => [...s].map((ch) => mapCodePoint(ch, "lower")).join("");

function splitWords(s: string): string[] {
  const runes = [...s];
  const words: string[] = [];
  let current = "";
  const flush = (): void => {
    if (current !== "") words.push(current);
    current = "";
  };
  runes.forEach((r, i) => {
    if (r === "-" || r === "_" || r === " ") return flush();
    if (i > 0 && UPPER.test(r)) {
      const prev = runes[i - 1]!;
      const next = runes[i + 1];
      if (LOWER.test(prev) || DIGIT.test(prev) || (UPPER.test(prev) && next !== undefined && LOWER.test(next))) flush();
    }
    current += r;
  });
  flush();
  return words;
}

const firstUpper = (s: string): string => (s === "" ? s : mapCodePoint([...s][0]!, "upper") + s.slice([...s][0]!.length));
const firstLower = (s: string): string => (s === "" ? s : mapCodePoint([...s][0]!, "lower") + s.slice([...s][0]!.length));

export const PIPES: Readonly<Record<string, (s: string) => string>> = {
  capitalize: firstUpper,
  upper,
  lower,
  dasherize: (s) => splitWords(s).map(lower).join("-"),
  underscore: (s) => splitWords(s).map(lower).join("_"),
  classify: (s) => splitWords(s).map(firstUpper).join(""),
  camelize: (s) => splitWords(s).map((w, i) => (i === 0 ? firstLower(w) : firstUpper(w))).join(""),
};

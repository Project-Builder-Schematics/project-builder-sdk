import type { Node } from "web-tree-sitter";

const MODIFIERS: string[] = ["visibility_modifier", "static_modifier", "abstract_modifier", "final_modifier", "readonly_modifier"];

// A declaration may hold each modifier keyword once, and a visibility counts as one keyword
// whichever it is, so `public private` fails like `public public`.
function modifiersHold(root: Node): boolean {
  const seen = new Map<number, Set<string>>();
  for (const modifier of root.descendantsOfType(MODIFIERS)) {
    const parent = modifier!.parent;
    if (parent === null) continue;
    const kinds = seen.get(parent.id) ?? new Set<string>();
    if (kinds.has(modifier!.type)) return false;
    kinds.add(modifier!.type);
    seen.set(parent.id, kinds);
    if (kinds.has("abstract_modifier") && kinds.has("final_modifier")) return false;
  }
  return true;
}

function parentsHold(root: Node): boolean {
  return root.descendantsOfType(["class_declaration", "anonymous_class"]).every((type) => {
    const base = type!.namedChildren.find((child) => child.type === "base_clause");
    return base === undefined || base.namedChildren.filter((child) => child.type !== "comment").length <= 1;
  });
}

// An abstract constructor and an interface constructor have no body to assign a promoted property in.
function promotesInConstructor(parameters: Node): boolean {
  const owner = parameters.parent;
  return (
    owner?.type === "method_declaration" &&
    owner.childForFieldName("name")?.text.toLowerCase() === "__construct" &&
    !owner.children.some((child) => child.type === "abstract_modifier") &&
    owner.parent?.parent?.type !== "interface_declaration"
  );
}

function parametersHold(root: Node): boolean {
  return root.descendantsOfType("formal_parameters").every((node) => {
    const parameters = node!.namedChildren.filter((child) => child.type !== "comment");
    const variadic = parameters.findIndex((parameter) => parameter.type === "variadic_parameter");
    if (variadic !== -1 && variadic !== parameters.length - 1) return false;
    return !parameters.some((parameter) => parameter.type === "property_promotion_parameter") || promotesInConstructor(node!);
  });
}

/**
 * True when `root` has none of the PHP compile errors tree-sitter-php accepts: a class with two
 * parents, two of the same modifier or two visibilities on one declaration, `abstract` with
 * `final`, a promoted parameter outside a concrete `__construct`, and a parameter after a
 * variadic one. PHP's other compile errors still pass.
 */
export function compileChecksHold(root: Node): boolean {
  return modifiersHold(root) && parentsHold(root) && parametersHold(root);
}

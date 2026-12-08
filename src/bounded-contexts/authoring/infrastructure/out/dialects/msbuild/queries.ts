import type { MsbuildDocument } from "./ast.ts";
import { readElements, type XmlElement } from "./xml.ts";

export type ProjectReferenceEntry = { path: string; conditional: boolean; line: number; column: number };
export type PackageReferenceEntry = { name: string; version?: string; conditional: boolean; line: number; column: number };
export type SolutionProjectEntry = { path: string; folder?: string; line: number; column: number };

type Placed = { element: XmlElement; parent: XmlElement; folder: string | undefined };

/** Every descendant of `root` named `name` in document order, with its parent and the `Name` of its nearest enclosing `Folder`. */
function collect(root: XmlElement, name: string): Placed[] {
  const found: Placed[] = [];
  const visit = (element: XmlElement, parent: XmlElement, folder: string | undefined): void => {
    if (element.name === name) found.push({ element, parent, folder });
    const inner = element.name === "Folder" ? (element.attributes.get("Name") ?? folder) : folder;
    for (const child of element.children) visit(child, element, inner);
  };
  for (const child of root.children) visit(child, root, undefined);
  return found;
}

// Line starts are found once per query, so placing every entry of a file stays linear in its size.
function placer(text: string): (offset: number) => { line: number; column: number } {
  const starts = [0];
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) starts.push(at + 1);
  return (offset) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (starts[middle]! <= offset) low = middle;
      else high = middle - 1;
    }
    return { line: low + 1, column: offset - starts[low]! + 1 };
  };
}

const isConditional = ({ element, parent }: Placed): boolean =>
  element.attributes.has("Condition") || (parent.name === "ItemGroup" && parent.attributes.has("Condition"));

const decode = (text: string): string =>
  text.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" })[name]!);

function versionOf(text: string, element: XmlElement): string | undefined {
  const attribute = element.attributes.get("Version");
  if (attribute !== undefined) return attribute;
  const child = element.children.find((c) => c.name === "Version");
  return child === undefined ? undefined : decode(text.slice(child.openEnd, child.closeStart).trim());
}

/**
 * One entry for each `ProjectReference` of a file whose root is `Project`, in document order. An
 * element without an `Include` attribute is left out.
 */
export function getProjectReferences(doc: MsbuildDocument): ProjectReferenceEntry[] {
  const root = readElements(doc.text);
  if (root?.name !== "Project") return [];
  const place = placer(doc.text);
  return collect(root, "ProjectReference").flatMap((item) => {
    const path = item.element.attributes.get("Include");
    if (path === undefined) return [];
    return [{ path, conditional: isConditional(item), ...place(item.element.start) }];
  });
}

/**
 * One entry for each `PackageReference` of a file whose root is `Project`, in document order, with
 * its `Version` attribute or `Version` child element when it has one. An element without an
 * `Include` attribute (such as a central-package-management `Update`) is left out.
 */
export function getPackageReferences(doc: MsbuildDocument): PackageReferenceEntry[] {
  const root = readElements(doc.text);
  if (root?.name !== "Project") return [];
  const place = placer(doc.text);
  return collect(root, "PackageReference").flatMap((item) => {
    const name = item.element.attributes.get("Include");
    if (name === undefined) return [];
    const version = versionOf(doc.text, item.element);
    return [{ name, ...(version === undefined ? {} : { version }), conditional: isConditional(item), ...place(item.element.start) }];
  });
}

/** One entry for each `Project` of a file whose root is `Solution`, in document order. */
export function getProjects(doc: MsbuildDocument): SolutionProjectEntry[] {
  const root = readElements(doc.text);
  if (root?.name !== "Solution") return [];
  const place = placer(doc.text);
  return collect(root, "Project").flatMap(({ element, folder }) => {
    const path = element.attributes.get("Path");
    if (path === undefined) return [];
    return [{ path, ...(folder === undefined ? {} : { folder }), ...place(element.start) }];
  });
}

import { Node, SyntaxKind, type ClassDeclaration, type Expression, type SourceFile } from "ts-morph";
import { unwrap } from "../typescript/array-element.ts";
import { declaredType } from "./ops.ts";
import { listElements, placeOf, propertyValue, readValue, type PlacedValue, type ReadValue } from "../typescript/queries.ts";

export type MetadataEntry = {
  decorator: "Component" | "NgModule";
  className: string;
  line: number;
  column: number;
  imports: PlacedValue[];
  providers: PlacedValue[];
  declarations?: PlacedValue[];
  exports?: PlacedValue[];
  bootstrap?: PlacedValue[];
};

export type Loader = { from: string; export?: string };
export type GuardKind = "canActivate" | "canActivateChild" | "canDeactivate" | "canMatch" | "canLoad";
export type RouteEntry = {
  path?: string;
  component?: string;
  loadComponent?: Loader;
  loadChildren?: Loader;
  guards: (PlacedValue & { kind: GuardKind })[];
  line: number;
  column: number;
};

export type MemberEntry = {
  className: string;
  name: string;
  kind: string;
  required: boolean;
  scope: "private" | "protected" | "public";
  type?: string;
  argument?: ReadValue;
  line: number;
  column: number;
};

const GUARDS: readonly GuardKind[] = ["canActivate", "canActivateChild", "canDeactivate", "canMatch", "canLoad"];
const MEMBER_DECORATORS = ["Component", "Directive", "Pipe", "Injectable", "Service"];
const MEMBER_CALLS = ["input", "input.required", "model", "model.required", "output", "signal", "computed", "inject"];

// The metadata object of a decorator, when its first argument is an object literal.
function metadataOf(cls: ClassDeclaration, decorator: string): Node | undefined {
  return cls.getDecorator(decorator)?.getArguments()[0];
}

function isTopLevel(node: Node): boolean {
  return Node.isSourceFile(node.getParent()?.getParent());
}

/** The metadata lists of every `@Component` and `@NgModule` class, at any depth (A-146). */
export function getMetadata(ast: SourceFile): MetadataEntry[] {
  return ast.getDescendantsOfKind(SyntaxKind.ClassDeclaration).flatMap((cls): MetadataEntry[] => {
    const name = cls.getNameNode();
    const decorator: MetadataEntry["decorator"] | undefined =
      cls.getDecorator("Component") !== undefined ? "Component" : cls.getDecorator("NgModule") !== undefined ? "NgModule" : undefined;
    if (decorator === undefined || name === undefined) return [];
    const metadata = metadataOf(cls, decorator);
    const base = {
      decorator,
      className: name.getText(),
      ...placeOf(name),
      imports: listElements(metadata, "imports"),
      providers: listElements(metadata, "providers"),
    };
    if (decorator === "Component") return [base];
    return [
      {
        ...base,
        declarations: listElements(metadata, "declarations"),
        exports: listElements(metadata, "exports"),
        bootstrap: listElements(metadata, "bootstrap"),
      },
    ];
  });
}

/** The `providers` of every top-level `ApplicationConfig` and of every inline `bootstrapApplication` config (A-147). */
export function getRootProviders(ast: SourceFile): PlacedValue[] {
  const providers: PlacedValue[] = [];
  ast.forEachDescendant((node) => {
    if (Node.isVariableDeclaration(node) && isTopLevel(node.getParent())) {
      const initializer = node.getInitializer();
      if (declaredType(node) === "ApplicationConfig" && initializer !== undefined) {
        providers.push(...listElements(unwrap(initializer), "providers"));
      }
    } else if (Node.isCallExpression(node) && node.getExpression().getText() === "bootstrapApplication") {
      const config = node.getArguments()[1];
      if (config !== undefined) providers.push(...listElements(unwrap(config as Expression), "providers"));
    }
  });
  return providers;
}

// `() => import("x")`, optionally `.then((m) => m.name)`.
function loaderOf(value: Node | undefined): Loader | undefined {
  const fn = value === undefined ? undefined : unwrap(value as Expression);
  if (!Node.isArrowFunction(fn) || Node.isBlock(fn.getBody())) return undefined;
  let body = unwrap(fn.getBody() as Expression);
  let exported: string | undefined;
  if (Node.isCallExpression(body)) {
    const callee = body.getExpression();
    if (Node.isPropertyAccessExpression(callee) && callee.getName() === "then") {
      const picker = body.getArguments()[0];
      const pick = Node.isArrowFunction(picker) && !Node.isBlock(picker.getBody()) ? unwrap(picker.getBody() as Expression) : undefined;
      if (Node.isPropertyAccessExpression(pick) && Node.isIdentifier(pick.getExpression())) exported = pick.getName();
      body = unwrap(callee.getExpression());
    }
  }
  if (!Node.isCallExpression(body) || body.getExpression().getKind() !== SyntaxKind.ImportKeyword) return undefined;
  const specifier = body.getArguments()[0];
  if (!Node.isStringLiteral(specifier)) return undefined;
  return { from: specifier.getLiteralValue(), ...(exported !== undefined && { export: exported }) };
}

function routeEntry(route: Node): RouteEntry {
  const path = propertyValue(route, "path");
  const component = propertyValue(route, "component");
  const loadComponent = loaderOf(propertyValue(route, "loadComponent"));
  const loadChildren = loaderOf(propertyValue(route, "loadChildren"));
  return {
    ...(Node.isStringLiteral(path) && { path: path.getLiteralValue() }),
    ...(component !== undefined && { component: component.getText() }),
    ...(loadComponent !== undefined && { loadComponent }),
    ...(loadChildren !== undefined && { loadChildren }),
    guards: GUARDS.flatMap((kind) => listElements(route, kind).map((guard) => ({ kind, ...guard }))),
    ...placeOf(route),
  };
}

/** Every route object of a `Routes` or `Route[]` variable and of a `RouterModule.forRoot` or `forChild` call (A-148). */
export function getRoutes(ast: SourceFile): RouteEntry[] {
  const routes: RouteEntry[] = [];
  const read = (list: Node | undefined) => {
    const array = list === undefined ? undefined : unwrap(list as Expression);
    if (!Node.isArrayLiteralExpression(array)) return;
    for (const element of array.getElements()) if (Node.isObjectLiteralExpression(element)) routes.push(routeEntry(element));
  };
  ast.forEachDescendant((node) => {
    if (Node.isVariableDeclaration(node) && isTopLevel(node.getParent())) {
      const initializer = node.getInitializer();
      if (["Routes", "Route[]"].includes(declaredType(node) ?? "")) read(initializer);
    } else if (Node.isCallExpression(node)) {
      const callee = node.getExpression();
      if (Node.isPropertyAccessExpression(callee) && callee.getExpression().getText() === "RouterModule" && ["forRoot", "forChild"].includes(callee.getName())) {
        read(node.getArguments()[0]);
      }
    }
  });
  return routes;
}

/** The signal-based members and injections of every decorated class, at any depth (A-149). */
export function getMembers(ast: SourceFile): MemberEntry[] {
  const members: MemberEntry[] = [];
  for (const cls of ast.getDescendantsOfKind(SyntaxKind.ClassDeclaration)) {
    const className = cls.getName();
    if (className === undefined || !MEMBER_DECORATORS.some((decorator) => cls.getDecorator(decorator) !== undefined)) continue;
    for (const property of cls.getProperties()) {
      const call = property.getInitializer();
      if (!Node.isCallExpression(call)) continue;
      const callee = call.getExpression().getText();
      if (!MEMBER_CALLS.includes(callee)) continue;
      const type = call.getTypeArguments()[0]?.getText();
      const argument = call.getArguments()[0];
      members.push({
        className,
        name: property.getName(),
        kind: callee.replace(/\.required$/, ""),
        required: callee.endsWith(".required"),
        scope: property.getScope(),
        ...(type !== undefined && { type }),
        ...(argument !== undefined && { argument: readValue(argument) }),
        ...placeOf(property),
      });
    }
  }
  return members;
}

import { describe, it, expect } from "bun:test";
import * as angular from "../../../../../../../src/dialects/angular/index.ts";
import { parse, print } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/typescript/ast.ts";
import {
  getMembers,
  getMetadata,
  getRootProviders,
  getRoutes,
} from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/angular/queries.ts";
import { defineFactory } from "../../../../../../../src/bounded-contexts/authoring/application/usecases/run-factory/context.ts";
import { makeSpyClient, collectModifies } from "../../../../../../support/spy-client.ts";

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));

describe("getMetadata (A-146)", () => {
  it("returns the lists of a component", () => {
    const source = [
      'import { Component } from "@angular/core";',
      "",
      "@Component({",
      '  selector: "app-root",',
      "  imports: [RouterOutlet],",
      '  providers: [{ provide: API_URL, useValue: "/api" }],',
      '  template: "<router-outlet />",',
      "})",
      "export class AppComponent {}",
      "",
    ].join("\n");
    const found = getMetadata(parse(source));
    expect(json(found)).toEqual([
      {
        decorator: "Component",
        className: "AppComponent",
        line: 9,
        column: 14,
        imports: [{ text: "RouterOutlet", constant: false, line: 5, column: 13 }],
        providers: [
          {
            text: '{ provide: API_URL, useValue: "/api" }',
            constant: false,
            spread: false,
            line: 6,
            column: 15,
            properties: [
              { name: "provide", text: "API_URL", constant: false },
              { name: "useValue", text: '"/api"', constant: true, value: "/api" },
            ],
          },
        ],
      },
    ]);
    expect(json(found)).toEqual(found);
  });

  it("returns every list of an NgModule, empty when it is missing", () => {
    const source = "@NgModule({ declarations: [AppComponent], bootstrap: [AppComponent] })\nexport class AppModule {}\n";
    expect(json(getMetadata(parse(source)))).toEqual([
      {
        decorator: "NgModule",
        className: "AppModule",
        line: 2,
        column: 14,
        imports: [],
        declarations: [{ text: "AppComponent", constant: false, line: 1, column: 28 }],
        providers: [],
        exports: [],
        bootstrap: [{ text: "AppComponent", constant: false, line: 1, column: 55 }],
      },
    ]);
  });

  it("returns an entry for each decorated class at any depth, and [] with none", () => {
    const source = "@Component({})\nclass A {}\nfunction f() {\n  @NgModule({ imports: [X] })\n  class B {}\n}\n@Component()\nclass C {}\n";
    const found = getMetadata(parse(source));
    expect(found.map((m) => `${m.decorator}:${m.className}`)).toEqual(["Component:A", "NgModule:B", "Component:C"]);
    expect(found[2]).toEqual({ decorator: "Component", className: "C", line: 8, column: 7, imports: [], providers: [] });
    expect(getMetadata(parse("class D {}\n"))).toEqual([]);
  });
});

describe("getRootProviders (A-147)", () => {
  it("returns each provider of the application config", () => {
    const source = [
      'import { ApplicationConfig } from "@angular/core";',
      "",
      "export const appConfig: ApplicationConfig = {",
      "  providers: [provideRouter(routes), provideHttpClient()],",
      "};",
      "",
    ].join("\n");
    expect(json(getRootProviders(parse(source)))).toEqual([
      { text: "provideRouter(routes)", constant: false, line: 4, column: 15 },
      { text: "provideHttpClient()", constant: false, line: 4, column: 38 },
    ]);
  });

  it("reads a satisfies config and an inline bootstrapApplication config, in file order", () => {
    const source = [
      "const a = { providers: [A] } satisfies ApplicationConfig;",
      "bootstrapApplication(App, { providers: [B, C] });",
      "bootstrapApplication(App, config);",
      "bootstrapApplication(App);",
      "const other: Other = { providers: [D] };",
      "",
    ].join("\n");
    expect(getRootProviders(parse(source)).map((p) => p.text)).toEqual(["A", "B", "C"]);
  });

  it("returns [] when the only config is imported or the providers are missing", () => {
    expect(getRootProviders(parse('import { config } from "./c";\nbootstrapApplication(App, config);\n'))).toEqual([]);
    expect(getRootProviders(parse("export const c: ApplicationConfig = {};\n"))).toEqual([]);
  });
});

describe("getRoutes (A-148)", () => {
  const ROUTES = [
    'import { Routes } from "@angular/router";',
    'import { HomeComponent } from "./home.component";',
    "",
    "export const routes: Routes = [",
    '  { path: "", component: HomeComponent },',
    '  { path: "admin", canActivate: [authGuard], loadChildren: () => import("./admin/routes").then((m) => m.ADMIN_ROUTES) },',
    '  { path: "about", loadComponent: () => import("./about.component") },',
    '  { path: "**", redirectTo: "" },',
    "];",
    "",
  ].join("\n");

  it("returns each route with its component or what it loads, and its guards", () => {
    const found = getRoutes(parse(ROUTES));
    expect(json(found)).toEqual([
      { path: "", component: "HomeComponent", guards: [], line: 5, column: 3 },
      {
        path: "admin",
        loadChildren: { from: "./admin/routes", export: "ADMIN_ROUTES" },
        line: 6,
        column: 3,
        guards: [{ kind: "canActivate", text: "authGuard", constant: false, line: 6, column: 34 }],
      },
      { path: "about", loadComponent: { from: "./about.component" }, guards: [], line: 7, column: 3 },
      { path: "**", guards: [], line: 8, column: 3 },
    ]);
    expect(Object.keys(found[3]!).sort()).toEqual(["column", "guards", "line", "path"]);
    expect(json(found)).toEqual(found);
  });

  it("lists every guard kind in order and reads Route[], satisfies and RouterModule calls", () => {
    const source = [
      "const a: Route[] = [{ path: x, canLoad: [L], canMatch: [M], canDeactivate: [D], canActivateChild: [C], canActivate: [A], children: [{ path: 'c' }] }, 7];",
      "const b = [{ path: 'b' }] satisfies Routes;",
      "const c = [{ path: 'c' }];",
      "RouterModule.forRoot([{ path: 'root' }]);",
      "RouterModule.forChild([{ path: 'child', component: K }]);",
      "RouterModule.forRoot(a);",
      "",
    ].join("\n");
    const found = getRoutes(parse(source));
    expect(found.map((r) => r.path)).toEqual([undefined, "b", "root", "child"]);
    expect(found[0]!.guards.map((g) => g.kind)).toEqual(["canActivate", "canActivateChild", "canDeactivate", "canMatch", "canLoad"]);
    expect(found[3]!.component).toBe("K");
  });

  it("reads a loader that is not a plain import as absent", () => {
    const source = "const r: Routes = [{ path: 'a', loadComponent: () => { return import('./a'); }, loadChildren: () => import(spec) }];\n";
    expect(Object.keys(getRoutes(parse(source))[0]!).sort()).toEqual(["column", "guards", "line", "path"]);
  });

  it("returns [] with no routes", () => {
    expect(getRoutes(parse("const x = 1;\n"))).toEqual([]);
  });
});

describe("getMembers (A-149)", () => {
  const USER = [
    'import { Component, inject, input, output, signal, computed } from "@angular/core";',
    "",
    '@Component({ selector: "app-user", template: "" })',
    "export class UserComponent {",
    "  readonly id = input.required<string>();",
    '  readonly label = input("Guest");',
    "  readonly saved = output<string>();",
    "  protected readonly count = signal(0);",
    "  protected readonly double = computed(() => this.count() * 2);",
    "  private readonly http = inject(HttpClient);",
    "  readonly plain = 1;",
    "}",
    "",
  ].join("\n");

  it("returns each signal-based member and injection of the component", () => {
    const found = getMembers(parse(USER));
    expect(json(found)).toEqual([
      { className: "UserComponent", name: "id", kind: "input", required: true, scope: "public", type: "string", line: 5, column: 3 },
      { className: "UserComponent", name: "label", kind: "input", required: false, scope: "public", argument: { text: '"Guest"', constant: true, value: "Guest" }, line: 6, column: 3 },
      { className: "UserComponent", name: "saved", kind: "output", required: false, scope: "public", type: "string", line: 7, column: 3 },
      { className: "UserComponent", name: "count", kind: "signal", required: false, scope: "protected", argument: { text: "0", constant: true, value: 0 }, line: 8, column: 3 },
      { className: "UserComponent", name: "double", kind: "computed", required: false, scope: "protected", argument: { text: "() => this.count() * 2", constant: false }, line: 9, column: 3 },
      { className: "UserComponent", name: "http", kind: "inject", required: false, scope: "private", argument: { text: "HttpClient", constant: false }, line: 10, column: 3 },
    ]);
    expect(Object.keys(found[0]!)).not.toContain("argument");
  });

  it("covers model.required and every decorator, at any depth, and skips undecorated classes", () => {
    const source = [
      "@Injectable()",
      "class S { a = model.required<number>(); }",
      "class Plain { b = signal(1); }",
      "function f() {",
      "  @Directive({})",
      "  class D { c = signal<string | null>(null); }",
      "  @Pipe({ name: 'p' })",
      "  class P { d = foo(); e = signal.set(1); }",
      "  @Service()",
      "  class V { f = inject(X); }",
      "}",
      "",
    ].join("\n");
    const found = getMembers(parse(source));
    expect(found.map((m) => `${m.className}.${m.name}:${m.kind}:${m.required}`)).toEqual(["S.a:model:true", "D.c:signal:false", "V.f:inject:false"]);
    expect(found[1]!.type).toBe("string | null");
  });

  it("returns [] when there is no member", () => {
    expect(getMembers(parse("@Component({})\nclass A {}\n"))).toEqual([]);
  });
});

describe("angular queries through a handle", () => {
  it("do not mutate the AST", () => {
    const source = 'const r: Routes = [{ path: "a", canActivate: [G] }];\n@Component({ imports: [A] })\nclass C { s = signal(1); }\n';
    const ast = parse(source);
    getMetadata(ast);
    getRootProviders(ast);
    getRoutes(ast);
    getMembers(ast);
    expect(print(ast)).toBe(source);
  });

  it("end the chain with the data and leave the file unchanged", async () => {
    const source = 'export const routes: Routes = [{ path: "a", component: A }];\n';
    const { client, emitted } = makeSpyClient({ "a.routes.ts": source });
    let found: unknown;
    await defineFactory<void>(async () => {
      found = await angular.find("a.routes.ts").getRoutes();
    })(undefined, { client });
    expect(found).toEqual([{ path: "a", component: "A", guards: [], line: 1, column: 32 }]);
    expect(collectModifies(emitted).length).toBe(0);
    expect(await client.read("a.routes.ts")).toBe(source);
  });

  it("see the ops chained before them", async () => {
    const { client } = makeSpyClient({ "a.routes.ts": "export const routes: Routes = [];\n" });
    let found: unknown;
    await defineFactory<void>(async () => {
      found = await angular.find("a.routes.ts").addRoute({ path: "x", component: "X", from: "./x" }).getRoutes();
    })(undefined, { client });
    expect(found).toMatchObject([{ path: "x", component: "X" }]);
  });
});

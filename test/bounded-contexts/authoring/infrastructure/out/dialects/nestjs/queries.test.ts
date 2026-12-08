import { describe, it, expect } from "bun:test";
import * as nestjs from "../../../../../../../src/dialects/nestjs/index.ts";
import { parse, print } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/typescript/ast.ts";
import { getModules } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/nestjs/queries.ts";
import { defineFactory } from "../../../../../../../src/bounded-contexts/authoring/application/usecases/run-factory/context.ts";
import { makeSpyClient, collectModifies } from "../../../../../../support/spy-client.ts";

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));

const USERS_MODULE = `import { Module } from "@nestjs/common";
import { UsersService } from "./users.service";
import { UsersController } from "./users.controller";

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true })],
  controllers: [UsersController],
  providers: [UsersService, { provide: "KEY", useValue: "secret" }],
})
export class UsersModule {}
`;

describe("getModules (A-145)", () => {
  it("returns each list of the module, an element as a read value", () => {
    const found = getModules(parse(USERS_MODULE));
    expect(json(found)).toEqual([
      {
        className: "UsersModule",
        line: 10,
        column: 14,
        imports: [{ text: "ConfigModule.forRoot({ isGlobal: true })", constant: false, line: 6, column: 13 }],
        controllers: [{ text: "UsersController", constant: false, line: 7, column: 17 }],
        providers: [
          { text: "UsersService", constant: false, line: 8, column: 15 },
          {
            text: '{ provide: "KEY", useValue: "secret" }',
            constant: false,
            spread: false,
            line: 8,
            column: 29,
            properties: [
              { name: "provide", text: '"KEY"', constant: true, value: "KEY" },
              { name: "useValue", text: '"secret"', constant: true, value: "secret" },
            ],
          },
        ],
        exports: [],
      },
    ]);
    expect(json(found)).toEqual(found);
  });

  it("returns [] for a file with no module", () => {
    expect(getModules(parse("export class A {}\n"))).toEqual([]);
  });

  it("returns an entry for each module, with empty lists when the decorator has no object literal", () => {
    const source = '@Module()\nexport class A {}\n@Module(options)\nexport class B {}\n@Module({ exports: [X] })\nclass C {}\n';
    const found = getModules(parse(source));
    expect(found.map((m) => m.className)).toEqual(["A", "B", "C"]);
    expect(found[0]).toMatchObject({ providers: [], controllers: [], imports: [], exports: [] });
    expect(found[1]).toMatchObject({ providers: [], controllers: [], imports: [], exports: [] });
    expect(found[2]!.exports).toEqual([{ text: "X", constant: false, line: 5, column: 21 }]);
  });

  it("ignores a module class that is not top level and a list that is not an array literal", () => {
    const source = 'function f() {\n  @Module({ providers: [A] })\n  class Inner {}\n}\n@Module({ providers: list })\nexport class B {}\n';
    const found = getModules(parse(source));
    expect(found.map((m) => m.className)).toEqual(["B"]);
    expect(found[0]!.providers).toEqual([]);
  });

  it("does not mutate the AST", () => {
    const ast = parse(USERS_MODULE);
    getModules(ast);
    expect(print(ast)).toBe(USERS_MODULE);
  });
});

describe("getModules through a handle", () => {
  it("ends the chain with the data, sees the ops chained before it and leaves the file unchanged", async () => {
    const { client, emitted } = makeSpyClient({ "users.module.ts": USERS_MODULE });
    let found: Awaited<ReturnType<ReturnType<typeof nestjs.find>["getModules"]>> | undefined;
    await defineFactory<void>(async () => {
      found = await nestjs.find("users.module.ts").getModules();
    })(undefined, { client });
    expect(found?.[0]?.className).toBe("UsersModule");
    expect(collectModifies(emitted).length).toBe(0);
    expect(await client.read("users.module.ts")).toBe(USERS_MODULE);

    const chained = makeSpyClient({ "a.module.ts": "@Module({})\nexport class A {}\n" });
    let afterOp: typeof found;
    await defineFactory<void>(async () => {
      afterOp = await nestjs.find("a.module.ts").addProvider("S", "./s").getModules();
    })(undefined, { client: chained.client });
    expect(afterOp?.[0]?.providers.map((p) => p.text)).toEqual(["S"]);
  });
});

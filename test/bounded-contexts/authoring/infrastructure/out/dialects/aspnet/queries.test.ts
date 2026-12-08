import { describe, it, expect } from "bun:test";
import * as aspnet from "../../../../../../../src/dialects/aspnet/index.ts";
import { parse, print } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/csharp/ast.ts";
import { getServices } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/aspnet/queries.ts";
import { defineFactory } from "../../../../../../../src/bounded-contexts/authoring/application/usecases/run-factory/context.ts";
import { makeSpyClient, collectModifies } from "../../../../../../support/spy-client.ts";

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));

describe("getServices (A-154)", () => {
  it("returns each registration with its lifetime and types", () => {
    const source = [
      "var builder = WebApplication.CreateBuilder(args);",
      "builder.Services.AddScoped<IUserService, UserService>();",
      "builder.Services.AddSingleton<Clock>();",
      "builder.Services.AddTransient<IMailer>(sp => new SmtpMailer());",
      "var app = builder.Build();",
      "",
    ].join("\n");
    expect(json(getServices(parse(source)))).toEqual([
      { lifetime: "Scoped", service: "IUserService", implementation: "UserService", args: [], line: 2, column: 1 },
      { lifetime: "Singleton", service: "Clock", implementation: "Clock", args: [], line: 3, column: 1 },
      { lifetime: "Transient", service: "IMailer", implementation: "IMailer", args: [{ text: "sp => new SmtpMailer()", constant: false }], line: 4, column: 1 },
    ]);
  });

  it("leaves service and implementation out without type arguments, and reads constant arguments", () => {
    const source = 'const string Name = "a";\nservices.AddSingleton(Name);\nother?.AddScoped<A>();\nservices.AddDbContext<Db>();\n';
    const found = json(getServices(parse(source)));
    expect(found).toEqual([
      { lifetime: "Singleton", args: [{ text: "Name", constant: true, value: "a" }], line: 2, column: 1 },
      { lifetime: "Scoped", service: "A", implementation: "A", args: [], line: 3, column: 1 },
    ]);
    expect(found[0]).not.toHaveProperty("service");
  });

  it("reads `this` passed to a registration", () => {
    const [service] = json(getServices(parse("services.AddSingleton<IClock>(this);\n")));
    expect([service!.lifetime, service!.args]).toEqual(["Singleton", [{ text: "this", constant: false }]]);
  });

  it("returns [] when nothing is registered and leaves the file as it is", () => {
    const doc = parse("class A {}\n");
    expect(getServices(doc)).toEqual([]);
    expect(print(doc)).toBe("class A {}\n");
  });

  it("is a query of the handle, alongside the C# ones", async () => {
    const source = "services.AddScoped<IFoo, Foo>();\n";
    const { client, emitted } = makeSpyClient({ "Program.cs": source });
    let services: unknown;
    let calls: unknown;
    await defineFactory<void>(async () => {
      services = await aspnet.find("Program.cs").getServices();
      calls = await aspnet.find("Program.cs").calls("services.AddScoped");
    })(undefined, { client });
    expect(services).toMatchObject([{ lifetime: "Scoped", service: "IFoo", implementation: "Foo" }]);
    expect(calls).toMatchObject([{ typeArguments: ["IFoo", "Foo"] }]);
    expect(collectModifies(emitted).length).toBe(0);
  });
});

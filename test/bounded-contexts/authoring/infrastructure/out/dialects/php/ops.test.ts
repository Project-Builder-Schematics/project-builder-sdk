// Edge cases of the PHP ops beyond the rule scenarios. The grammar accepts code PHP refuses, so
// these pin the preconditions that keep each op from writing such code.
import { describe, it } from "bun:test";
import { expectFile, expectReject } from "./harness.ts";

describe("addBaseType (A-196)", () => {
  it("never writes a second parent: another parent rejects, the same one written differently changes nothing", async () => {
    await expectReject("<?php\nclass A extends B {}\n", (h) => h.addBaseType("A", "C"), "has one parent");
    await expectFile("<?php\nclass A extends \\Lib\\Base {}\n", (h) => h.addBaseType("A", "lib\\base"), "<?php\nclass A extends \\Lib\\Base {}\n");
  });
});

describe("addInterface (A-197)", () => {
  it("never lists an interface twice, whatever its case or leading backslash", async () => {
    await expectFile("<?php\nclass A implements \\Countable {}\n", (h) => h.addInterface("A", "countable"), "<?php\nclass A implements \\Countable {}\n");
  });

  it("writes the clause after the parent of a class with attributes and modifiers", async () => {
    await expectFile("<?php\n#[Entity]\nfinal class A extends B {}\n", (h) => h.addInterface("A", "I"), "<?php\n#[Entity]\nfinal class A extends B implements I {}\n");
  });
});

describe("type kinds in messages", () => {
  it("writes `an` before interface and enum", async () => {
    await expectReject("<?php\ninterface A {}\n", (h) => h.addInterface("A", "I"), "an interface implements no interface");
    await expectReject("<?php\nenum A {}\n", (h) => h.addBaseType("A", "B"), "an enum has no parent");
    await expectReject("<?php\ninterface A {}\n", (h) => h.addConstructorParameter("A", "n", "int"), "edit an interface with .modify()");
  });
});

describe("addMember (A-198)", () => {
  it("writes the member as given, since member code is trusted (A-191)", async () => {
    await expectFile("<?php\nclass A\n{\n}\n", (h) => h.addMember("A", "use HasId;"), "<?php\nclass A\n{\n    use HasId;\n}\n");
  });

  it("rejects a source that is not one member", async () => {
    await expectReject("<?php\nclass A {}\n", (h) => h.addMember("A", "function f() {} }"), "`source` must be exactly one member");
    await expectReject("<?php\nclass A {}\n", (h) => h.addMember("A", "public $a; } class X { public $b;"), "`source` must be exactly one member");
  });

  it("rejects a member PHP refuses at compile time, which the file would then fail to parse (A-240)", async () => {
    await expectReject("<?php\nclass A {}\n", (h) => h.addMember("A", "public public $a;"), "`source` must be exactly one member");
    await expectReject("<?php\nclass A {}\n", (h) => h.addMember("A", "function f(...$a, $b) {}"), "`source` must be exactly one member");
    await expectReject("<?php\nclass A {}\n", (h) => h.addMember("A", "abstract final function f();"), "`source` must be exactly one member");
  });
});

describe("addConstructorParameter (A-199)", () => {
  it("never writes a parameter after a variadic one", async () => {
    await expectReject("<?php\nclass A\n{\n    public function __construct(int ...$ids) {}\n}\n", (h) => h.addConstructorParameter("A", "orders", "OrderStore"), "variadic");
  });

  it("edits only __construct, compared ignoring case, never another method", async () => {
    await expectFile(
      "<?php\nclass A\n{\n    public function setUp(int $x): void {}\n\n    public function __CONSTRUCT() {}\n}\n",
      (h) => h.addConstructorParameter("A", "orders", "OrderStore"),
      "<?php\nclass A\n{\n    public function setUp(int $x): void {}\n\n    public function __CONSTRUCT(private readonly OrderStore $orders) {}\n}\n"
    );
  });

  it("keeps a doc comment with the first method when it adds a constructor before it", async () => {
    await expectFile(
      "<?php\nclass A\n{\n    /** Runs. */\n    public function run(): void {}\n}\n",
      (h) => h.addConstructorParameter("A", "orders", "OrderStore"),
      "<?php\nclass A\n{\n    public function __construct(private readonly OrderStore $orders)\n    {\n    }\n\n    /** Runs. */\n    public function run(): void {}\n}\n"
    );
  });

  it("adds the constructor inside a class whose first method shares a line with the opening brace", async () => {
    await expectFile(
      "<?php\nfinal class A { public function run(): void {} }\n",
      (h) => h.addConstructorParameter("A", "orders", "OrderStore"),
      "<?php\nfinal class A { public function __construct(private readonly OrderStore $orders) {} public function run(): void {} }\n"
    );
  });

  it("rejects `this` as a name and a type that names no class with `from`", async () => {
    await expectReject("<?php\nclass A {}\n", (h) => h.addConstructorParameter("A", "this", "int"), "`name`");
    await expectReject("<?php\nclass A {}\n", (h) => h.addConstructorParameter("A", "n", "int", { from: "App" }), "`type`");
  });

  it("imports the type with `from` in the same edit", async () => {
    await expectFile(
      "<?php\n\nnamespace App;\n\nclass A\n{\n}\n",
      (h) => h.addConstructorParameter("A", "clock", "Clock", { from: "Psr\\Clock" }),
      "<?php\n\nnamespace App;\n\nuse Psr\\Clock\\Clock;\n\nclass A\n{\n    public function __construct(private readonly Clock $clock)\n    {\n    }\n}\n"
    );
  });
});

describe("addUse (A-194)", () => {
  it("adds the statement after the opening tag of a file without a namespace, separated by a blank line", async () => {
    await expectFile("<?php\nclass A {}\n", (h) => h.addUse("Psr\\Clock"), "<?php\n\nuse Psr\\Clock;\n\nclass A {}\n");
  });

  it("keeps CRLF line endings", async () => {
    await expectFile("<?php\r\n\r\nnamespace Shop;\r\n\r\nuse A\\B;\r\n", (h) => h.addUse("A\\C"), "<?php\r\n\r\nnamespace Shop;\r\n\r\nuse A\\B;\r\nuse A\\C;\r\n");
  });

  it("compares constant names exactly, so a constant differing in case is another name", async () => {
    await expectFile("<?php\nuse const A\\X;\n", (h) => h.addUse("A\\x", { const: true }), "<?php\nuse const A\\X;\nuse const A\\x;\n");
  });
});

import { describe, it, expect } from "bun:test";
import * as php from "../../../../../../../src/dialects/php/index.ts";
import { apply } from "./harness.ts";

const wrap = (member: string): string => `<?php\nclass A {\n${member}\n}\n`;

describe("isValidPhp refuses the compile errors the grammar skips", () => {
  it.each([
    ["a class with two parents", "<?php\nclass A extends B, C {}\n"],
    ["an anonymous class with two parents", "<?php\n$o = new class extends B, C {};\n"],
    ["abstract final on a class", "<?php\nabstract final class A {}\n"],
    ["final abstract on a class", "<?php\nfinal abstract class A {}\n"],
    ["final twice on a class", "<?php\nfinal final class A {}\n"],
    ["readonly twice on a class", "<?php\nreadonly readonly class A {}\n"],
    ["abstract final on a method", wrap("abstract final function f();")],
    ["static twice on a method", wrap("public static static function f() {}")],
    ["public twice on a property", wrap("public public $x;")],
    ["two visibilities on a method", wrap("public private function f() {}")],
    ["two visibilities on a constant", wrap("public protected const X = 1;")],
    ["readonly twice on a property", wrap("public readonly readonly int $x;")],
    ["two visibilities in an enum", "<?php\nenum E { public public function f() {} }\n"],
    ["two visibilities in a trait", "<?php\ntrait T { public public $x; }\n"],
    ["a promoted parameter in a method", wrap("function f(public $x) {}")],
    ["a promoted parameter in a function", "<?php\nfunction f(private $x) {}\n"],
    ["a promoted parameter in a closure", "<?php\n$c = function (public $x) {};\n"],
    ["a promoted parameter in an arrow function", "<?php\n$c = fn(protected $x) => 1;\n"],
    ["a promoted parameter in a constructor of the wrong name", wrap("function __constructor(public $x) {}")],
    ["a promoted parameter in an abstract constructor", "<?php\nabstract class A { abstract function __construct(public $x); }\n"],
    ["a promoted parameter in an interface constructor", "<?php\ninterface I { function __construct(public $x); }\n"],
    ["a parameter after a variadic one in a function", "<?php\nfunction f(...$a, $b) {}\n"],
    ["a parameter after a typed variadic one in a method", wrap("function f(int ...$a, $b = 1) {}")],
    ["a parameter after a variadic one in a closure", "<?php\n$c = function (...$a, $b) {};\n"],
    ["a parameter after a variadic one in an arrow function", "<?php\n$c = fn(...$a, $b) => 1;\n"],
    ["a parameter after a variadic one in a constructor", wrap("function __construct(...$a, public $b) {}")],
  ])("%s", (_name, source) => {
    expect(php.isValidPhp(source)).toBe(false);
  });

  it.each([
    ["an interface that extends several interfaces", "<?php\ninterface I extends J, K {}\n"],
    ["a class with one parent and several interfaces", "<?php\nclass A extends B implements C, D {}\n"],
    ["abstract and final on different declarations", "<?php\nabstract class A { final function f() {} }\nfinal class B {}\n"],
    ["a final readonly class", "<?php\nfinal readonly class A {}\n"],
    ["one visibility with static and final", wrap("final public static function f() {}")],
    ["a visibility on a property and a readonly one", wrap("public readonly int $x;\nprivate static $y;")],
    ["a static closure and a static arrow function", "<?php\n$c = static function () {};\n$d = static fn() => 1;\n"],
    ["a promoted parameter in a constructor, in any letter case", wrap("function __CONSTRUCT(public $x, private readonly int $y = 1, protected $z, ...$rest) {}")],
    ["a promoted parameter in a constructor of an anonymous class", "<?php\n$o = new class(1) { function __construct(public int $x) {} };\n"],
    ["a promoted parameter in a trait constructor", "<?php\ntrait T { function __construct(public $x) {} }\n"],
    ["a variadic parameter last, after promoted ones", wrap("function __construct(public $a, private $b, ...$rest) {}")],
    ["a plain parameter list", "<?php\nfunction f($a, int $b = 1, &...$c) {}\n"],
    ["a closure with a use list and a variadic parameter", "<?php\n$c = function ($a, ...$b) use ($z) {};\n"],
    ["an error PHP finds only at compile time elsewhere, such as an abstract private method", wrap("abstract private function f();")],
  ])("accepts %s", (_name, source) => {
    expect(php.isValidPhp(source)).toBe(true);
  });
});

describe("a file with a compile error the grammar skips fails the factory", () => {
  it.each([
    ["two parents", "<?php\nclass A extends B, C {}\n"],
    ["abstract final", "<?php\nabstract final class A {}\n"],
    ["a duplicate modifier", wrap("public public $x;")],
    ["a promoted parameter outside a constructor", wrap("function f(public $x) {}")],
    ["a parameter after a variadic one", "<?php\nfunction f(...$a, $b) {}\n"],
  ])("%s", async (_name, source) => {
    const outcome = await apply(source, (h) => h.getTypes());
    expect(outcome.error?.message).toContain('could not parse "a.php"');
    expect(outcome.error).not.toHaveProperty("line");
    expect(outcome.error).not.toHaveProperty("column");
    expect(outcome.modifies).toBe(0);
    expect(outcome.after).toBe(source);
  });

  it("a syntax error still carries the position of the first error", async () => {
    const outcome = await apply("<?php\n$a = 1\n$b = 2;\n", (h) => h.getTypes());
    expect(outcome.error?.message).toContain('could not parse "a.php"');
    expect(outcome.error).toMatchObject({ line: 2, column: 6 });
  });
});

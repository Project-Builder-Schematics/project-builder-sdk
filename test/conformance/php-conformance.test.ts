/**
 * The PHP dialect passes the conformance kit. The fixture re-assembles the parse/print pair its
 * index.ts composes, never a mock, plus a PHP sample corpus.
 */
import { describe, it, expect, setDefaultTimeout } from "bun:test";
import * as expectedAstLibrary from "web-tree-sitter";
import * as php from "../../src/dialects/php/index.ts";
import { defineDialect, withOps } from "../../src/bounded-contexts/authoring/domain/services/define-dialect.ts";
import { parse, print, type PhpDocument } from "../../src/bounded-contexts/authoring/infrastructure/out/dialects/php/ast.ts";
import { phpOps } from "../../src/bounded-contexts/authoring/infrastructure/out/dialects/php/pack.ts";
import { testDialect, testOpPack, type DialectFixture } from "../../src/conformance/index.ts";

setDefaultTimeout(30000);

const baseDialect = defineDialect({ extensions: [".php"], ast: { parse, print }, ops: {} });

const LARGE_UNIT = "    public int $field0 = 0; // generated\n";
const LARGE_SAMPLE = `<?php\n\nnamespace Big;\n\nclass Big\n{\n${LARGE_UNIT.repeat(Math.ceil((4 * 1024 * 1024) / LARGE_UNIT.length))}}\n`;

const CORPUS = [
  "<?php\n\ndeclare(strict_types=1);\n\nnamespace Shop;\n\nuse Psr\\Clock\\ClockInterface;\n\nfinal class Orders implements OrderStore\n{\n    public function __construct(private readonly ClockInterface $clock)\n    {\n    }\n}\n",
  "﻿<?php\r\nnamespace Shop\r\n{\r\n\tenum Status: string\r\n\t{\r\n\t\tcase Active = 'active';\r\n\t}\r\n}\r\n",
  "<html>\n<body>\n<?php foreach ($items as $item): ?>\n  <li><?= htmlspecialchars($item) ?></li>\n<?php endforeach; ?>\n</body>\n</html>\n",
  "<?php\nnamespace A {\n    class X {}\n}\nnamespace B {\n    class X {}\n}\n",
  "<?php\n$sql = <<<SQL\n    SELECT * FROM users\n    SQL;\n",
  "plain text without a tag\n",
  "<?php\n#[Route('/users')]\nfunction users(): array { return []; }\n",
  LARGE_SAMPLE,
];

const libraryExercise: DialectFixture<typeof expectedAstLibrary>["libraryExercise"] = {
  path: "library.php",
  seed: "<?php\nclass A\n{\n}\n",
  expect: "<?php\nfinal class A\n{\n}\n",
  modify(ast, library) {
    const doc = ast as PhpDocument;
    const parser = new library.Parser();
    parser.setLanguage(php.language);
    const tree = parser.parse(doc.text)!;
    const declaration = tree.rootNode.descendantsOfType("class_declaration")[0]!;
    doc.text = `${doc.text.slice(0, declaration.startIndex)}final ${doc.text.slice(declaration.startIndex)}`;
    tree.delete();
  },
};

describe("conformance kit", () => {
  it("testDialect php: the PHP corpus round-trips byte-exact; astLibrary is web-tree-sitter", async () => {
    const fixture: DialectFixture<typeof expectedAstLibrary> = { dialect: baseDialect, samples: CORPUS, module: php, expectedAstLibrary, libraryExercise };
    await expect(testDialect(fixture)).resolves.toBeUndefined();
  });

  it("testOpPack php: named ops are byte-exact, coalesce, split at a read boundary, and are idempotent", async () => {
    await expect(
      testOpPack({
        opPack: phpOps,
        baseDialect: withOps(baseDialect, phpOps),
        exercises: [
          {
            seed: "<?php\n\nnamespace Shop\\Infra;\n\nclass Orders\n{\n    public int $count = 0;\n}\n",
            chain: [
              { op: "addUse", args: ["Psr\\Clock\\ClockInterface"] },
              { op: "addInterface", args: ["Orders", "OrderStore", { from: "Shop\\Ports" }] },
              { op: "addConstructorParameter", args: ["Orders", "clock", "ClockInterface"] },
              { op: "addMember", args: ["Orders", "public int $total = 0;"] },
            ],
            expect:
              "<?php\n\nnamespace Shop\\Infra;\n\nuse Psr\\Clock\\ClockInterface;\nuse Shop\\Ports\\OrderStore;\n\nclass Orders implements OrderStore\n{\n    public int $count = 0;\n\n    public function __construct(private readonly ClockInterface $clock)\n    {\n    }\n\n    public int $total = 0;\n}\n",
          },
          {
            seed: "\uFEFF<?php\r\nfinal class A {}\r\n",
            chain: [{ op: "addMember", args: ["A", "public int $x = 0;"] }],
            expect: "\uFEFF<?php\r\nfinal class A {\r\n    public int $x = 0;\r\n}\r\n",
          },
        ],
      })
    ).resolves.toBeUndefined();
  });

  it("invalid PHP fails parse", () => {
    expect(() => parse("<?php\nclass A {")).toThrow("invalid PHP");
    expect(() => parse("<?php\n$a = ;")).toThrow("invalid PHP");
  });
});

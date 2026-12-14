import { describe, it, expect } from "bun:test";
import * as python from "../../../../../../../src/dialects/python/index.ts";
import { makeSpyClient } from "../../../../../../support/spy-client.ts";
import { defineFactory } from "../../../../../../../src/bounded-contexts/authoring/application/usecases/run-factory/context.ts";
import { RESERVED_HANDLE_NAMES } from "../../../../../../../src/bounded-contexts/authoring/domain/services/define-dialect.ts";

const BASE_HANDLE_KEYS: ReadonlySet<string> = new Set(RESERVED_HANDLE_NAMES);

describe("subpath resolves with the exact op-set", () => {
  it("the handle exposes exactly its ops and queries plus the base handle verbs", async () => {
    const { client } = makeSpyClient({ "a.py": "class A:\n    pass\n" });
    let opKeys: string[] = [];
    const run = defineFactory<void>(async () => {
      opKeys = Object.keys(python.find("a.py"))
        .filter((k) => !BASE_HANDLE_KEYS.has(k))
        .sort();
    });
    await run(undefined, { client });
    expect(opKeys).toEqual(["addBaseClass", "addFunction", "addImport", "addMember", "addParameter", "calls", "getAssignments", "getDefinitions", "getDictEntries", "getImports"]);
  });
});

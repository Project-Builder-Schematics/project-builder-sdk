// engine#382 fixture: a read of `input.path` (default "big.txt"), which the host answers with
// -32007 when the file is over the read limit. The write before it must not commit. With
// `caught` the factory catches the read error and then fails with a plain Error; with
// `dialect` it edits the file through a TypeScript handle it never awaits.
import { create, find } from "../../../../src/index.ts";
import * as typescript from "../../../../src/dialects/typescript/index.ts";

export default async function frameRunnerReadCeilingFactory(input: { path?: string; caught?: boolean; dialect?: boolean }): Promise<void> {
  const path = input.path ?? "big.txt";
  create("report.txt", { template: "partial", options: {} });
  if (input.dialect) {
    typescript.find(path).modify(() => {});
    return;
  }
  if (!input.caught) {
    await find(path).read();
    return;
  }
  try {
    await find(path).read();
  } catch {
    throw new Error("gave up after the read");
  }
}

// engine#382 fixture: a read of "big.txt", which the host answers with -32007 when the file is
// over the read limit. The write before it must not commit. With `{"caught": true}` the factory
// catches the read error and then fails with a plain Error.
import { create, find } from "../../../../src/index.ts";

export default async function frameRunnerReadCeilingFactory(input: { caught?: boolean }): Promise<void> {
  create("report.txt", { template: "partial", options: {} });
  if (!input.caught) {
    await find("big.txt").read();
    return;
  }
  try {
    await find("big.txt").read();
  } catch {
    throw new Error("gave up after the read");
  }
}

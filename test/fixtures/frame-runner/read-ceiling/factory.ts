// engine#382 fixture: an uncaught read of "big.txt", which the host answers with -32007 when the
// file is over the read limit. The write before it must not commit.
import { create, find } from "../../../../src/index.ts";

export default async function frameRunnerReadCeilingFactory(): Promise<void> {
  create("report.txt", { template: "partial", options: {} });
  await find("big.txt").read();
}

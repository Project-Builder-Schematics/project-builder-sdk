// m3-invoke-unavailable (composition, A-9): the parent invokes a child and recovers from an
// engine that cannot launch one. It pins the invoke request and the -32004 mapping to
// InvokeUnavailableError end to end: any other reply fails the run, and then the case.
import { InvokeUnavailableError, invoke, replaceContent } from "../../src/index.ts";

export default async function m3InvokeUnavailableFactory(_input: Record<string, never>): Promise<void> {
  try {
    await invoke("lib:child", { mode: "fast" });
  } catch (error) {
    if (!(error instanceof InvokeUnavailableError)) throw error;
    replaceContent("status.txt", "invoke not available");
    return;
  }
  replaceContent("status.txt", "invoked");
}

// REQ-EXC-01.2 fixture (item b): a write collision — a `create()` onto the workspace file
// `out.txt`, which its seed holds (E-4's default strategy) — so the host's `ir.emit` rejects
// with `code:"collision"`, which `Session.flush()` translates to
// `AuthoringError{origin:"write-rejected"}` (exit 2).
import { create } from "../../../../src/index.ts";

export default function frameRunnerCollideFactory(): void {
  create("out.txt", { template: "created", options: {} });
}

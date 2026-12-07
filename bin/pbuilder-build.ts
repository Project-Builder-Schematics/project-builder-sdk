import { buildPackage } from "../src/bounded-contexts/authoring/infrastructure/in/codegen/package-build.ts";

if (import.meta.main) {
  try {
    buildPackage(process.cwd());
    process.stdout.write("pbuilder-build: wrote project-builder.json\n");
  } catch (error) {
    process.stderr.write(`pbuilder-build: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}

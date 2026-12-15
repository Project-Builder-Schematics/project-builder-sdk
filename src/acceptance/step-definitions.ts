import { AUTHOR_DIALECT_STEPS } from "./authoring/author-dialect-steps.ts";
import { CODEGEN_STEPS } from "./authoring/codegen-steps.ts";
import { COMPOSITION_STEPS } from "./authoring/composition-steps.ts";
import { AST_CACHE_STEPS } from "./authoring/ast-cache-steps.ts";
import { DIALECT_CASCADE_STEPS } from "./authoring/dialect-cascade-steps.ts";
import { DIALECT_SETTINGS_STEPS } from "./authoring/dialect-settings-steps.ts";
import { DIALECT_OP_STEPS } from "./authoring/dialect-ops.ts";
import { FILES_DIRECTORY_STEPS } from "./authoring/files-directory-steps.ts";
import { CONFORMANCE_STEPS } from "./authoring/conformance-steps.ts";
import { EVALUATION_STEPS } from "./authoring/evaluation-steps.ts";
import { GLOB_STEPS } from "./authoring/glob-steps.ts";
import { HANDLE_STEPS } from "./authoring/handle-steps.ts";
import { INCOMPLETE_RUN_STEPS } from "./authoring/incomplete-run-steps.ts";
import { TYPE_AWARE_STEPS } from "./authoring/type-aware-steps.ts";
import { SESSION_STEPS } from "./authoring/session-steps.ts";
import { ROOT_RESULT_STEPS } from "./execution/root-result-steps.ts";
import { DIALECT_SETTINGS_REPORT_STEPS } from "./runner-hosting/dialect-settings-report-steps.ts";
import { RUNNER_MANIFEST_STEPS } from "./runner-hosting/runner-manifest-steps.ts";
import { SDK_IMPORT_STEPS } from "./runner-hosting/sdk-import-steps.ts";
import { COLLECTION_SCHEMA_STEPS } from "./authoring/collection-schema-steps.ts";
import { INVOKE_STEPS } from "./authoring/invoke-steps.ts";
import { TEMPLATE_RENDER_STEPS } from "./authoring/template-render-steps.ts";
import type { StepDefinition } from "./runner/steps.ts";
import { FACTORY_RUN_STEPS } from "./shared/factory-run.ts";

/** Every step definition of the SDK's acceptance suite, gathered from the context folders. */
export const STEP_DEFINITIONS: readonly StepDefinition[] = [
  ...FACTORY_RUN_STEPS,
  ...DIALECT_OP_STEPS,
  ...DIALECT_SETTINGS_STEPS,
  ...AST_CACHE_STEPS,
  ...DIALECT_CASCADE_STEPS,
  ...HANDLE_STEPS,
  ...SESSION_STEPS,
  ...FILES_DIRECTORY_STEPS,
  ...CONFORMANCE_STEPS,
  ...AUTHOR_DIALECT_STEPS,
  ...COMPOSITION_STEPS,
  ...GLOB_STEPS,
  ...ROOT_RESULT_STEPS,
  ...CODEGEN_STEPS,
  ...EVALUATION_STEPS,
  ...INCOMPLETE_RUN_STEPS,
  ...RUNNER_MANIFEST_STEPS,
  ...SDK_IMPORT_STEPS,
  ...DIALECT_SETTINGS_REPORT_STEPS,
  ...INVOKE_STEPS,
  ...TYPE_AWARE_STEPS,
  ...COLLECTION_SCHEMA_STEPS,
  ...TEMPLATE_RENDER_STEPS,
];

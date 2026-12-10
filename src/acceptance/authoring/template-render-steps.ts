import { expect } from "bun:test";
import * as commons from "../../commons/index.ts";
import { TemplateRenderError } from "../../testing/index.ts";
import type { StepDefinition, World } from "../runner/steps.ts";
import { endedRun, factoryRun, ranRun } from "../shared/factory-run.ts";
import { checkRenderCase, loadRenderCases, templateOf, type CaseRenderer, type RenderCase } from "../shared/render-corpus.ts";
import { plant } from "./files-directory-steps.ts";

// CATALOG: `\n` in a step's text stands for a newline.
const unescape = (text: string): string => text.replaceAll("\\n", "\n");

/** The corpus case the scenario describes, and what the renderer of the SDK was told to answer. */
interface CaseWorld {
  kase?: RenderCase;
  renderer?: CaseRenderer;
  check?: string | undefined;
  checked: boolean;
}

function caseWorld(world: World): CaseWorld {
  world.renderCase ??= { checked: false } satisfies CaseWorld;
  return world.renderCase as CaseWorld;
}

function currentCase(world: World): RenderCase {
  const kase = caseWorld(world).kase;
  if (kase === undefined) throw new Error("the scenario names no case of the render corpus");
  return kase;
}

/** The rejection of the Instruction that creates `path`, a failure of its content. */
async function contentRejection(world: World, path: string): Promise<TemplateRenderError> {
  await ranRun(world);
  factoryRun(world).failureExpected = true;
  const error = endedRun(world).error;
  expect(error).toBeInstanceOf(commons.AuthoringError);
  expect((error as commons.AuthoringError).reason).toBe("unrepresentable-content");
  const cause = (error as Error).cause;
  expect(cause).toBeInstanceOf(TemplateRenderError);
  expect((cause as TemplateRenderError).field).toBe("content");
  expect((cause as TemplateRenderError).path).toBe(path);
  return cause as TemplateRenderError;
}

export const TEMPLATE_RENDER_STEPS: readonly StepDefinition[] = [
  {
    phrase: 'the files directory of the schematic holds the file "{path}" with the template "{text}"',
    run: (world, [path, text]) => plant(world, path as string, unescape(text as string)),
  },
  {
    phrase: "the factory of the schematic stages every template file of its files directory with the options as JSON:",
    run: (world, [json]) => {
      const options = JSON.parse(json as string) as commons.ScaffoldOptions["options"];
      factoryRun(world).actions.push(() => commons.scaffold({ from: "files", to: ".", options }));
    },
  },
  { phrase: "the factory is run in the test harness", run: async (world) => void (await ranRun(world)) },
  {
    phrase: "the factory is run in the test harness with render on",
    run: async (world) => {
      factoryRun(world).render = true;
      await ranRun(world);
    },
  },
  {
    phrase: 'the harness tree holds the file "{path}" with the content "{text}"',
    run: async (world, [path, text]) => {
      await ranRun(world);
      expect(endedRun(world).error).toBeUndefined();
      expect(endedRun(world).tree.get(path as string)).toBe(unescape(text as string));
    },
  },
  {
    phrase: "the harness tree holds no file",
    run: async (world) => {
      await ranRun(world);
      expect([...endedRun(world).tree.keys()]).toEqual([]);
    },
  },
  {
    phrase: 'the harness rejects the Instruction because the content of the file "{path}" refers to the missing key "{key}"',
    run: async (world, [path, key]) => {
      const cause = await contentRejection(world, path as string);
      expect(cause.kind).toBe("render");
      expect(cause.detail.key).toBe(key as string);
      expect(cause.message).toContain(JSON.stringify(key));
    },
  },
  {
    phrase: 'the harness rejects the Instruction because the content of the file "{path}" fails to render',
    run: async (world, [path]) => {
      const cause = await contentRejection(world, path as string);
      expect(cause.detail.key).toBeUndefined();
    },
  },
  {
    phrase: 'the render section of the conformance corpus holds a case with the template "{template}" and the options as JSON:',
    run: (world, [template, json]) => {
      const options = JSON.parse(json as string) as unknown;
      const found = loadRenderCases().filter((kase) => templateOf(kase) === unescape(template as string) && Bun.deepEquals(kase.options, options));
      expect(found.length).toBe(1);
      caseWorld(world).kase = found[0];
    },
  },
  {
    phrase: 'the case expects the bytes "{text}"',
    run: (world, [text]) => void expect(currentCase(world).expect).toEqual({ output: unescape(text as string) }),
  },
  {
    phrase: 'the case expects the rejection for the missing key "{key}"',
    run: (world, [key]) => void expect(currentCase(world).expect).toEqual({ rejection: "render", detail: { key: key as string } }),
  },
  {
    phrase: 'the renderer of the SDK renders the case as "{text}"',
    run: (world, [text]) => void (caseWorld(world).renderer = () => unescape(text as string)),
  },
  {
    phrase: "the case is checked against the renderer of the SDK",
    run: (world) => {
      const state = caseWorld(world);
      state.check = checkRenderCase(currentCase(world), state.renderer);
      state.checked = true;
    },
  },
  {
    phrase: "the renderer produces the result the case expects",
    run: (world) => {
      expect(caseWorld(world).checked).toBe(true);
      expect(caseWorld(world).check).toBeUndefined();
    },
  },
  {
    phrase: "the check fails and names the case as a defect of the renderer of the SDK",
    run: (world) => {
      const { check } = caseWorld(world);
      expect(check).toContain(`"${currentCase(world).name}"`);
      expect(check).toContain("a defect of the renderer of the SDK");
    },
  },
];

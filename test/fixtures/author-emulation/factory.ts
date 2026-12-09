// REQ-AEG-01/02 (design §4.2, slices.md S-003.2): the realistic CRUD-shaped
// author-emulation fixture — one package (bare exports, `packageDir` threaded by
// `ScenarioEntry.packageDir` at the SCENARIOS registry level, bare-factory-migration D2:
// not a faithful `crud-graphql-mongo` port, bounded to this SDK's own capabilities) with
// per-matrix-scenario runner VARIANTS the scenario registry (`../../e2e/author-emulation/
// scenarios.ts`) drives through `captureRun`. Zero `modify` directives anywhere (AEG-02)
// — every variant below emits only `create`/`copyIn`.
//
// Git-hostile/oversized scenarios (M-07/M-09/M-14/M-19, REQ-AEG-07) materialize their OWN
// scratch package directory per invocation via `scratchFactoryRunner` below — never inside
// this committed fixture package — torn down in a `finally` after the inner run settles.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { currentContext } from "../../../src/bounded-contexts/authoring/application/usecases/run-factory/context.ts";
import { nodePackageFiles } from "../../../src/bounded-contexts/authoring/infrastructure/out/fs/package-files.ts";
import { rejectionForReservedName } from "../../../src/bounded-contexts/authoring/domain/services/schema/input-rejection.ts";
import { create, copyIn, scaffold } from "../../../src/commons/index.ts";
import type { ScaffoldOptions } from "../../../src/commons/index.ts";
import { serializedBatchSize } from "../../../src/bounded-contexts/authoring/domain/valueobjects/wire.ts";
import { BATCH_CAP_BYTES, EMIT_BATCH_BUDGET_BYTES } from "../../../src/shared-kernel/batch-cap.ts";
import type { Directive } from "../../../src/bounded-contexts/authoring/domain/valueobjects/wire.ts";
import { materializeByteFill, materializeGitHostileFixtures } from "../../support/author-emulation-setup.ts";
import type { Input } from "./schema.generated.ts";

export const PACKAGE_DIR = import.meta.dir;

/**
 * Every `scaffold()` call this fixture makes, in the exact args object passed —
 * collected verbatim (never re-derived) so the AEG-01.2 coverage test in the e2e file
 * asserts against what ACTUALLY ran, never a hand-maintained duplicate list.
 */
export const SCAFFOLD_CALL_ARGS: ScaffoldOptions[] = [];

function recordedScaffold(args: ScaffoldOptions): void {
  SCAFFOLD_CALL_ARGS.push(args);
  scaffold(args);
}

// --- M-01: happy-path full generator (D2, FSC-01.2, FEH-01.1, FEH-03.1) — one run
// exercising all three scaffold-family verbs (AEG-01.1). The `create({templateFile})`
// destination path embeds a RAW `{= name =}` token directly in `path` — proving that
// verb never runs scaffold's OWN filename pipeline (path passes through verbatim,
// commons/index.ts's own doc comment) — this IS the M-01 "token appears verbatim in the
// emitted pathTemplate" assertion.
export const runM01 = (input: Input): void => {
  recordedScaffold({
    from: "files",
    to: "generated",
    // `options` is typed `JsonValue` (untyped at the wire) — coalesce the schema's
    // OPTIONAL fields to concrete values so the literal type-checks as JSON-safe
    // (`boolean | undefined` is not itself a valid JsonValue member).
    options: { name: input.name, withTests: input.withTests ?? false, visibility: input.visibility ?? "public" },
  });
  copyIn("assets/logo.png", "generated/assets/logo.png");
  create("{= name =}.index.ts", {
    templateFile: "templates/index.ts.template",
    options: { name: input.name },
  });
};

// --- M-02: ScaffoldArgs defaults hold (FSC-01.1/.2/.3) — the corpus captures the
// DEFAULTS-ONLY half (this scaffold call has no `options`, `include`, `exclude`,
// `rename`, or `conflict` — every optional field omitted). The two mandatory-arg
// rejections are asserted separately in the e2e file (not corpus-captured — a
// zero-directive rejection carries nothing worth diffing byte-for-byte).
export const runM02Defaults = (): void => {
  recordedScaffold({ from: "files", to: "m02-out" });
};

export const runM02MissingFrom = (): void => {
  scaffold({ to: "m02-missing-from" } as ScaffoldOptions);
};

export const runM02MissingTo = (): void => {
  scaffold({ from: "files" } as ScaffoldOptions);
};

// --- M-03: include/exclude, exclude wins on overlap (FSC-03.1) — `include` matches
// every `.template` file; `exclude` removes the README specifically, proving exclude's
// priority on the overlapping match rather than either filter applied in isolation.
export const runM03 = (input: Input): void => {
  recordedScaffold({
    from: "files",
    to: "m03-out",
    options: { name: input.name },
    include: ["*.template"],
    exclude: ["README.md.template"],
  });
};

// --- M-04: rename remap + chained-token translation + `.template` strip, PINNED order
// (FSC-05.1) — ONE scaffold call, TWO fixtures, TWO assertions (M-04 clarification,
// verify-plan-2 gap 4): the controller fixture is RENAMED first (proves rename ->
// translate -> strip order, mirroring the spec's own `.service.` -> `.svc.` worked
// example); the chained entity fixture is left un-renamed (proves multi-filter chaining
// against the SCM-03.1 hardcoded literal — the e2e assertion never reads this from the
// corpus, per REQ-SCM-03's anti-green-by-capture rule).
export const runM04 = (input: Input): void => {
  recordedScaffold({
    from: "files",
    to: "m04-out",
    options: { name: input.name },
    rename: {
      "__name@dasherize__.controller.ts.template": "__name@dasherize__.svc.ts.template",
    },
  });
};

// --- M-05: mixed by-value/by-reference SUCCESS in ONE scaffold (#163: the declared
// `photo.png` is copied, `note.txt` renders; BRC-01.1)
// — also the fixture-wide `conflict` field carrier (AEG-01.2): `conflict: "overwrite"` has no
// colliding destination here (a fresh `to` prefix every run), so it exercises the
// pass-through cleanly, with nothing to overwrite.
export const runM05 = (input: Input): void => {
  recordedScaffold({
    from: "files-mixed",
    to: "m05-out",
    options: { name: input.name },
    binary: ["photo.png"],
    conflict: "overwrite",
  });
};

// --- M-06: a binary asset the author declares in `binary` goes by reference (#163,
// BRC-01.2) — `include` narrows the walk to the one non-`.template` binary asset, skipping
// `assets/blob.bin.template` (that fixture's fail-loud case belongs to M-08, S-004's
// own row, never triggered here).
export const runM06 = (input: Input): void => {
  recordedScaffold({
    from: "assets",
    to: "m06-out",
    options: { name: input.name },
    include: ["logo.png"],
    binary: ["logo.png"],
  });
};

/**
 * Wraps a scenario body in a FRESH scratch package directory — materialized immediately
 * before the run (ADR-0077: `packageDir` is the sole run anchor, no ancestor marker to
 * seed) and torn down in a `finally` immediately after, regardless of outcome
 * (REQ-AEG-07: never committed to the repo). `setup` receives the scratch dir's absolute
 * path to place whatever git-hostile/oversized content the scenario needs; `body` is the
 * factory logic. An optional `teardown` runs BEFORE the scratch dir's own `rmSync` — for
 * a scenario that also plants fixture content OUTSIDE the scratch dir itself (unused by
 * any scenario landed today; the containment-boundary example that motivated it, M-17's
 * old "existing out-of-ceiling sibling" row, retired with ADR-0077).
 *
 * Bare-factory-migration (S-004) recorded decision: this does NOT nest a second call to
 * the core wrap primitive (`src/core/context.ts`'s exported factory-defining function; see
 * slices.md §10's open question + ruling R-3). `Session`'s client is a truly private field
 * (`src/core/session.ts`'s `#client`, no accessor anywhere on `SessionContext`) — a nested call
 * to that primitive would need to build its OWN independent client/fake, and its
 * directives would land THERE, never in the OUTER `runFactoryForTest` wrap's
 * `result.tree`/`emitted` the corpus actually captures. Instead, this reuses the SAME
 * ambient run `runFactoryForTest`/`captureRun` already established: it installs the
 * scratch dir itself as `packageAnchors.packageDir` (ADR-0077: `packageDir` is the sole
 * run anchor — no separate ceiling to resolve), replicates the SAME wrap primitive's own
 * reserved-name check via the SAME exported utilities it calls (`nodePackageFiles.findReservedSibling` +
 * `rejectionForReservedName` — never a private reimplementation), then temporarily installs
 * those anchors on the CURRENT `SessionContext` for the duration of `body`'s execution,
 * restoring the previous value (`undefined` for every caller today, since these scenarios
 * are never given a static `ScenarioEntry.packageDir`) in a `finally`. The schema-boundary
 * check the wrap primitive itself runs is NOT replicated here — it is unexported, and every
 * scenario here omits `schema.json` (the same ENOENT opt-out the wrap primitive itself
 * takes), so skipping it only drops a console warning, never an observable result
 * difference.
 */
function scratchFactoryRunner(
  setup: (dir: string) => void,
  body: (input: Input) => void | Promise<void>,
  teardown?: (dir: string) => void
): (input: Input) => Promise<void> {
  return async (input) => {
    const dir = mkdtempSync(join(tmpdir(), "author-emulation-scratch-"));
    try {
      setup(dir);
      const reserved = nodePackageFiles.findReservedSibling(dir);
      if (reserved !== undefined) {
        throw rejectionForReservedName(reserved);
      }
      const ctx = currentContext();
      const previousAnchors = ctx.packageAnchors;
      const previousFiles = ctx.packageFiles;
      ctx.packageAnchors = { packageDir: dir };
      ctx.packageFiles = nodePackageFiles;
      try {
        await body(input);
      } finally {
        ctx.packageAnchors = previousAnchors;
        ctx.packageFiles = previousFiles;
      }
    } finally {
      teardown?.(dir);
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

// --- M-07: a file over the frame budget that the author declares in `binary` goes by
// reference with ZERO content reads (#163, ATH-14.1) — a declared file is never read, and
// its size never decides anything. The zero-content-read proof lives in the e2e file,
// wrapping this SAME runner in `instrumentHarnessIO()`.
export const M07_HUGE_FILE_NAME = "huge.bin";

export const runM07 = scratchFactoryRunner(
  (dir) => {
    mkdirSync(join(dir, "files"));
    materializeByteFill(join(dir, "files", M07_HUGE_FILE_NAME), BATCH_CAP_BYTES + 1);
  },
  () => {
    scaffold({ from: "files", to: "out", binary: [M07_HUGE_FILE_NAME] });
  }
);

// --- M-09: aggregate-over-cap chunking succeeds completely (batch-cap REQ-04.1) —
// design.md Rev 3 Ruling R-G: 6 files x 0.2 of the cap, deterministic ASCII fill (aggregate
// 1.2x the cap -> exactly 2 chunks); each file's `create.template` exceeds
// `CONTENT_EMBED_BUDGET` (4096 bytes), so the corpus record embeds a content-digest
// placeholder instead of the literal bytes (never a multi-MiB committed blob).
export const M09_FILE_COUNT = 6;
export const M09_FILE_SIZE_BYTES = Math.floor(BATCH_CAP_BYTES * 0.2);

export const runM09 = scratchFactoryRunner(
  (dir) => {
    mkdirSync(join(dir, "files"));
    for (let i = 0; i < M09_FILE_COUNT; i++) {
      materializeByteFill(join(dir, "files", `big-${i}.txt`), M09_FILE_SIZE_BYTES);
    }
  },
  () => {
    scaffold({ from: "files", to: "out" });
  }
);

// --- M-14: truly empty source folder no-ops (FSC-04.1) — `materializeGitHostileFixtures`
// creates the empty dir (plus symlink infra this scenario ignores) directly under the
// scratch root; scaffolding JUST the empty dir yields zero directives, no error.
export const runM14 = scratchFactoryRunner(
  (dir) => {
    materializeGitHostileFixtures(dir);
  },
  () => {
    scaffold({ from: "empty-dir", to: "out" });
  }
);

// --- M-19: symlinked directory is skipped, not traversed (FSC-09.1) — a regular file
// alongside a symlinked directory in the SAME walked folder; only the regular file
// emits. `materializeGitHostileFixtures` may skip symlink creation on an unsupporting
// platform (M-19 note) — the walk still completes cleanly in that case (there is simply
// nothing to skip), so this scenario never hard-fails on a symlink-less host; the skip
// is recorded via the console warning below.
export const runM19 = scratchFactoryRunner(
  (dir) => {
    const target = join(dir, "files19");
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "a.ts"), "export const a = 1;\n", "utf-8");
    const fixtures = materializeGitHostileFixtures(target);
    if (fixtures.symlinkSkipped) {
      console.warn(
        `[author-emulation M-19] symlink creation unavailable on this platform (${fixtures.symlinkSkipReason}) — ` +
          "the walk still runs, but the skip-a-symlinked-directory behaviour is not exercised on this host."
      );
    }
  },
  () => {
    scaffold({ from: "files19", to: "out" });
  }
);

// --- GCC-07.1 discriminator (design §4.6 "e2e M-01 (sorted-order assert)"): files are
// CREATED in a deliberately non-alphabetical order (b, then a, then c) so the walk's
// SORTED enumeration (walk.ts `readdirSync().sort()`) is distinguishable from creation
// order — the e2e assert pins the sorted sequence against a hardcoded expected list.
// Not a corpus scenario (no SCENARIOS entry): a discriminator over walk-order semantics,
// not a new matrix row (REQ-SCM-01's count stays 21).
export const WALK_ORDER_CREATION_SEQUENCE = ["b.ts", "a.ts", "c.ts"] as const;

export const runWalkOrderDiscriminator = scratchFactoryRunner(
  (dir) => {
    mkdirSync(join(dir, "files"));
    for (const name of WALK_ORDER_CREATION_SEQUENCE) {
      writeFileSync(join(dir, "files", name), `export const marker = "${name}";\n`, "utf-8");
    }
  },
  () => {
    scaffold({ from: "files", to: "out" });
  }
);

// --- M-20: ContractFake <-> conformance-vehicle parity on THIS change's OWN
// by-reference fixture set (ATH-16.1) — the corpus captures the single VALID copyIn run;
// the parity comparison itself (fake vs conformance vehicle, across valid/missing-source/
// collision fixtures) lives in `test/e2e/author-emulation/m20-conformance-parity.test.ts`.
export const runM20Valid = (): void => {
  copyIn("assets/logo.png", "m20-out/logo.png");
};

// =====================================================================================
// S-004 — Batch-Cap, Containment & Rejection Boundaries (M-08, M-10, M-11, M-12, M-13,
// M-15, M-16, M-18, M-21). Every rejection here passes through `AuthoringError`'s
// `verb`/`path` VERBATIM (design.md R-F) — several producer sites (`invalidInput`, S-004
// discovery) mint BOTH as `undefined`, serializing `null`/`null` in the corpus; SCM-05
// still requires the full triple to be asserted EXPLICITLY at each of those `null`s, never
// skipped (see the e2e file's per-row assertions).
// =====================================================================================

// --- M-08: binary `.template` in a scaffold walk fails loud (CCL-05.1) — `include`
// isolates the ONE binary `.template` asset (`assets/blob.bin.template`, shipped S-002);
// the walk rejects `invalid-input` before any directive is emitted (verb/path both
// undefined — `classifyTransport`'s render-fail carve-out never attributes a directive).
export const runM08 = (): void => {
  scaffold({ from: "assets", to: "m08-out", include: ["blob.bin.template"] });
};

/**
 * The exact `template` STRING LENGTH that makes a solo `create` directive at
 * `pathTemplate` serialize — inside its own one-directive batch, matching
 * `Session.flush()`'s envelope (`{protocolVersion:1, instructions:[...]}`)
 * byte-for-byte — to `targetBytes`. Uses the SAME `serializedBatchSize` the fake's own cap
 * check and the expander's chunk heuristic both consume (`core/wire.ts`), so this can
 * never drift from the real REQ-04.2/04.3 boundary (M-10/M-11). The filler is a plain
 * ASCII character (`a`) — one JSON-serialized byte per character, no escaping — so the
 * arithmetic (`targetBytes - overhead`) is exact, never approximate.
 */
function fillTemplateForBatchSize(pathTemplate: string, targetBytes: number): string {
  const probe: Directive = { op: "create", create: { pathTemplate, template: "", options: {} } };
  const overhead = serializedBatchSize([probe]);
  return "a".repeat(targetBytes - overhead);
}

// --- M-10: a single group's own batch exceeds cap — still rejects (batch-cap REQ-04.2).
// `scaffold` itself never emits an over-cap `create`: its classifier rejects a walked file
// that does not fit one frame (#163) — so the over-cap batch here is NOT one of scaffold's
// own walked files; it is a
// PRECEDING direct `create()` call (bypassing that classifier entirely, exactly the
// pre-existing REQ-01 per-batch cap check REQ-04.2 says stays "unchanged"). The scaffold
// call that follows is what forces the expander's pending-size accumulator to notice the
// already-oversized pending directive and flush it (design.md R-G "an over-cap SINGLE
// directive still flushes alone and rejects at the fake's emit").
export const M10_GIANT_PATH = "m10-giant.txt";

export const runM10 = (): void => {
  create(M10_GIANT_PATH, { template: fillTemplateForBatchSize(M10_GIANT_PATH, BATCH_CAP_BYTES + 1024), options: {} });
  scaffold({ from: "files", to: "m10-out", include: ["README.md.template"] });
};

// --- M-11: exactly-at-cap passes; one-byte-over rejects (batch-cap REQ-04.3, pins `>` not
// `>=`). Same mechanical constraint as M-10 (scaffold's own classifier cannot produce an
// at/over-cap `create` for ordinary content) — both variants are direct `create()` calls.
// The AT-CAP variant is this row's corpus-committed scenario (SUCCESS); the ONE-BYTE-OVER
// variant is an e2e-inline-only assertion (never corpus-captured — mirrors the M-02
// mandatory-arg pattern: a second input variant of the SAME reason, asserted directly).
// "The cap" an author can fill to is EMIT_BATCH_BUDGET_BYTES — the frame cap minus the
// ir.emit envelope allowance (boundary re-anchored per stdio-engine-client spec V4 WPS-04.3).
export const M11_AT_CAP_PATH = "m11-at-cap.txt";
export const M11_OVER_CAP_PATH = "m11-over-cap.txt";

export const runM11AtCap = (): void => {
  create(M11_AT_CAP_PATH, { template: fillTemplateForBatchSize(M11_AT_CAP_PATH, EMIT_BATCH_BUDGET_BYTES), options: {} });
  scaffold({ from: "files", to: "m11-out", include: ["README.md.template"] });
};

export const runM11OverCap = (): void => {
  create(M11_OVER_CAP_PATH, { template: fillTemplateForBatchSize(M11_OVER_CAP_PATH, EMIT_BATCH_BUDGET_BYTES + 1), options: {} });
};

// --- M-12: `templateFile` binary/oversized fails loud, never silently copies (FEH-02.1/.2).
// `readTemplateFile` always passes `failMessages` (a render REQUEST never falls back to
// by-reference, regardless of the source's own filename suffix) — the committed
// `assets/logo.png` (a real binary, S-002) proves the BINARY variant with zero new fixture
// content. The OVERSIZED variant is e2e-inline-only (mirrors M-11's over-cap split).
export const runM12Binary = (): void => {
  create("m12-out/rendered.ts", { templateFile: "assets/logo.png", options: {} });
};

export const runM12Oversized = scratchFactoryRunner(
  (dir) => {
    mkdirSync(join(dir, "files"));
    materializeByteFill(join(dir, "files", "huge-template.txt"), BATCH_CAP_BYTES + 1);
  },
  () => {
    create("m12-out/rendered.ts", { templateFile: "files/huge-template.txt", options: {} });
  }
);

// --- M-13: filters eliminate every entry — fail loud naming filters (FSC-04.2). `include`
// matches none of `files/`'s three `.template` entries.
export const runM13 = (): void => {
  scaffold({ from: "files", to: "m13-out", include: ["*.nonexistent-ext"] });
};

// --- M-15: intra-scaffold destination collision — fail loud naming both sources (FSC-08.1).
// `rename` remaps two DISTINCT `files/` originals onto the SAME literal name (no tokens, so
// translation is a no-op) — both collapse to `collide.ts` post-`.template`-strip, colliding
// BEFORE any file is classified or emitted (`detectDestinationCollisions` runs pre-loop).
export const runM15 = (): void => {
  scaffold({
    from: "files",
    to: "m15-out",
    rename: {
      "__name@dasherize__.controller.ts.template": "collide.ts.template",
      "README.md.template": "collide.ts.template",
    },
  });
};

// --- M-16: traversal / absolute source path rejected (PRC-04.1/.6). `copyIn`'s
// containment check screens BOTH forms lexically (`isLexicallyEscaping`), before any
// realpath/existence probe. The TRAVERSAL (`../`) variant is this row's corpus-committed
// scenario — its echoed `path` is a relative string, never absolute (corpus purity, FIT-24
// holds). The ABSOLUTE-path variant (`/etc/passwd`, PRC-04.6's own worked example) is
// e2e-inline-only: verbatim pass-through (R-F) would embed a genuine absolute-path-shaped
// string in a committed record, which FIT-24 exists to catch — so this variant is asserted
// directly against the caught error, never serialized to the corpus (same split discipline
// as M-11/M-12's inline-only companion variants).
export const runM16Traversal = (): void => {
  copyIn("../m16-traversal-outside.txt", "m16-out/file.txt");
};

export const runM16Absolute = (): void => {
  copyIn("/etc/passwd", "m16-abs-out/file.txt");
};

// --- M-18 (retitled "missing package-local source", inline-collection-marker S-004):
// surfaces `source-not-found` (`package-source-io-hygiene` REQ-PSH-02.1). `missing.txt`
// is a well-formed relative path but never materialized. The former M-17 "no-existence-
// oracle for out-of-ceiling paths" row (containment's lexical `../`-screen made an
// existing and a non-existing out-of-ceiling target indistinguishable) is retired outright
// with no successor — the in-ceiling/out-of-ceiling distinction it exercised no longer
// exists (ADR-0077); M-16 already covers the lexical `../`/absolute screen that remains.
export const runM18 = scratchFactoryRunner(
  () => {
    // Deliberately empty: `missing.txt` is never created — genuinely absent.
  },
  () => {
    copyIn("missing.txt", "m18-out/file.txt");
  }
);

// --- M-21: cross-chunk atomicity — later flush rejects, nothing commits (batch-cap
// REQ-05.1). Reuses M-09's exact aggregate-over-cap sizing (6 files, ~0.8 MiB each — 2
// flushes, the 6th/last-sorted file alone in the second) so the SAME scaffold call that
// proves successful chunking (M-09) also proves atomicity when the SECOND flush's lone
// directive collides against a SEEDED destination (`captureRun`'s `seed` param, wired via
// this scenario's `SCENARIOS` entry) — a collision the first flush's own files never hit.
export const runM21 = scratchFactoryRunner(
  (dir) => {
    mkdirSync(join(dir, "files"));
    for (let i = 0; i < M09_FILE_COUNT; i++) {
      materializeByteFill(join(dir, "files", `big-${i}.txt`), M09_FILE_SIZE_BYTES);
    }
  },
  () => {
    scaffold({ from: "files", to: "out" });
  }
);

/** The destination path M-21 seeds a pre-existing collision at (the LAST/6th file in
 * `walk.ts`'s sorted order — landing in the second flush, per M-09's own established
 * 4-then-2 chunking split recorded in the committed batchGrouping). */
export const M21_COLLISION_SEED_PATH = "out/big-5.txt";

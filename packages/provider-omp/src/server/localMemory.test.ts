// @effect-diagnostics nodeBuiltinImport:off
import { describe, expect, it } from "@effect/vitest";
import type { OmpControlAction } from "@t3tools/contracts";
import type { PiRpcError } from "@t3tools/provider-pi/server";
import * as Effect from "effect/Effect";
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { createOmpLocalMemory } from "./localMemory.ts";

type LocalMemoryAction = Extract<
  OmpControlAction,
  { readonly type: "localMemoryRead" | "localMemoryEdit" }
>;

const temporaryRoot = async () => {
  const root = await mkdtemp(NodePath.join(NodeOs.tmpdir(), "cox-omp-local-memory-"));
  const agentDir = NodePath.join(root, "agent");
  const workspace = NodePath.join(root, "workspace");
  await mkdir(agentDir, { recursive: true });
  await mkdir(workspace, { recursive: true });
  return { root, agentDir, workspace };
};

const scopedRoot = (agentDir: string, workspace: string) => {
  const normalized = process.platform === "win32" ? workspace.toLowerCase() : workspace;
  const encoded = `--${normalized.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
  return NodePath.join(agentDir, "memories", encoded);
};

const memoryFor = (agentDir: string, cwd: string | undefined) =>
  createOmpLocalMemory({
    command: "omp",
    args: [],
    cwd,
    env: { PI_CODING_AGENT_DIR: agentDir },
  });

const readAction: LocalMemoryAction = { type: "localMemoryRead" };
const editAction = (
  revision: string,
  index: number,
  content: string | null,
): LocalMemoryAction => ({ type: "localMemoryEdit", revision, index, content });

const expectPiError = (effect: Effect.Effect<unknown, PiRpcError>) =>
  Effect.gen(function* () {
    const error = yield* effect.pipe(Effect.asVoid, Effect.flip);
    expect(error).toBeInstanceOf(Error);
    if (!(error instanceof Error)) throw new Error("Expected PiRpcError.");
    expect("_tag" in error ? error._tag : undefined).toBe("PiRpcError");
    const detail = "detail" in error && typeof error.detail === "string" ? error.detail : "";
    return { detail };
  });

describe("OMP local memory", () => {
  it.effect(
    "reads missing storage as empty and exposes ordered lessons and read-only summary",
    () =>
      Effect.gen(function* () {
        const { root, agentDir, workspace } = yield* Effect.promise(temporaryRoot);
        yield* Effect.addFinalizer(() =>
          Effect.promise(() => rm(root, { recursive: true, force: true })),
        );
        const memory = memoryFor(agentDir, workspace);
        const missing = yield* memory(readAction);
        expect(missing.lessons).toEqual([]);
        expect(typeof missing.revision).toBe("string");
        expect(missing.revision.length).toBeGreaterThan(0);
        expect("summary" in missing).toBe(false);

        const directory = scopedRoot(agentDir, workspace);
        yield* Effect.promise(() => mkdir(directory, { recursive: true }));
        const source = [
          "# Project notes",
          "- First lesson kept",
          "Prose between bullets survives",
          "  - Second lesson _(context: repo setup)_",
          "- Third lesson",
          "",
        ].join("\n");
        yield* Effect.promise(() =>
          writeFile(NodePath.join(directory, "learned.md"), source, "utf8"),
        );
        yield* Effect.promise(() =>
          writeFile(NodePath.join(directory, "memory_summary.md"), "  Summary guidance\n", "utf8"),
        );
        const snapshot = yield* memory(readAction);
        expect(snapshot.lessons).toEqual([
          "First lesson kept",
          "Second lesson _(context: repo setup)_",
          "Third lesson",
        ]);
        expect(snapshot.summary).toBe("Summary guidance");
        expect(snapshot.revision).toBe((yield* memory(readAction)).revision);
      }),
  );

  it.effect(
    "edits and deletes one lesson with revision and index guards while preserving unrelated data",
    () =>
      Effect.gen(function* () {
        const { root, agentDir, workspace } = yield* Effect.promise(temporaryRoot);
        yield* Effect.addFinalizer(() =>
          Effect.promise(() => rm(root, { recursive: true, force: true })),
        );
        const directory = scopedRoot(agentDir, workspace);
        yield* Effect.promise(() => mkdir(directory, { recursive: true }));
        const learnedPath = NodePath.join(directory, "learned.md");
        const summaryPath = NodePath.join(directory, "memory_summary.md");
        const original = [
          "# Notes",
          "",
          "- Keep this first",
          "manual paragraph",
          "- Change this _(context: existing context)_",
          "  - Indented untouched",
          "",
        ].join("\n");
        yield* Effect.promise(() => writeFile(learnedPath, original, "utf8"));
        yield* Effect.promise(() => writeFile(summaryPath, "Summary stays", "utf8"));
        const memory = memoryFor(agentDir, workspace);
        const initial = yield* memory(readAction);
        expect(initial.lessons).toEqual([
          "Keep this first",
          "Change this _(context: existing context)_",
          "Indented untouched",
        ]);

        const edited = yield* memory(editAction(initial.revision, 1, "Changed body"));
        expect(edited.lessons).toEqual([
          "Keep this first",
          "Changed body _(context: existing context)_",
          "Indented untouched",
        ]);
        expect(edited.revision).not.toBe(initial.revision);
        expect(edited.summary).toBe("Summary stays");
        expect(yield* Effect.promise(() => readFile(learnedPath, "utf8"))).toBe(
          [
            "# Notes",
            "",
            "- Keep this first",
            "manual paragraph",
            "- Changed body _(context: existing context)_",
            "  - Indented untouched",
            "",
          ].join("\n"),
        );
        if (process.platform !== "win32") {
          const mode = (yield* Effect.promise(() => lstat(learnedPath))).mode & 0o777;
          expect(mode).toBe(0o600);
        }
        const leftovers = yield* Effect.promise(() => readdir(directory));
        expect(leftovers.sort()).toEqual(["learned.md", "memory_summary.md"]);

        const stale = yield* expectPiError(memory(editAction(initial.revision, 0, "Stale write")));
        expect(stale.detail).not.toContain(root);
        expect(yield* Effect.promise(() => readFile(learnedPath, "utf8"))).toBe(
          [
            "# Notes",
            "",
            "- Keep this first",
            "manual paragraph",
            "- Changed body _(context: existing context)_",
            "  - Indented untouched",
            "",
          ].join("\n"),
        );

        const outOfRange = yield* expectPiError(
          memory(editAction(edited.revision, 9, "No lesson")),
        );
        expect(outOfRange.detail).not.toContain(root);
        const negative = yield* expectPiError(memory(editAction(edited.revision, -1, "No lesson")));
        expect(negative.detail).not.toContain(root);

        const fullContextEdit = yield* memory(
          editAction(edited.revision, 1, "Replacement _(context: updated context)_"),
        );
        expect(fullContextEdit.lessons[1]).toBe("Replacement _(context: updated context)_");
        const deleted = yield* memory(editAction(fullContextEdit.revision, 0, null));
        expect(deleted.lessons).toEqual([
          "Replacement _(context: updated context)_",
          "Indented untouched",
        ]);
        expect(yield* Effect.promise(() => readFile(learnedPath, "utf8"))).toBe(
          [
            "# Notes",
            "",
            "manual paragraph",
            "- Replacement _(context: updated context)_",
            "  - Indented untouched",
            "",
          ].join("\n"),
        );
      }),
  );

  it.effect("serializes concurrent edits and preserves externally appended lessons", () =>
    Effect.gen(function* () {
      const { root, agentDir, workspace } = yield* Effect.promise(temporaryRoot);
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => rm(root, { recursive: true, force: true })),
      );
      const directory = scopedRoot(agentDir, workspace);
      yield* Effect.promise(() => mkdir(directory, { recursive: true }));
      const learnedPath = NodePath.join(directory, "learned.md");
      yield* Effect.promise(() => writeFile(learnedPath, "- Alpha\n- Beta\n- Gamma\n", "utf8"));
      const memory = memoryFor(agentDir, workspace);
      const initial = yield* memory(readAction);

      yield* Effect.promise(() =>
        writeFile(learnedPath, "- Alpha\n- Beta\n- Gamma\n- Appended outside\n", "utf8"),
      );
      const stale = yield* expectPiError(memory(editAction(initial.revision, 0, "Stale")));
      expect(stale.detail).not.toContain(root);
      const reloaded = yield* memory(readAction);
      expect(reloaded.lessons).toEqual(["Alpha", "Beta", "Gamma", "Appended outside"]);
      const preserved = yield* memory(editAction(reloaded.revision, 0, "Alpha edited"));
      expect(preserved.lessons).toEqual(["Alpha edited", "Beta", "Gamma", "Appended outside"]);

      const concurrentRevision = preserved.revision;
      const results = yield* Effect.all(
        [
          Effect.result(memory(editAction(concurrentRevision, 1, "Beta edited"))),
          Effect.result(memory(editAction(concurrentRevision, 2, "Gamma edited"))),
        ],
        { concurrency: "unbounded" },
      );
      const successes = results.filter((result) => result._tag === "Success");
      const failures = results.filter((result) => result._tag === "Failure");
      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);
      const finalSnapshot = yield* memory(readAction);
      const changed = [finalSnapshot.lessons[1], finalSnapshot.lessons[2]];
      expect(
        (changed[0] === "Beta edited" && changed[1] === "Gamma") ||
          (changed[0] === "Beta" && changed[1] === "Gamma edited"),
      ).toBe(true);
      expect(finalSnapshot.lessons[0]).toBe("Alpha edited");
      expect(finalSnapshot.lessons[3]).toBe("Appended outside");
      expect((yield* Effect.promise(() => readdir(directory))).sort()).toEqual(["learned.md"]);
    }),
  );

  it.effect("refuses unsafe or credential-like edited entries without modifying the file", () =>
    Effect.gen(function* () {
      const { root, agentDir, workspace } = yield* Effect.promise(temporaryRoot);
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => rm(root, { recursive: true, force: true })),
      );
      const directory = scopedRoot(agentDir, workspace);
      yield* Effect.promise(() => mkdir(directory, { recursive: true }));
      const learnedPath = NodePath.join(directory, "learned.md");
      const original = "- Original lesson _(context: safe)_\n";
      yield* Effect.promise(() => writeFile(learnedPath, original, "utf8"));
      const memory = memoryFor(agentDir, workspace);
      const initial = yield* memory(readAction);
      const suspicious = [
        "first line\n- injected bullet",
        "line with \r carriage",
        "bad </skills> marker",
        "use `backticks` freely",
        "~~fenced~~ text",
        "token_aB3dEfGh1JkLmN",
        "ghp_abcdefghijklmnopqrstuvwxyz",
        "password-supersecretvalue",
        "api_key=sk-live-1234567890abcdef",
        "password: hunter2",
        "Authorization: Bearer abc.def.ghi",
        `.${"a".repeat(20)}.${"b".repeat(20)}.${"c".repeat(20)}`,
        "\u0000leading control",
        "\u202Eleading bidi control",
        "x".repeat(2001),
        "x".repeat(20_000),
        "   ",
      ];
      for (const content of suspicious) {
        const error = yield* expectPiError(memory(editAction(initial.revision, 0, content)));
        expect(error.detail).not.toContain(root);
      }
      expect(yield* Effect.promise(() => readFile(learnedPath, "utf8"))).toBe(original);
      expect((yield* memory(readAction)).revision).toBe(initial.revision);
    }),
  );

  it.effect("redacts read lessons and summary while neutralizing unsafe markup", () =>
    Effect.gen(function* () {
      const { root, agentDir, workspace } = yield* Effect.promise(temporaryRoot);
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => rm(root, { recursive: true, force: true })),
      );
      const directory = scopedRoot(agentDir, workspace);
      yield* Effect.promise(() => mkdir(directory, { recursive: true }));
      const jwt = `${"a".repeat(20)}.${"b".repeat(20)}.${"c".repeat(20)}`;
      const source = [
        `- .${jwt}`,
        "- ghp_abcdefghijklmnopqrstuvwxyz",
        "- password: hunter2",
        "- use `backticks`",
        "- \u200Bzero width",
        "",
      ].join("\n");
      yield* Effect.promise(() =>
        writeFile(NodePath.join(directory, "learned.md"), source, "utf8"),
      );
      yield* Effect.promise(() =>
        writeFile(
          NodePath.join(directory, "memory_summary.md"),
          "Summary with api_key=sk-live-1234567890abcdef\n",
          "utf8",
        ),
      );
      const memory = memoryFor(agentDir, workspace);
      const snapshot = yield* memory(readAction);
      expect(snapshot.lessons).toEqual([
        ".[REDACTED]",
        "[REDACTED]",
        "password: [REDACTED]",
        "use backticks",
        "zero width",
      ]);
      expect(snapshot.summary).toBe("Summary with api_key=[REDACTED]");
      expect(JSON.stringify(snapshot)).not.toContain("hunter2");
    }),
  );

  it.effect("dedupes edited entries and preserves unrelated lines and CRLF endings", () =>
    Effect.gen(function* () {
      const { root, agentDir, workspace } = yield* Effect.promise(temporaryRoot);
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => rm(root, { recursive: true, force: true })),
      );
      const directory = scopedRoot(agentDir, workspace);
      yield* Effect.promise(() => mkdir(directory, { recursive: true }));
      const learnedPath = NodePath.join(directory, "learned.md");
      yield* Effect.promise(() =>
        writeFile(
          learnedPath,
          "# Notes\r\n- First\r\nprose kept\r\n- Second _(context: shared)_\r\n- Third\r\n",
          "utf8",
        ),
      );
      const memory = memoryFor(agentDir, workspace);
      const initial = yield* memory(readAction);
      const edited = yield* memory(editAction(initial.revision, 0, "Second _(context: shared)_"));
      expect(edited.lessons).toEqual(["Second _(context: shared)_", "Third"]);
      expect(yield* Effect.promise(() => readFile(learnedPath, "utf8"))).toBe(
        "# Notes\r\n- Second _(context: shared)_\r\nprose kept\r\n- Third\r\n",
      );
      const deleted = yield* memory(editAction(edited.revision, 1, null));
      expect(deleted.lessons).toEqual(["Second _(context: shared)_"]);
      expect(yield* Effect.promise(() => readFile(learnedPath, "utf8"))).toBe(
        "# Notes\r\n- Second _(context: shared)_\r\nprose kept\r\n",
      );
    }),
  );

  it.effect("rejects symlinked, hardlinked, oversized and invalid memory files", () =>
    Effect.gen(function* () {
      const { root, agentDir, workspace } = yield* Effect.promise(temporaryRoot);
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => rm(root, { recursive: true, force: true })),
      );
      const directory = scopedRoot(agentDir, workspace);
      yield* Effect.promise(() => mkdir(directory, { recursive: true }));
      const learnedPath = NodePath.join(directory, "learned.md");
      const summaryPath = NodePath.join(directory, "memory_summary.md");
      const outsideSecret = NodePath.join(root, "outside-secret.md");
      yield* Effect.promise(() => writeFile(outsideSecret, "- secret outside lesson\n", "utf8"));
      const memory = memoryFor(agentDir, workspace);

      yield* Effect.promise(() => symlink(outsideSecret, learnedPath));
      const symlinkError = yield* expectPiError(memory(readAction));
      expect(symlinkError.detail).not.toContain(root);
      expect(symlinkError.detail).not.toContain("secret");
      yield* Effect.promise(() => unlink(learnedPath));

      yield* Effect.promise(() => writeFile(learnedPath, "- linked lesson\n", "utf8"));
      const otherLink = NodePath.join(root, "other-link.md");
      yield* Effect.promise(() => link(learnedPath, otherLink));
      const hardlinkRead = yield* expectPiError(memory(readAction));
      expect(hardlinkRead.detail).not.toContain(root);
      const hardlinkEdit = yield* expectPiError(memory(editAction("deadbeef", 0, "Nope")));
      expect(hardlinkEdit.detail).not.toContain(root);
      expect(yield* Effect.promise(() => readFile(learnedPath, "utf8"))).toBe("- linked lesson\n");
      yield* Effect.promise(() => unlink(otherLink));
      yield* Effect.promise(() => unlink(learnedPath));

      yield* Effect.promise(() => writeFile(learnedPath, "- valid lesson\n", "utf8"));
      yield* Effect.promise(() => symlink(outsideSecret, summaryPath));
      const summarySymlink = yield* expectPiError(memory(readAction));
      expect(summarySymlink.detail).not.toContain(root);
      yield* Effect.promise(() => unlink(summaryPath));
      yield* Effect.promise(() => unlink(learnedPath));

      yield* Effect.promise(() => writeFile(learnedPath, "x".repeat(2 * 1024 * 1024), "utf8"));
      const oversized = yield* expectPiError(memory(readAction));
      expect(oversized.detail).not.toContain(root);
      yield* Effect.promise(() => unlink(learnedPath));

      yield* Effect.promise(() => writeFile(learnedPath, Buffer.from([0xff, 0xfe, 0xfd])));
      const invalidUtf8 = yield* expectPiError(memory(readAction));
      expect(invalidUtf8.detail).not.toContain(root);
      yield* Effect.promise(() => unlink(learnedPath));

      yield* Effect.promise(() => writeFile(learnedPath, "- ok\u0000bad\n", "utf8"));
      const nulControl = yield* expectPiError(memory(readAction));
      expect(nulControl.detail).not.toContain(root);
      yield* Effect.promise(() => unlink(learnedPath));

      yield* Effect.promise(() => mkdir(learnedPath));
      const directoryFile = yield* expectPiError(memory(readAction));
      expect(directoryFile.detail).not.toContain(root);
    }),
  );

  it.effect("rejects symlinked memory roots without reading another project", () =>
    Effect.gen(function* () {
      const { root, agentDir, workspace } = yield* Effect.promise(temporaryRoot);
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => rm(root, { recursive: true, force: true })),
      );
      const outsideRoot = NodePath.join(root, "outside-root");
      yield* Effect.promise(() => mkdir(outsideRoot, { recursive: true }));
      const directory = scopedRoot(agentDir, workspace);
      yield* Effect.promise(() => mkdir(NodePath.dirname(directory), { recursive: true }));
      yield* Effect.promise(() =>
        writeFile(NodePath.join(outsideRoot, "learned.md"), "- outside lesson\n", "utf8"),
      );
      yield* Effect.promise(() => symlink(outsideRoot, directory));
      const memory = memoryFor(agentDir, workspace);
      const error = yield* expectPiError(memory(readAction));
      expect(error.detail).not.toContain(root);
      expect(error.detail).not.toContain("outside lesson");
    }),
  );

  it.effect("rejects untrusted configuration and isolates workspaces and agent directories", () =>
    Effect.gen(function* () {
      const { root, agentDir, workspace } = yield* Effect.promise(temporaryRoot);
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => rm(root, { recursive: true, force: true })),
      );
      const relativeAgent = memoryFor("relative/agent", workspace);
      const relativeAgentError = yield* expectPiError(relativeAgent(readAction));
      expect(relativeAgentError.detail).not.toContain(root);
      const missingAgent = createOmpLocalMemory({
        command: "omp",
        args: [],
        cwd: workspace,
        env: {},
      });
      yield* expectPiError(missingAgent(readAction));
      const missingCwd = memoryFor(agentDir, undefined);
      yield* expectPiError(missingCwd(readAction));
      const relativeCwd = memoryFor(agentDir, "relative/workspace");
      const relativeCwdError = yield* expectPiError(relativeCwd(readAction));
      expect(relativeCwdError.detail).not.toContain(root);
      const traversalCwd = memoryFor(agentDir, "../../etc");
      yield* expectPiError(traversalCwd(readAction));

      const secondWorkspace = NodePath.join(root, "workspace-two");
      const secondAgentDir = NodePath.join(root, "agent-two");
      yield* Effect.promise(() => mkdir(secondWorkspace, { recursive: true }));
      yield* Effect.promise(() => mkdir(secondAgentDir, { recursive: true }));
      const first = memoryFor(agentDir, workspace);
      const firstDirectory = scopedRoot(agentDir, workspace);
      yield* Effect.promise(() => mkdir(firstDirectory, { recursive: true }));
      yield* Effect.promise(() =>
        writeFile(NodePath.join(firstDirectory, "learned.md"), "- First scope\n", "utf8"),
      );
      const second = memoryFor(agentDir, secondWorkspace);
      const secondDirectory = scopedRoot(agentDir, secondWorkspace);
      yield* Effect.promise(() => mkdir(secondDirectory, { recursive: true }));
      yield* Effect.promise(() =>
        writeFile(NodePath.join(secondDirectory, "learned.md"), "- Second scope\n", "utf8"),
      );
      const otherAgent = memoryFor(secondAgentDir, workspace);
      const otherAgentDirectory = scopedRoot(secondAgentDir, workspace);
      yield* Effect.promise(() => mkdir(otherAgentDirectory, { recursive: true }));
      yield* Effect.promise(() =>
        writeFile(NodePath.join(otherAgentDirectory, "learned.md"), "- Other agent\n", "utf8"),
      );

      expect((yield* first(readAction)).lessons).toEqual(["First scope"]);
      expect((yield* second(readAction)).lessons).toEqual(["Second scope"]);
      expect((yield* otherAgent(readAction)).lessons).toEqual(["Other agent"]);

      const normalizedTraversal = memoryFor(
        agentDir,
        `${workspace}${NodePath.sep}..${NodePath.sep}workspace-two`,
      );
      expect((yield* normalizedTraversal(readAction)).lessons).toEqual(["Second scope"]);
      expect(
        yield* Effect.promise(() => readFile(NodePath.join(firstDirectory, "learned.md"), "utf8")),
      ).toBe("- First scope\n");
    }),
  );
});

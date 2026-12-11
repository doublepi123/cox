import { useEffect } from "react";
import {
  type ComposerContextRecord,
  ComposerContextId,
  EnvironmentId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  ThreadId,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { expect, it, vi } from "vite-plus/test";

import { act, render, stubGlobal } from "../../../test/render";
import { composerTargetKey, DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { formatInlineContextReference } from "../../lib/composerContextReferences";
import {
  collectComposerContextReferences,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import { rememberCopiedComposerAttachments } from "../../lib/copiedComposerAttachments";
import { pendingDraftWork } from "./pendingDraftWork";
import {
  addPreparingComposerImages,
  cancelPreparingComposerImages,
  countPreparingComposerImages,
} from "./preparingComposerImages";
import { toastManager } from "../ui/toast";
import { useComposerContextImport } from "./useComposerContextImport";

vi.mock("~/state/use-atom-query-runner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/use-atom-query-runner")>()),
  useAtomQueryRunner: () => async () => ({ _tag: "Success", value: { relativeUrl: "/file" } }),
}));
vi.mock("../../state/use-atom-command", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/use-atom-command")>()),
  useAtomCommand: () => () => {},
}));
vi.mock("~/state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/session")>()),
  readPreparedConnection: () => ({ httpBaseUrl: "http://localhost" }),
}));

type ImportInput = Parameters<typeof useComposerContextImport>[0];
type Importer = ReturnType<typeof useComposerContextImport>;

function Harness({ input, ready }: { input: ImportInput; ready: (value: Importer) => void }) {
  const importer = useComposerContextImport(input);
  useEffect(() => ready(importer));
  return null;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((fulfill) => {
    resolve = fulfill;
  });
  return { promise, resolve };
}

it.each([
  { kind: "file", edit: "delete" },
  { kind: "image", edit: "delete" },
  { kind: "file", edit: "undo" },
  { kind: "file", edit: "retain" },
  { kind: "file", edit: "switch" },
  { kind: "image", edit: "switch" },
  { kind: "file", edit: "cached" },
  { kind: "file", edit: "marker" },
  { kind: "file", edit: "question" },
  { kind: "image", edit: "question" },
  { kind: "image", edit: "annotation" },
  { kind: "image", edit: "delete-annotation" },
] as const)("settles a delayed $kind import after $edit", async ({ kind, edit }) => {
  const target = DraftId.make(`clipboard-${kind}-${edit}`);
  const store = useComposerDraftStore.getState();
  using _draft = { [Symbol.dispose]: () => store.clearComposerContent(target) };
  const sourceEnvironmentId = EnvironmentId.make("clipboard-source");
  rememberCopiedComposerAttachments(
    sourceEnvironmentId,
    edit === "cached"
      ? new Map([["source-attachment", new File(["notes"], "notes.txt")]])
      : new Map(),
  );
  using _copy = {
    [Symbol.dispose]: () => rememberCopiedComposerAttachments(sourceEnvironmentId, new Map()),
  };
  if (edit === "marker") {
    store.addFiles(target, [
      {
        type: "file",
        id: "marker",
        name: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: 5,
        file: null,
      },
    ]);
  }
  using toast = vi.spyOn(toastManager, "add");
  const promptRef = { current: "" };
  const downloaded = deferred<Response>();
  const requested = deferred<void>();
  const settled = deferred<void>();
  const input = {
    environmentId: EnvironmentId.make("clipboard-target"),
    activeThread: undefined,
    activeThreadId: null,
    composerDraftTarget: target,
    attachmentDraftTarget: target,
    attachmentTargetKey: target,
    questionAttachmentTarget: edit === "question" ? target : null,
    pendingUserInputs: [],
    composerContextRecords: new Map(),
    composerImages: [],
    pendingThreadImportsRef: { current: new Map() },
    addComposerFilesToDraft: (files: Parameters<typeof store.addFiles>[1]) =>
      store.addFiles(target, files, { appendReference: edit !== "question" }),
  } satisfies ImportInput;
  let importer!: Importer;
  await using screen = await render(
    <Harness
      input={input}
      ready={(value) => {
        importer = value;
      }}
    />,
  );
  const end = pendingDraftWork.end.bind(pendingDraftWork);
  using _settled = vi.spyOn(pendingDraftWork, "end").mockImplementation((key) => {
    end(key);
    settled.resolve();
  });
  using _fetch = stubGlobal("fetch", () => {
    requested.resolve();
    return downloaded.promise;
  });
  const contextId = ComposerContextId.make(`${kind}_source`);
  const attachmentFields = {
    version: 1 as const,
    contextId,
    label: "notes.txt",
    attachmentId: "source-attachment",
    name: "notes.txt",
    mimeType: kind === "file" ? "text/plain" : "image/png",
    sizeBytes: 5,
  };
  const attachment = (
    kind === "file"
      ? { ...attachmentFields, kind: "file" as const }
      : { ...attachmentFields, kind: "image" as const }
  ) satisfies ComposerContextRecord;
  const annotation = {
    version: 1,
    kind: "preview-annotation",
    contextId: ComposerContextId.make("preview-annotation_source"),
    label: "Page annotation",
    annotationId: "source",
    pageUrl: "http://localhost/page",
    pageTitle: "Page",
    comment: "Check this",
    targetSummary: "Page",
    styleChanges: [],
    screenshotContextId: contextId,
  } satisfies ComposerContextRecord;
  const annotated = edit === "annotation" || edit === "delete-annotation";
  let pastedPrompt = "";
  let pastedContextId: string | undefined;
  await act(async () => {
    const remapped = importer.importContextRecords(
      annotated ? [attachment, annotation] : [attachment],
      sourceEnvironmentId,
    );
    pastedContextId = remapped.get(contextId);
    pastedPrompt = formatInlineContextReference({
      kind: annotated ? "preview-annotation" : kind,
      contextId: remapped.get(annotated ? annotation.contextId : contextId)!,
      label: annotated ? "Page annotation" : "notes.txt",
    });
    if (edit === "question") pastedPrompt = "Question answer";
    promptRef.current = pastedPrompt;
    store.setPrompt(target, pastedPrompt);
    if (edit !== "cached") await requested.promise;
  });
  if (edit !== "cached") expect(pendingDraftWork.has(target)).toBe(true);
  await act(() => {
    if (
      edit !== "annotation" &&
      edit !== "retain" &&
      edit !== "cached" &&
      edit !== "marker" &&
      edit !== "question" &&
      edit !== "switch"
    ) {
      promptRef.current = "Keep this edit";
      store.setPrompt(target, promptRef.current);
    }
    if (edit === "undo") {
      promptRef.current = pastedPrompt;
      store.setPrompt(target, pastedPrompt);
    }
  });
  const other = DraftId.make("other-draft");
  if (edit === "switch") {
    await screen.rerender(
      <Harness
        input={{
          ...input,
          composerDraftTarget: other,
          attachmentDraftTarget: other,
          attachmentTargetKey: other,
          addComposerFilesToDraft: (files) => store.addFiles(other, files),
        }}
        ready={() => {}}
      />,
    );
  }
  await act(async () => {
    downloaded.resolve(new Response("notes", { headers: { "Content-Type": attachment.mimeType } }));
    await settled.promise;
  });
  expect(pendingDraftWork.has(target)).toBe(false);
  expect(toast).not.toHaveBeenCalled();
  expect(store.getComposerDraft(other)?.files ?? []).toEqual([]);
  expect(store.getComposerDraft(other)?.images ?? []).toEqual([]);
  const draft = store.getComposerDraft(target)!;
  expect(draft.prompt).toBe(promptRef.current);
  const attachments = kind === "file" ? draft.files : draft.images;
  if (edit === "marker") {
    expect(draft.files.map((file) => toKindScopedComposerContextId("file", file.id))).toEqual([
      pastedContextId,
    ]);
    expect(await draft.files[0]?.file?.text()).toBe("notes");
  }
  expect(attachments.map((file) => file.name)).toEqual(
    edit === "undo" ||
      edit === "retain" ||
      edit === "annotation" ||
      edit === "cached" ||
      edit === "marker" ||
      edit === "question" ||
      edit === "switch"
      ? ["notes.txt"]
      : [],
  );
});

it.each([
  { kind: "file", copy: "cached" },
  { kind: "image", copy: "download" },
] as const)(
  "keeps the last slot for a preparing image when a $copy copied $kind is pasted",
  async ({ kind, copy }) => {
    const target = DraftId.make(`clipboard-preparing-${kind}-${copy}`);
    const store = useComposerDraftStore.getState();
    const sourceEnvironmentId = EnvironmentId.make("clipboard-source");
    using _draft = {
      [Symbol.dispose]: () => {
        store.clearComposerContent(target);
        cancelPreparingComposerImages(target);
        rememberCopiedComposerAttachments(sourceEnvironmentId, new Map());
      },
    };
    store.addFiles(
      target,
      Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 1 }, (_, index) => ({
        type: "file" as const,
        id: `held-${index}`,
        name: `file-${index}.txt`,
        mimeType: "text/plain",
        sizeBytes: 1,
        file: new File([`${index}`], `file-${index}.txt`, { type: "text/plain" }),
      })),
    );
    addPreparingComposerImages(target, [
      {
        id: "screenshot",
        name: "screenshot.png",
        file: new File(["png"], "screenshot.png", { type: "image/png" }),
      },
    ]);
    const mimeType = kind === "file" ? "text/plain" : "image/png";
    rememberCopiedComposerAttachments(
      sourceEnvironmentId,
      copy === "cached"
        ? new Map([["source-attachment", new File(["notes"], "notes.txt", { type: mimeType })]])
        : new Map(),
    );
    const downloaded = deferred<Response>();
    using _fetch = stubGlobal("fetch", () => downloaded.promise);
    using toast = vi.spyOn(toastManager, "add");
    const settled = deferred<void>();
    const end = pendingDraftWork.end.bind(pendingDraftWork);
    using _settled = vi.spyOn(pendingDraftWork, "end").mockImplementation((key) => {
      end(key);
      settled.resolve();
    });
    let importer!: Importer;
    await using _screen = await render(
      <Harness
        input={{
          environmentId: EnvironmentId.make("clipboard-target"),
          activeThread: undefined,
          activeThreadId: null,
          composerDraftTarget: target,
          attachmentDraftTarget: target,
          attachmentTargetKey: target,
          questionAttachmentTarget: null,
          pendingUserInputs: [],
          composerContextRecords: new Map(),
          composerImages: [],
          pendingThreadImportsRef: { current: new Map() },
          addComposerFilesToDraft: (files) => store.addFiles(target, files),
        }}
        ready={(value) => {
          importer = value;
        }}
      />,
    );
    await act(async () => {
      const contextId = ComposerContextId.make(`${kind}_source`);
      const fields = {
        version: 1 as const,
        contextId,
        label: "notes.txt",
        attachmentId: "source-attachment",
        name: "notes.txt",
        mimeType,
        sizeBytes: 5,
      };
      const remapped = importer.importContextRecords(
        [kind === "file" ? { ...fields, kind } : { ...fields, kind }],
        sourceEnvironmentId,
      );
      store.setPrompt(
        target,
        formatInlineContextReference({
          kind,
          contextId: remapped.get(contextId)!,
          label: "notes.txt",
        }),
      );
      downloaded.resolve(new Response("notes", { headers: { "Content-Type": mimeType } }));
      await settled.promise;
    });
    const draft = store.getComposerDraft(target)!;
    expect(draft.files.length + draft.images.length).toBe(PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 1);
    expect(countPreparingComposerImages(target)).toBe(1);
    expect(toast).toHaveBeenCalledOnce();
  },
);

it("points a pasted terminal excerpt at the draft's own chip when the same rows are already attached", async () => {
  const thread = scopeThreadRef(
    EnvironmentId.make("clipboard-target"),
    ThreadId.make("clipboard-terminal-same-rows"),
  );
  const store = useComposerDraftStore.getState();
  using _draft = { [Symbol.dispose]: () => store.clearComposerContent(thread) };
  const selection = {
    threadId: thread.threadId,
    createdAt: "2026-01-01T00:00:00.000Z",
    terminalId: "default",
    terminalLabel: "Terminal 1",
    lineStart: 5,
    lineEnd: 7,
    text: "error: build failed",
  };
  store.addTerminalContexts(
    thread,
    [
      { ...selection, id: "earlier", text: "warning: retrying" },
      { ...selection, id: "held" },
    ],
    { appendReference: true },
  );
  const pasted = {
    version: 1 as const,
    contextId: ComposerContextId.make("terminal_pasted"),
    kind: "terminal" as const,
    label: "Terminal 1 lines 5-7",
    terminalId: selection.terminalId,
    terminalLabel: selection.terminalLabel,
    lineStart: selection.lineStart,
    lineEnd: selection.lineEnd,
    text: selection.text,
  };
  let importer!: Importer;
  await using _screen = await render(
    <Harness
      input={{
        environmentId: thread.environmentId,
        activeThread: undefined,
        activeThreadId: thread.threadId,
        composerDraftTarget: thread,
        attachmentDraftTarget: thread,
        attachmentTargetKey: composerTargetKey(thread),
        questionAttachmentTarget: null,
        pendingUserInputs: [],
        composerContextRecords: new Map(),
        composerImages: [],
        pendingThreadImportsRef: { current: new Map() },
        addComposerFilesToDraft: () => ({ committedIds: [] }),
      }}
      ready={(value) => {
        importer = value;
      }}
    />,
  );
  let importedId: string | undefined;
  await act(() => {
    importedId = importer.importContextRecords([pasted], null, thread).get(pasted.contextId);
  });
  expect(importedId).toBe("terminal_held");
  expect(store.getComposerDraft(thread)!.terminalContexts.map((c) => c.id)).toEqual([
    "earlier",
    "held",
  ]);
});

it.each([
  { kind: "file", cached: true, concurrent: false, full: false },
  { kind: "file", cached: false, concurrent: true, full: false },
  { kind: "image", cached: true, concurrent: false, full: false },
  { kind: "image", cached: false, concurrent: false, full: false },
  { kind: "image", cached: false, concurrent: false, full: true },
] as const)(
  "points a re-pasted $kind chip at the held attachment (cached: $cached, concurrent: $concurrent, full: $full)",
  async ({ kind, cached, concurrent, full }) => {
    const target = DraftId.make(`clipboard-repaste-${kind}-${cached}-${concurrent}-${full}`);
    const store = useComposerDraftStore.getState();
    using _draft = { [Symbol.dispose]: () => store.clearComposerContent(target) };
    if (full) {
      store.addFiles(
        target,
        Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 1 }, (_, index) => ({
          type: "file" as const,
          id: `filler-${index}`,
          name: `filler-${index}.txt`,
          mimeType: "text/plain",
          sizeBytes: 1,
          file: new File(["x"], `filler-${index}.txt`, { type: "text/plain" }),
        })),
      );
    }
    const sourceEnvironmentId = EnvironmentId.make("clipboard-source");
    const mimeType = kind === "file" ? "text/plain" : "image/png";
    rememberCopiedComposerAttachments(
      sourceEnvironmentId,
      new Map(
        cached ? [["source-attachment", new File(["notes"], "notes.txt", { type: mimeType })]] : [],
      ),
    );
    using _copy = {
      [Symbol.dispose]: () => rememberCopiedComposerAttachments(sourceEnvironmentId, new Map()),
    };
    using toast = vi.spyOn(toastManager, "add");
    using _fetch = stubGlobal(
      "fetch",
      async () => new Response("notes", { headers: { "Content-Type": mimeType } }),
    );
    const input = {
      environmentId: EnvironmentId.make("clipboard-target"),
      activeThread: undefined,
      activeThreadId: null,
      composerDraftTarget: target,
      attachmentDraftTarget: target,
      attachmentTargetKey: target,
      questionAttachmentTarget: null,
      pendingUserInputs: [],
      composerContextRecords: new Map(),
      composerImages: [],
      pendingThreadImportsRef: { current: new Map() },
      addComposerFilesToDraft: (files: Parameters<typeof store.addFiles>[1]) =>
        store.addFiles(target, files, { appendReference: true }),
    } satisfies ImportInput;
    let importer!: Importer;
    await using _screen = await render(
      <Harness
        input={input}
        ready={(value) => {
          importer = value;
        }}
      />,
    );
    const contextId = ComposerContextId.make(`${kind}_source`);
    const fields = {
      version: 1 as const,
      contextId,
      label: "notes.txt",
      attachmentId: "source-attachment",
      name: "notes.txt",
      mimeType,
      sizeBytes: 5,
    };
    const record = (
      kind === "file" ? { ...fields, kind: "file" as const } : { ...fields, kind: "image" as const }
    ) satisfies ComposerContextRecord;
    const paste = () => {
      const prompt = store.getComposerDraft(target)?.prompt ?? "";
      const pasted = importer.importContextRecords([record], sourceEnvironmentId).get(contextId)!;
      store.setPrompt(
        target,
        `${prompt}${formatInlineContextReference({ kind, contextId: pasted, label: "notes.txt" })} `,
      );
    };
    const settle = () => vi.waitFor(() => expect(pendingDraftWork.has(target)).toBe(false));
    await act(async () => {
      paste();
      if (!concurrent) await settle();
      paste();
      await settle();
    });
    const draft = store.getComposerDraft(target)!;
    const attachments = kind === "file" ? draft.files : draft.images;
    expect(toast).not.toHaveBeenCalled();
    expect(attachments.map((attachment) => attachment.name)).toEqual(["notes.txt"]);
    const held = toKindScopedComposerContextId(kind, attachments[0]!.id);
    expect(
      collectComposerContextReferences(draft.prompt).map((reference) => reference.contextId),
    ).toEqual([held, held]);
  },
);

it.each([
  { held: "edit", cached: true },
  { held: "edit", cached: false },
  { held: "upload", cached: true },
] as const)(
  "keeps a pasted file beside a held $held of the same size (cached: $cached)",
  async ({ held, cached }) => {
    const target = DraftId.make(`clipboard-same-size-${held}-${cached}`);
    const sourceEnvironmentId = EnvironmentId.make("clipboard-source");
    const store = useComposerDraftStore.getState();
    using _draft = { [Symbol.dispose]: () => store.clearComposerContent(target) };
    store.addFiles(target, [
      {
        type: "file",
        id: "edited",
        name: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: 5,
        ...(held === "edit"
          ? { file: new File(["edits"], "notes.txt", { type: "text/plain" }) }
          : {
              file: null,
              uploadedAttachmentId: "other-upload",
              uploadEnvironmentId: sourceEnvironmentId,
            }),
      },
    ]);
    rememberCopiedComposerAttachments(
      sourceEnvironmentId,
      new Map(
        cached
          ? [["source-attachment", new File(["notes"], "notes.txt", { type: "text/plain" })]]
          : [],
      ),
    );
    using _copy = {
      [Symbol.dispose]: () => rememberCopiedComposerAttachments(sourceEnvironmentId, new Map()),
    };
    using toast = vi.spyOn(toastManager, "add");
    using _fetch = stubGlobal(
      "fetch",
      async () => new Response("notes", { headers: { "Content-Type": "text/plain" } }),
    );
    const input = {
      environmentId: EnvironmentId.make("clipboard-target"),
      activeThread: undefined,
      activeThreadId: null,
      composerDraftTarget: target,
      attachmentDraftTarget: target,
      attachmentTargetKey: target,
      questionAttachmentTarget: null,
      pendingUserInputs: [],
      composerContextRecords: new Map(),
      composerImages: [],
      pendingThreadImportsRef: { current: new Map() },
      addComposerFilesToDraft: (
        files: Parameters<typeof store.addFiles>[1],
        options?: { readonly allowDuplicates?: boolean },
      ) => store.addFiles(target, files, { ...options, appendReference: true }),
    } satisfies ImportInput;
    let importer!: Importer;
    await using _screen = await render(
      <Harness
        input={input}
        ready={(value) => {
          importer = value;
        }}
      />,
    );
    const contextId = ComposerContextId.make("file_source");
    const record = {
      version: 1,
      kind: "file",
      contextId,
      label: "notes.txt",
      attachmentId: "source-attachment",
      name: "notes.txt",
      mimeType: "text/plain",
      sizeBytes: 5,
    } satisfies ComposerContextRecord;
    await act(async () => {
      const pasted = importer.importContextRecords([record], sourceEnvironmentId).get(contextId)!;
      store.setPrompt(
        target,
        formatInlineContextReference({ kind: "file", contextId: pasted, label: "notes.txt" }),
      );
      await vi.waitFor(() => expect(pendingDraftWork.has(target)).toBe(false));
    });
    const draft = store.getComposerDraft(target)!;
    expect(toast).not.toHaveBeenCalled();
    const [reference] = collectComposerContextReferences(draft.prompt);
    const pasted = draft.files.find(
      (file) => toKindScopedComposerContextId("file", file.id) === reference?.contextId,
    );
    expect(pasted?.id).not.toBe("edited");
    expect(await pasted?.file?.text()).toBe("notes");
    expect(await Promise.all(draft.files.map((file) => file.file?.text()))).toEqual([
      held === "edit" ? "edits" : undefined,
      "notes",
    ]);
  },
);

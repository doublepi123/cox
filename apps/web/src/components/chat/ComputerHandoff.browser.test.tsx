import { ChatAttachmentId, MessageId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import stylesheet from "~/index.css?inline";
import { render } from "../../../test/render";
import type { ComposerFileAttachment, ComposerImageAttachment } from "../../composerDraftStore";
import type { ChatMessage } from "../../types";
import {
  ComputerHandoff,
  buildComputerHandoffPrompt,
  type ComputerHandoffResult,
} from "./ComputerHandoff";

const createdAt = "2026-01-01T00:00:00.000Z";

function withAppStyles(): Disposable {
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
}

function message(
  id: string,
  role: ChatMessage["role"],
  text: string,
  attachments?: ChatMessage["attachments"],
): ChatMessage {
  return {
    id: MessageId.make(id),
    role,
    text,
    ...(attachments === undefined ? {} : { attachments }),
    runId: null,
    streaming: false,
    createdAt,
    updatedAt: createdAt,
  };
}

function imageAttachment(id: string, name: string): ChatMessage["attachments"] {
  return [
    {
      type: "image",
      id: ChatAttachmentId.make(id),
      name,
      mimeType: "image/png",
      sizeBytes: 12,
    },
  ];
}

function composerImage(id: string, name: string): ComposerImageAttachment {
  const file = new File(["image"], name, { type: "image/png" });
  return {
    type: "image",
    id,
    name,
    mimeType: "image/png",
    sizeBytes: file.size,
    previewUrl: `blob:${id}`,
    file,
  };
}

function composerFile(id: string, name: string): ComposerFileAttachment {
  const file = new File(["file"], name, { type: "text/plain" });
  return {
    type: "file",
    id,
    name,
    mimeType: "text/plain",
    sizeBytes: file.size,
    file,
  };
}

it("starts blank with only the goal and no unselected chat data", async () => {
  using _styles = withAppStyles();
  const onConfirm = vi.fn(async (_result: ComputerHandoffResult) => true);
  const onClose = vi.fn();
  const messages = [
    message("m1", "user", "Private chat detail", imageAttachment("a1", "private.png")),
    message("m2", "assistant", "Private answer"),
  ];
  await using _screen = await render(
    <ComputerHandoff
      goal="Open settings"
      messages={messages}
      images={[composerImage("c1", "draft-shot.png")]}
      files={[composerFile("c2", "draft.txt")]}
      onConfirm={onConfirm}
      onClose={onClose}
    />,
    { router: false },
  );
  await page.getByRole("button", { name: "Start computer task" }).click();
  await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
  expect(onConfirm.mock.calls[0]?.[0]).toEqual({
    prompt: "Open settings",
    attachments: [],
    composerAttachments: [],
  });
  await expect.poll(() => onClose.mock.calls).toEqual([[true]]);
});

it("builds a local recent summary from recent messages only", async () => {
  using _styles = withAppStyles();
  const messages = Array.from({ length: 12 }, (_, index) =>
    message(`m${index}`, index % 2 === 0 ? "user" : "assistant", `Message number ${index}`),
  );
  const onConfirm = vi.fn(async (_result: ComputerHandoffResult) => true);
  await using _screen = await render(
    <ComputerHandoff
      goal=""
      messages={messages}
      images={[]}
      files={[]}
      onConfirm={onConfirm}
      onClose={() => undefined}
    />,
    { router: false },
  );
  await page.getByRole("radio", { name: "Recent summary (generated locally)" }).click();
  await page.getByRole("button", { name: "Start computer task" }).click();
  await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
  const result = onConfirm.mock.calls[0]![0];
  expect(result.prompt).toContain("Recent chat summary (generated locally)");
  expect(result.prompt).toContain("Message number 11");
  expect(result.prompt).not.toContain("Message number 0");
  expect(result.attachments).toEqual([]);
  expect(result.composerAttachments).toEqual([]);
});

it("forwards only selected messages and selected attachments", async () => {
  using _styles = withAppStyles();
  const onConfirm = vi.fn(async (_result: ComputerHandoffResult) => true);
  const messages = [
    message("m1", "user", "First secret", imageAttachment("a1", "first.png")),
    message("m2", "assistant", "Second secret", imageAttachment("a2", "second.png")),
  ];
  await using _screen = await render(
    <ComputerHandoff
      goal=""
      messages={messages}
      images={[composerImage("c1", "draft-shot.png")]}
      files={[]}
      onConfirm={onConfirm}
      onClose={() => undefined}
    />,
    { router: false },
  );
  await page.getByRole("radio", { name: "Selected messages" }).click();
  await page.getByRole("checkbox", { name: /First secret/ }).click();
  await page.getByRole("checkbox", { name: /first\.png/ }).click();
  await page.getByRole("checkbox", { name: /draft-shot\.png/ }).click();
  await page.getByRole("button", { name: "Start computer task" }).click();
  await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
  const result = onConfirm.mock.calls[0]![0];
  expect(result.prompt).toContain("First secret");
  expect(result.prompt).not.toContain("Second secret");
  expect(result.attachments).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: "a1", name: "first.png", type: "image" }),
    ]),
  );
  expect(result.attachments).toHaveLength(1);
  expect(result.composerAttachments).toEqual([
    expect.objectContaining({ id: "c1", name: "draft-shot.png", type: "image" }),
  ]);
});

it("does not forward a message attachment until its checkbox is selected", async () => {
  using _styles = withAppStyles();
  const onConfirm = vi.fn(async (_result: ComputerHandoffResult) => true);
  await using _screen = await render(
    <ComputerHandoff
      goal=""
      messages={[message("m1", "user", "First secret", imageAttachment("a1", "first.png"))]}
      images={[]}
      files={[]}
      onConfirm={onConfirm}
      onClose={() => undefined}
    />,
    { router: false },
  );
  await page.getByRole("radio", { name: "Selected messages" }).click();
  await page.getByRole("checkbox", { name: /First secret/ }).click();
  await page.getByRole("button", { name: "Start computer task" }).click();
  await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
  const result = onConfirm.mock.calls[0]![0];
  expect(result.prompt).toContain("First secret");
  expect(result.attachments).toEqual([]);
});

it("attaches a composer screenshot only when requested", async () => {
  using _styles = withAppStyles();
  const onConfirm = vi.fn(async (_result: ComputerHandoffResult) => true);
  const screenshot = {
    type: "image" as const,
    name: "composer-screenshot.png",
    mimeType: "image/png",
    sizeBytes: 12,
    dataUrl: "data:image/png;base64,AA==",
  };
  const captureScreenshot = vi.fn(async () => screenshot);
  await using _screen = await render(
    <ComputerHandoff
      goal="Show the composer"
      messages={[]}
      images={[]}
      files={[]}
      onConfirm={onConfirm}
      onClose={() => undefined}
      captureScreenshot={captureScreenshot}
    />,
    { router: false },
  );
  await page.getByRole("checkbox", { name: /Composer screenshot/ }).click();
  await page.getByRole("button", { name: "Start computer task" }).click();
  await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
  expect(captureScreenshot).toHaveBeenCalledOnce();
  expect(onConfirm.mock.calls[0]?.[0]).toEqual({
    prompt: "Show the composer",
    attachments: [screenshot],
    composerAttachments: [],
  });
});

it("keeps the review open on send failure and cancels without sending", async () => {
  using _styles = withAppStyles();
  const onConfirm = vi.fn(async (_result: ComputerHandoffResult) => false);
  const onClose = vi.fn();
  await using _screen = await render(
    <ComputerHandoff
      goal="Retry this"
      messages={[]}
      images={[]}
      files={[]}
      onConfirm={onConfirm}
      onClose={onClose}
    />,
    { router: false },
  );
  await page.getByRole("button", { name: "Start computer task" }).click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Could not start the computer task.");
  expect(onClose).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect.poll(() => onClose.mock.calls).toEqual([[false]]);
  expect(onConfirm).toHaveBeenCalledOnce();
});

it("lets the user cancel a handoff without sending anything", async () => {
  using _styles = withAppStyles();
  const onConfirm = vi.fn(async (_result: ComputerHandoffResult) => true);
  const onClose = vi.fn();
  await using _screen = await render(
    <ComputerHandoff
      goal="Do not send"
      messages={[message("m1", "user", "Secret")]}
      images={[]}
      files={[]}
      onConfirm={onConfirm}
      onClose={onClose}
    />,
    { router: false },
  );
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect.poll(() => onClose.mock.calls).toEqual([[false]]);
  expect(onConfirm).not.toHaveBeenCalled();
});

it("builds selected prompts without unselected messages", () => {
  const prompt = buildComputerHandoffPrompt({
    goal: "",
    mode: "selected",
    messages: [message("m1", "user", "Chosen"), message("m2", "assistant", "Not chosen")],
    selectedMessageIds: new Set(["m1"]),
  });
  expect(prompt).toContain("Chosen");
  expect(prompt).not.toContain("Not chosen");
});

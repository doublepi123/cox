import { ChatAttachmentId, EnvironmentId, ThreadId, type ChatAttachment } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useRightPanelStore } from "../../rightPanelStore";
import { threadEnvironment } from "../../state/threads";
import { useSideChat } from "./useSideChat";

const fork = vi.hoisted(() => vi.fn());
const startTurn = vi.hoisted(() => vi.fn());
const confirmTurn = vi.hoisted(() => vi.fn());
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((action: unknown) =>
    action === threadEnvironment.forkSideChat
      ? fork
      : action === threadEnvironment.confirmSideChatTurn
        ? confirmTurn
        : vi.fn()) as never,
}));
vi.mock(import("../../state/use-orchestration-command"), async (original) => ({
  ...(await original()),
  useOrchestrationCommand: ((action: unknown) =>
    action === threadEnvironment.startTurn ? startTurn : vi.fn()) as never,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  waitForThreadShell: async () => true,
  readThreadShell: () =>
    ({
      archivedAt: null,
      latestRun: null,
      latestUserMessageAt: null,
      runtimeMode: "approval-required",
      title: "Side chat",
    }) as never,
}));

it("opens the original side chat when the user retries after losing the fork reply", async () => {
  fork
    .mockReset()
    .mockResolvedValueOnce({ _tag: "Failure", cause: Cause.interrupt() })
    .mockResolvedValueOnce({ _tag: "Success", value: undefined });
  const threadRef = {
    environmentId: EnvironmentId.make("side-chat-test"),
    threadId: ThreadId.make("parent"),
  };
  const openSideChat = vi.fn();
  const before = useRightPanelStore.getState().openSideChat;
  useRightPanelStore.setState({ openSideChat });
  function Fixture() {
    const sideChat = useSideChat({ threadRef, onError: () => undefined });
    return (
      <button type="button" onClick={() => void sideChat.open()}>
        New side chat
      </button>
    );
  }
  try {
    await using screen = await render(<Fixture />, { router: false });
    const button = screen.getByRole("button", { name: "New side chat" });
    await button.click();
    expect(fork).toHaveBeenCalledOnce();
    expect(openSideChat).not.toHaveBeenCalled();
    await button.click();
    expect(fork).toHaveBeenCalledTimes(2);
    expect(fork.mock.calls[1]?.[0]).toEqual(fork.mock.calls[0]?.[0]);
    expect(openSideChat).toHaveBeenCalledWith(
      threadRef,
      fork.mock.calls[0]?.[0].input.targetThreadId,
    );
  } finally {
    useRightPanelStore.setState({ openSideChat: before });
  }
});

it("confirms and reuses the side chat after an unknown start-turn outcome", async () => {
  fork.mockReset().mockResolvedValue({ _tag: "Success", value: undefined });
  startTurn
    .mockReset()
    .mockResolvedValue({ _tag: "Failure", cause: Cause.die(new Error("lost reply")) });
  confirmTurn.mockReset().mockResolvedValue({ _tag: "Success", value: true });
  const threadRef = {
    environmentId: EnvironmentId.make("side-chat-turn-test"),
    threadId: ThreadId.make("parent"),
  };
  const openSideChat = vi.fn();
  const before = useRightPanelStore.getState().openSideChat;
  useRightPanelStore.setState({ openSideChat });
  function Fixture() {
    const sideChat = useSideChat({ threadRef, onError: () => undefined });
    return (
      <button type="button" onClick={() => void sideChat.open("hello")}>
        New side chat
      </button>
    );
  }
  try {
    await using screen = await render(<Fixture />, { router: false });
    const button = screen.getByRole("button", { name: "New side chat" });
    await button.click();
    expect(fork).toHaveBeenCalledOnce();
    expect(startTurn).toHaveBeenCalledOnce();
    expect(openSideChat).not.toHaveBeenCalled();
    await button.click();
    expect(fork).toHaveBeenCalledOnce();
    expect(startTurn).toHaveBeenCalledOnce();
    expect(confirmTurn).toHaveBeenCalledOnce();
    expect(openSideChat).toHaveBeenCalledWith(
      threadRef,
      fork.mock.calls[0]?.[0].input.targetThreadId,
    );
  } finally {
    useRightPanelStore.setState({ openSideChat: before });
  }
});

it("retries an isolated side chat with the same text by confirming the original turn", async () => {
  fork.mockReset().mockResolvedValue({ _tag: "Success", value: undefined });
  startTurn
    .mockReset()
    .mockResolvedValue({ _tag: "Failure", cause: Cause.die(new Error("lost reply")) });
  confirmTurn.mockReset().mockResolvedValue({ _tag: "Success", value: true });
  const threadRef = {
    environmentId: EnvironmentId.make("side-chat-isolated-retry"),
    threadId: ThreadId.make("parent"),
  };
  const openSideChat = vi.fn();
  const before = useRightPanelStore.getState().openSideChat;
  useRightPanelStore.setState({ openSideChat });
  function Fixture() {
    const sideChat = useSideChat({ threadRef, onError: () => undefined });
    return (
      <button type="button" onClick={() => void sideChat.open("hello", true)}>
        Isolated side chat
      </button>
    );
  }
  try {
    await using screen = await render(<Fixture />, { router: false });
    const button = screen.getByRole("button", { name: "Isolated side chat" });
    await button.click();
    expect(fork).toHaveBeenCalledOnce();
    expect(startTurn).toHaveBeenCalledOnce();
    expect(openSideChat).not.toHaveBeenCalled();
    await button.click();
    expect(fork).toHaveBeenCalledOnce();
    expect(startTurn).toHaveBeenCalledOnce();
    expect(confirmTurn).toHaveBeenCalledOnce();
    expect(confirmTurn.mock.calls[0]?.[0]).toEqual({
      environmentId: threadRef.environmentId,
      input: {
        threadId: fork.mock.calls[0]?.[0].input.targetThreadId,
        messageId: startTurn.mock.calls[0]?.[0].input.message.messageId,
      },
    });
    expect(openSideChat).toHaveBeenCalledWith(
      threadRef,
      fork.mock.calls[0]?.[0].input.targetThreadId,
    );
  } finally {
    useRightPanelStore.setState({ openSideChat: before });
  }
});

it("opens a side chat without a turn for blank prompts", async () => {
  for (const prompt of ["", "   \n\t "]) {
    fork.mockReset().mockResolvedValue({ _tag: "Success", value: undefined });
    startTurn.mockReset().mockResolvedValue({ _tag: "Success", value: undefined });
    confirmTurn.mockReset();
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const threadRef = {
      environmentId: EnvironmentId.make(`side-chat-blank-${prompt.trim() || "empty"}`),
      threadId: ThreadId.make("parent"),
    };
    const openSideChat = vi.fn();
    const before = useRightPanelStore.getState().openSideChat;
    useRightPanelStore.setState({ openSideChat });
    function Fixture() {
      const sideChat = useSideChat({ threadRef, onError: () => undefined });
      return (
        <button type="button" onClick={() => void sideChat.open(prompt)}>
          Open side chat
        </button>
      );
    }
    try {
      await using screen = await render(<Fixture />, { router: false });
      await screen.getByRole("button", { name: "Open side chat" }).click();
      expect(fork).toHaveBeenCalledOnce();
      expect(startTurn).not.toHaveBeenCalled();
      expect(confirmTurn).not.toHaveBeenCalled();
      expect(openSideChat).toHaveBeenCalledWith(
        threadRef,
        fork.mock.calls[0]?.[0].input.targetThreadId,
      );
      expect(
        setItem.mock.calls.some(
          ([, value]) => typeof value === "string" && value.includes("messageId"),
        ),
      ).toBe(false);
    } finally {
      setItem.mockRestore();
      useRightPanelStore.setState({ openSideChat: before });
    }
  }
});

it("forwards explicit handoff attachments and keeps the source draft on success", async () => {
  fork.mockReset().mockResolvedValue({ _tag: "Success", value: undefined });
  startTurn.mockReset().mockResolvedValue({ _tag: "Success", value: undefined });
  confirmTurn.mockReset();
  const threadRef = {
    environmentId: EnvironmentId.make("side-chat-handoff-attachments"),
    threadId: ThreadId.make("parent"),
  };
  const attachment: ChatAttachment = {
    type: "image",
    id: ChatAttachmentId.make("handoff-attachment"),
    name: "composer-screenshot.png",
    mimeType: "image/png",
    sizeBytes: 12,
  };
  const handoff = {
    text: "Goal: use the chosen screenshot",
    attachments: [attachment],
    titleSeed: "Computer task",
  };
  useComposerDraftStore.getState().setPrompt(threadRef, "Unsent source draft");
  const openSideChat = vi.fn();
  const before = useRightPanelStore.getState().openSideChat;
  useRightPanelStore.setState({ openSideChat });
  function Fixture() {
    const sideChat = useSideChat({ threadRef, onError: () => undefined });
    return (
      <button type="button" onClick={() => void sideChat.open(handoff, true)}>
        Hand off
      </button>
    );
  }
  try {
    await using screen = await render(<Fixture />, { router: false });
    await screen.getByRole("button", { name: "Hand off" }).click();
    expect(fork).toHaveBeenCalledOnce();
    expect(fork.mock.calls[0]?.[0].input).toEqual(expect.objectContaining({ isolated: true }));
    expect(startTurn.mock.calls[0]?.[0].input.message).toEqual(
      expect.objectContaining({
        text: handoff.text,
        attachments: [attachment],
      }),
    );
    expect(startTurn.mock.calls[0]?.[0].input.titleSeed).toBe("Computer task");
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toBe(
      "Unsent source draft",
    );
    expect(openSideChat).toHaveBeenCalledWith(
      threadRef,
      fork.mock.calls[0]?.[0].input.targetThreadId,
    );
  } finally {
    useRightPanelStore.setState({ openSideChat: before });
    useComposerDraftStore.getState().setPrompt(threadRef, "");
  }
});

it("keeps the source thread and draft when the isolated fork fails", async () => {
  fork
    .mockReset()
    .mockResolvedValueOnce({ _tag: "Failure", cause: Cause.die(new Error("fork failed")) });
  startTurn.mockReset();
  const threadRef = {
    environmentId: EnvironmentId.make("side-chat-handoff-failure"),
    threadId: ThreadId.make("parent"),
  };
  useComposerDraftStore.getState().setPrompt(threadRef, "Unsent source draft");
  const onError = vi.fn();
  const openSideChat = vi.fn();
  const before = useRightPanelStore.getState().openSideChat;
  useRightPanelStore.setState({ openSideChat });
  function Fixture() {
    const sideChat = useSideChat({ threadRef, onError });
    return (
      <button type="button" onClick={() => void sideChat.open("Goal", true)}>
        Hand off
      </button>
    );
  }
  try {
    await using screen = await render(<Fixture />, { router: false });
    await screen.getByRole("button", { name: "Hand off" }).click();
    expect(startTurn).not.toHaveBeenCalled();
    expect(openSideChat).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledOnce();
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toBe(
      "Unsent source draft",
    );
  } finally {
    useRightPanelStore.setState({ openSideChat: before });
    useComposerDraftStore.getState().setPrompt(threadRef, "");
  }
});

it("keeps isolated side chat turns apart when the draft changes from A to B and back", async () => {
  fork.mockReset().mockResolvedValue({ _tag: "Success", value: undefined });
  startTurn
    .mockReset()
    .mockResolvedValue({ _tag: "Failure", cause: Cause.die(new Error("lost reply")) });
  confirmTurn.mockReset().mockResolvedValue({ _tag: "Success", value: true });
  const threadRef = {
    environmentId: EnvironmentId.make("side-chat-isolated-drafts"),
    threadId: ThreadId.make("parent"),
  };
  const openSideChat = vi.fn();
  const before = useRightPanelStore.getState().openSideChat;
  useRightPanelStore.setState({ openSideChat });
  function Fixture() {
    const sideChat = useSideChat({ threadRef, onError: () => undefined });
    return (
      <>
        <button type="button" onClick={() => void sideChat.open("first prompt", true)}>
          Send first
        </button>
        <button type="button" onClick={() => void sideChat.open("second prompt", true)}>
          Send second
        </button>
      </>
    );
  }
  try {
    await using screen = await render(<Fixture />, { router: false });
    const first = screen.getByRole("button", { name: "Send first" });
    const second = screen.getByRole("button", { name: "Send second" });
    await first.click();
    expect(fork).toHaveBeenCalledTimes(1);
    expect(startTurn).toHaveBeenCalledTimes(1);
    const firstTarget = fork.mock.calls[0]?.[0].input.targetThreadId;
    const firstMessageId = startTurn.mock.calls[0]?.[0].input.message.messageId;
    await second.click();
    expect(confirmTurn).not.toHaveBeenCalled();
    expect(fork).toHaveBeenCalledTimes(2);
    expect(startTurn).toHaveBeenCalledTimes(2);
    const secondTarget = fork.mock.calls[1]?.[0].input.targetThreadId;
    const secondMessageId = startTurn.mock.calls[1]?.[0].input.message.messageId;
    expect(secondTarget).not.toBe(firstTarget);
    expect(secondMessageId).not.toBe(firstMessageId);
    await first.click();
    expect(fork).toHaveBeenCalledTimes(2);
    expect(startTurn).toHaveBeenCalledTimes(2);
    expect(confirmTurn).toHaveBeenCalledTimes(1);
    expect(confirmTurn.mock.calls[0]?.[0]).toEqual({
      environmentId: threadRef.environmentId,
      input: { threadId: firstTarget, messageId: firstMessageId },
    });
    expect(openSideChat).toHaveBeenLastCalledWith(threadRef, firstTarget);
    await second.click();
    expect(fork).toHaveBeenCalledTimes(2);
    expect(startTurn).toHaveBeenCalledTimes(2);
    expect(confirmTurn).toHaveBeenCalledTimes(2);
    expect(confirmTurn.mock.calls[1]?.[0]).toEqual({
      environmentId: threadRef.environmentId,
      input: { threadId: secondTarget, messageId: secondMessageId },
    });
    expect(openSideChat).toHaveBeenLastCalledWith(threadRef, secondTarget);
  } finally {
    useRightPanelStore.setState({ openSideChat: before });
  }
});

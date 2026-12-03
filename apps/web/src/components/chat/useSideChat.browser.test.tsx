import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { useRightPanelStore } from "../../rightPanelStore";
import { threadEnvironment } from "../../state/threads";
import { useSideChat } from "./useSideChat";

const fork = vi.hoisted(() => vi.fn());
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((action: unknown) =>
    action === threadEnvironment.forkSideChat ? fork : vi.fn()) as never,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  waitForThreadShell: async () => true,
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

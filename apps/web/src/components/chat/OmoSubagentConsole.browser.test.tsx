import { EnvironmentId, NodeId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

const commands = vi.hoisted(() => ({
  console: vi.fn(),
  stop: vi.fn(),
}));

vi.mock(import("../../state/threads"), () => ({
  threadEnvironment: {
    omoSubagentConsole: "omoSubagentConsole",
    interruptTurn: "interruptTurn",
  } as never,
}));

vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: ((name: string) =>
    name === "omoSubagentConsole" ? commands.console : commands.stop) as never,
}));

import { render } from "../../../test/render";
import { OmoSubagentConsole } from "./OmoSubagentConsole";

const environmentId = EnvironmentId.make("env");
const threadId = ThreadId.make("parent");
const subagentId = NodeId.make("worker-A");

function commandScope() {
  return {
    [Symbol.dispose]() {
      commands.console.mockReset();
      commands.stop.mockReset();
    },
  };
}

it("shows reported details and targets only the selected child for send and stop", async () => {
  using _commands = commandScope();
  commands.console.mockResolvedValue({
    _tag: "Success",
    value: {
      canSend: true,
      canStop: true,
      totalTokens: 42,
      transcript: {
        entries: [
          { index: 0, kind: "assistant", text: "Worker output" },
          { index: 1, kind: "tool", toolName: "Read", text: "path: .cache" },
        ],
        truncated: true,
      },
    },
  });
  commands.stop.mockResolvedValue({ _tag: "Success", value: undefined });

  await using screen = await render(
    <OmoSubagentConsole
      environmentId={environmentId}
      threadId={threadId}
      subagentId={subagentId}
    />,
  );
  await expect.element(screen.getByText("Worker output")).toBeVisible();
  await expect.element(screen.getByText("Read")).toBeVisible();
  await expect.element(screen.getByText("path: .cache")).toBeVisible();
  await expect.element(screen.getByText("Total tokens: 42")).toBeVisible();
  await expect
    .element(screen.getByText("The engine returned only part of this transcript."))
    .toBeVisible();
  await screen.getByLabelText("Message this subagent").fill("check the cache");
  await screen.getByRole("button", { name: "Send to subagent" }).click();
  await expect.element(screen.getByText("Message accepted for this subagent.")).toBeVisible();

  expect(commands.console).toHaveBeenCalledWith({
    environmentId,
    input: { threadId, subagentId, action: "send", message: "check the cache" },
  });
  await screen.getByRole("button", { name: "Stop only this subagent" }).click();
  await expect.element(screen.getByText("Stop requested for this subagent.")).toBeVisible();
  expect(commands.stop).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { threadId, subagentId },
  });
});

it("shows only missing usage from a refreshed transcript alongside live OMP details", async () => {
  using _commands = commandScope();
  commands.console.mockResolvedValue({
    _tag: "Success",
    value: { canSend: false, canStop: false, totalTokens: 42, outputTokens: 3 },
  });
  await using screen = await render(
    <OmoSubagentConsole
      environmentId={environmentId}
      threadId={threadId}
      subagentId={subagentId}
      reportedUsage={{ totalTokens: 51 }}
    />,
  );
  await expect.element(screen.getByText("Output tokens: 3")).toBeVisible();
  expect(screen.container.textContent).not.toContain("Total tokens:");
});

it("redispatches a subagent when the server allows it", async () => {
  using _commands = commandScope();
  commands.console
    .mockResolvedValueOnce({
      _tag: "Success",
      value: { canSend: false, canStop: false, canRedispatch: true },
    })
    .mockResolvedValueOnce({
      _tag: "Success",
      value: { canSend: false, canStop: false, canRedispatch: false },
    });
  await using screen = await render(
    <OmoSubagentConsole
      environmentId={environmentId}
      threadId={threadId}
      subagentId={subagentId}
    />,
  );
  await screen.getByRole("button", { name: "Redispatch subagent" }).click();
  await expect.element(screen.getByText("Redispatch requested for this subagent.")).toBeVisible();
  expect(commands.console).toHaveBeenLastCalledWith({
    environmentId,
    input: { threadId, subagentId, action: "redispatch" },
  });
});

it("loads another transcript page and hides redispatch when the result omits it", async () => {
  using _commands = commandScope();
  commands.console
    .mockResolvedValueOnce({
      _tag: "Success",
      value: {
        canSend: true,
        canStop: true,
        transcript: {
          entries: [{ index: 0, kind: "assistant", text: "First page" }],
          truncated: true,
        },
        transcriptNextByte: 120,
      },
    })
    .mockResolvedValueOnce({
      _tag: "Success",
      value: {
        canSend: true,
        canStop: true,
        transcript: {
          entries: [{ index: 0, kind: "assistant", text: "Second page" }],
          truncated: false,
        },
      },
    });
  await using screen = await render(
    <OmoSubagentConsole
      environmentId={environmentId}
      threadId={threadId}
      subagentId={subagentId}
    />,
  );
  await expect.element(screen.getByText("First page")).toBeVisible();
  expect(screen.getByRole("button", { name: "Redispatch subagent" }).query()).toBeNull();
  await screen.getByRole("button", { name: "Load more" }).click();
  await expect.element(screen.getByText("Second page")).toBeVisible();
  await expect.element(screen.getByText("First page")).toBeVisible();
  expect(screen.getByRole("button", { name: "Load more" }).query()).toBeNull();
  expect(commands.console).toHaveBeenLastCalledWith({
    environmentId,
    input: { threadId, subagentId, action: "inspect", transcriptFromByte: 120 },
  });
});

it("keeps a legacy engine read-only and distinguishes unreported usage", async () => {
  using _commands = commandScope();
  commands.console.mockResolvedValue({
    _tag: "Success",
    value: { canSend: false, canStop: false },
  });
  await using screen = await render(
    <OmoSubagentConsole
      environmentId={environmentId}
      threadId={threadId}
      subagentId={subagentId}
    />,
  );
  await expect.element(screen.getByText("This subagent is read-only.")).toBeVisible();
  await expect.element(screen.getByText("Total tokens: Not reported")).toBeVisible();
  expect(screen.getByRole("button", { name: "Stop only this subagent" }).query()).toBeNull();
  expect(screen.getByRole("textbox", { name: "Message this subagent" }).query()).toBeNull();
});

import {
  EnvironmentId,
  ThreadId,
  type OmpControlAction,
  type OrchestrationV2OmpControlResult,
} from "@t3tools/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { act, fakeTimers, render } from "../../../test/render";
import { setLanguagePreference } from "../../i18n";
import { LANGUAGE_STORAGE_KEY, parseLanguagePreference } from "../../i18n/language";
import { OmpLoopControls } from "./OmpLoopControls";
import { ThreadActionTurnContext, type ThreadActionTurn } from "./useThreadActionTurn";

type ControlResult = OrchestrationV2OmpControlResult;

interface SentMutation {
  readonly key: string;
  readonly action: OmpControlAction;
}

const environmentId = EnvironmentId.make("env");
const threadId = ThreadId.make("thread");
const BASE_TIME_MS = Date.parse("2026-10-24T08:00:00.000Z");

function controlResult(overrides: Partial<ControlResult> = {}): ControlResult {
  return {
    goal: null,
    queue: null,
    goalSupported: true,
    loop: null,
    ...overrides,
  };
}

function makeTurn(
  start: ThreadActionTurn["start"],
  overrides: Partial<ThreadActionTurn> = {},
): ThreadActionTurn {
  return {
    start,
    busy: false,
    canStart: true,
    error: null,
    fullAccess: false,
    ...overrides,
  };
}

function languageScope() {
  const preference = parseLanguagePreference(localStorage.getItem(LANGUAGE_STORAGE_KEY));
  setLanguagePreference("en");
  return {
    [Symbol.dispose]() {
      setLanguagePreference(preference);
    },
  };
}

function LoopHarness({
  initial,
  turn,
  refresh,
  onMutation,
  respond,
  busy = false,
}: {
  readonly initial: ControlResult;
  readonly turn: ThreadActionTurn;
  readonly refresh: () => Promise<void>;
  readonly onMutation: (key: string, action: OmpControlAction) => void;
  readonly respond?: (action: OmpControlAction) => ControlResult | null;
  readonly busy?: boolean;
}) {
  const [snapshot, setSnapshot] = useState(initial);
  const mutate = async (key: string, action: OmpControlAction, onSuccess?: () => void) => {
    onMutation(key, action);
    const next = respond?.(action) ?? null;
    if (next === null) return;
    setSnapshot(next);
    onSuccess?.();
  };
  return (
    <ThreadActionTurnContext.Provider value={turn}>
      <OmpLoopControls
        environmentId={environmentId}
        threadId={threadId}
        snapshot={snapshot}
        busy={busy}
        mutate={mutate}
        refresh={refresh}
      />
    </ThreadActionTurnContext.Provider>
  );
}

it("hides the loop section when the server does not report loop support", async () => {
  using _language = languageScope();
  const start = vi.fn(async () => true);
  const refresh = vi.fn(async () => {});
  await using screen = await render(
    <LoopHarness
      initial={{ goal: null, queue: null, goalSupported: true }}
      turn={makeTurn(start)}
      refresh={refresh}
      onMutation={() => {}}
    />,
  );
  expect(screen.container.querySelector("[data-omp-loop]")).toBeNull();
  expect(screen.container.textContent).toBe("");
});

it("requires positive limits, warns about cost, and arms an iterations loop without sending a prompt", async () => {
  using _language = languageScope();
  const start = vi.fn(async () => true);
  const mutations: SentMutation[] = [];
  const refresh = vi.fn(async () => {});
  await using screen = await render(
    <LoopHarness
      initial={controlResult()}
      turn={makeTurn(start)}
      refresh={refresh}
      onMutation={(key, action) => mutations.push({ key, action })}
      respond={(action) =>
        action.type === "loopStart"
          ? controlResult({
              loop: {
                state: "waiting",
                limit: { kind: "iterations", initial: 3, remaining: 3 },
              },
            })
          : null
      }
    />,
  );
  await expect.element(screen.getByText(/Each repeat runs another full turn/)).toBeVisible();
  await expect
    .element(screen.getByText("Arming waits for a prompt; no turns run until you start the loop."))
    .toBeVisible();
  await expect
    .element(screen.getByRole("textbox", { name: "Shell condition command" }))
    .toBeDisabled();
  await expect
    .element(screen.getByText("Shell conditions require full access in Default mode."))
    .toBeVisible();

  const arm = screen.getByRole("button", { name: "Arm loop" });
  await arm.click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Repeat count must be a positive whole number.");
  await screen.getByRole("textbox", { name: "Repeat count" }).fill("2.5");
  await arm.click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Repeat count must be a positive whole number.");
  expect(mutations).toEqual([]);

  const limitType = screen.getByRole("combobox", { name: "Limit type" });
  await limitType.selectOptions("duration");
  await screen.getByRole("textbox", { name: "Duration (seconds)" }).fill("0");
  await arm.click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Duration must be a positive whole number of seconds.");
  expect(mutations).toEqual([]);

  await limitType.selectOptions("iterations");
  await screen.getByRole("textbox", { name: "Repeat count" }).fill("3");
  await arm.click();
  await expect.element(screen.getByText("Waiting for a prompt")).toBeVisible();
  await expect
    .element(screen.getByText("3 of 3 repeats remaining after the first prompt"))
    .toBeVisible();
  expect(mutations).toEqual([
    {
      key: "loop:arm",
      action: { type: "loopStart", limit: { kind: "iterations", iterations: 3 } },
    },
  ]);
  expect(start).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
});

it("gates shell conditions on full access and explicit confirmation", async () => {
  using _language = languageScope();
  const start = vi.fn(async () => true);
  const mutations: SentMutation[] = [];
  const refresh = vi.fn(async () => {});
  await using screen = await render(
    <LoopHarness
      initial={controlResult()}
      turn={makeTurn(start, { fullAccess: true })}
      refresh={refresh}
      onMutation={(key, action) => mutations.push({ key, action })}
      respond={(action) =>
        action.type === "loopStart"
          ? controlResult({
              loop: {
                state: "waiting",
                limit: { kind: "iterations", initial: 2, remaining: 2 },
                condition: { command: "test -f done", until: false },
              },
            })
          : null
      }
    />,
  );
  await screen.getByRole("textbox", { name: "Repeat count" }).fill("2");
  const command = screen.getByRole("textbox", { name: "Shell condition command" });
  await command.fill("bun test");
  await screen.getByRole("combobox", { name: "Condition mode" }).selectOptions("while");
  const arm = screen.getByRole("button", { name: "Arm loop" });
  await arm.click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Confirm the shell condition before arming the loop.");
  expect(mutations).toEqual([]);

  const confirm = screen.getByRole("checkbox", { name: "Confirm shell condition" });
  await confirm.click();
  await expect.element(confirm).toBeChecked();
  await command.fill("test -f done");
  await expect.element(confirm).not.toBeChecked();
  await arm.click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Confirm the shell condition before arming the loop.");
  expect(mutations).toEqual([]);

  await confirm.click();
  await arm.click();
  await expect.element(screen.getByText("Repeat while `test -f done` succeeds")).toBeVisible();
  expect(mutations).toEqual([
    {
      key: "loop:arm",
      action: {
        type: "loopStart",
        limit: { kind: "iterations", iterations: 2 },
        condition: { command: "test -f done", until: false },
      },
    },
  ]);
  expect(start).not.toHaveBeenCalled();
});

it("sends an optional start prompt only after arming succeeds", async () => {
  using _language = languageScope();
  const events: string[] = [];
  const mutations: SentMutation[] = [];
  const start = vi.fn(async (text: string) => {
    events.push(`start:${text}`);
    return true;
  });
  const refresh = vi.fn(async () => {});
  await using screen = await render(
    <LoopHarness
      initial={controlResult()}
      turn={makeTurn(start)}
      refresh={refresh}
      onMutation={(key, action) => {
        mutations.push({ key, action });
        events.push(`mutate:${key}`);
      }}
      respond={(action) =>
        action.type === "loopStart"
          ? controlResult({
              loop: {
                state: "waiting",
                limit: { kind: "iterations", initial: 4, remaining: 4 },
              },
            })
          : null
      }
    />,
  );
  await screen.getByRole("textbox", { name: "Repeat count" }).fill("4");
  await screen
    .getByRole("textbox", { name: "Start prompt (optional)" })
    .fill("Fix the failing tests");
  await screen.getByRole("button", { name: "Arm loop" }).click();
  await expect.poll(() => start.mock.calls.length).toBe(1);
  expect(start).toHaveBeenCalledWith("Fix the failing tests");
  expect(events).toEqual(["mutate:loop:arm", "start:Fix the failing tests"]);
  await expect.poll(() => refresh.mock.calls.length).toBe(1);
  expect(mutations).toEqual([
    {
      key: "loop:arm",
      action: { type: "loopStart", limit: { kind: "iterations", iterations: 4 } },
    },
  ]);
  await expect.element(screen.getByText("Waiting for a prompt")).toBeVisible();
});

it("rejects slash prompts and never sends a start prompt when arming fails", async () => {
  using _language = languageScope();
  const start = vi.fn(async () => true);
  const mutations: SentMutation[] = [];
  const refresh = vi.fn(async () => {});
  await using screen = await render(
    <LoopHarness
      initial={controlResult()}
      turn={makeTurn(start)}
      refresh={refresh}
      onMutation={(key, action) => mutations.push({ key, action })}
    />,
  );
  await screen.getByRole("textbox", { name: "Repeat count" }).fill("2");
  const prompt = screen.getByRole("textbox", { name: "Start prompt (optional)" });
  await prompt.fill("/loop 5");
  await screen.getByRole("button", { name: "Arm loop" }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("A loop prompt cannot start with a slash command.");
  expect(mutations).toEqual([]);
  expect(start).not.toHaveBeenCalled();

  await prompt.fill("Keep going");
  await screen.getByRole("button", { name: "Arm loop" }).click();
  await expect.poll(() => mutations.length).toBe(1);
  await expect.element(screen.getByRole("button", { name: "Arm loop" })).toBeEnabled();
  expect(mutations).toEqual([
    {
      key: "loop:arm",
      action: { type: "loopStart", limit: { kind: "iterations", iterations: 2 } },
    },
  ]);
  expect(start).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
});

it("starts and turns off a waiting loop, reporting failures and clearing errors on success", async () => {
  using _language = languageScope();
  const start = vi.fn(async () => true);
  const mutations: SentMutation[] = [];
  const refresh = vi.fn(async () => {});
  await using screen = await render(
    <LoopHarness
      initial={controlResult({
        loop: {
          state: "waiting",
          limit: { kind: "iterations", initial: 5, remaining: 5 },
        },
        loopNotice: "Loop mode enabled.",
      })}
      turn={makeTurn(start)}
      refresh={refresh}
      onMutation={(key, action) => mutations.push({ key, action })}
      respond={(action) => (action.type === "loopOff" ? controlResult() : null)}
    />,
  );
  await expect.element(screen.getByText("Loop mode enabled.")).toBeVisible();
  await expect.element(screen.getByText("Waiting for a prompt")).toBeVisible();
  const startButton = screen.getByRole("button", { name: "Start loop" });
  await expect.element(startButton).toBeDisabled();

  const prompt = screen.getByRole("textbox", { name: "Start prompt" });
  await prompt.fill("/compact");
  await startButton.click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("A loop prompt cannot start with a slash command.");
  expect(start).not.toHaveBeenCalled();

  await prompt.fill("Continue fixing");
  start.mockResolvedValueOnce(false);
  await startButton.click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("The loop prompt could not be sent.");
  expect(start).toHaveBeenCalledWith("Continue fixing");
  await expect.poll(() => refresh.mock.calls.length).toBe(1);

  start.mockResolvedValueOnce(true);
  await startButton.click();
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  expect(start).toHaveBeenCalledTimes(2);
  await expect.poll(() => refresh.mock.calls.length).toBe(2);
  await expect.element(prompt).toHaveValue("");
  await expect.element(startButton).toBeDisabled();

  await screen.getByRole("button", { name: "Turn off loop" }).click();
  await expect.poll(() => mutations.length).toBe(1);
  expect(mutations).toEqual([{ key: "loop:off", action: { type: "loopOff" } }]);
  await expect.element(screen.getByRole("button", { name: "Arm loop" })).toBeVisible();
});

it("shows running progress, pauses, turns off, and stays usable at mobile width", async () => {
  using _language = languageScope();
  const start = vi.fn(async () => true);
  const mutations: SentMutation[] = [];
  const refresh = vi.fn(async () => {});
  const limit = { kind: "iterations", initial: 5, remaining: 3 } as const;
  const container = document.createElement("div");
  container.style.width = "320px";
  await using screen = await render(
    <LoopHarness
      initial={controlResult({
        loop: {
          state: "running",
          limit,
          condition: { command: "bun test", until: false },
        },
      })}
      turn={makeTurn(start)}
      refresh={refresh}
      onMutation={(key, action) => mutations.push({ key, action })}
      respond={(action) => {
        if (action.type === "loopPause") {
          return controlResult({
            loop: {
              state: "paused",
              limit,
              condition: { command: "bun test", until: false },
            },
          });
        }
        if (action.type === "loopOff") return controlResult();
        return null;
      }}
    />,
    { container },
  );
  await expect.element(screen.getByText("Running")).toBeVisible();
  await expect
    .element(screen.getByText("3 of 5 repeats remaining after the first prompt"))
    .toBeVisible();
  await expect.element(screen.getByText("Repeat while `bun test` succeeds")).toBeVisible();
  await expect
    .element(screen.getByText("Pausing aborts the current turn; the next prompt resumes the loop."))
    .toBeVisible();
  expect(container.scrollWidth).toBeLessThanOrEqual(container.clientWidth + 1);

  await screen.getByRole("button", { name: "Pause loop" }).click();
  await expect.element(screen.getByText("Paused")).toBeVisible();
  expect(mutations).toEqual([{ key: "loop:pause", action: { type: "loopPause" } }]);
  await expect.element(screen.getByRole("button", { name: "Turn off loop" })).toBeEnabled();

  await screen.getByRole("button", { name: "Turn off loop" }).click();
  await expect.element(screen.getByRole("button", { name: "Arm loop" })).toBeVisible();
  expect(mutations).toEqual([
    { key: "loop:pause", action: { type: "loopPause" } },
    { key: "loop:off", action: { type: "loopOff" } },
  ]);
});

it("counts down a duration limit live and describes an until condition", async () => {
  using _language = languageScope();
  using now = vi.spyOn(Date, "now").mockReturnValue(BASE_TIME_MS);
  using _timers = fakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const start = vi.fn(async () => true);
  const refresh = vi.fn(async () => {});
  await using screen = await render(
    <LoopHarness
      initial={controlResult({
        loop: {
          state: "running",
          limit: {
            kind: "duration",
            durationMs: 65_000,
            deadlineMs: BASE_TIME_MS + 65_000,
          },
          condition: { command: "test -f done", until: true },
        },
      })}
      turn={makeTurn(start)}
      refresh={refresh}
      onMutation={() => {}}
    />,
  );
  await expect.element(screen.getByText("1m 5s remaining")).toBeVisible();
  await expect.element(screen.getByText("Repeat until `test -f done` succeeds")).toBeVisible();

  now.mockReturnValue(BASE_TIME_MS + 1_000);
  await act(() => vi.advanceTimersByTime(1_000));
  await expect.element(screen.getByText("1m 4s remaining")).toBeVisible();

  now.mockReturnValue(BASE_TIME_MS + 64_000);
  await act(() => vi.advanceTimersByTime(1_000));
  await expect.element(screen.getByText("1s remaining")).toBeVisible();

  now.mockReturnValue(BASE_TIME_MS + 65_000);
  await act(() => vi.advanceTimersByTime(1_000));
  await expect.element(screen.getByText("Time limit reached")).toBeVisible();
});

it("offers resume text and action for a paused loop and shows the loop notice", async () => {
  using _language = languageScope();
  const start = vi.fn(async (text: string) => text.length > 0);
  const mutations: SentMutation[] = [];
  const refresh = vi.fn(async () => {});
  await using screen = await render(
    <LoopHarness
      initial={controlResult({
        loop: {
          state: "paused",
          limit: { kind: "iterations", initial: 3, remaining: 2 },
        },
        loopNotice: "Paused after a provider error.",
      })}
      turn={makeTurn(start)}
      refresh={refresh}
      onMutation={(key, action) => mutations.push({ key, action })}
      respond={(action) => (action.type === "loopOff" ? controlResult() : null)}
    />,
  );
  await expect.element(screen.getByText("Paused after a provider error.")).toBeVisible();
  await expect.element(screen.getByText("Paused")).toBeVisible();
  await expect
    .element(screen.getByText("The loop is paused. The next prompt resumes it."))
    .toBeVisible();
  const prompt = screen.getByRole("textbox", { name: "Resume prompt" });
  await expect.element(prompt).toHaveValue("Continue.");
  const resume = screen.getByRole("button", { name: "Resume loop" });
  await expect.element(resume).toBeEnabled();

  await prompt.fill("/clear");
  await resume.click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("A loop prompt cannot start with a slash command.");
  expect(start).not.toHaveBeenCalled();

  await prompt.fill("Keep going");
  start.mockResolvedValueOnce(true);
  await resume.click();
  await expect.poll(() => start.mock.calls.length).toBe(1);
  expect(start).toHaveBeenCalledWith("Keep going");
  await expect.poll(() => refresh.mock.calls.length).toBe(1);

  start.mockResolvedValueOnce(false);
  await resume.click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("The loop could not be resumed.");
  await expect.poll(() => refresh.mock.calls.length).toBe(2);

  await screen.getByRole("button", { name: "Turn off loop" }).click();
  await expect.element(screen.getByRole("button", { name: "Arm loop" })).toBeVisible();
  expect(mutations).toEqual([{ key: "loop:off", action: { type: "loopOff" } }]);
});

it("disables loop controls while busy or unable to start and shows the turn error", async () => {
  using _language = languageScope();
  const start = vi.fn(async () => true);
  const refresh = vi.fn(async () => {});
  await using pausedScreen = await render(
    <LoopHarness
      initial={controlResult({
        loop: {
          state: "paused",
          limit: { kind: "iterations", initial: 2, remaining: 2 },
        },
      })}
      turn={makeTurn(start, {
        canStart: false,
        error: "The thread cannot start a turn.",
      })}
      refresh={refresh}
      onMutation={() => {}}
      busy
    />,
  );
  await expect
    .element(pausedScreen.getByRole("alert"))
    .toHaveTextContent("The thread cannot start a turn.");
  await expect.element(pausedScreen.getByRole("button", { name: "Resume loop" })).toBeDisabled();
  await expect.element(pausedScreen.getByRole("button", { name: "Turn off loop" })).toBeDisabled();
  await expect.element(pausedScreen.getByRole("textbox", { name: "Resume prompt" })).toBeDisabled();

  await using runningScreen = await render(
    <LoopHarness
      initial={controlResult({
        loop: {
          state: "running",
          limit: { kind: "iterations", initial: 2, remaining: 1 },
        },
      })}
      turn={makeTurn(start)}
      refresh={refresh}
      onMutation={() => {}}
      busy
    />,
  );
  await expect.element(runningScreen.getByRole("button", { name: "Pause loop" })).toBeDisabled();
  await expect.element(runningScreen.getByRole("button", { name: "Turn off loop" })).toBeDisabled();
  expect(start).not.toHaveBeenCalled();
});

import { RegistryContext } from "@effect/atom-react";
import {
  EnvironmentId,
  ThreadId,
  type OmpControlAction,
  type OrchestrationV2OmpControlResult,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

type ControlResult = OrchestrationV2OmpControlResult;
type Mutate = (key: string, action: OmpControlAction, onSuccess?: () => void) => Promise<void>;

const environmentId = EnvironmentId.make("env");
const threadId = ThreadId.make("thread");
const model = "provider/model";
const otherModel = "other/model";

const state = {
  turn: {
    start: vi.fn<(text: string) => Promise<boolean>>(async () => true),
    busy: false,
    canStart: true,
    error: null as string | null,
    fullAccess: true,
  },
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const mutate = vi.fn<Mutate>(async (_key, _action, onSuccess) => {
  onSuccess?.();
});

import "~/index.css";

import { act, render } from "../../../test/render";
import { setLanguagePreference } from "../../i18n";
import { LANGUAGE_STORAGE_KEY, parseLanguagePreference } from "../../i18n/language";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { OmpTextTools } from "./OmpTextTools";
import { ThreadActionTurnContext } from "./useThreadActionTurn";

function controlResult(overrides: Partial<ControlResult> = {}): ControlResult {
  return {
    goal: null,
    queue: null,
    goalSupported: false,
    textToolsModel: model,
    ...overrides,
  };
}

function toolsUi(snapshot: ControlResult, busy = false) {
  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <ThreadActionTurnContext.Provider
        value={{
          start: state.turn.start,
          busy: state.turn.busy,
          canStart: state.turn.canStart,
          error: state.turn.error,
          fullAccess: state.turn.fullAccess,
        }}
      >
        <OmpTextTools
          environmentId={environmentId}
          threadId={threadId}
          snapshot={snapshot}
          busy={busy}
          mutate={mutate}
        />
      </ThreadActionTurnContext.Provider>
    </RegistryContext.Provider>
  );
}

function testScope() {
  mutate.mockReset();
  mutate.mockImplementation(async (_key, _action, onSuccess) => {
    onSuccess?.();
  });
  state.turn.start.mockReset();
  state.turn.start.mockResolvedValue(true);
  state.turn.busy = false;
  state.turn.canStart = true;
  state.turn.error = null;
  state.turn.fullAccess = true;
  const preference = parseLanguagePreference(localStorage.getItem(LANGUAGE_STORAGE_KEY));
  setLanguagePreference("en");
  return {
    [Symbol.dispose]() {
      mutate.mockReset();
      state.turn.start.mockReset();
      setLanguagePreference(preference);
    },
  };
}

function actionsSent(): ReadonlyArray<OmpControlAction> {
  return mutate.mock.calls.map(([, action]) => action);
}

it("hides itself when no model is reported", async () => {
  using _scope = testScope();
  await using screen = await render(toolsUi(controlResult({ textToolsModel: undefined })));
  expect(screen.getByText("Text tools").elements()).toHaveLength(0);
  expect(screen.getByRole("button", { name: "Check text tools status" }).elements()).toHaveLength(
    0,
  );
  expect(mutate).not.toHaveBeenCalled();
});

it("reads native status only on request and displays native denials verbatim", async () => {
  using _scope = testScope();
  const denial =
    "Text tool calls for provider/model: off. This host supports regular tool calls, so they cannot be turned on.";
  const pendingStatus = deferred<void>();
  mutate.mockImplementationOnce(async () => {
    await pendingStatus.promise;
  });
  await using screen = await render(toolsUi(controlResult()));
  await expect.element(screen.getByText("Text tools status has not been read yet.")).toBeVisible();
  expect(mutate).not.toHaveBeenCalled();

  await screen.getByRole("button", { name: "Check text tools status" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Checking text tools status…" }))
    .toBeDisabled();
  await act(async () => {
    pendingStatus.resolve();
    await pendingStatus.promise;
  });
  await expect
    .element(screen.getByRole("button", { name: "Check text tools status" }))
    .toBeEnabled();
  expect(mutate).toHaveBeenCalledTimes(1);
  expect(mutate).toHaveBeenCalledWith("textTools:status", {
    type: "textTools",
    op: "status",
    expectedModel: model,
  });

  await screen.rerender(toolsUi(controlResult({ textToolsStatus: denial })));
  await expect.element(screen.getByText(denial)).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Refresh text tools status" }))
    .toBeEnabled();
  expect(actionsSent()).toEqual([{ type: "textTools", op: "status", expectedModel: model }]);
});

it("requires explicit confirmation before turning on for the exact model", async () => {
  using _scope = testScope();
  await using screen = await render(
    toolsUi(controlResult({ textToolsStatus: "Text tool calls for provider/model: off." })),
  );
  expect(mutate).not.toHaveBeenCalled();
  expect(screen.getByRole("alertdialog").elements()).toHaveLength(0);

  await screen.getByRole("button", { name: "Turn on text tools…" }).click();
  expect(mutate).not.toHaveBeenCalled();
  await expect
    .element(screen.getByRole("alertdialog", { name: "Confirm enabling text tools" }))
    .toBeVisible();
  await expect
    .element(screen.getByText("Enable text tool calls for provider/model?"))
    .toBeVisible();
  await expect
    .element(
      screen.getByText(
        /content in a file, web page, or image can get the model to write a tool call/,
      ),
    )
    .toBeVisible();
  await expect
    .element(screen.getByText(/saved for provider\/model across sessions until you turn it off/))
    .toBeVisible();
  expect(mutate).not.toHaveBeenCalled();

  await screen.getByRole("button", { name: "Cancel" }).click();
  await expect.poll(() => screen.getByRole("alertdialog").elements().length).toBe(0);
  expect(mutate).not.toHaveBeenCalled();

  await screen.getByRole("button", { name: "Turn on text tools…" }).click();
  await screen.getByRole("button", { name: "Confirm enabling for provider/model" }).click();
  await expect.poll(() => mutate.mock.calls.length).toBe(1);
  expect(mutate).toHaveBeenCalledWith(
    "textTools:on",
    { type: "textTools", op: "on", expectedModel: model },
    expect.any(Function),
  );
  await expect.poll(() => screen.getByRole("alertdialog").elements().length).toBe(0);
});

it("revokes a pending confirmation when the active model changes", async () => {
  using _scope = testScope();
  await using screen = await render(toolsUi(controlResult()));
  await screen.getByRole("button", { name: "Turn on text tools…" }).click();
  await expect
    .element(screen.getByText("Enable text tool calls for provider/model?"))
    .toBeVisible();
  expect(mutate).not.toHaveBeenCalled();

  await screen.rerender(toolsUi(controlResult({ textToolsModel: otherModel })));
  await expect.element(screen.getByText("Model: other/model")).toBeVisible();
  expect(screen.getByRole("alertdialog").elements()).toHaveLength(0);
  expect(screen.getByText("Enable text tool calls for provider/model?").elements()).toHaveLength(0);
  expect(mutate).not.toHaveBeenCalled();

  await screen.getByRole("button", { name: "Turn on text tools…" }).click();
  await expect.element(screen.getByText("Enable text tool calls for other/model?")).toBeVisible();
  await screen.getByRole("button", { name: "Confirm enabling for other/model" }).click();
  await expect.poll(() => mutate.mock.calls.length).toBe(1);
  expect(mutate).toHaveBeenCalledWith(
    "textTools:on",
    { type: "textTools", op: "on", expectedModel: otherModel },
    expect.any(Function),
  );
});

it("turns off and resets per-model text tools with inherited-setting warning", async () => {
  using _scope = testScope();
  await using screen = await render(
    toolsUi(
      controlResult({
        textToolsStatus: "Text tool calls for provider/model: on (dangerous), set for this model.",
      }),
    ),
  );
  await expect.element(screen.getByText(/on \(dangerous\), set for this model/)).toBeVisible();
  await expect
    .element(
      screen.getByText(
        /if the global text tool setting is on, text tool calls can stay on from it/,
      ),
    )
    .toBeVisible();

  await screen.getByRole("button", { name: "Turn off text tools" }).click();
  await expect.poll(() => mutate.mock.calls.length).toBe(1);
  expect(mutate).toHaveBeenCalledWith("textTools:off", {
    type: "textTools",
    op: "off",
    expectedModel: model,
  });
  await expect.element(screen.getByRole("button", { name: "Reset saved choice" })).toBeEnabled();

  await screen.getByRole("button", { name: "Reset saved choice" }).click();
  await expect
    .element(screen.getByRole("alertdialog", { name: "Confirm resetting text tools" }))
    .toBeVisible();
  await expect
    .element(screen.getByText("Reset the saved text tool choice for provider/model?"))
    .toBeVisible();
  await expect
    .element(
      screen.getByText(
        /if the global text tool setting is on, text tool calls can stay on from it/,
      ),
    )
    .toBeVisible();
  expect(mutate.mock.calls.length).toBe(1);

  await screen.getByRole("button", { name: "Cancel" }).click();
  await expect.poll(() => screen.getByRole("alertdialog").elements().length).toBe(0);
  expect(mutate.mock.calls.length).toBe(1);

  await screen.getByRole("button", { name: "Reset saved choice" }).click();
  await screen.getByRole("button", { name: "Confirm resetting for provider/model" }).click();
  await expect.poll(() => mutate.mock.calls.length).toBe(2);
  expect(mutate).toHaveBeenCalledWith(
    "textTools:reset",
    { type: "textTools", op: "reset", expectedModel: model },
    expect.any(Function),
  );
  await expect.poll(() => screen.getByRole("alertdialog").elements().length).toBe(0);
  expect(
    actionsSent().every((action) => action.type === "textTools" && action.expectedModel === model),
  ).toBe(true);
});

it("requires full access and an idle turn for mutations while status stays readable", async () => {
  using _scope = testScope();
  state.turn.fullAccess = false;
  await using screen = await render(toolsUi(controlResult()));
  await expect
    .element(screen.getByText("Changing text tools requires full access in Default mode."))
    .toBeVisible();
  for (const name of ["Turn on text tools…", "Turn off text tools", "Reset saved choice"]) {
    await expect.element(screen.getByRole("button", { name })).toBeDisabled();
  }
  await expect
    .element(screen.getByRole("button", { name: "Check text tools status" }))
    .toBeEnabled();
  await screen.getByRole("button", { name: "Check text tools status" }).click();
  await expect.poll(() => mutate.mock.calls.length).toBe(1);
  expect(mutate).toHaveBeenCalledWith("textTools:status", {
    type: "textTools",
    op: "status",
    expectedModel: model,
  });

  state.turn.fullAccess = true;
  state.turn.busy = true;
  await screen.rerender(toolsUi(controlResult()));
  await expect
    .element(screen.getByText("Wait for the current turn to finish before changing text tools."))
    .toBeVisible();
  for (const name of ["Turn on text tools…", "Turn off text tools", "Reset saved choice"]) {
    await expect.element(screen.getByRole("button", { name })).toBeDisabled();
  }
  await expect
    .element(screen.getByRole("button", { name: "Check text tools status" }))
    .toBeEnabled();
  await screen.getByRole("button", { name: "Check text tools status" }).click();
  await expect.poll(() => mutate.mock.calls.length).toBe(2);

  state.turn.busy = false;
  await screen.rerender(toolsUi(controlResult(), true));
  await expect
    .element(screen.getByRole("button", { name: "Check text tools status" }))
    .toBeDisabled();
  for (const name of ["Turn on text tools…", "Turn off text tools", "Reset saved choice"]) {
    await expect.element(screen.getByRole("button", { name })).toBeDisabled();
  }
  expect(
    actionsSent().every((action) => action.type === "textTools" && action.op === "status"),
  ).toBe(true);
});

it("requires canStart and revokes a pending confirmation when capability is lost", async () => {
  using _scope = testScope();
  await using screen = await render(toolsUi(controlResult()));
  await screen.getByRole("button", { name: "Turn on text tools…" }).click();
  await expect
    .element(screen.getByText("Enable text tool calls for provider/model?"))
    .toBeVisible();

  state.turn.canStart = false;
  await screen.rerender(toolsUi(controlResult()));
  await expect
    .element(screen.getByText("A new turn cannot start in this thread right now."))
    .toBeVisible();
  await expect.poll(() => screen.getByRole("alertdialog").elements().length).toBe(0);
  for (const name of ["Turn on text tools…", "Turn off text tools", "Reset saved choice"]) {
    await expect.element(screen.getByRole("button", { name })).toBeDisabled();
  }
  await expect
    .element(screen.getByRole("button", { name: "Check text tools status" }))
    .toBeEnabled();
  await screen.getByRole("button", { name: "Check text tools status" }).click();
  await expect.poll(() => mutate.mock.calls.length).toBe(1);
  expect(mutate).toHaveBeenCalledWith("textTools:status", {
    type: "textTools",
    op: "status",
    expectedModel: model,
  });

  state.turn.canStart = true;
  await screen.rerender(toolsUi(controlResult()));
  await expect.element(screen.getByRole("button", { name: "Turn on text tools…" })).toBeEnabled();
  expect(screen.getByRole("alertdialog").elements()).toHaveLength(0);
});

import { RegistryContext } from "@effect/atom-react";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { EMPTY_THREAD_HISTORY_META } from "@t3tools/client-runtime/state/threads";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import {
  EnvironmentId,
  OrchestrationV2OmpControlError,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type OmpControlAction,
  type OrchestrationV2OmpControlResult,
  type OrchestrationV2ThreadProjection,
  type ServerConfig,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import type { ComponentProps, ReactNode } from "react";

interface SentControl {
  readonly environmentId: EnvironmentId;
  readonly input: {
    readonly threadId: ThreadId;
    readonly action: OmpControlAction;
  };
}

type ControlOutcome = AtomCommandResult<OrchestrationV2OmpControlResult, unknown>;
type RunControl = (value: SentControl) => Promise<ControlOutcome>;

const state = {
  ompControl: vi.fn<RunControl>(),
  turnStart: vi.fn<(text: string) => Promise<boolean>>(async () => true),
  turn: {
    busy: false,
    canStart: true,
    error: null as string | null,
    fullAccess: true,
  },
  projection: null as OrchestrationV2ThreadProjection | null,
  providers: [] as ReadonlyArray<Pick<ServerProvider, "instanceId" | "driver">>,
  project: { id: "project", title: "Cox", workspaceRoot: "/repo", trackedFolders: [] },
};

function turnAction(): ThreadActionTurn {
  return { start: state.turnStart, ...state.turn };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

import "~/index.css";

import { act, render } from "../../../test/render";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { setLanguagePreference } from "../../i18n";
import { LANGUAGE_STORAGE_KEY, parseLanguagePreference } from "../../i18n/language";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useRightPanelStore } from "../../rightPanelStore";
import { environmentPresentations } from "../../state/presentation";
import { environmentProjects } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { environmentThreadDetails } from "../../state/threads";
import { PopoverCreateHandle } from "../ui/popover";
import { OmpControls } from "./OmpControls";
import { ThreadDetailsPanel } from "./ThreadDetailsPanel";
import { THREAD_DETAILS_ITEMS } from "./threadDetailsItems";
import { OmpControlContext } from "./useOmpControl";
import { ThreadActionTurnContext, type ThreadActionTurn } from "./useThreadActionTurn";

type ControlResult = OrchestrationV2OmpControlResult;
type ControlGoal = NonNullable<ControlResult["goal"]>;

const environmentId = EnvironmentId.make("env");
const threadId = ThreadId.make("thread");
const projectId = ProjectId.make("project");
const ompInstance = ProviderInstanceId.make("omp-instance");
const otherInstance = ProviderInstanceId.make("codex-instance");

function controlResult(overrides: Partial<ControlResult> = {}): ControlResult {
  return {
    goal: null,
    queue: { steering: [], followUp: [], liveSteered: 0 },
    cacheWarming: "off",
    autoRetry: false,
    retrying: false,
    steeringMode: "one-at-a-time",
    followUpMode: "one-at-a-time",
    interruptMode: "wait",
    loop: null,
    goalSupported: true,
    ...overrides,
  };
}

function controlGoal(overrides: Partial<ControlGoal> = {}): ControlGoal {
  return {
    id: "goal-1",
    objective: "Ship the release",
    status: "active",
    tokenBudget: 1000,
    tokensUsed: 400,
    timeUsedSeconds: 125,
    ...overrides,
  };
}

const success = (value: ControlResult) => AsyncResult.success(value);
const failure = (message: string): ControlOutcome =>
  AsyncResult.failure<ControlResult, OrchestrationV2OmpControlError>(
    Cause.fail(new OrchestrationV2OmpControlError({ message })),
  );
const sent = (action: OmpControlAction): SentControl => ({
  environmentId,
  input: { threadId, action },
});

function actionsSent(): ReadonlyArray<OmpControlAction> {
  return state.ompControl.mock.calls.map(([value]) => value.input.action);
}

function withControl(node: ReactNode) {
  return (
    <OmpControlContext.Provider value={state.ompControl}>
      <ThreadActionTurnContext.Provider value={turnAction()}>
        {node}
      </ThreadActionTurnContext.Provider>
    </OmpControlContext.Provider>
  );
}

function controlScope() {
  state.ompControl.mockReset();
  state.turnStart.mockReset();
  state.turnStart.mockResolvedValue(true);
  state.turn.busy = false;
  state.turn.canStart = true;
  state.turn.error = null;
  state.turn.fullAccess = true;
  const preference = parseLanguagePreference(localStorage.getItem(LANGUAGE_STORAGE_KEY));
  setLanguagePreference("en");
  return {
    [Symbol.dispose]() {
      state.ompControl.mockReset();
      state.turnStart.mockReset();
      state.projection = null;
      state.providers = [];
      setLanguagePreference(preference);
    },
  };
}

function threadProjection(omp: boolean): OrchestrationV2ThreadProjection {
  const providerThreadId = omp ? "provider-thread-omp" : "provider-thread-codex";
  const providerInstanceId = omp ? ompInstance : otherInstance;
  const driver = ProviderDriverKind.make(omp ? "omp" : "codex");
  return {
    thread: {
      providerInstanceId,
      activeProviderThreadId: providerThreadId,
    },
    providerThreads: [{ id: providerThreadId, driver, providerInstanceId }],
    subagents: [],
    providerTurns: [],
    runs: [],
    attempts: [],
  } as unknown as OrchestrationV2ThreadProjection;
}

function panelProps(): ComponentProps<typeof ThreadDetailsPanel> {
  return {
    anchor: { current: null },
    handle: PopoverCreateHandle(),
    environmentId,
    threadId,
    projectId,
    worktreePath: null,
    isServerThread: false,
    activeProjectName: undefined,
    activeProjectScripts: undefined,
    preferredScriptId: null,
    keybindings: [],
    availableEditors: [],
    showOpenInPicker: false,
    openInShortcutEnabled: false,
    gitCwd: null,
    isGitRepo: false,
    offersWorkspaceModes: false,
    envLocked: true,
    availableEnvironments: [],
    onEnvModeChange: vi.fn(),
    envMode: "local",
    startFromOrigin: false,
    onStartFromOriginChange: vi.fn(),
    composerDraftTarget: { environmentId, threadId },
    onComposerFocusRequest: vi.fn(),
    onRunProjectScript: vi.fn(),
    usage: { providerInstanceId: null, model: null, sources: [], contextWindow: null },
    computerTiming: null,
    taskList: null,
    onAddProjectScript: vi.fn(),
    onUpdateProjectScript: vi.fn(),
    onDeleteProjectScript: vi.fn(),
  } as ComponentProps<typeof ThreadDetailsPanel>;
}

function panelScope(omp: boolean) {
  const projection = threadProjection(omp);
  state.projection = projection;
  state.providers = [
    {
      instanceId: omp ? ompInstance : otherInstance,
      driver: ProviderDriverKind.make(omp ? "omp" : "codex"),
    },
  ];
  const presentations = environmentPresentations as {
    providersByEnvironmentAtom: typeof environmentPresentations.providersByEnvironmentAtom;
  };
  const previousProviders = presentations.providersByEnvironmentAtom;
  presentations.providersByEnvironmentAtom = Atom.make(
    new Map([[environmentId, state.providers]]) as never,
  ) as never;
  const previous = getClientSettings();
  __setClientSettingsForTests({
    ...previous,
    threadDetailsOrder: ["environment"],
    threadDetailsItems: Object.fromEntries(THREAD_DETAILS_ITEMS.map((item) => [item.id, false])),
    threadDetailsUsageEnabled: false,
  });
  const thread = vi
    .spyOn(environmentThreadDetails, "quietThreadAtom")
    .mockReturnValue(Atom.make({ environmentId, projection }) as never);
  const history = vi
    .spyOn(environmentThreadDetails, "historyAtom")
    .mockReturnValue(Atom.make(EMPTY_THREAD_HISTORY_META));
  const project = vi
    .spyOn(environmentProjects, "projectAtom")
    .mockReturnValue(Atom.make({ ...state.project, environmentId }) as never);
  const settings = vi
    .spyOn(serverEnvironment, "settingsValueAtom")
    .mockReturnValue(Atom.make<ServerSettings | null>(null));
  const config = vi
    .spyOn(serverEnvironment, "configValueAtom")
    .mockReturnValue(Atom.make<ServerConfig | null>(null));
  return {
    [Symbol.dispose]() {
      thread.mockRestore();
      history.mockRestore();
      project.mockRestore();
      settings.mockRestore();
      config.mockRestore();
      presentations.providersByEnvironmentAtom = previousProviders;
      __setClientSettingsForTests(previous);
      state.projection = null;
      state.providers = [];
    },
  };
}

it("shows goal status and usage and sends guarded pause, resume, drop and get actions", async () => {
  using _control = controlScope();
  let current = controlResult({ goal: controlGoal() });
  state.ompControl.mockImplementation(async (value) => {
    const action = value.input.action;
    if (action.type === "goal") {
      if (action.op === "pause")
        current = controlResult({ goal: controlGoal({ status: "paused" }) });
      if (action.op === "resume") current = controlResult({ goal: controlGoal() });
      if (action.op === "drop")
        current = controlResult({ goal: controlGoal({ status: "dropped" }) });
      if (action.op === "get")
        current = controlResult({ goal: controlGoal({ status: "dropped" }) });
    }
    return success(current);
  });
  await using screen = await render(
    withControl(<OmpControls environmentId={environmentId} threadId={threadId} />),
  );
  await expect.element(screen.getByText("Active")).toBeVisible();
  await expect.element(screen.getByText("Ship the release")).toBeVisible();
  await expect.element(screen.getByText(/400 \/ 1k tokens/)).toBeVisible();
  await expect.element(screen.getByText(/2m 5s elapsed/)).toBeVisible();
  await expect
    .element(
      screen.getByText(
        "Creating or resuming a goal may continue automatically when RPC goal continuation is enabled; otherwise it takes effect on the next prompt.",
        { exact: true },
      ),
    )
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Create goal" })).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Pause goal" })).toBeVisible();

  await screen.getByRole("button", { name: "Pause goal" }).click();
  await expect.element(screen.getByText("Paused")).toBeVisible();
  expect(state.ompControl).toHaveBeenCalledWith(
    sent({ type: "goal", op: "pause", expectedId: "goal-1" }),
  );

  await screen.getByRole("button", { name: "Resume goal" }).click();
  await expect.element(screen.getByText("Active")).toBeVisible();
  expect(state.ompControl).toHaveBeenCalledWith(
    sent({ type: "goal", op: "resume", expectedId: "goal-1" }),
  );

  await screen.getByRole("button", { name: "Drop goal" }).click();
  await expect.element(screen.getByText("Dropped")).toBeVisible();
  expect(state.ompControl).toHaveBeenCalledWith(
    sent({ type: "goal", op: "drop", expectedId: "goal-1" }),
  );
  expect(screen.getByRole("button", { name: "Drop goal" }).elements()).toHaveLength(0);

  await screen.getByRole("button", { name: "Get goal" }).click();
  await expect
    .poll(() => actionsSent().some((action) => action.type === "goal" && action.op === "get"))
    .toBe(true);
  expect(state.ompControl).toHaveBeenCalledWith(sent({ type: "goal", op: "get" }));
  await expect.element(screen.getByRole("heading", { name: "Oh My Pi memory" })).toBeVisible();
  await expect.element(screen.getByText("Memory status is unavailable.")).toBeVisible();
});

it("validates the goal editor and creates a goal with a token budget", async () => {
  using _control = controlScope();
  let current = controlResult();
  state.ompControl.mockImplementation(async (value) => {
    const action = value.input.action;
    if (action.type === "goal" && action.op === "create") {
      current = controlResult({
        goal: controlGoal({
          id: "goal-2",
          objective: action.objective ?? "",
          status: "active",
          tokensUsed: 0,
          timeUsedSeconds: 0,
          ...(action.tokenBudget === undefined ? {} : { tokenBudget: action.tokenBudget }),
        }),
      });
    }
    return success(current);
  });
  await using screen = await render(
    withControl(<OmpControls environmentId={environmentId} threadId={threadId} />),
  );
  await expect.element(screen.getByText("No goal is set.")).toBeVisible();
  const objective = screen.getByRole("textbox", { name: "Goal objective" });
  const budget = screen.getByRole("spinbutton", { name: "Token budget" });
  const create = screen.getByRole("button", { name: "Create goal" });
  await expect.element(create).toBeDisabled();
  await objective.fill("Ship the release");
  await budget.fill("0");
  await expect.element(create).toBeEnabled();
  await create.click();
  await expect
    .element(screen.getByText("Token budget must be a positive whole number."))
    .toBeVisible();
  expect(actionsSent().filter((action) => action.type === "goal")).toEqual([]);
  await budget.fill("5000");
  await create.click();
  await expect.element(screen.getByText("Active")).toBeVisible();
  expect(state.ompControl).toHaveBeenCalledWith(
    sent({ type: "goal", op: "create", objective: "Ship the release", tokenBudget: 5000 }),
  );
  await expect.element(objective).toHaveValue("");
  await expect.poll(() => (budget.element() as HTMLInputElement).value).toBe("");
});

it("reports goals unavailable without offering goal mutations", async () => {
  using _control = controlScope();
  state.ompControl.mockResolvedValue(success(controlResult({ goalSupported: false })));
  await using screen = await render(
    withControl(<OmpControls environmentId={environmentId} threadId={threadId} />),
  );
  await expect
    .element(screen.getByText("Goals are not available for this Oh My Pi session."))
    .toBeVisible();
  expect(screen.getByRole("button", { name: "Create goal" }).elements()).toHaveLength(0);
  expect(screen.getByRole("button", { name: "Get goal" }).elements()).toHaveLength(0);
});

it("disables mutations while pending and reports failures", async () => {
  using _control = controlScope();
  const cacheRequest = deferred<ControlOutcome>();
  let cacheAttempts = 0;
  state.ompControl.mockImplementation((value) => {
    const action = value.input.action;
    if (action.type === "inspect") return Promise.resolve(success(controlResult()));
    if (action.type === "cache") {
      cacheAttempts++;
      if (cacheAttempts === 1) return cacheRequest.promise;
      return Promise.resolve(success(controlResult({ cacheWarming: action.mode })));
    }
    return Promise.resolve(success(controlResult()));
  });
  await using screen = await render(
    withControl(<OmpControls environmentId={environmentId} threadId={threadId} />),
  );
  const cache = screen.getByRole("combobox", { name: "Cache warming" });
  await expect.element(cache).toHaveValue("off");
  expect(cache.element().querySelector('option[value="streaming"]')?.textContent).toBe(
    "During streaming",
  );
  await cache.selectOptions("streaming");
  await expect.element(cache).toBeDisabled();
  await expect
    .element(document.querySelector<HTMLElement>("[data-omp-controls]")!)
    .toHaveAttribute("aria-busy", "true");
  await act(async () => {
    cacheRequest.resolve(failure("Cache warming unavailable"));
    await cacheRequest.promise;
  });
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Cache warming unavailable");
  await expect.element(cache).toBeEnabled();
  await expect.element(cache).toHaveValue("off");
  await cache.selectOptions("idle");
  await expect.element(cache).toHaveValue("idle");
  await expect
    .element(
      screen.getByText(
        "Idle warming keeps the prompt cache warm between turns and may spend extra tokens.",
      ),
    )
    .toBeVisible();
  expect(state.ompControl).toHaveBeenCalledWith(sent({ type: "cache", mode: "idle" }));
  expect(screen.getByRole("alert").elements()).toHaveLength(0);
});

it("ignores a stale refresh response after a newer mutation", async () => {
  using _control = controlScope();
  const staleRefresh = deferred<ControlOutcome>();
  let inspectCalls = 0;
  state.ompControl.mockImplementation((value) => {
    const action = value.input.action;
    if (action.type === "inspect") {
      inspectCalls++;
      if (inspectCalls === 1) return Promise.resolve(success(controlResult()));
      return staleRefresh.promise;
    }
    if (action.type === "retry") {
      return Promise.resolve(success(controlResult({ autoRetry: action.enabled })));
    }
    return Promise.resolve(success(controlResult()));
  });
  await using screen = await render(
    withControl(<OmpControls environmentId={environmentId} threadId={threadId} />),
  );
  const retry = screen.getByRole("combobox", { name: "Auto-retry failed turns" });
  await expect.element(retry).toHaveValue("off");
  await screen.getByRole("button", { name: "Refresh" }).click();
  await expect.element(screen.getByRole("button", { name: "Refreshing…" })).toBeDisabled();
  await retry.selectOptions("on");
  await expect.element(retry).toHaveValue("on");
  await act(async () => {
    staleRefresh.resolve(success(controlResult({ autoRetry: false })));
    await staleRefresh.promise;
  });
  await expect.element(retry).toHaveValue("on");
  expect(state.ompControl).toHaveBeenCalledWith(sent({ type: "retry", enabled: true }));
});

it("guards live-steered and duplicate queue entries and sends unambiguous queue actions", async () => {
  using _control = controlScope();
  let steering = ["first live", "second live", "queued steer", "same", "same"];
  let followUp = ["later one", "later one", "unique later"];
  const queueResult = () =>
    controlResult({
      queue: { steering: [...steering], followUp: [...followUp], liveSteered: 2 },
    });
  state.ompControl.mockImplementation(async (value) => {
    const action = value.input.action;
    if (action.type === "remove") {
      if (action.queue === "steering") {
        const index = steering.indexOf(action.message);
        if (index >= 0) steering = [...steering.slice(0, index), ...steering.slice(index + 1)];
      } else {
        const index = followUp.indexOf(action.message);
        if (index >= 0) followUp = [...followUp.slice(0, index), ...followUp.slice(index + 1)];
      }
    }
    if (action.type === "promote") {
      const index = followUp.indexOf(action.message);
      if (index >= 0) {
        const promoted = followUp[index]!;
        followUp = [...followUp.slice(0, index), ...followUp.slice(index + 1)];
        steering = [...steering, promoted];
      }
    }
    return success(queueResult());
  });
  const container = document.createElement("div");
  container.style.width = "320px";
  await using screen = await render(
    withControl(<OmpControls environmentId={environmentId} threadId={threadId} />),
    { container },
  );
  await expect.element(screen.getByText("Native Oh My Pi queue")).toBeVisible();
  await expect
    .element(screen.getByText("Queued inside Oh My Pi; separate from Cox's queued turns."))
    .toBeVisible();

  const liveItem = screen
    .getByRole("list", { name: "Steering queue" })
    .getByRole("listitem")
    .filter({ hasText: "first live" });
  await expect.element(liveItem.getByText("Live")).toBeVisible();
  const liveRemove = liveItem.getByRole("button", { name: "Remove steering message" });
  await expect.element(liveRemove).toBeDisabled();
  await expect.element(liveRemove).toHaveAttribute("title", "Already taken by the live turn.");

  const queued = screen
    .getByRole("list", { name: "Steering queue" })
    .getByRole("listitem")
    .filter({ hasText: "queued steer" });
  await queued.getByRole("button", { name: "Remove steering message" }).click();
  await expect.element(screen.getByText("queued steer")).not.toBeInTheDocument();
  expect(state.ompControl).toHaveBeenCalledWith(
    sent({ type: "remove", queue: "steering", message: "queued steer" }),
  );

  const duplicateSteering = screen
    .getByRole("list", { name: "Steering queue" })
    .getByRole("listitem")
    .filter({ hasText: "same" })
    .nth(0);
  const duplicateRemove = duplicateSteering.getByRole("button", {
    name: "Remove steering message",
  });
  await expect.element(duplicateRemove).toBeDisabled();
  await expect
    .element(duplicateRemove)
    .toHaveAttribute("title", "This message appears more than once in the queue.");

  const duplicateFollowUp = screen
    .getByRole("list", { name: "Follow-up queue" })
    .getByRole("listitem")
    .filter({ hasText: "later one" })
    .nth(0);
  await expect
    .element(duplicateFollowUp.getByRole("button", { name: "Remove follow-up message" }))
    .toBeDisabled();
  await expect
    .element(duplicateFollowUp.getByRole("button", { name: "Promote follow-up message" }))
    .toBeDisabled();
  expect(
    actionsSent().some(
      (action) =>
        (action.type === "remove" &&
          (action.message === "same" || action.message === "later one")) ||
        (action.type === "promote" && action.message === "later one"),
    ),
  ).toBe(false);

  const unique = screen
    .getByRole("list", { name: "Follow-up queue" })
    .getByRole("listitem")
    .filter({ hasText: "unique later" });
  await unique.getByRole("button", { name: "Promote follow-up message" }).click();
  await expect
    .element(screen.getByRole("list", { name: "Steering queue" }).getByText("unique later"))
    .toBeVisible();
  expect(state.ompControl).toHaveBeenCalledWith(sent({ type: "promote", message: "unique later" }));

  const promoted = screen
    .getByRole("list", { name: "Steering queue" })
    .getByRole("listitem")
    .filter({ hasText: "unique later" });
  await promoted.getByRole("button", { name: "Remove steering message" }).click();
  await expect
    .element(screen.getByRole("list", { name: "Steering queue" }).getByText("unique later"))
    .not.toBeInTheDocument();
  expect(state.ompControl).toHaveBeenCalledWith(
    sent({ type: "remove", queue: "steering", message: "unique later" }),
  );
  expect(container.scrollWidth).toBeLessThanOrEqual(container.clientWidth + 1);
});

it("updates cache, retry, abort retry and reported queue delivery modes", async () => {
  using _control = controlScope();
  let current = controlResult({
    cacheWarming: "off",
    autoRetry: false,
    retrying: false,
    steeringMode: "all",
    followUpMode: "one-at-a-time",
    interruptMode: "wait",
  });
  state.ompControl.mockImplementation(async (value) => {
    const action = value.input.action;
    if (action.type === "cache") current = controlResult({ ...current, cacheWarming: action.mode });
    if (action.type === "retry") {
      current = controlResult({ ...current, autoRetry: action.enabled, retrying: action.enabled });
    }
    if (action.type === "abortRetry") current = controlResult({ ...current, retrying: false });
    if (action.type === "steeringMode") {
      current = controlResult({ ...current, steeringMode: action.mode });
    }
    if (action.type === "followUpMode") {
      current = controlResult({ ...current, followUpMode: action.mode });
    }
    if (action.type === "interruptMode") {
      current = controlResult({ ...current, interruptMode: action.mode });
    }
    return success(current);
  });
  await using screen = await render(
    withControl(<OmpControls environmentId={environmentId} threadId={threadId} />),
  );
  const cache = screen.getByRole("combobox", { name: "Cache warming" });
  expect(cache.element().querySelector('option[value="streaming"]')?.textContent).toBe(
    "During streaming",
  );
  await cache.selectOptions("idle");
  await expect.element(cache).toHaveValue("idle");
  expect(state.ompControl).toHaveBeenCalledWith(sent({ type: "cache", mode: "idle" }));

  const retry = screen.getByRole("combobox", { name: "Auto-retry failed turns" });
  await retry.selectOptions("on");
  await expect.element(retry).toHaveValue("on");
  expect(state.ompControl).toHaveBeenCalledWith(sent({ type: "retry", enabled: true }));
  const abortRetry = screen.getByRole("button", { name: "Abort retry" });
  await abortRetry.click();
  await expect.element(screen.getByRole("button", { name: "Abort retry" })).not.toBeInTheDocument();
  expect(state.ompControl).toHaveBeenCalledWith(sent({ type: "abortRetry" }));

  const steeringMode = screen.getByRole("combobox", { name: "Steering delivery" });
  await steeringMode.selectOptions("one-at-a-time");
  await expect.element(steeringMode).toHaveValue("one-at-a-time");
  expect(state.ompControl).toHaveBeenCalledWith(
    sent({ type: "steeringMode", mode: "one-at-a-time" }),
  );

  const followUpMode = screen.getByRole("combobox", { name: "Follow-up delivery" });
  await followUpMode.selectOptions("all");
  await expect.element(followUpMode).toHaveValue("all");
  expect(state.ompControl).toHaveBeenCalledWith(sent({ type: "followUpMode", mode: "all" }));

  const interruptMode = screen.getByRole("combobox", { name: "Interrupt delivery" });
  await interruptMode.selectOptions("immediate");
  await expect.element(interruptMode).toHaveValue("immediate");
  expect(state.ompControl).toHaveBeenCalledWith(sent({ type: "interruptMode", mode: "immediate" }));
});

it("lets unknown cache and retry settings be set explicitly from fresh server snapshots", async () => {
  using _control = controlScope();
  const unknown: ControlResult = {
    goal: null,
    queue: { steering: [], followUp: [], liveSteered: 0 },
    retrying: false,
    steeringMode: "one-at-a-time",
    followUpMode: "one-at-a-time",
    interruptMode: "wait",
    goalSupported: true,
  };
  state.ompControl.mockImplementation(async (value) => {
    const action = value.input.action;
    if (action.type === "cache") return success({ ...unknown, cacheWarming: action.mode });
    if (action.type === "retry") return success({ ...unknown, autoRetry: action.enabled });
    return success(unknown);
  });
  await using screen = await render(
    withControl(<OmpControls environmentId={environmentId} threadId={threadId} />),
  );
  const cache = screen.getByRole("combobox", { name: "Cache warming" });
  const retry = screen.getByRole("combobox", { name: "Auto-retry failed turns" });
  await expect.element(cache).toHaveValue("");
  await expect.element(retry).toHaveValue("");
  const cacheUnknown = cache.element().querySelector<HTMLOptionElement>('option[value=""]');
  expect(cacheUnknown?.disabled).toBe(true);
  expect(cacheUnknown?.textContent).toBe("Not reported");
  const retryUnknown = retry.element().querySelector<HTMLOptionElement>('option[value=""]');
  expect(retryUnknown?.disabled).toBe(true);
  expect(retryUnknown?.textContent).toBe("Not reported");
  expect(
    actionsSent().filter((action) => action.type === "cache" || action.type === "retry"),
  ).toEqual([]);

  await retry.selectOptions("off");
  await expect.element(retry).toHaveValue("off");
  expect(state.ompControl).toHaveBeenCalledWith(sent({ type: "retry", enabled: false }));

  await cache.selectOptions("idle");
  await expect.element(cache).toHaveValue("idle");
  expect(state.ompControl).toHaveBeenCalledWith(sent({ type: "cache", mode: "idle" }));

  await screen.getByRole("button", { name: "Refresh" }).click();
  await expect.element(cache).toHaveValue("");
  await expect.element(retry).toHaveValue("");
  await cache.selectOptions("off");
  await expect.element(cache).toHaveValue("off");
  expect(state.ompControl).toHaveBeenCalledWith(sent({ type: "cache", mode: "off" }));
});

it("shows delivery mode controls only when the session reports them", async () => {
  using _control = controlScope();
  const reported: ControlResult = {
    goal: null,
    queue: { steering: [], followUp: [], liveSteered: 0 },
    goalSupported: true,
    cacheWarming: "off",
    autoRetry: false,
    retrying: false,
    steeringMode: "all",
  };
  state.ompControl.mockResolvedValue(success(reported));
  await using screen = await render(
    withControl(<OmpControls environmentId={environmentId} threadId={threadId} />),
  );
  await expect.element(screen.getByRole("combobox", { name: "Steering delivery" })).toBeVisible();
  expect(screen.getByRole("combobox", { name: "Follow-up delivery" }).elements()).toHaveLength(0);
  expect(screen.getByRole("combobox", { name: "Interrupt delivery" }).elements()).toHaveLength(0);
});

it("updates and clears the token budget for an existing goal with exact integers", async () => {
  using _control = controlScope();
  let current = controlResult({ goal: controlGoal({ tokenBudget: 1000 }) });
  const budgetActions: Array<Extract<OmpControlAction, { readonly type: "goalBudget" }>> = [];
  state.ompControl.mockImplementation(async (value) => {
    const action = value.input.action;
    if (action.type !== "goalBudget") return success(current);
    budgetActions.push(action);
    const goal = current.goal;
    if (goal !== null) {
      current = controlResult({
        ...current,
        goal:
          action.tokenBudget === null
            ? {
                id: goal.id,
                objective: goal.objective,
                status: goal.status,
                tokensUsed: goal.tokensUsed,
                timeUsedSeconds: goal.timeUsedSeconds,
              }
            : { ...goal, tokenBudget: action.tokenBudget },
      });
    }
    return success(current);
  });
  await using screen = await render(
    withControl(<OmpControls environmentId={environmentId} threadId={threadId} />),
  );
  const budget = screen.getByRole("textbox", { name: "Goal token budget" });
  await expect.element(budget).toHaveValue("1000");
  const update = screen.getByRole("button", { name: "Update budget" });
  const clear = screen.getByRole("button", { name: "Clear budget" });

  await budget.fill("12.5");
  await update.click();
  await expect
    .element(screen.getByText("Token budget must be a positive whole number."))
    .toBeVisible();
  expect(budgetActions).toEqual([]);

  await budget.fill("2000");
  await update.click();
  await expect.element(screen.getByText("Token budget updated.")).toBeVisible();
  expect(budgetActions).toEqual([{ type: "goalBudget", expectedId: "goal-1", tokenBudget: 2000 }]);
  await expect.element(screen.getByText(/400 \/ 2k tokens/)).toBeVisible();

  await budget.fill("4321");
  await screen.getByRole("button", { name: "Refresh" }).click();
  await expect.element(budget).toHaveValue("4321");

  await clear.click();
  await expect.element(screen.getByText("Token budget cleared.")).toBeVisible();
  expect(budgetActions[1]).toEqual({ type: "goalBudget", expectedId: "goal-1", tokenBudget: null });
  await expect.element(screen.getByText(/400 tokens/)).toBeVisible();
  await expect.element(budget).toHaveValue("");
  await expect.element(clear).toBeDisabled();
});

it("keeps budget editing on budget-limited goals and surfaces stale expectedId failures", async () => {
  using _control = controlScope();
  const current = controlResult({
    goal: controlGoal({ status: "budget-limited", tokenBudget: 500 }),
  });
  state.ompControl.mockImplementation(async (value) => {
    const action = value.input.action;
    if (action.type === "goalBudget") {
      return failure("The goal changed before its budget could be updated.");
    }
    return success(current);
  });
  await using screen = await render(
    withControl(<OmpControls environmentId={environmentId} threadId={threadId} />),
  );
  await expect.element(screen.getByText("Budget limited")).toBeVisible();
  const budget = screen.getByRole("textbox", { name: "Goal token budget" });
  await expect.element(budget).toHaveValue("500");
  await budget.fill("750");
  await screen.getByRole("button", { name: "Update budget" }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("The goal changed before its budget could be updated.");
  expect(state.ompControl).toHaveBeenCalledWith(
    sent({ type: "goalBudget", expectedId: "goal-1", tokenBudget: 750 }),
  );
  await expect.element(budget).toHaveValue("750");
});

it("hides Guided Goal on runtimes that do not report loop control", async () => {
  using _control = controlScope();
  const { loop: _loop, ...oldRuntime } = controlResult();
  state.ompControl.mockResolvedValue(success(oldRuntime));
  await using screen = await render(
    withControl(<OmpControls environmentId={environmentId} threadId={threadId} />),
  );
  await expect.element(screen.getByText("No goal is set.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Start guided goal" }).elements()).toHaveLength(0);
  expect(screen.getByRole("textbox", { name: "Guided goal objective" }).elements()).toHaveLength(0);
  expect(document.querySelector("[data-omp-guided-goal]")).toBeNull();
});

it("starts a Guided Goal as a native turn with an optional objective and refreshes", async () => {
  using _control = controlScope();
  const current = controlResult({ loop: null });
  state.ompControl.mockResolvedValue(success(current));
  await using screen = await render(
    withControl(<OmpControls environmentId={environmentId} threadId={threadId} />),
  );
  await expect.element(screen.getByText(/spend tokens until its success criteria/)).toBeVisible();
  const objective = screen.getByRole("textbox", { name: "Guided goal objective" });
  const start = screen.getByRole("button", { name: "Start guided goal" });
  await expect.element(start).toBeEnabled();
  const baselineInspects = actionsSent().filter((action) => action.type === "inspect").length;
  await objective.fill("Ship the release");
  await start.click();
  await expect.element(screen.getByText("Guided Goal started.")).toBeVisible();
  expect(state.turnStart).toHaveBeenCalledWith("/guided-goal Ship the release");
  expect(
    actionsSent().some((action) => action.type === "goal" || action.type === "goalBudget"),
  ).toBe(false);
  await expect
    .poll(() => actionsSent().filter((action) => action.type === "inspect").length)
    .toBeGreaterThan(baselineInspects);
  await expect.element(objective).toHaveValue("");
  await start.click();
  await expect.poll(() => state.turnStart.mock.calls.length).toBe(2);
  expect(state.turnStart).toHaveBeenLastCalledWith("/guided-goal");
});

it("blocks Guided Goal while a loop is active", async () => {
  using _control = controlScope();
  state.ompControl.mockResolvedValue(
    success(
      controlResult({
        loop: { state: "running", limit: { kind: "iterations", initial: 2, remaining: 1 } },
      }),
    ),
  );
  await using screen = await render(
    withControl(<OmpControls environmentId={environmentId} threadId={threadId} />),
  );
  const start = screen.getByRole("button", { name: "Start guided goal" });
  await expect.element(start).toBeDisabled();
  await expect
    .element(screen.getByText("Stop the active loop before starting a Guided Goal."))
    .toBeVisible();
  expect(state.turnStart).not.toHaveBeenCalled();
});

it("blocks Guided Goal for a blocking goal", async () => {
  using _control = controlScope();
  state.ompControl.mockResolvedValue(
    success(controlResult({ loop: null, goal: controlGoal({ status: "active" }) })),
  );
  await using screen = await render(
    withControl(<OmpControls environmentId={environmentId} threadId={threadId} />),
  );
  const start = screen.getByRole("button", { name: "Start guided goal" });
  await expect.element(start).toBeDisabled();
  await expect
    .element(screen.getByText("Drop or complete the current goal before starting a Guided Goal."))
    .toBeVisible();
  expect(state.turnStart).not.toHaveBeenCalled();
});

it("blocks Guided Goal when a new turn cannot start and reports turn errors", async () => {
  using _control = controlScope();
  state.turn.canStart = false;
  state.turn.error = "Thread is archived.";
  state.ompControl.mockResolvedValue(success(controlResult({ loop: null })));
  await using screen = await render(
    withControl(<OmpControls environmentId={environmentId} threadId={threadId} />),
  );
  const start = screen.getByRole("button", { name: "Start guided goal" });
  await expect.element(start).toBeDisabled();
  await expect
    .element(screen.getByText("A new turn cannot start in this thread right now."))
    .toBeVisible();
  await expect.element(screen.getByRole("alert").first()).toHaveTextContent("Thread is archived.");
});

it("refreshes while a loop is active without overlapping requests", async () => {
  using _control = controlScope();
  let inspectCalls = 0;
  const secondInspect = deferred<ControlOutcome>();
  const running = controlResult({ loop: { state: "running" } });
  state.ompControl.mockImplementation((value) => {
    if (value.input.action.type !== "inspect") return Promise.resolve(success(running));
    inspectCalls++;
    if (inspectCalls === 1) return Promise.resolve(success(running));
    if (inspectCalls === 2) return secondInspect.promise;
    return Promise.resolve(success(running));
  });
  await using screen = await render(
    withControl(<OmpControls environmentId={environmentId} threadId={threadId} />),
  );
  await expect.element(screen.getByText("No goal is set.")).toBeVisible();
  await expect.poll(() => inspectCalls, { timeout: 2500 }).toBe(2);
  const pause = deferred<void>();
  setTimeout(() => pause.resolve(), 650);
  await pause.promise;
  expect(inspectCalls).toBe(2);
  await act(async () => {
    secondInspect.resolve(success(running));
    await secondInspect.promise;
  });
  await expect.poll(() => inspectCalls, { timeout: 2500 }).toBeGreaterThan(2);
});

it("opens the Oh My Pi controls only when expanded on an Oh My Pi thread", async () => {
  using _control = controlScope();
  using _panel = panelScope(true);
  state.ompControl.mockResolvedValue(success(controlResult()));
  const props = panelProps();
  const ref = { environmentId, threadId };
  await act(() => useRightPanelStore.getState().setThreadPanelOpen(ref, "popover", true));
  using _openPanel = {
    [Symbol.dispose]: () => useRightPanelStore.getState().setThreadPanelOpen(ref, "popover", false),
  };
  await using _screen = await render(
    withControl(
      <RegistryContext.Provider value={appAtomRegistry}>
        <ThreadDetailsPanel {...props} />
      </RegistryContext.Provider>,
    ),
  );
  const toggle = page.getByRole("button", { name: "Session controls" });
  await expect.element(toggle).toBeVisible();
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  expect(state.ompControl).not.toHaveBeenCalled();
  await toggle.click();
  await expect.element(page.getByText("No goal is set.")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Refresh" })).toBeVisible();
  expect(actionsSent().some((action) => action.type === "inspect")).toBe(true);
});

it("does not render or call Oh My Pi controls for another provider", async () => {
  using _control = controlScope();
  using _panel = panelScope(false);
  state.ompControl.mockResolvedValue(success(controlResult()));
  const props = panelProps();
  const ref = { environmentId, threadId };
  await act(() => useRightPanelStore.getState().setThreadPanelOpen(ref, "popover", true));
  using _openPanel = {
    [Symbol.dispose]: () => useRightPanelStore.getState().setThreadPanelOpen(ref, "popover", false),
  };
  await using _screen = await render(
    withControl(
      <RegistryContext.Provider value={appAtomRegistry}>
        <ThreadDetailsPanel {...props} />
      </RegistryContext.Provider>,
    ),
  );
  await expect.element(page.getByText("Session", { exact: true }).first()).toBeVisible();
  expect(page.getByRole("button", { name: "Session controls" }).elements()).toHaveLength(0);
  expect(state.ompControl).not.toHaveBeenCalled();
});

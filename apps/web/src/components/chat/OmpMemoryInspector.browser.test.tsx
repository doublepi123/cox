import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import {
  EnvironmentId,
  OrchestrationV2OmpControlError,
  ThreadId,
  type OmpControlAction,
  type OrchestrationV2OmpControlResult,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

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
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

import "~/index.css";

import { act, render } from "../../../test/render";
import { setLanguagePreference } from "../../i18n";
import { LANGUAGE_STORAGE_KEY, parseLanguagePreference } from "../../i18n/language";
import { OmpMemoryInspector } from "./OmpMemoryInspector";
import { OmpControlContext } from "./useOmpControl";

type MemoryStatus = NonNullable<OrchestrationV2OmpControlResult["memory"]>;

const environmentId = EnvironmentId.make("env");
const threadId = ThreadId.make("thread");
const baseMemory: MemoryStatus = {
  backend: "hindsight",
  active: true,
  writable: true,
  searchable: true,
  scope: "thread",
};

function result(memory: MemoryStatus): OrchestrationV2OmpControlResult {
  return { goal: null, queue: null, goalSupported: false, memory };
}

const success = (value: OrchestrationV2OmpControlResult) => AsyncResult.success(value);
const failure = (message: string): ControlOutcome =>
  AsyncResult.failure<OrchestrationV2OmpControlResult, OrchestrationV2OmpControlError>(
    Cause.fail(new OrchestrationV2OmpControlError({ message })),
  );
const sent = (action: OmpControlAction): SentControl => ({
  environmentId,
  input: { threadId, action },
});

function controlScope() {
  state.ompControl.mockReset();
  const preference = parseLanguagePreference(localStorage.getItem(LANGUAGE_STORAGE_KEY));
  setLanguagePreference("en");
  return {
    [Symbol.dispose]() {
      state.ompControl.mockReset();
      setLanguagePreference(preference);
    },
  };
}

function actionsSent(): ReadonlyArray<OmpControlAction> {
  return state.ompControl.mock.calls.map(([value]) => value.input.action);
}

it("shows memory as off and does not offer search or save for an inactive backend", async () => {
  using _control = controlScope();
  state.ompControl.mockResolvedValue(
    success(
      result({
        backend: "off",
        active: false,
        writable: false,
        searchable: false,
        message: "No memory backend is configured.",
      }),
    ),
  );
  await using screen = await render(
    <OmpControlContext.Provider value={state.ompControl}>
      <OmpMemoryInspector environmentId={environmentId} threadId={threadId} />
    </OmpControlContext.Provider>,
  );
  await expect.element(screen.getByText("Memory is off for this session.")).toBeVisible();
  await expect.element(screen.getByText("No memory backend is configured.")).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Search memory" }).elements()).toHaveLength(0);
  expect(screen.getByRole("textbox", { name: "Memory to save" }).elements()).toHaveLength(0);
  expect(state.ompControl).toHaveBeenCalledTimes(1);
  expect(state.ompControl).toHaveBeenCalledWith(sent({ type: "memoryStatus" }));
});

it("searches memories and saves only on explicit submission", async () => {
  using _control = controlScope();
  state.ompControl.mockImplementation(async (value) => {
    const action = value.input.action;
    if (action.type === "memorySearch") {
      return success(
        result({
          ...baseMemory,
          items: [
            { content: "Run migrations", source: "docs/migrate.md" },
            { content: "Check env" },
          ],
        }),
      );
    }
    if (action.type === "memorySave") {
      return success(result({ ...baseMemory, stored: 1, queued: false }));
    }
    return success(result(baseMemory));
  });
  const container = document.createElement("div");
  container.style.width = "320px";
  await using screen = await render(
    <OmpControlContext.Provider value={state.ompControl}>
      <OmpMemoryInspector environmentId={environmentId} threadId={threadId} />
    </OmpControlContext.Provider>,
    { container },
  );
  await expect.element(screen.getByText("Backend: hindsight")).toBeVisible();
  await expect.element(screen.getByText("Scope: thread")).toBeVisible();

  const searchInput = screen.getByRole("textbox", { name: "Search memory" });
  const searchButton = screen.getByRole("button", { name: "Search", exact: true });
  await expect.element(searchButton).toBeDisabled();
  await searchInput.fill("deploy checklist");
  await expect.element(searchButton).toBeEnabled();
  await searchButton.click();
  await expect.element(screen.getByText("Run migrations")).toBeVisible();
  await expect.element(screen.getByText("docs/migrate.md")).toBeVisible();
  expect(state.ompControl).toHaveBeenCalledWith(
    sent({ type: "memorySearch", query: "deploy checklist" }),
  );

  const saveBox = screen.getByRole("textbox", { name: "Memory to save" });
  const saveButton = screen.getByRole("button", { name: "Save to memory" });
  await expect.element(saveButton).toBeDisabled();
  await saveBox.fill("Remember to rotate keys");
  expect(actionsSent().filter((action) => action.type === "memorySave")).toEqual([]);
  await expect.element(saveButton).toBeEnabled();
  await saveButton.click();
  await expect.element(screen.getByText("Saved 1 memory.")).toBeVisible();
  expect(state.ompControl).toHaveBeenCalledWith(
    sent({ type: "memorySave", content: "Remember to rotate keys" }),
  );
  await expect.element(saveBox).toHaveValue("");
  await expect.element(saveButton).toBeDisabled();
  expect(container.scrollWidth).toBeLessThanOrEqual(container.clientWidth + 1);
});

it("gates search and saving by reported capabilities and refreshes status", async () => {
  using _control = controlScope();
  let active = false;
  state.ompControl.mockImplementation(async (value) => {
    const action = value.input.action;
    if (action.type === "memoryStatus" && active) {
      return success(result({ ...baseMemory, scope: "global" }));
    }
    return success(
      result({
        backend: "hindsight",
        active: true,
        writable: false,
        searchable: false,
        scope: "thread",
      }),
    );
  });
  await using screen = await render(
    <OmpControlContext.Provider value={state.ompControl}>
      <OmpMemoryInspector environmentId={environmentId} threadId={threadId} />
    </OmpControlContext.Provider>,
  );
  await expect
    .element(screen.getByText("Search is not available for this memory backend."))
    .toBeVisible();
  await expect
    .element(screen.getByText("Saving is not available for this memory backend."))
    .toBeVisible();
  expect(screen.getByRole("textbox", { name: "Search memory" }).elements()).toHaveLength(0);
  expect(screen.getByRole("textbox", { name: "Memory to save" }).elements()).toHaveLength(0);

  active = true;
  await screen.getByRole("button", { name: "Refresh memory" }).click();
  await expect.element(screen.getByText("Scope: global")).toBeVisible();
  await expect.element(screen.getByRole("textbox", { name: "Search memory" })).toBeVisible();
  await expect.element(screen.getByRole("textbox", { name: "Memory to save" })).toBeVisible();
  expect(actionsSent().filter((action) => action.type === "memoryStatus")).toHaveLength(2);
});

it("keeps newer status metadata over a stale search result and recovers from search errors", async () => {
  using _control = controlScope();
  const slowSearch = deferred<ControlOutcome>();
  let statusCalls = 0;
  let failSearch = false;
  state.ompControl.mockImplementation((value) => {
    const action = value.input.action;
    if (action.type === "memoryStatus") {
      statusCalls++;
      return Promise.resolve(
        success(
          result({
            ...baseMemory,
            scope: statusCalls === 1 ? "old-scope" : "new-scope",
          }),
        ),
      );
    }
    if (action.type === "memorySearch") {
      if (failSearch) return Promise.resolve(failure("Memory search failed"));
      if (action.query === "slow query") return slowSearch.promise;
      return Promise.resolve(
        success(result({ ...baseMemory, items: [{ content: "Fresh item" }] })),
      );
    }
    return Promise.resolve(success(result(baseMemory)));
  });
  await using screen = await render(
    <OmpControlContext.Provider value={state.ompControl}>
      <OmpMemoryInspector environmentId={environmentId} threadId={threadId} />
    </OmpControlContext.Provider>,
  );
  await expect.element(screen.getByText("Scope: old-scope")).toBeVisible();
  const searchInput = screen.getByRole("textbox", { name: "Search memory" });
  await searchInput.fill("slow query");
  await screen.getByRole("button", { name: "Search", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Searching…" })).toBeDisabled();
  await screen.getByRole("button", { name: "Refresh memory" }).click();
  await expect.element(screen.getByText("Scope: new-scope")).toBeVisible();

  await act(async () => {
    slowSearch.resolve(
      success(
        result({
          ...baseMemory,
          scope: "old-scope",
          items: [{ content: "Stale item" }],
        }),
      ),
    );
    await slowSearch.promise;
  });
  await expect.element(screen.getByText("Stale item")).toBeVisible();
  await expect.element(screen.getByText("Scope: new-scope")).toBeVisible();
  expect(screen.getByText("Scope: old-scope").elements()).toHaveLength(0);

  failSearch = true;
  await searchInput.fill("retry query");
  await screen.getByRole("button", { name: "Search", exact: true }).click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Memory search failed");
  failSearch = false;
  await screen.getByRole("button", { name: "Search", exact: true }).click();
  await expect.element(screen.getByText("Fresh item")).toBeVisible();
  expect(screen.getByRole("alert").elements()).toHaveLength(0);
});

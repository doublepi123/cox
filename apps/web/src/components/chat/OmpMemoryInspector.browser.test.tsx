import { RegistryContext } from "@effect/atom-react";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import {
  AuthProvidersManageScope,
  EnvironmentId,
  OrchestrationV2OmpControlError,
  ThreadId,
  type AuthEnvironmentScope,
  type AuthSessionState,
  type OmpControlAction,
  type OrchestrationV2OmpControlResult,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import type { ReactNode } from "react";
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
  turnStart: vi.fn<(text: string) => Promise<boolean>>(async () => true),
  turn: {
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

import "~/index.css";

import { act, render } from "../../../test/render";
import { setLanguagePreference } from "../../i18n";
import { LANGUAGE_STORAGE_KEY, parseLanguagePreference } from "../../i18n/language";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentSession } from "../../state/session";
import { environmentThreadDetails } from "../../state/threads";
import { OmpMemoryInspector } from "./OmpMemoryInspector";
import { OmpControlContext } from "./useOmpControl";
import { ThreadActionTurnContext, type ThreadActionTurn } from "./useThreadActionTurn";

type MemoryStatus = NonNullable<OrchestrationV2OmpControlResult["memory"]>;
type LocalMemorySnapshot = NonNullable<OrchestrationV2OmpControlResult["localMemory"]>;

const environmentId = EnvironmentId.make("env");
const threadId = ThreadId.make("thread");
const baseMemory: MemoryStatus = {
  backend: "hindsight",
  active: true,
  writable: true,
  searchable: true,
  scope: "thread",
};
const localMemoryStatus: MemoryStatus = {
  backend: "local",
  active: true,
  writable: true,
  searchable: false,
  scope: "project",
};

function result(memory: MemoryStatus): OrchestrationV2OmpControlResult {
  return { goal: null, queue: null, goalSupported: false, memory };
}

function localResult(localMemory: LocalMemorySnapshot): OrchestrationV2OmpControlResult {
  return { ...result(localMemoryStatus), localMemory };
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

function turnAction(): ThreadActionTurn {
  return { start: state.turnStart, ...state.turn };
}

function withInspector(node: ReactNode) {
  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <OmpControlContext.Provider value={state.ompControl}>
        <ThreadActionTurnContext.Provider value={turnAction()}>
          {node}
        </ThreadActionTurnContext.Provider>
      </OmpControlContext.Provider>
    </RegistryContext.Provider>
  );
}

function sessionState(scopes: ReadonlyArray<AuthEnvironmentScope>): AuthSessionState {
  return {
    authenticated: true,
    scopes,
    auth: {
      policy: "remote-reachable",
      loginMode: "password",
      sessionMethods: ["bearer-access-token"],
      sessionCookieName: "t3_session",
    },
  };
}

function sessionScope(manage: boolean) {
  const atom = Atom.make(
    AsyncResult.success<AuthSessionState>(
      sessionState(manage ? [AuthProvidersManageScope] : ["orchestration:read"]),
    ),
  );
  const spy = vi.spyOn(environmentSession, "sessionStateAtom").mockReturnValue(atom as never);
  const threadSpy = vi
    .spyOn(environmentThreadDetails, "quietThreadAtom")
    .mockReturnValue(Atom.make(null) as never);
  return {
    [Symbol.dispose]() {
      spy.mockRestore();
      threadSpy.mockRestore();
    },
  };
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
      setLanguagePreference(preference);
    },
  };
}

function actionsSent(): ReadonlyArray<OmpControlAction> {
  return state.ompControl.mock.calls.map(([value]) => value.input.action);
}

it("shows memory as off and does not offer search or save for an inactive backend", async () => {
  using _control = controlScope();
  using _session = sessionScope(true);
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
    withInspector(<OmpMemoryInspector environmentId={environmentId} threadId={threadId} />),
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
  using _session = sessionScope(true);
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
    withInspector(<OmpMemoryInspector environmentId={environmentId} threadId={threadId} />),
    { container },
  );
  await expect.element(screen.getByText("Backend: hindsight")).toBeVisible();
  await expect.element(screen.getByText("Scope: thread")).toBeVisible();
  expect(actionsSent().some((action) => action.type === "localMemoryRead")).toBe(false);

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
  using _session = sessionScope(true);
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
    withInspector(<OmpMemoryInspector environmentId={environmentId} threadId={threadId} />),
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
  using _session = sessionScope(true);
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
    withInspector(<OmpMemoryInspector environmentId={environmentId} threadId={threadId} />),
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

it("reads local lessons and summary and searches both without native memory search", async () => {
  using _control = controlScope();
  using _session = sessionScope(true);
  state.ompControl.mockImplementation(async (value) => {
    const action = value.input.action;
    if (action.type === "localMemoryRead") {
      return success(
        localResult({
          revision: "rev-1",
          lessons: ["Run migrations", "Check env"],
          summary: "Deploy checklist summary",
        }),
      );
    }
    return success(result(localMemoryStatus));
  });
  const container = document.createElement("div");
  container.style.width = "320px";
  await using screen = await render(
    withInspector(<OmpMemoryInspector environmentId={environmentId} threadId={threadId} />),
    { container },
  );
  await expect.element(screen.getByText("Backend: local")).toBeVisible();
  await expect.element(screen.getByText("Local memory")).toBeVisible();
  await expect.element(screen.getByText("Memory summary")).toBeVisible();
  await expect.element(screen.getByText("Deploy checklist summary")).toBeVisible();
  await expect.element(screen.getByText("Run migrations")).toBeVisible();
  await expect.element(screen.getByText("Check env")).toBeVisible();
  expect(
    screen.getByText("Search is not available for this memory backend.").elements(),
  ).toHaveLength(0);
  expect(actionsSent().filter((action) => action.type === "localMemoryRead")).toHaveLength(1);
  expect(actionsSent().some((action) => action.type === "memorySearch")).toBe(false);

  const search = screen.getByRole("textbox", { name: "Search local memory" });
  await search.fill("migrations");
  await expect.element(screen.getByText("Run migrations")).toBeVisible();
  expect(screen.getByText("Check env").elements()).toHaveLength(0);
  expect(screen.getByText("Deploy checklist summary").elements()).toHaveLength(0);
  await search.fill("deploy");
  await expect.element(screen.getByText("Deploy checklist summary")).toBeVisible();
  expect(screen.getByText("Run migrations").elements()).toHaveLength(0);
  expect(screen.getByText("Check env").elements()).toHaveLength(0);
  await search.fill("nothing matches");
  await expect.element(screen.getByText("No matching local memories.")).toBeVisible();
  expect(screen.getByText("Deploy checklist summary").elements()).toHaveLength(0);
  expect(actionsSent().some((action) => action.type === "memorySearch")).toBe(false);
  expect(container.scrollWidth).toBeLessThanOrEqual(container.clientWidth + 1);
});

it("reloads local lessons after saving a new lesson with memorySave", async () => {
  using _control = controlScope();
  using _session = sessionScope(true);
  let reads = 0;
  state.ompControl.mockImplementation(async (value) => {
    const action = value.input.action;
    if (action.type === "localMemoryRead") {
      reads += 1;
      return success(
        localResult({
          revision: reads === 1 ? "rev-1" : "rev-2",
          lessons:
            reads === 1 ? ["Existing lesson"] : ["Existing lesson", "Remember to rotate keys"],
          summary: "Summary",
        }),
      );
    }
    if (action.type === "memorySave") {
      return success(result({ ...localMemoryStatus, stored: 1, queued: false }));
    }
    return success(result(localMemoryStatus));
  });
  await using screen = await render(
    withInspector(<OmpMemoryInspector environmentId={environmentId} threadId={threadId} />),
  );
  await expect.element(screen.getByText("Existing lesson")).toBeVisible();
  await screen.getByRole("textbox", { name: "Memory to save" }).fill("Remember to rotate keys");
  await screen.getByRole("button", { name: "Save to memory" }).click();
  await expect.element(screen.getByText("Saved 1 memory.")).toBeVisible();
  await expect.element(screen.getByText("Remember to rotate keys")).toBeVisible();
  expect(reads).toBe(2);
  expect(actionsSent().filter((action) => action.type === "localMemoryRead")).toHaveLength(2);
  expect(state.ompControl).toHaveBeenCalledWith(
    sent({ type: "memorySave", content: "Remember to rotate keys" }),
  );
});

it("edits a lesson and removes another only after confirmation", async () => {
  using _control = controlScope();
  using _session = sessionScope(true);
  let snapshot: LocalMemorySnapshot = {
    revision: "rev-1",
    lessons: ["First lesson", "Second lesson"],
    summary: "Summary",
  };
  state.ompControl.mockImplementation(async (value) => {
    const action = value.input.action;
    if (action.type === "localMemoryRead") return success(localResult(snapshot));
    if (action.type === "localMemoryEdit") {
      const content = action.content;
      if (content === null) {
        snapshot = {
          revision: "rev-3",
          lessons: snapshot.lessons.filter((_, index) => index !== action.index),
          ...(snapshot.summary !== undefined ? { summary: snapshot.summary } : {}),
        };
      } else {
        snapshot = {
          revision: "rev-2",
          lessons: snapshot.lessons.map((lesson, index) =>
            index === action.index ? content : lesson,
          ),
          ...(snapshot.summary !== undefined ? { summary: snapshot.summary } : {}),
        };
      }
      return success(localResult(snapshot));
    }
    return success(result(localMemoryStatus));
  });
  await using screen = await render(
    withInspector(<OmpMemoryInspector environmentId={environmentId} threadId={threadId} />),
  );
  await expect.element(screen.getByText("First lesson")).toBeVisible();
  await screen.getByRole("button", { name: "Edit lesson 1" }).click();
  const editBox = screen.getByRole("textbox", { name: "Edit lesson" });
  await expect.element(editBox).toHaveValue("First lesson");
  await editBox.fill("First lesson edited");
  await screen.getByRole("button", { name: "Save lesson" }).click();
  await expect.element(screen.getByText("First lesson edited")).toBeVisible();
  await expect.element(screen.getByText("Lesson updated.")).toBeVisible();
  expect(state.ompControl).toHaveBeenCalledWith(
    sent({
      type: "localMemoryEdit",
      revision: "rev-1",
      index: 0,
      content: "First lesson edited",
    }),
  );

  await screen.getByRole("button", { name: "Remove lesson 2" }).click();
  await expect.element(screen.getByText("Remove this lesson?")).toBeVisible();
  expect(actionsSent().filter((action) => action.type === "localMemoryEdit")).toHaveLength(1);
  await expect.element(screen.getByText("Second lesson")).toBeVisible();
  await screen.getByRole("button", { name: "Cancel" }).click();
  expect(screen.getByText("Remove this lesson?").elements()).toHaveLength(0);
  await screen.getByRole("button", { name: "Remove lesson 2" }).click();
  await screen.getByRole("button", { name: "Confirm remove" }).click();
  await expect.element(screen.getByText("Lesson removed.")).toBeVisible();
  expect(screen.getByText("Second lesson").elements()).toHaveLength(0);
  expect(state.ompControl).toHaveBeenCalledWith(
    sent({ type: "localMemoryEdit", revision: "rev-2", index: 1, content: null }),
  );
});

it("keeps stale lesson edits, refreshes the revision explicitly, and never overwrites automatically", async () => {
  using _control = controlScope();
  using _session = sessionScope(true);
  using writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  let revision = "rev-1";
  let lessons = ["Lesson A"];
  state.ompControl.mockImplementation(async (value) => {
    const action = value.input.action;
    if (action.type === "localMemoryRead") {
      return success(
        localResult({
          revision,
          lessons,
          summary: "Summary",
        }),
      );
    }
    if (action.type === "localMemoryEdit") {
      if (action.revision !== revision) {
        return failure("Local memory changed since it was loaded. Reload and try again.");
      }
      const content = action.content;
      revision = "rev-3";
      lessons =
        content === null
          ? lessons.filter((_, index) => index !== action.index)
          : lessons.map((lesson, index) => (index === action.index ? content : lesson));
      return success(localResult({ revision, lessons, summary: "Summary" }));
    }
    return success(result(localMemoryStatus));
  });
  await using screen = await render(
    withInspector(<OmpMemoryInspector environmentId={environmentId} threadId={threadId} />),
  );
  await expect.element(screen.getByText("Lesson A")).toBeVisible();
  await screen.getByRole("button", { name: "Edit lesson 1" }).click();
  const editBox = screen.getByRole("textbox", { name: "Edit lesson" });
  await editBox.fill("My unsaved edit");

  revision = "rev-2";
  lessons = ["Lesson from elsewhere"];
  await screen.getByRole("button", { name: "Save lesson" }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Local memory changed since it was loaded. Reload and try again.");
  expect(actionsSent().filter((action) => action.type === "localMemoryEdit")).toEqual([
    { type: "localMemoryEdit", revision: "rev-1", index: 0, content: "My unsaved edit" },
  ]);
  await expect.element(editBox).toHaveValue("My unsaved edit");
  expect(screen.getByText("Lesson from elsewhere").elements()).toHaveLength(0);

  await screen.getByRole("button", { name: "Refresh lessons" }).click();
  await expect.element(screen.getByText("Lesson from elsewhere")).toBeVisible();
  expect(actionsSent().filter((action) => action.type === "localMemoryEdit")).toHaveLength(1);
  const staleDraft = screen.getByRole("textbox", { name: "Unsaved lesson draft" });
  await expect.element(staleDraft).toHaveValue("My unsaved edit");
  expect(screen.getByRole("textbox", { name: "Edit lesson" }).elements()).toHaveLength(0);
  expect(screen.getByRole("button", { name: "Save lesson" }).elements()).toHaveLength(0);
  await screen.getByRole("button", { name: "Copy draft" }).click();
  expect(writeText).toHaveBeenCalledWith("My unsaved edit");
  expect(actionsSent().filter((action) => action.type === "localMemoryEdit")).toHaveLength(1);

  await screen.getByRole("button", { name: "Edit lesson 1" }).click();
  const newEditBox = screen.getByRole("textbox", { name: "Edit lesson" });
  await expect.element(newEditBox).toHaveValue("Lesson from elsewhere");
  await newEditBox.fill("My unsaved edit");
  await screen.getByRole("button", { name: "Save lesson" }).click();
  await expect.element(screen.getByText("Lesson updated.")).toBeVisible();
  expect(actionsSent().filter((action) => action.type === "localMemoryEdit")).toEqual([
    { type: "localMemoryEdit", revision: "rev-1", index: 0, content: "My unsaved edit" },
    { type: "localMemoryEdit", revision: "rev-2", index: 0, content: "My unsaved edit" },
  ]);
});

it("rebinds an edited draft after refresh only to the same unique lesson", async () => {
  using _control = controlScope();
  using _session = sessionScope(true);
  let snapshot: LocalMemorySnapshot = {
    revision: "rev-1",
    lessons: ["Lesson A", "Lesson B"],
    summary: "Summary",
  };
  state.ompControl.mockImplementation(async (value) => {
    const action = value.input.action;
    if (action.type === "localMemoryRead") return success(localResult(snapshot));
    if (action.type === "localMemoryEdit") {
      if (action.revision !== snapshot.revision) return failure("Stale revision");
      const content = action.content;
      snapshot = {
        revision: "rev-3",
        lessons:
          content === null
            ? snapshot.lessons.filter((_, index) => index !== action.index)
            : snapshot.lessons.map((lesson, index) => (index === action.index ? content : lesson)),
        summary: "Summary",
      };
      return success(localResult(snapshot));
    }
    return success(result(localMemoryStatus));
  });
  await using screen = await render(
    withInspector(<OmpMemoryInspector environmentId={environmentId} threadId={threadId} />),
  );
  await expect.element(screen.getByText("Lesson B")).toBeVisible();
  await screen.getByRole("button", { name: "Edit lesson 2" }).click();
  const editBox = screen.getByRole("textbox", { name: "Edit lesson" });
  await editBox.fill("Updated lesson B");

  snapshot = {
    revision: "rev-2",
    lessons: ["New prepended lesson", "Lesson A", "Lesson B"],
    summary: "Summary",
  };
  await screen.getByRole("button", { name: "Refresh lessons" }).click();
  await expect.element(screen.getByText("New prepended lesson")).toBeVisible();
  await expect
    .element(screen.getByRole("textbox", { name: "Edit lesson" }))
    .toHaveValue("Updated lesson B");
  expect(screen.getByRole("textbox", { name: "Unsaved lesson draft" }).elements()).toHaveLength(0);
  await expect.element(screen.getByRole("button", { name: "Save lesson" })).toBeEnabled();
  await screen.getByRole("button", { name: "Save lesson" }).click();
  await expect.element(screen.getByText("Lesson updated.")).toBeVisible();
  expect(actionsSent().filter((action) => action.type === "localMemoryEdit")).toEqual([
    { type: "localMemoryEdit", revision: "rev-2", index: 2, content: "Updated lesson B" },
  ]);
  await expect.element(screen.getByText("Lesson A")).toBeVisible();
  await expect.element(screen.getByText("Updated lesson B")).toBeVisible();
});

it("detaches an edited draft when refresh leaves duplicate original lessons", async () => {
  using _control = controlScope();
  using _session = sessionScope(true);
  let snapshot: LocalMemorySnapshot = {
    revision: "rev-1",
    lessons: ["Lesson A", "Lesson B"],
    summary: "Summary",
  };
  state.ompControl.mockImplementation(async (value) => {
    const action = value.input.action;
    if (action.type === "localMemoryRead") return success(localResult(snapshot));
    return success(result(localMemoryStatus));
  });
  await using screen = await render(
    withInspector(<OmpMemoryInspector environmentId={environmentId} threadId={threadId} />),
  );
  await expect.element(screen.getByText("Lesson B")).toBeVisible();
  await screen.getByRole("button", { name: "Edit lesson 2" }).click();
  await screen.getByRole("textbox", { name: "Edit lesson" }).fill("Draft for B");

  snapshot = {
    revision: "rev-2",
    lessons: ["Lesson B", "Lesson A", "Lesson B"],
    summary: "Summary",
  };
  await screen.getByRole("button", { name: "Refresh lessons" }).click();
  await expect.element(screen.getByText("Lesson A")).toBeVisible();
  await expect
    .element(screen.getByRole("textbox", { name: "Unsaved lesson draft" }))
    .toHaveValue("Draft for B");
  expect(screen.getByRole("textbox", { name: "Edit lesson" }).elements()).toHaveLength(0);
  expect(screen.getByRole("button", { name: "Save lesson" }).elements()).toHaveLength(0);
  expect(actionsSent().filter((action) => action.type === "localMemoryEdit")).toHaveLength(0);
});

it("keeps local lessons readable but hides write controls without Full access", async () => {
  using _control = controlScope();
  using _session = sessionScope(true);
  state.turn.fullAccess = false;
  state.ompControl.mockImplementation(async (value) => {
    const action = value.input.action;
    if (action.type === "localMemoryRead") {
      return success(
        localResult({
          revision: "rev-1",
          lessons: ["Run migrations"],
          summary: "Summary",
        }),
      );
    }
    return success(result(localMemoryStatus));
  });
  await using screen = await render(
    withInspector(<OmpMemoryInspector environmentId={environmentId} threadId={threadId} />),
  );
  await expect.element(screen.getByText("Run migrations")).toBeVisible();
  await expect.element(screen.getByText("Memory summary")).toBeVisible();
  expect(screen.getByRole("button", { name: "Edit lesson 1" }).elements()).toHaveLength(0);
  expect(screen.getByRole("button", { name: "Remove lesson 1" }).elements()).toHaveLength(0);
  await expect
    .element(
      screen.getByText(
        "Switch to Full access with the Default interaction mode to edit or remove lessons.",
      ),
    )
    .toBeVisible();
});

it("hides local lesson write controls when local memory is not writable", async () => {
  using _control = controlScope();
  using _session = sessionScope(true);
  state.ompControl.mockImplementation(async (value) => {
    const action = value.input.action;
    if (action.type === "localMemoryRead") {
      return success(
        localResult({
          revision: "rev-1",
          lessons: ["Run migrations"],
        }),
      );
    }
    return success(result({ ...localMemoryStatus, writable: false }));
  });
  await using screen = await render(
    withInspector(<OmpMemoryInspector environmentId={environmentId} threadId={threadId} />),
  );
  await expect.element(screen.getByText("Run migrations")).toBeVisible();
  await expect.element(screen.getByText("Local memory is read-only.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Edit lesson 1" }).elements()).toHaveLength(0);
  expect(screen.getByRole("button", { name: "Remove lesson 1" }).elements()).toHaveLength(0);
});

it("does not read or expose local lessons without provider management permission", async () => {
  using _control = controlScope();
  using _session = sessionScope(false);
  state.ompControl.mockImplementation(async (value) => {
    if (value.input.action.type === "memoryStatus") return success(result(localMemoryStatus));
    return failure("Local memory should not be read.");
  });
  await using screen = await render(
    withInspector(<OmpMemoryInspector environmentId={environmentId} threadId={threadId} />),
  );
  await expect
    .element(screen.getByText("Local memory requires provider management permission."))
    .toBeVisible();
  expect(screen.getByText("Memory summary").elements()).toHaveLength(0);
  expect(screen.getByText("Lessons").elements()).toHaveLength(0);
  expect(actionsSent().some((action) => action.type === "localMemoryRead")).toBe(false);
});

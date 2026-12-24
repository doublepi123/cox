import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentThreadStructure } from "@t3tools/client-runtime/state/models";
import type { OmoDagGraphNode, OmoDagRun } from "@t3tools/client-runtime/state/omoDag";
import {
  EnvironmentId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2Subagent,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { act, render } from "../../../test/render";
import { setLanguagePreference } from "../../i18n";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { LANGUAGE_STORAGE_KEY, parseLanguagePreference } from "../../i18n/language";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadDetails } from "../../state/threads";
import { OmoDagTaskActions } from "./OmoDagTaskActions";
import { ThreadActionTurnContext, type ThreadActionTurn } from "./useThreadActionTurn";

const environmentId = EnvironmentId.make("env");
const parentThreadId = ThreadId.make("parent");
const providerInstanceId = ProviderInstanceId.make("omo-native");
const otherProviderInstanceId = ProviderInstanceId.make("other-provider");
const driver = ProviderDriverKind.make("omo");
const taskObjective =
  "Failure retry & historical actions: make task retries explicit, editable, and separate from the original worker.";
const workpoolPrompt = [
  '<workpool pool="OmoDeepIntegration" batch="OmoDeepIntegration-17-b1">',
  "You are a worker in pool `OmoDeepIntegration`. Complete every item below in order.",
  "After EACH item, call `yield` once as `{ key, data }` or `{ key, error }`:",
  "- `key`: its 1-based number.",
  "- `data`: its self-contained outcome/evidence value.",
  "## Item 1",
  taskObjective,
  "</workpool>",
].join("\n");

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

type NodeOverrides = Omit<Partial<OmoDagGraphNode>, "lastError"> & {
  readonly lastError?: OmoDagGraphNode["lastError"] | null;
};

function makeNode(overrides: NodeOverrides = {}): OmoDagGraphNode {
  const {
    lastError = { code: "native_failed", message: "Raw native error\n/path/to/file.ts:9" },
    ...rest
  } = overrides;
  return {
    id: "audit-node",
    label: "Audit",
    prompt: "Audit the result",
    state: "failed",
    attempt: 4,
    taskId: "task-audit",
    ...(lastError === null ? {} : { lastError }),
    ...rest,
  };
}

function makeRun(
  overrides: Partial<OmoDagRun> = {},
  node: OmoDagGraphNode = makeNode(),
): OmoDagRun {
  return {
    schemaVersion: 1,
    runId: "run-1",
    parentSessionId: "native-parent",
    generation: 3,
    lastSeq: 18,
    name: "Mass ULW implementation",
    status: "running",
    createdAt: 100,
    updatedAt: 500,
    id: "coordinator:run-1",
    coordinatorId: NodeId.make("coordinator"),
    parentThreadId,
    providerInstanceId,
    driver,
    nodes: [node],
    edges: [],
    waves: [{ index: 0, nodeIds: [node.id] }],
    criticalPath: [node.id],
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

function makeStructure(
  threadId: ThreadId,
  options: {
    readonly providerInstanceId?: ProviderInstanceId;
    readonly branch?: string | null;
    readonly subagents?: ReadonlyArray<OrchestrationV2Subagent>;
  } = {},
): EnvironmentThreadStructure {
  const fixture = makeThreadProjectionFixture();
  const threadProviderInstanceId = options.providerInstanceId ?? providerInstanceId;
  return {
    environmentId,
    projection: {
      ...fixture,
      thread: {
        ...fixture.thread,
        id: threadId,
        providerInstanceId: threadProviderInstanceId,
        modelSelection: { instanceId: threadProviderInstanceId, model: "omo/model" },
        branch: options.branch === undefined ? "main" : options.branch,
        worktreePath: null,
        deletedAt: null,
        archivedAt: null,
        lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
      },
      subagents: options.subagents ?? [],
    },
  };
}

function threadScope(structures: ReadonlyArray<EnvironmentThreadStructure>) {
  const byKey = new Map(
    structures.map((structure) => [
      `${structure.environmentId}:${structure.projection.thread.id}`,
      structure,
    ]),
  );
  const spy = vi
    .spyOn(environmentThreadDetails, "quietThreadAtom")
    .mockImplementation((ref: ScopedThreadRef) =>
      Atom.make(byKey.get(`${ref.environmentId}:${ref.threadId}`) ?? null),
    );
  return {
    [Symbol.dispose]() {
      spy.mockRestore();
    },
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

function actionsUi(run: OmoDagRun, node: OmoDagGraphNode, turn: ThreadActionTurn) {
  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <ThreadActionTurnContext.Provider value={turn}>
        <OmoDagTaskActions environmentId={environmentId} run={run} node={node} />
      </ThreadActionTurnContext.Provider>
    </RegistryContext.Provider>
  );
}

it("copies sanitized task and diagnostic context and starts an explicitly confirmed separate retry", async () => {
  using _language = languageScope();
  const node = makeNode({ prompt: workpoolPrompt, attempt: 4 });
  const run = makeRun({}, node);
  const start = vi.fn<ThreadActionTurn["start"]>(async () => true);
  const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  using _write = writeText;
  await using screen = await render(actionsUi(run, node, makeTurn(start)));

  await expect.element(screen.getByRole("heading", { name: "Task actions" })).toBeVisible();
  await expect
    .element(
      screen.getByText(
        "This starts a separate new turn in the parent thread. It does not retry the original worker, pool item, or native task.",
      ),
    )
    .toBeVisible();
  const promptValue =
    screen.container.querySelector<HTMLTextAreaElement>("[data-omo-dag-task-prompt]")?.value ?? "";
  expect(promptValue).toContain(taskObjective);
  expect(promptValue).toContain("Raw native error");
  expect(promptValue).toContain("Attempt: 4");
  expect(promptValue).not.toContain("<workpool");
  expect(promptValue).not.toContain("OmoDeepIntegration");
  expect(promptValue).not.toContain("After EACH item");
  expect(start).not.toHaveBeenCalled();
  expect(writeText).not.toHaveBeenCalled();

  await screen.getByRole("button", { name: "Copy original assignment" }).click();
  await expect.element(screen.getByText("Copied original assignment.")).toBeVisible();
  expect(writeText).toHaveBeenCalledWith(taskObjective);

  await screen.getByRole("button", { name: "Copy failure summary" }).click();
  await expect.element(screen.getByText("Copied failure summary.")).toBeVisible();
  const copiedSummary = String(writeText.mock.calls.at(-1)?.[0]);
  expect(copiedSummary).toContain("Run: Mass ULW implementation (run-1)");
  expect(copiedSummary).toContain("Node: Audit (audit-node)");
  expect(copiedSummary).toContain("State: failed");
  expect(copiedSummary).toContain("Attempt: 4");
  expect(copiedSummary).toContain("Provider instance: omo-native");
  expect(copiedSummary).toContain("Error (native_failed): Raw native error");
  expect(start).not.toHaveBeenCalled();

  const retry = screen.getByRole("button", { name: "Retry failed task" });
  await expect.element(retry).toBeDisabled();
  const confirm = screen.getByRole("checkbox", { name: "Confirm separate new turn" });
  await confirm.click();
  await expect.element(confirm).toBeChecked();
  await expect.element(retry).toBeEnabled();
  await retry.click();
  await expect.element(screen.getByText("Started a separate new turn.")).toBeVisible();
  expect(start).toHaveBeenCalledTimes(1);
  const sent = start.mock.calls[0]?.[0];
  expect(sent).toContain(taskObjective);
  expect(sent).toContain("Raw native error");
  expect(sent).not.toContain("<workpool");
  expect(sent).not.toContain("OmoDeepIntegration");
  await expect.element(confirm).not.toBeChecked();
});

it("offers rerun labels for completed and cancelled nodes and no retry for skipped nodes", async () => {
  using _language = languageScope();
  const start = vi.fn<ThreadActionTurn["start"]>(async () => true);
  const turn = makeTurn(start);
  const completed = makeNode({
    state: "completed",
    prompt: "Ship the release notes.",
    attempt: 1,
    lastError: null,
  });
  await using screen = await render(actionsUi(makeRun({}, completed), completed, turn));
  await expect.element(screen.getByRole("button", { name: "Rerun completed task" })).toBeVisible();
  await expect
    .element(screen.getByRole("textbox", { name: "New turn prompt" }))
    .toHaveValue("Ship the release notes.");

  const cancelled = makeNode({
    state: "cancelled",
    prompt: "Cancel the cleanup.",
    attempt: 2,
    lastError: null,
  });
  await screen.rerender(actionsUi(makeRun({}, cancelled), cancelled, turn));
  await expect.element(screen.getByRole("button", { name: "Rerun cancelled task" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Rerun completed task" }).elements()).toHaveLength(0);

  const skipped = makeNode({
    state: "skipped",
    prompt: "Skip this step.",
    attempt: 1,
    lastError: null,
  });
  await screen.rerender(actionsUi(makeRun({}, skipped), skipped, turn));
  await expect
    .element(screen.getByText("Skipped tasks cannot be retried from here."))
    .toBeVisible();
  expect(screen.getByRole("button", { name: "Rerun completed task" }).elements()).toHaveLength(0);
  expect(screen.getByRole("button", { name: "Retry failed task" }).elements()).toHaveLength(0);
  expect(screen.getByRole("textbox", { name: "New turn prompt" }).elements()).toHaveLength(0);
  expect(start).not.toHaveBeenCalled();
});

it("guards running nodes from retry actions", async () => {
  using _language = languageScope();
  const running = makeNode({
    state: "running",
    prompt: "Still working.",
    lastError: null,
  });
  const start = vi.fn<ThreadActionTurn["start"]>(async () => true);
  await using screen = await render(actionsUi(makeRun({}, running), running, makeTurn(start)));
  await expect
    .element(screen.getByText("This task is running. Retry is available after it finishes."))
    .toBeVisible();
  expect(screen.getByRole("button").elements()).toHaveLength(0);
  expect(start).not.toHaveBeenCalled();
});

it("guards missing and truncated task text and lets a person supply a replacement task", async () => {
  using _language = languageScope();
  const start = vi.fn<ThreadActionTurn["start"]>(async () => true);
  const missing = makeNode({ prompt: "   " });
  await using screen = await render(actionsUi(makeRun({}, missing), missing, makeTurn(start)));
  const prompt = screen.getByRole("textbox", { name: "New turn prompt" });
  await expect.element(prompt).toHaveValue("");
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent(
      "The original task text is missing. Enter the task before starting a new turn.",
    );
  await expect
    .element(screen.getByRole("button", { name: "Copy original assignment" }))
    .toBeDisabled();
  const confirm = screen.getByRole("checkbox", { name: "Confirm separate new turn" });
  await confirm.click();
  await expect.element(screen.getByRole("button", { name: "Retry failed task" })).toBeDisabled();

  const truncated = makeNode({ prompt: "Incomplete original task…" });
  await screen.rerender(actionsUi(makeRun({}, truncated), truncated, makeTurn(start)));
  await expect.element(screen.getByRole("textbox", { name: "New turn prompt" })).toHaveValue("");
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent(
      "The original task text is truncated. Enter the complete task before starting a new turn.",
    );
  await expect
    .element(screen.getByRole("button", { name: "Copy original assignment" }))
    .toBeDisabled();
  await screen.getByRole("checkbox", { name: "Confirm separate new turn" }).click();
  await expect.element(screen.getByRole("button", { name: "Retry failed task" })).toBeDisabled();
  await screen
    .getByRole("textbox", { name: "New turn prompt" })
    .fill("Complete the replaced task carefully.");
  await screen.getByRole("checkbox", { name: "Confirm separate new turn" }).click();
  await screen.getByRole("button", { name: "Retry failed task" }).click();
  await expect.element(screen.getByText("Started a separate new turn.")).toBeVisible();
  expect(start).toHaveBeenCalledWith("Complete the replaced task carefully.");
});

it("guards slash commands, shell commands, and internal workpool markup", async () => {
  using _language = languageScope();
  const start = vi.fn<ThreadActionTurn["start"]>(async () => true);
  const node = makeNode();
  await using screen = await render(actionsUi(makeRun({}, node), node, makeTurn(start)));
  await screen.getByRole("checkbox", { name: "Confirm separate new turn" }).click();
  const prompt = screen.getByRole("textbox", { name: "New turn prompt" });
  const retry = screen.getByRole("button", { name: "Retry failed task" });

  await prompt.fill("/guided-goal ship the audit");
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent(
      "This prompt would run a slash command or shell command. Describe the task instead.",
    );
  await expect.element(retry).toBeDisabled();
  expect(start).not.toHaveBeenCalled();

  await prompt.fill("!rm -rf /tmp/audit-output");
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent(
      "This prompt would run a slash command or shell command. Describe the task instead.",
    );
  await expect.element(retry).toBeDisabled();
  expect(start).not.toHaveBeenCalled();

  await prompt.fill('<workpool pool="Internal">\n## Item 1\nRun the audit\n</workpool>');
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Remove internal workpool markup before starting a new turn.");
  await expect.element(retry).toBeDisabled();
  expect(start).not.toHaveBeenCalled();

  await prompt.fill("Review the audit findings and report the failures.");
  await screen.getByRole("checkbox", { name: "Confirm separate new turn" }).click();
  await expect.element(retry).toBeEnabled();
  await retry.click();
  await expect.element(screen.getByText("Started a separate new turn.")).toBeVisible();
  expect(start).toHaveBeenCalledTimes(1);
  expect(start).toHaveBeenCalledWith("Review the audit findings and report the failures.");
});

it("blocks retries while the original provider differs", async () => {
  using _language = languageScope();
  using _providerThreads = threadScope([
    makeStructure(parentThreadId, { providerInstanceId: otherProviderInstanceId }),
  ]);
  const start = vi.fn<ThreadActionTurn["start"]>(async () => true);
  const node = makeNode();
  await using screen = await render(actionsUi(makeRun({}, node), node, makeTurn(start)));
  await screen.getByRole("checkbox", { name: "Confirm separate new turn" }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent(
      "This task's original context used a different provider (omo-native). Start a new turn from a thread on that provider.",
    );
  await expect.element(screen.getByRole("button", { name: "Retry failed task" })).toBeDisabled();
  expect(start).not.toHaveBeenCalled();
});

it("clears approval when the retry draft is edited after confirming", async () => {
  using _language = languageScope();
  const start = vi.fn<ThreadActionTurn["start"]>(async () => true);
  const node = makeNode();
  await using screen = await render(actionsUi(makeRun({}, node), node, makeTurn(start)));
  const confirm = screen.getByRole("checkbox", { name: "Confirm separate new turn" });
  const retry = screen.getByRole("button", { name: "Retry failed task" });
  await confirm.click();
  await expect.element(confirm).toBeChecked();
  await expect.element(retry).toBeEnabled();
  await screen.getByRole("textbox", { name: "New turn prompt" }).fill("Audit the revised result");
  await expect.element(confirm).not.toBeChecked();
  await expect.element(retry).toBeDisabled();
  expect(start).not.toHaveBeenCalled();
});

it("blocks retries while the original branch differs", async () => {
  using _language = languageScope();
  const childThreadId = ThreadId.make("child-audit");
  using _threads = threadScope([
    makeStructure(parentThreadId, { branch: "main" }),
    makeStructure(childThreadId, { branch: "feature" }),
  ]);
  const start = vi.fn<ThreadActionTurn["start"]>(async () => true);
  const node = makeNode({ childThreadId });
  await using screen = await render(actionsUi(makeRun({}, node), node, makeTurn(start)));
  await expect.element(screen.getByRole("link", { name: "Open task transcript" })).toBeVisible();
  await screen.getByRole("checkbox", { name: "Confirm separate new turn" }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent(
      "This task's original context used a different branch. Switch to its branch before starting a new turn.",
    );
  await expect.element(screen.getByRole("button", { name: "Retry failed task" })).toBeDisabled();
  expect(start).not.toHaveBeenCalled();
});

it("opens a historic node transcript when the parent detail records a child thread", async () => {
  using _language = languageScope();
  const start = vi.fn<ThreadActionTurn["start"]>(async () => true);
  const childThreadId = ThreadId.make("child-audit");
  const subagent = {
    id: NodeId.make("subagent-audit"),
    threadId: parentThreadId,
    driver,
    providerInstanceId,
    nativeTaskRef: { driver, nativeId: "task-audit", strength: "strong" },
    childThreadId,
  } as unknown as OrchestrationV2Subagent;
  const node = makeNode();
  using _threads = threadScope([
    makeStructure(parentThreadId, { subagents: [subagent] }),
    makeStructure(childThreadId),
  ]);
  await using screen = await render(actionsUi(makeRun({}, node), node, makeTurn(start)));
  const link = screen.getByRole("link", { name: "Open task transcript" });
  await expect.element(link).toBeVisible();
  await expect.element(link).toHaveAttribute("href", "/env/child-audit");
  expect(start).not.toHaveBeenCalled();
});

it("blocks duplicate sends while a new turn is being started", async () => {
  using _language = languageScope();
  const node = makeNode();
  const pending = deferred<boolean>();
  const start = vi.fn<ThreadActionTurn["start"]>(() => pending.promise);
  await using screen = await render(actionsUi(makeRun({}, node), node, makeTurn(start)));
  await screen.getByRole("checkbox", { name: "Confirm separate new turn" }).click();
  const button = screen.container.querySelector<HTMLButtonElement>("[data-omo-dag-task-start]");
  if (button === null) throw new Error("Missing retry button");
  await act(() => {
    button.click();
    button.click();
  });
  const starting = screen.getByRole("button", { name: "Starting new turn…" });
  await expect.element(starting).toBeDisabled();
  expect(start).toHaveBeenCalledTimes(1);
  await act(async () => {
    pending.resolve(true);
    await pending.promise;
  });
  await expect.element(screen.getByText("Started a separate new turn.")).toBeVisible();
  expect(start).toHaveBeenCalledTimes(1);
});

it("shows the thread start error when a new turn cannot start", async () => {
  using _language = languageScope();
  const node = makeNode();
  const start = vi.fn<ThreadActionTurn["start"]>(async () => true);
  await using screen = await render(
    actionsUi(
      makeRun({}, node),
      node,
      makeTurn(start, { canStart: false, error: "This thread is archived." }),
    ),
  );
  await screen.getByRole("checkbox", { name: "Confirm separate new turn" }).click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("This thread is archived.");
  await expect.element(screen.getByRole("button", { name: "Retry failed task" })).toBeDisabled();
  expect(start).not.toHaveBeenCalled();
});

import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  KnowledgeError,
  ProjectId,
  WS_METHODS,
  type AuthEnvironmentScope,
  type KnowledgeReadInput,
  type KnowledgeSnapshot,
  type KnowledgeWriteInput,
  type OrchestrationProjectShell,
  type WorkflowRun,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { GUEST_PAGE_PATH } from "~/guestPage";
import { AppAtomRegistryProvider, appAtomRegistry } from "~/rpc/atomRegistry";
import {
  answerRpc,
  ENVIRONMENT_ID,
  PROJECT_ID,
  threadWithHistory,
  type FakeThread,
} from "../../../test/workflowApp";
import { installFakeEnvironment } from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";
import { useKnowledgeRequest } from "../knowledge/knowledgeEvents";
import { formatReportJson } from "./workflowReport.logic";

const [{ WorkflowResultNote }, { environmentProjects }, { environmentSession }, { ToastProvider }] =
  await Promise.all([
    import("./WorkflowResultNote"),
    import("~/state/projects"),
    import("~/state/session"),
    import("~/components/ui/toast"),
  ]);

type ProjectFixture = Pick<OrchestrationProjectShell, "id" | "title" | "workspaceRoot"> & {
  readonly archivedAt?: string | null;
};

const PROJECT_DOCS = ProjectId.make("project-docs");
const PROJECT_ARCHIVED = ProjectId.make("project-archived");
const PROJECT_SCRATCH = ProjectId.make("project-scratch");
const SCRATCH_ROOT = "/workspace/scratch";
const ORIGIN_PROJECT: ProjectFixture = {
  id: PROJECT_ID,
  title: "Origin project",
  workspaceRoot: "/workspace/origin",
};
const DOCS_PROJECT: ProjectFixture = {
  id: PROJECT_DOCS,
  title: "Docs",
  workspaceRoot: "/workspace/docs",
};
const ARCHIVED_PROJECT: ProjectFixture = {
  id: PROJECT_ARCHIVED,
  title: "Archived project",
  workspaceRoot: "/workspace/archived",
  archivedAt: "2026-01-01T00:00:00.000Z",
};
const SCRATCH_PROJECT: ProjectFixture = {
  id: PROJECT_SCRATCH,
  title: "Scratch project",
  workspaceRoot: SCRATCH_ROOT,
};
const PROJECTS: ReadonlyArray<ProjectFixture> = [
  DOCS_PROJECT,
  ORIGIN_PROJECT,
  ARCHIVED_PROJECT,
  SCRATCH_PROJECT,
];
const SOLE_ELIGIBLE: ReadonlyArray<ProjectFixture> = [
  ORIGIN_PROJECT,
  ARCHIVED_PROJECT,
  SCRATCH_PROJECT,
];

function run(overrides: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    runId: "run-1",
    workflow: "release",
    version: 1,
    title: "Release 1.4",
    status: "completed",
    detail: null,
    result: { summary: "Shipped" },
    pauses: 0,
    retired: false,
    resumesAt: null,
    parentRunId: null,
    parentStep: null,
    startedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:01:00.000Z",
    endedAt: "2026-01-01T00:01:00.000Z",
    ...overrides,
  };
}

function snapshot(overrides: Partial<KnowledgeSnapshot> = {}): KnowledgeSnapshot {
  return {
    revision: "rev-1",
    entries: [],
    pins: [],
    memoryEnabled: false,
    repositoryEnabled: false,
    toolsEnabled: true,
    ...overrides,
  };
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

interface MountOptions {
  readonly run: WorkflowRun;
  readonly threadId?: string;
  readonly threads?: readonly FakeThread[];
  readonly permissions?: ReadonlyArray<AuthEnvironmentScope>;
  readonly guest?: boolean;
  readonly projects?: ReadonlyArray<ProjectFixture>;
  readonly scratchWorkspaceRoot?: string;
  readonly read: (input: KnowledgeReadInput) => Effect.Effect<KnowledgeSnapshot, KnowledgeError>;
  readonly write: (input: KnowledgeWriteInput) => Effect.Effect<KnowledgeSnapshot, KnowledgeError>;
}

async function mountResultNote(options: MountOptions) {
  appAtomRegistry.reset();
  const stack = new AsyncDisposableStack();
  stack.defer(() => {
    appAtomRegistry.reset();
    useKnowledgeRequest.setState({ request: null });
  });
  if (options.guest === true) {
    const url = window.location.href;
    const historyState = window.history.state;
    window.history.replaceState(historyState, "", GUEST_PAGE_PATH);
    stack.defer(() => window.history.replaceState(historyState, "", url));
  }
  stack.use(
    installFakeEnvironment(options.threads ?? [], {
      ...(options.permissions === undefined ? {} : { permissions: options.permissions }),
      ...(options.projects === undefined
        ? {}
        : { projects: options.projects, replaceProjects: true }),
      ...(options.scratchWorkspaceRoot === undefined
        ? {}
        : { scratchWorkspaceRoot: options.scratchWorkspaceRoot }),
    }),
  );
  stack.use(answerRpc(WS_METHODS.projectsKnowledgeRead, options.read));
  stack.use(answerRpc(WS_METHODS.projectsKnowledgeWrite, options.write));
  const renderResultNote = (run: WorkflowRun) => (
    <AppAtomRegistryProvider>
      <ToastProvider>
        <WorkflowResultNote
          environmentId={ENVIRONMENT_ID}
          run={run}
          {...(options.threadId === undefined ? {} : { threadId: options.threadId })}
        />
      </ToastProvider>
    </AppAtomRegistryProvider>
  );
  const screen = await render(renderResultNote(options.run));
  stack.use(screen);
  return {
    screen,
    rerender: (run: WorkflowRun) => screen.rerender(renderResultNote(run)),
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

const dialog = () => page.getByRole("dialog", { name: "Save as project note" });

async function sessionLoaded() {
  await expect
    .poll(() => appAtomRegistry.get(environmentSession.sessionStateAtom(ENVIRONMENT_ID))._tag)
    .toBe("Success");
}

describe("WorkflowResultNote", () => {
  it.each([
    {
      mode: "missing filesystem scopes",
      permissions: [AuthOrchestrationReadScope],
      guest: false,
    },
    {
      mode: "read-only filesystem",
      permissions: [
        AuthOrchestrationReadScope,
        AuthOrchestrationOperateScope,
        AuthFilesystemReadScope,
      ],
      guest: false,
    },
    {
      mode: "guest page",
      permissions: [
        AuthOrchestrationReadScope,
        AuthOrchestrationOperateScope,
        AuthFilesystemReadScope,
        AuthFilesystemWriteScope,
      ],
      guest: true,
    },
  ] as const)("hides save in $mode without reading project knowledge", async (scenario) => {
    let reads = 0;
    await using _app = await mountResultNote({
      run: run(),
      permissions: scenario.permissions,
      guest: scenario.guest,
      read: () => {
        reads += 1;
        return Effect.succeed(snapshot());
      },
      write: () => Effect.succeed(snapshot()),
    });
    if (!scenario.guest) await sessionLoaded();
    expect(
      page.getByRole("button", { name: "Save as project note", exact: true }),
    ).not.toBeInTheDocument();
    expect(page.getByRole("dialog", { name: "Save as project note" })).not.toBeInTheDocument();
    expect(reads).toBe(0);
  });

  it("shows no save action for a run without a result", async () => {
    let reads = 0;
    await using _app = await mountResultNote({
      run: run({ result: null }),
      read: () => {
        reads += 1;
        return Effect.succeed(snapshot());
      },
      write: () => Effect.succeed(snapshot()),
    });
    await sessionLoaded();
    expect(
      page.getByRole("button", { name: "Save as project note", exact: true }),
    ).not.toBeInTheDocument();
    expect(reads).toBe(0);
  });

  it("waits for an explicit destination and limits the chooser to eligible projects", async () => {
    const reads: ProjectId[] = [];
    const writes: KnowledgeWriteInput[] = [];
    const result = {
      verdict: "approve",
      summary: `Long finding ${"x".repeat(400)}`,
      nested: { rows: [1, 2, 3] },
    };
    await using app = await mountResultNote({
      run: run({ result }),
      projects: PROJECTS,
      scratchWorkspaceRoot: SCRATCH_ROOT,
      read: (input) => {
        reads.push(input.projectId);
        return Effect.succeed(snapshot({ revision: `${input.projectId}-rev` }));
      },
      write: (input) => {
        writes.push(input);
        return Effect.succeed(snapshot());
      },
    });
    const save = app.screen.getByRole("button", { name: "Save as project note", exact: true });
    await expect.element(save).toBeVisible();
    expect(reads).toEqual([]);
    expect(writes).toEqual([]);

    await save.click();
    const popup = dialog();
    await expect.element(popup).toBeVisible();
    await expect
      .element(
        popup.getByText("Choose where to save this result. Review the content before saving."),
      )
      .toBeVisible();
    await expect.element(popup.getByRole("textbox", { name: "Title" })).toHaveValue("Release 1.4");
    await expect
      .element(popup.getByRole("textbox", { name: "Content" }))
      .toHaveValue(formatReportJson(result));

    await expect
      .poll(() => appAtomRegistry.get(environmentProjects.projectsAtom).length)
      .toBe(PROJECTS.length);
    await expect
      .poll(
        () =>
          appAtomRegistry.get(
            environmentProjects.projectAtom({
              environmentId: ENVIRONMENT_ID,
              projectId: PROJECT_SCRATCH,
            }),
          )?.isScratch,
      )
      .toBe(true);
    const project = popup.getByRole("combobox", { name: "Project" });
    await expect.element(project).toBeEnabled();
    await expect.element(project).toHaveTextContent("Choose a project");
    expect(reads).toEqual([]);

    await userEvent.click(project);
    await expect.element(page.getByRole("option", { name: "Docs" })).toBeVisible();
    await expect.element(page.getByRole("option", { name: "Origin project" })).toBeVisible();
    expect(page.getByRole("option", { name: "Archived project" }).query()).toBeNull();
    expect(page.getByRole("option", { name: "Scratch project" }).query()).toBeNull();
    expect(reads).toEqual([]);

    await page.getByRole("option", { name: "Docs" }).click();
    await expect.element(project).toHaveTextContent("Docs");
    await expect.poll(() => reads).toEqual([PROJECT_DOCS]);
    await expect.element(popup.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
    expect(writes).toEqual([]);

    await popup.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect.element(popup).not.toBeInTheDocument();
    expect(writes).toEqual([]);
  });

  it("preselects the originating chat project, then saves the edited result to the chosen destination", async () => {
    const thread = threadWithHistory("result-note-thread", 0);
    const reads: ProjectId[] = [];
    const writes: KnowledgeWriteInput[] = [];
    const raw = "Raw workflow output\nSecond line";
    await using app = await mountResultNote({
      run: run({ result: raw }),
      threadId: thread.id,
      threads: [thread],
      projects: PROJECTS,
      scratchWorkspaceRoot: SCRATCH_ROOT,
      read: (input) => {
        reads.push(input.projectId);
        return Effect.succeed(snapshot({ revision: `${input.projectId}-rev` }));
      },
      write: (input) => {
        writes.push(input);
        return Effect.succeed(snapshot({ revision: "saved-rev" }));
      },
    });
    const save = app.screen.getByRole("button", { name: "Save as project note", exact: true });
    await expect.element(save).toBeVisible();
    expect(reads).toEqual([]);

    await save.click();
    const popup = dialog();
    const project = popup.getByRole("combobox", { name: "Project" });
    await expect.element(project).toHaveTextContent("Origin project");
    await expect.poll(() => reads).toEqual([PROJECT_ID]);
    await expect.element(popup.getByRole("textbox", { name: "Content" })).toHaveValue(raw);
    await expect.element(popup.getByRole("button", { name: "Save", exact: true })).toBeEnabled();

    await userEvent.click(project);
    await expect.element(page.getByRole("option", { name: "Docs" })).toBeVisible();
    await page.getByRole("option", { name: "Docs" }).click();
    await expect.element(project).toHaveTextContent("Docs");
    await expect.poll(() => reads).toEqual([PROJECT_ID, PROJECT_DOCS]);
    await expect.element(popup.getByRole("button", { name: "Save", exact: true })).toBeEnabled();

    await userEvent.fill(popup.getByRole("textbox", { name: "Title" }), "Release notes");
    await userEvent.fill(
      popup.getByRole("textbox", { name: "Content" }),
      "Edited result\nLine two",
    );
    expect(writes).toEqual([]);

    await popup.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => writes).toHaveLength(1);
    expect(writes[0]).toEqual({
      projectId: PROJECT_DOCS,
      revision: `${PROJECT_DOCS}-rev`,
      change: {
        type: "create",
        fields: { kind: "note", title: "Release notes", body: "Edited result\nLine two" },
      },
    });
    await expect.element(popup).not.toBeInTheDocument();
    await expect
      .element(page.getByText("Project note saved", { exact: true }).last())
      .toBeVisible();
    expect(useKnowledgeRequest.getState().request).toBeNull();
  });

  it("keeps the draft and retries against the refreshed revision after a failed write", async () => {
    const reads: ProjectId[] = [];
    const writes: KnowledgeWriteInput[] = [];
    const pending = deferred<KnowledgeSnapshot>();
    const longTitle = `Release ${"1".repeat(200)}`;
    await using app = await mountResultNote({
      run: run({ title: longTitle, result: "Original result" }),
      projects: SOLE_ELIGIBLE,
      scratchWorkspaceRoot: SCRATCH_ROOT,
      read: (input) => {
        reads.push(input.projectId);
        return Effect.succeed(
          snapshot({
            revision: reads.length === 1 ? "rev-1" : "rev-2",
            repositoryEnabled: reads.length > 1,
          }),
        );
      },
      write: (input) => {
        writes.push(input);
        if (writes.length === 1) {
          return Effect.tryPromise({
            try: () => pending.promise,
            catch: () => new KnowledgeError({ message: "Project knowledge changed." }),
          });
        }
        return Effect.succeed(snapshot({ revision: "rev-3", repositoryEnabled: true }));
      },
    });
    const save = app.screen.getByRole("button", { name: "Save as project note", exact: true });
    await expect.element(save).toBeVisible();
    await save.click();
    const popup = dialog();
    const project = popup.getByRole("combobox", { name: "Project" });
    await expect.element(project).toHaveTextContent("Origin project");
    await expect.poll(() => reads).toEqual([PROJECT_ID]);
    const title = popup.getByRole("textbox", { name: "Title" });
    const content = popup.getByRole("textbox", { name: "Content" });
    await expect.element(title).toHaveValue(longTitle.slice(0, 120));
    await expect
      .element(
        popup.getByText("Choose where to save this result. Review the content before saving."),
      )
      .toBeVisible();
    expect(
      popup
        .getByText("This note will be saved in the repository. Review the content before saving.")
        .query(),
    ).toBeNull();
    await expect.element(popup.getByRole("button", { name: "Save", exact: true })).toBeEnabled();

    await userEvent.fill(title, "Draft title");
    await userEvent.fill(content, "Draft body");
    await popup.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => writes).toHaveLength(1);
    const saving = popup.getByRole("button", { name: "Saving...", exact: true });
    await expect.element(saving).toBeVisible();
    await expect.element(saving).toBeDisabled();
    await expect.element(project).toBeDisabled();
    await expect.element(popup.getByRole("button", { name: "Cancel", exact: true })).toBeDisabled();
    expect(writes).toHaveLength(1);

    pending.reject(new Error("stale revision"));
    await expect
      .element(popup.getByRole("alert"))
      .toMatchTextContent(/Project knowledge changed\.|Could not save to project/);
    await expect.element(title).toHaveValue("Draft title");
    await expect.element(content).toHaveValue("Draft body");
    await expect
      .element(
        popup.getByText(
          "This note will be saved in the repository. Review the content before saving.",
        ),
      )
      .toBeVisible();
    await expect.element(popup.getByRole("button", { name: "Save", exact: true })).toBeEnabled();

    await popup.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => writes).toHaveLength(2);
    expect(writes[0]).toEqual({
      projectId: PROJECT_ID,
      revision: "rev-1",
      change: {
        type: "create",
        fields: { kind: "note", title: "Draft title", body: "Draft body" },
      },
    });
    expect(writes[1]).toEqual({
      projectId: PROJECT_ID,
      revision: "rev-2",
      change: {
        type: "create",
        fields: { kind: "note", title: "Draft title", body: "Draft body" },
      },
    });
    await expect.element(popup).not.toBeInTheDocument();
    await expect
      .element(page.getByText("Project note saved", { exact: true }).last())
      .toBeVisible();
  });

  it("discards an edited draft when the run changes before it is submitted", async () => {
    const writes: KnowledgeWriteInput[] = [];
    const first = run({ runId: "run-1", title: "Release 1.4", result: "First run result" });
    const second = run({ runId: "run-2", title: "Release 1.5", result: "Second run result" });
    await using app = await mountResultNote({
      run: first,
      projects: SOLE_ELIGIBLE,
      scratchWorkspaceRoot: SCRATCH_ROOT,
      read: (input) => Effect.succeed(snapshot({ revision: `${input.projectId}-rev` })),
      write: (input) => {
        writes.push(input);
        return Effect.succeed(snapshot());
      },
    });
    const save = app.screen.getByRole("button", { name: "Save as project note", exact: true });
    await expect.element(save).toBeVisible();
    await save.click();
    const popup = dialog();
    await expect.element(popup).toBeVisible();
    await expect.element(popup.getByRole("textbox", { name: "Title" })).toHaveValue("Release 1.4");
    await expect
      .element(popup.getByRole("textbox", { name: "Content" }))
      .toHaveValue("First run result");
    await userEvent.fill(popup.getByRole("textbox", { name: "Title" }), "Stale draft title");
    await userEvent.fill(popup.getByRole("textbox", { name: "Content" }), "Stale draft body");
    expect(writes).toEqual([]);

    await app.rerender(second);
    expect(writes).toEqual([]);
    if (dialog().query() === null) await save.click();
    const refreshed = dialog();
    await expect.element(refreshed).toBeVisible();
    await expect
      .element(refreshed.getByRole("textbox", { name: "Title" }))
      .toHaveValue("Release 1.5");
    await expect
      .element(refreshed.getByRole("textbox", { name: "Content" }))
      .toHaveValue("Second run result");
    expect(writes).toEqual([]);
  });
});

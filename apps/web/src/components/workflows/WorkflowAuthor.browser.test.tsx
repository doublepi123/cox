import {
  AuthOrchestrationReadScope,
  AuthTerminalReadScope,
  ORCHESTRATION_V2_WS_METHODS,
  ProviderDriverKind,
  ProviderInstanceId,
  ProjectId,
  ThreadId,
  WS_METHODS,
  WorkflowRequestError,
  type OrchestrationV2ThreadLaunchInput,
  type ServerProvider,
  type TaskRole,
  type WorkflowDefinitionFiles,
  type WorkflowProjectFile,
  type WorkflowStudioEntry,
  type WorkflowStudioInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { ENVIRONMENT_ID, answerRpc, openWorkflowApp } from "../../../test/workflowApp";
import { WORKFLOW_DSL_GUIDE } from "./workflowTemplates";

const { makeThreadProjectionFixture } = await import("../../test-fixtures");

const environmentId = ENVIRONMENT_ID;
const projectId = ProjectId.make("project-1");
const codexId = ProviderInstanceId.make("codex");
const claudeId = ProviderInstanceId.make("claude");
const projectOption = {
  id: projectId,
  title: "Cox app",
  workspaceRoot: "/home/me/app",
};

const provider = (
  instanceId: ProviderInstanceId,
  driver: string,
  displayName: string,
  models: ReadonlyArray<{
    readonly slug: string;
    readonly name: string;
    readonly isDefault?: boolean;
  }>,
): ServerProvider =>
  ({
    instanceId,
    driver: ProviderDriverKind.make(driver),
    displayName,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: models.map((model) => ({
      slug: model.slug,
      name: model.name,
      isCustom: false,
      capabilities: null,
      ...(model.isDefault === true ? { isDefault: true } : {}),
    })),
    slashCommands: [],
    skills: [],
  }) as unknown as ServerProvider;

const providers = [
  provider(codexId, "codex", "Codex", [
    { slug: "gpt-default", name: "GPT Default", isDefault: true },
    { slug: "gpt-review", name: "GPT Review" },
  ]),
  provider(claudeId, "claudeAgent", "Claude", [
    { slug: "claude-sonnet", name: "Claude Sonnet", isDefault: true },
  ]),
];

const serverSettings = {
  workflowsEnabled: true,
  providerInstances: {
    [codexId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
    [claudeId]: { driver: ProviderDriverKind.make("claudeAgent"), enabled: true },
  },
};

const definitionFile = (name: string, source: string, workflows: ReadonlyArray<string> = []) => ({
  name,
  source,
  workflows: [...workflows],
  problems: [],
});

const definitions = (
  files: Array<WorkflowDefinitionFiles["files"][number]> = [],
): WorkflowDefinitionFiles => ({
  revision: 1,
  directory: "/srv/cox/workflows",
  single: false,
  problem: null,
  problems: [],
  files,
});

const releaseEntry = (): WorkflowStudioEntry => ({
  name: "release",
  version: 1,
  file: "release.ts",
  fingerprint: "release-fp",
  schema: { type: "object" },
  description: "",
  phases: [],
  triggers: [],
  enabled: false,
});

const file = (name: string, overrides: Partial<WorkflowProjectFile> = {}): WorkflowProjectFile => ({
  file: name,
  source: `export default () => "${name}";`,
  fingerprint: `${name}-fp1`,
  trusted: false,
  dependencies: [],
  ...overrides,
});

async function openLibrary() {
  const button = page.getByRole("button", { name: "Workflow library", exact: true });
  await expect.element(button).toBeVisible();
  await userEvent.click(button);
  await expect.element(page.getByRole("dialog", { name: "Workflow library" })).toBeVisible();
}

async function openProjects() {
  await openLibrary();
  const dialog = page.getByRole("dialog", { name: "Workflow library" });
  await userEvent.click(dialog.getByRole("button", { name: "Projects", exact: true }).first());
}

async function openGlobalEdit() {
  await openLibrary();
  await userEvent.click(page.getByRole("button", { name: "Modify with agent" }));
  await expect
    .element(page.getByRole("dialog", { name: "Edit workflow release.ts" }))
    .toBeVisible();
}

async function openProjectEdit() {
  await openProjects();
  const fileButton = page.getByRole("button", { name: /release\.ts/ });
  await expect.element(fileButton).toBeVisible();
  await userEvent.click(fileButton);
  const edit = page.getByRole("button", { name: "Edit", exact: true });
  await expect.element(edit).toBeVisible();
  await userEvent.click(edit);
  await expect
    .element(page.getByRole("dialog", { name: "Edit project workflow release.ts" }))
    .toBeVisible();
}

async function openNewAuthor() {
  await openLibrary();
  await userEvent.click(page.getByRole("button", { name: "New workflow" }));
  await expect.element(page.getByRole("dialog", { name: "New workflow" })).toBeVisible();
}

function captureLaunches(launches: Array<OrchestrationV2ThreadLaunchInput>): Disposable {
  const projection = makeThreadProjectionFixture();
  return answerRpc(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    (input: OrchestrationV2ThreadLaunchInput) => {
      launches.push(input);
      const threadId = input.threadId ?? ThreadId.make("workflow-chat");
      return Effect.succeed({
        threadId,
        projection: { ...projection, thread: { ...projection.thread, id: threadId } },
        resumed: false,
        sequence: 1,
      });
    },
  );
}

async function confirmDialog() {
  const dialog = page.getByRole("alertdialog");
  await expect.element(dialog).toBeVisible();
  await userEvent.click(dialog.getByRole("button", { name: "Confirm", exact: true }));
  await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
}

async function cancelDialog() {
  const dialog = page.getByRole("alertdialog");
  await expect.element(dialog).toBeVisible();
  await userEvent.click(dialog.getByRole("button", { name: "Cancel", exact: true }));
  await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
}

describe("WorkflowAuthor", () => {
  it("resets project agents and uses the saved model and guidance in a supervised draft", async () => {
    const launches: Array<OrchestrationV2ThreadLaunchInput> = [];
    const second = ProjectId.make("project-2");
    const reviewer: TaskRole = {
      id: "11111111-1111-4111-8111-111111111111",
      name: "Reviewer",
      model: { instanceId: codexId, model: "gpt-review" },
      skills: ["review"],
      instructions: "Check deploy\u200Bment risks.",
      runtimeMode: "full-access",
      worktree: false,
      concurrency: 1,
      budget: null,
      shortcuts: [],
    };
    using _launch = captureLaunches(launches);
    await using app = await openWorkflowApp({
      projects: [projectOption, { id: second, title: "Other", workspaceRoot: "/home/me/other" }],
      providers: [
        {
          ...providers[0]!,
          skills: [{ name: "review", path: "/private/review", enabled: true }],
        },
      ],
      settings: serverSettings,
      definitions: definitions(),
    });
    using _directory = answerRpc(
      WS_METHODS.projectsAgentDirectory,
      (input: { projectId?: ProjectId }) =>
        Effect.succeed({
          revision: "1",
          local:
            input.projectId === projectId
              ? [{ ...reviewer, name: "Local", instructions: "Project-only notes" }]
              : [],
          globals: [
            reviewer,
            {
              ...reviewer,
              id: "22222222-2222-4222-8222-222222222222",
              name: "Offline",
              model: { instanceId: codexId, model: "missing" },
            },
          ],
        }),
    );
    await openNewAuthor();
    const agent = page.getByRole("combobox", { name: "Drafting agent" });
    await expect.element(agent).toHaveTextContent("Manual");
    await userEvent.click(agent);
    await expect
      .element(page.getByRole("option", { name: /Offline/ }))
      .toHaveAttribute("aria-disabled", "true");
    await userEvent.click(page.getByRole("option", { name: /Local · Project/ }));
    await expect.element(agent).toHaveTextContent("Local · Project · Codex / gpt-review");
    await userEvent.click(page.getByRole("combobox", { name: "Chat project" }));
    await userEvent.click(page.getByRole("option", { name: "Other" }));
    await expect.element(agent).toHaveTextContent("Manual");
    await userEvent.click(agent);
    expect(page.getByRole("option", { name: /Local · Project/ }).query()).toBeNull();
    await userEvent.click(page.getByRole("option", { name: /Reviewer · Global/ }));
    await page.getByRole("textbox", { name: "What should this workflow do?" }).fill("Plan QA");
    await userEvent.click(page.getByRole("button", { name: "Start drafting chat" }));
    await expect.poll(() => launches.length).toBe(1);
    const launched = launches[0]!;
    expect(launched.projectId).toBe(second);
    expect(launched.modelSelection).toEqual(reviewer.model);
    expect(launched.runtimeMode).toBe("approval-required");
    expect(launched.title).toBe("Plan QA");
    const prompt = launched.initialMessage?.text ?? "";
    expect(prompt).toContain("$review");
    expect(prompt).toContain("Check deployment risks.");
    expect(prompt).not.toContain("Project-only notes");
    expect(prompt).not.toContain(reviewer.id);
    expect(prompt).not.toContain("/private/review");
    void app;
  });

  it("starts a drafting chat with the chosen project, provider, model, trigger, source and DSL guide", async () => {
    const existing = 'const { workflow } = Cox;\nworkflow("release", { version: 1 }, Effect.void);';
    const launches: Array<OrchestrationV2ThreadLaunchInput> = [];
    const calls: Array<WorkflowStudioInput> = [];
    const saves: Array<{ readonly method: string; readonly input: unknown }> = [];
    using _launch = captureLaunches(launches);
    await using app = await openWorkflowApp({
      projects: [projectOption],
      providers,
      settings: serverSettings,
      definitions: definitions([definitionFile("release.ts", existing, ["release@1"])]),
      studio: (input) => {
        calls.push(input);
        return input.action === "catalog" ? { entries: [releaseEntry()] } : {};
      },
      onAction: (method, input) => {
        saves.push({ method, input });
      },
    });
    await openGlobalEdit();
    expect(launches).toHaveLength(0);

    await userEvent.click(page.getByRole("button", { name: "Agent", exact: true }));
    await expect
      .element(page.getByRole("combobox", { name: "Chat project" }))
      .toHaveTextContent("Cox app");
    await expect
      .element(page.getByRole("combobox", { name: "Provider or agent" }))
      .toHaveTextContent("Codex");
    await expect
      .element(page.getByRole("combobox", { name: "Model" }))
      .toHaveTextContent("GPT Default");
    await expect
      .element(page.getByText(/The current source in release\.ts is included in the chat/))
      .toBeVisible();
    await expect.element(page.getByText("/srv/cox/workflows/release.ts")).toBeVisible();
    await expect
      .element(
        page.getByText(/The chat project runs the conversation and is not the save destination/),
      )
      .toBeVisible();

    await userEvent.click(page.getByRole("combobox", { name: "Provider or agent" }));
    await userEvent.click(page.getByRole("option", { name: "Claude", exact: true }));
    await expect
      .element(page.getByRole("combobox", { name: "Model" }))
      .toHaveTextContent("Claude Sonnet");

    await userEvent.click(page.getByRole("combobox", { name: "Trigger" }));
    await userEvent.click(page.getByRole("option", { name: "On a schedule" }));
    await expect
      .element(page.getByRole("combobox", { name: "Trigger" }))
      .toHaveTextContent("On a schedule");

    const request = page.getByRole("textbox", { name: "What should this workflow do?" });
    await userEvent.fill(request, "Add a weekly summary step after the release check.");
    expect(launches).toHaveLength(0);
    await userEvent.click(page.getByRole("button", { name: "Start drafting chat" }));

    await expect.poll(() => launches.length).toBe(1);
    const launched = launches[0]!;
    const prompt = launched.initialMessage?.text ?? "";
    expect(prompt).toContain("Add a weekly summary step after the release check.");
    expect(prompt).toContain("On a schedule");
    expect(prompt).toContain('Cox.daily("09:00")');
    expect(prompt).toContain("Destination: global");
    expect(prompt).toContain("Agent step project folder: /home/me/app");
    expect(prompt).toContain("Target file: release.ts");
    expect(prompt).not.toContain("Project id:");
    expect(prompt).toContain(existing);
    expect(prompt).toContain(WORKFLOW_DSL_GUIDE);
    expect(prompt).toContain("cox-workflow");
    expect(launched.modelSelection).toEqual({
      instanceId: claudeId,
      model: "claude-sonnet",
    });
    expect(launched.projectId).toBe(projectId);
    expect(launched.runtimeMode).toBe("full-access");
    expect(launched.interactionMode).toBe("default");
    expect(launched.workspaceStrategy).toEqual({ type: "root" });
    expect(launched.title.length).toBeGreaterThan(0);
    expect(launched.threadId).toBeDefined();
    await expect
      .poll(() => app.router.state.location.pathname)
      .toBe(`/${environmentId}/${launched.threadId}`);
    await expect
      .element(page.getByRole("dialog", { name: "Edit workflow release.ts" }))
      .not.toBeInTheDocument();
    expect(saves).toEqual([]);
    expect(calls.filter((call) => call.action === "saveProject")).toHaveLength(0);
    void app;
  });

  it("keeps project destination markers and full path when drafting a project workflow", async () => {
    const existing = 'const { workflow } = Cox;\nworkflow("release", { version: 1 }, Effect.void);';
    const launches: Array<OrchestrationV2ThreadLaunchInput> = [];
    using _launch = captureLaunches(launches);
    await using app = await openWorkflowApp({
      projects: [projectOption],
      providers,
      settings: serverSettings,
      studio: (input) =>
        input.action === "project"
          ? {
              files: [
                file("release.ts", {
                  source: existing,
                  fingerprint: "fp-current",
                  trusted: true,
                }),
              ],
            }
          : {},
    });
    await openProjectEdit();
    await userEvent.click(page.getByRole("button", { name: "Agent", exact: true }));
    await expect.element(page.getByText("/home/me/app/.cox/workflows/release.ts")).toBeVisible();
    await expect
      .element(page.getByText(/This draft becomes a project workflow saved under \.cox\/workflows/))
      .toBeVisible();
    await page
      .getByRole("textbox", { name: "What should this workflow do?" })
      .fill("Add a second review step.");
    await userEvent.click(page.getByRole("button", { name: "Start drafting chat" }));
    await expect.poll(() => launches.length).toBe(1);
    const launched = launches[0]!;
    const prompt = launched.initialMessage?.text ?? "";
    expect(prompt).toContain("Destination: project");
    expect(prompt).toContain("Project: /home/me/app");
    expect(prompt).toContain("Project id: project-1");
    expect(prompt).toContain("Target file: release.ts");
    expect(launched.projectId).toBe(projectId);
    void app;
  });

  it("loads editable runnable templates with project defaults and saves only after explicit review", async () => {
    const saves: Array<{ readonly method: string; readonly input: unknown }> = [];
    await using app = await openWorkflowApp({
      projects: [projectOption],
      providers,
      settings: serverSettings,
      definitions: definitions(),
      studio: (input) => (input.action === "catalog" ? { entries: [] } : {}),
      onAction: (method, input) => {
        saves.push({ method, input });
      },
    });
    await openNewAuthor();
    await userEvent.click(page.getByRole("button", { name: "Templates", exact: true }));
    await expect.element(page.getByText("PR triage", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Scheduled report", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Manual review", { exact: true })).toBeVisible();
    await expect
      .element(page.getByText(/Templates use \/home\/me\/app as the default project/))
      .toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Use PR triage template" }));
    await expect
      .element(page.getByRole("textbox", { name: "File name" }))
      .toHaveValue("pr-triage.ts");
    const sourceBox = page.getByRole("textbox", { name: "Workflow source" });
    await expect.element(sourceBox).toBeVisible();
    const rendered = (sourceBox.element() as HTMLTextAreaElement).value;
    expect(rendered).toContain('triggers: [Cox.pullRequests.opened({ project: "/home/me/app" })]');
    await expect.element(page.getByText(/full Node privileges/)).toBeVisible();
    await expect
      .element(page.getByText("Destination: /srv/cox/workflows/pr-triage.ts"))
      .toBeVisible();
    expect(saves).toEqual([]);

    const edited = `${rendered}\n// reviewed edit\n`;
    await sourceBox.fill(edited);
    const save = page.getByRole("button", { name: "Save workflow" });
    await userEvent.click(save);
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog).toBeVisible();
    await expect
      .element(
        dialog.getByRole("heading", {
          name: "Save pr-triage.ts to /srv/cox/workflows/pr-triage.ts?",
          exact: true,
        }),
      )
      .toBeVisible();
    await expect.element(dialog.getByText(/full Node privileges/)).toBeVisible();
    await expect.element(dialog.getByText(/\/srv\/cox\/workflows\/pr-triage\.ts/)).toBeVisible();
    await cancelDialog();
    expect(saves).toEqual([]);

    await userEvent.click(save);
    await confirmDialog();
    await expect.poll(() => saves.length).toBe(1);
    expect(saves[0]).toEqual({
      method: WS_METHODS.workflowsSaveDefinition,
      input: { name: "pr-triage.ts", source: edited },
    });
    await expect
      .element(page.getByRole("dialog", { name: "New workflow" }))
      .not.toBeInTheDocument();
    void app;
  });

  it("saves a project workflow with CAS fingerprint and reloads a conflicting project file", async () => {
    const original = 'workflow("release", { version: 1 }, Effect.void);\n';
    const changed = 'workflow("release", { version: 3 }, Effect.void);\n';
    const calls: Array<WorkflowStudioInput> = [];
    let projectFiles: Array<WorkflowProjectFile> = [
      {
        file: "release.ts",
        source: original,
        fingerprint: "fp-current",
        trusted: true,
        dependencies: [],
      },
    ];
    let saveProjectError: Error | null = null;
    await using app = await openWorkflowApp({
      projects: [projectOption],
      providers,
      settings: serverSettings,
      studio: (input) => {
        calls.push(input);
        if (input.action === "project") return { files: [...projectFiles] };
        if (input.action === "saveProject") {
          if (saveProjectError !== null) throw saveProjectError;
          const saved: WorkflowProjectFile = {
            file: input.file,
            source: input.source,
            fingerprint: "fp-saved",
            trusted: true,
            dependencies: [],
          };
          projectFiles = [
            ...projectFiles.filter((candidate) => candidate.file !== input.file),
            saved,
          ];
          return { files: [...projectFiles] };
        }
        return {};
      },
    });
    await openProjectEdit();
    await expect.element(page.getByText("Project workflow", { exact: true }).first()).toBeVisible();
    await expect
      .element(
        page.getByText(
          "Saving to .cox/workflows adds this workflow to the library immediately. Automatic triggers stay separate.",
        ),
      )
      .toBeVisible();
    await expect
      .element(
        page.getByText(
          "Saving loads this file and its helpers with full Node privileges on the server. Review the code before saving.",
        ),
      )
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Reload from project" })).toBeEnabled();
    await expect.element(page.getByRole("button", { name: "Save workflow" })).toBeEnabled();

    const sourceBox = page.getByRole("textbox", { name: "Workflow source" });
    const edited = 'workflow("release", { version: 2 }, Effect.void);\n';
    await sourceBox.fill(edited);
    saveProjectError = new Error("release.ts changed on disk since it was reviewed.");
    await userEvent.click(page.getByRole("button", { name: "Save workflow" }));
    const firstDialog = page.getByRole("alertdialog");
    await expect.element(firstDialog).toBeVisible();
    await expect
      .element(
        firstDialog.getByRole("heading", {
          name: "Save release.ts to /home/me/app/.cox/workflows/release.ts?",
          exact: true,
        }),
      )
      .toBeVisible();
    await expect
      .element(
        firstDialog.getByText(
          /Workflow files run with full Node privileges on the server\. Only save source you trust\./,
        ),
      )
      .toBeVisible();
    expect(firstDialog.element().textContent ?? "").not.toContain("once approved");
    await confirmDialog();
    await expect
      .element(
        page.getByRole("alert").getByText("release.ts changed on disk since it was reviewed."),
      )
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Save workflow" })).toBeEnabled();
    const saveProjectCalls = () => calls.filter((call) => call.action === "saveProject");
    expect(saveProjectCalls()).toHaveLength(1);

    saveProjectError = null;
    projectFiles = [
      {
        file: "release.ts",
        source: changed,
        fingerprint: "fp-latest",
        trusted: false,
        dependencies: [],
      },
    ];
    await userEvent.click(page.getByRole("button", { name: "Reload from project" }));
    const reloadDialog = page.getByRole("alertdialog");
    await expect.element(reloadDialog).toBeVisible();
    await expect
      .element(
        reloadDialog.getByRole("heading", { name: "Reload release.ts from disk?", exact: true }),
      )
      .toBeVisible();
    await expect
      .element(reloadDialog.getByText(/Your unsaved draft will be replaced/))
      .toBeVisible();
    await expect.element(reloadDialog.getByText(/Current on disk → your draft/)).toBeVisible();
    await confirmDialog();
    await expect.element(sourceBox).toHaveValue(changed);

    const next = 'workflow("release", { version: 4 }, Effect.void);\n';
    await sourceBox.fill(next);
    await userEvent.click(page.getByRole("button", { name: "Save workflow" }));
    await expect.element(page.getByRole("alertdialog")).toBeVisible();
    await confirmDialog();
    await expect.poll(saveProjectCalls).toHaveLength(2);
    expect(saveProjectCalls()[0]).toMatchObject({
      action: "saveProject",
      projectId,
      file: "release.ts",
      source: edited,
      fingerprint: "fp-current",
    });
    expect(saveProjectCalls()[1]).toMatchObject({
      action: "saveProject",
      projectId,
      file: "release.ts",
      source: next,
      fingerprint: "fp-latest",
    });
    await expect
      .element(page.getByRole("dialog", { name: "Edit project workflow release.ts" }))
      .not.toBeInTheDocument();
    void app;
  });

  it.each([
    {
      name: "reports a saved project workflow that was not added to the library and allows retry",
      persistAndReject: false,
    },
    {
      name: "reports a project workflow save rejected after writing to disk and allows retry",
      persistAndReject: true,
    },
  ])("$name", async ({ persistAndReject }) => {
    const original = 'workflow("release", { version: 1 }, Effect.void);\n';
    const draft = 'workflow("release", { version: 2 }, Effect.void);\n';
    const pendingRunsMessage =
      "The previous version still has unfinished runs or could not be removed, so the new version was not activated. Try again once those runs end.";
    const expectedError = persistAndReject
      ? pendingRunsMessage
      : "The project workflow was not added to the library.";
    const calls: Array<WorkflowStudioInput> = [];
    let registered = false;
    let saveAttempt = 0;
    let projectFiles: Array<WorkflowProjectFile> = [
      {
        file: "release.ts",
        source: original,
        fingerprint: "fp-current",
        trusted: true,
        dependencies: [],
      },
    ];
    await using app = await openWorkflowApp({
      projects: [projectOption],
      providers,
      settings: serverSettings,
      studio: (input) => {
        calls.push(input);
        if (input.action === "project") return { files: [...projectFiles] };
        if (input.action === "saveProject") {
          saveAttempt += 1;
          const saved: WorkflowProjectFile = {
            file: input.file,
            source: input.source,
            fingerprint: "fp-saved",
            trusted: registered,
            dependencies: [],
          };
          projectFiles = [saved];
          if (persistAndReject && saveAttempt === 1) {
            throw new WorkflowRequestError({ message: pendingRunsMessage });
          }
          return { files: [...projectFiles] };
        }
        return {};
      },
    });
    await openProjectEdit();
    const sourceBox = page.getByRole("textbox", { name: "Workflow source" });
    await sourceBox.fill(draft);
    await userEvent.click(page.getByRole("button", { name: "Save workflow" }));
    await confirmDialog();
    await expect.element(page.getByRole("alert").getByText(expectedError)).toBeVisible();
    await expect.element(sourceBox).toHaveValue(draft);
    const save = page.getByRole("button", { name: "Save workflow" });
    await expect.element(save).toBeEnabled();
    expect(calls.filter((call) => call.action === "trust")).toHaveLength(0);
    const saveProjectCalls = () => calls.filter((call) => call.action === "saveProject");
    expect(saveProjectCalls()).toHaveLength(1);

    registered = true;
    await userEvent.click(save);
    await confirmDialog();
    await expect.poll(saveProjectCalls).toHaveLength(2);
    expect(saveProjectCalls()[0]).toMatchObject({
      action: "saveProject",
      projectId,
      file: "release.ts",
      source: draft,
      fingerprint: "fp-current",
    });
    expect(saveProjectCalls()[1]).toMatchObject({
      action: "saveProject",
      projectId,
      file: "release.ts",
      source: draft,
      fingerprint: "fp-saved",
    });
    expect(calls.filter((call) => call.action === "trust")).toHaveLength(0);
    await expect
      .element(page.getByRole("dialog", { name: "Edit project workflow release.ts" }))
      .not.toBeInTheDocument();
    void app;
  });

  it("requires a registered project for templates and drafting without rendering a placeholder", async () => {
    await using app = await openWorkflowApp({
      projects: [],
      providers,
      settings: serverSettings,
      definitions: definitions(),
      studio: (input) => (input.action === "catalog" ? { entries: [] } : {}),
    });
    await openNewAuthor();
    await userEvent.click(page.getByRole("button", { name: "Templates", exact: true }));
    await expect
      .element(page.getByText(/Add or choose a registered project before using templates/))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Use PR triage template" }))
      .toBeDisabled();
    expect(document.body.textContent).not.toContain("/path/to/project");

    await userEvent.click(page.getByRole("button", { name: "Agent", exact: true }));
    await expect
      .element(page.getByText(/Add or choose a registered project before using templates/))
      .toBeVisible();
    await userEvent.fill(
      page.getByRole("textbox", { name: "What should this workflow do?" }),
      "Summarize the week.",
    );
    await expect.element(page.getByRole("button", { name: "Start drafting chat" })).toBeDisabled();
    void app;
  });

  it("shows the original and current disk diff before overwriting a changed global file", async () => {
    const original =
      'const { workflow } = Cox;\nworkflow("release", { version: 1 }, Effect.void);\n';
    const changed =
      'const { workflow } = Cox;\nworkflow("release", { version: 9 }, Effect.void);\n';
    const draft = 'const { workflow } = Cox;\nworkflow("release", { version: 2 }, Effect.void);\n';
    const files = [definitionFile("release.ts", original, ["release@1"])];
    const saves: Array<{ readonly method: string; readonly input: unknown }> = [];
    await using app = await openWorkflowApp({
      projects: [projectOption],
      providers,
      settings: serverSettings,
      definitions: definitions(files),
      studio: (input) => (input.action === "catalog" ? { entries: [releaseEntry()] } : {}),
      onAction: (method, input) => {
        saves.push({ method, input });
      },
    });
    await openGlobalEdit();
    await expect
      .element(page.getByRole("textbox", { name: "Workflow source" }))
      .toHaveValue(original);
    files[0] = definitionFile("release.ts", changed, ["release@9"]);
    await page.getByRole("textbox", { name: "Workflow source" }).fill(draft);
    await userEvent.click(page.getByRole("button", { name: "Save workflow" }));
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog).toBeVisible();
    await expect
      .element(
        dialog.getByRole("heading", {
          name: "Save release.ts over the file at /srv/cox/workflows/release.ts?",
          exact: true,
        }),
      )
      .toBeVisible();
    const message = dialog.element().textContent ?? "";
    expect(message).toContain("The file changed on disk since you opened it");
    expect(message).toContain("Original → current on disk");
    expect(message).toContain('- workflow("release", { version: 1 }, Effect.void);');
    expect(message).toContain('+ workflow("release", { version: 9 }, Effect.void);');
    expect(message).toContain("Current on disk → your draft");
    expect(saves).toHaveLength(0);
    await cancelDialog();
    await expect
      .element(page.getByRole("alert").getByText("Original → current on disk"))
      .toBeVisible();
    expect(saves).toHaveLength(0);
    await userEvent.click(page.getByRole("button", { name: "Overwrite with my draft" }));
    await expect.poll(() => saves.length).toBe(1);
    expect(saves[0]).toEqual({
      method: WS_METHODS.workflowsSaveDefinition,
      input: { name: "release.ts", source: draft },
    });
    await expect
      .element(page.getByRole("dialog", { name: "Edit workflow release.ts" }))
      .not.toBeInTheDocument();
    void app;
  });

  it("shows the original and current disk diff before overwriting a changed project file", async () => {
    const original = 'workflow("release", { version: 1 }, Effect.void);\n';
    const changed = 'workflow("release", { version: 9 }, Effect.void);\n';
    const draft = 'workflow("release", { version: 2 }, Effect.void);\n';
    const calls: Array<WorkflowStudioInput> = [];
    let projectFiles: Array<WorkflowProjectFile> = [
      {
        file: "release.ts",
        source: original,
        fingerprint: "fp-current",
        trusted: false,
        dependencies: [],
      },
    ];
    await using app = await openWorkflowApp({
      projects: [projectOption],
      providers,
      settings: serverSettings,
      studio: (input) => {
        calls.push(input);
        if (input.action === "project") return { files: [...projectFiles] };
        if (input.action === "saveProject") {
          const saved: WorkflowProjectFile = {
            file: input.file,
            source: input.source,
            fingerprint: "fp-saved",
            trusted: true,
            dependencies: [],
          };
          projectFiles = [
            ...projectFiles.filter((candidate) => candidate.file !== input.file),
            saved,
          ];
          return { files: [...projectFiles] };
        }
        return {};
      },
    });
    await openProjectEdit();
    await page.getByRole("textbox", { name: "Workflow source" }).fill(draft);
    projectFiles = [
      {
        file: "release.ts",
        source: changed,
        fingerprint: "fp-new",
        trusted: false,
        dependencies: [],
      },
    ];
    await userEvent.click(page.getByRole("button", { name: "Save workflow" }));
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog).toBeVisible();
    await expect
      .element(
        dialog.getByRole("heading", {
          name: "Save release.ts over the file at /home/me/app/.cox/workflows/release.ts?",
          exact: true,
        }),
      )
      .toBeVisible();
    const message = dialog.element().textContent ?? "";
    expect(message).toContain("The file changed on disk since you opened it");
    expect(message).toContain("Original → current on disk");
    expect(message).toContain('- workflow("release", { version: 1 }, Effect.void);');
    expect(message).toContain('+ workflow("release", { version: 9 }, Effect.void);');
    expect(message).toContain("/home/me/app/.cox/workflows/release.ts");
    expect(calls.filter((call) => call.action === "saveProject")).toHaveLength(0);
    await cancelDialog();
    await expect
      .element(page.getByRole("alert").getByText("Original → current on disk"))
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Overwrite with my draft" }));
    await expect.poll(() => calls.filter((call) => call.action === "saveProject").length).toBe(1);
    expect(calls.find((call) => call.action === "saveProject")).toMatchObject({
      action: "saveProject",
      projectId,
      file: "release.ts",
      source: draft,
      fingerprint: "fp-new",
    });
    await expect
      .element(page.getByRole("dialog", { name: "Edit project workflow release.ts" }))
      .not.toBeInTheDocument();
    void app;
  });

  it("confirms with a diff before a new draft replaces an existing global file", async () => {
    const existing = 'workflow("release", { version: 1 }, Effect.void);\n';
    const draft = 'workflow("release", { version: 2 }, Effect.void);\n';
    const saves: Array<{ readonly method: string; readonly input: unknown }> = [];
    await using app = await openWorkflowApp({
      projects: [projectOption],
      providers,
      settings: serverSettings,
      definitions: definitions([definitionFile("release.ts", existing, ["release@1"])]),
      studio: (input) => (input.action === "catalog" ? { entries: [] } : {}),
      onAction: (method, input) => {
        saves.push({ method, input });
      },
    });
    await openNewAuthor();
    await userEvent.click(page.getByRole("button", { name: "Manual code", exact: true }));
    const fileNameInput = page.getByRole("textbox", { name: "File name" });
    const sourceInput = page.getByRole("textbox", { name: "Workflow source" });
    await userEvent.fill(fileNameInput, "release.ts");
    await sourceInput.fill(draft);
    await userEvent.click(page.getByRole("button", { name: "Save workflow" }));
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog).toBeVisible();
    await expect
      .element(
        dialog.getByRole("heading", {
          name: "Save release.ts over the file at /srv/cox/workflows/release.ts?",
          exact: true,
        }),
      )
      .toBeVisible();
    await expect
      .element(
        dialog.getByText(
          /A different file already exists at this path\. Saving would replace it\./,
        ),
      )
      .toBeVisible();
    await expect.element(dialog.getByText(/Current on disk → your draft/)).toBeVisible();
    const message = dialog.element().textContent ?? "";
    expect(message).toContain("A different file already exists at this path");
    expect(message).toContain("Current on disk → your draft");
    expect(message).toContain('- workflow("release", { version: 1 }, Effect.void);');
    expect(message).toContain('+ workflow("release", { version: 2 }, Effect.void);');
    expect(message).toContain("/srv/cox/workflows/release.ts");
    expect(saves).toHaveLength(0);
    await cancelDialog();
    expect(saves).toHaveLength(0);
    await expect.element(fileNameInput).toHaveValue("release.ts");
    await expect.element(sourceInput).toHaveValue(draft);
    await userEvent.click(page.getByRole("button", { name: "Save workflow" }));
    const nextDialog = page.getByRole("alertdialog");
    await expect.element(nextDialog).toBeVisible();
    await expect
      .element(
        nextDialog.getByText(
          /A different file already exists at this path\. Saving would replace it\./,
        ),
      )
      .toBeVisible();
    await confirmDialog();
    await expect.poll(() => saves.length).toBe(1);
    expect(saves[0]).toEqual({
      method: WS_METHODS.workflowsSaveDefinition,
      input: { name: "release.ts", source: draft },
    });
    await expect
      .element(page.getByRole("dialog", { name: "New workflow" }))
      .not.toBeInTheDocument();
    void app;
  });

  it("applies an agent-proposed source with a new workflow name without saving it", async () => {
    const saves: Array<{ readonly method: string; readonly input: unknown }> = [];
    await using app = await openWorkflowApp({
      projects: [projectOption],
      providers,
      settings: serverSettings,
      definitions: definitions(),
      studio: (input) => (input.action === "catalog" ? { entries: [] } : {}),
      onAction: (method, input) => {
        saves.push({ method, input });
      },
    });
    await openNewAuthor();
    await userEvent.click(page.getByRole("button", { name: "Manual code", exact: true }));
    const proposalBox = page.getByRole("textbox", { name: "Apply an agent proposal" });
    await proposalBox.fill("I could not propose a workflow.");
    await userEvent.click(page.getByRole("button", { name: "Use proposed source" }));
    await expect.element(page.getByText(/No cox-workflow code block was found/)).toBeVisible();
    expect(saves).toHaveLength(0);

    const proposed = `const { workflow, log } = Cox;

workflow("fresh-flow", { version: 1, payload: Schema.Struct({}) }, Effect.fn(function* () {
  yield* log("start", "started");
}));
`;
    await proposalBox.fill(`Here is the workflow:
\`\`\`cox-workflow
${proposed}\`\`\`
Review it before saving.`);
    await userEvent.click(page.getByRole("button", { name: "Use proposed source" }));
    await expect
      .element(page.getByRole("textbox", { name: "File name" }))
      .toHaveValue("fresh-flow.ts");
    await expect
      .element(page.getByRole("textbox", { name: "Workflow source" }))
      .toHaveValue(proposed.trim());
    expect(saves).toHaveLength(0);

    await userEvent.click(page.getByRole("button", { name: "Save workflow" }));
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog).toBeVisible();
    await expect
      .element(
        dialog.getByRole("heading", {
          name: "Save fresh-flow.ts to /srv/cox/workflows/fresh-flow.ts?",
          exact: true,
        }),
      )
      .toBeVisible();
    await confirmDialog();
    await expect.poll(() => saves.length).toBe(1);
    expect(saves[0]).toEqual({
      method: WS_METHODS.workflowsSaveDefinition,
      input: { name: "fresh-flow.ts", source: proposed.trim() },
    });
    await expect
      .element(page.getByRole("dialog", { name: "New workflow" }))
      .not.toBeInTheDocument();
    void app;
  });

  it("does not offer authoring while workflows are off", async () => {
    await using app = await openWorkflowApp({
      projects: [projectOption],
      providers,
      settings: { workflowsEnabled: false, providerInstances: {} },
      definitions: definitions(),
    });
    await expect.element(page.getByText("Workflows are off", { exact: true })).toBeVisible();
    expect(page.getByRole("button", { name: "Workflow library", exact: true }).query()).toBeNull();
    expect(page.getByRole("button", { name: "New workflow" }).query()).toBeNull();
    void app;
  });

  it("stays read-only without permission and makes no author requests", async () => {
    const calls: Array<WorkflowStudioInput> = [];
    await using app = await openWorkflowApp({
      permissions: [AuthOrchestrationReadScope, AuthTerminalReadScope],
      projects: [projectOption],
      providers,
      settings: serverSettings,
      definitions: definitions(),
      studio: (input) => {
        calls.push(input);
        return input.action === "catalog" ? { entries: [releaseEntry()] } : {};
      },
    });
    await openLibrary();
    await expect
      .element(page.getByText("Workflow library is read-only here", { exact: true }))
      .toBeVisible();
    expect(page.getByRole("button", { name: "New workflow" }).query()).toBeNull();
    expect(page.getByRole("button", { name: "Modify with agent" }).query()).toBeNull();
    expect(calls).toEqual([]);
    void app;
  });

  it("keeps the author controls usable on a phone viewport", async () => {
    await using app = await openWorkflowApp({
      projects: [projectOption],
      providers,
      settings: serverSettings,
      definitions: definitions(),
      studio: (input) => (input.action === "catalog" ? { entries: [] } : {}),
      width: 390,
      height: 844,
    });
    await openLibrary();
    await userEvent.click(page.getByRole("button", { name: "New workflow" }));
    await expect.element(page.getByRole("dialog", { name: "New workflow" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Templates", exact: true }));
    await expect
      .element(page.getByRole("button", { name: "Use PR triage template" }))
      .toBeVisible();
    void app;
  });

  it("keeps a long request, project destination and actions readable on a phone viewport", async () => {
    const longWorkspace =
      "/home/me/workspaces/a-very-long-monorepo-name/packages/desktop-workflows";
    const launches: Array<OrchestrationV2ThreadLaunchInput> = [];
    using _launch = captureLaunches(launches);
    await using app = await openWorkflowApp({
      projects: [{ ...projectOption, workspaceRoot: longWorkspace }],
      providers,
      settings: serverSettings,
      definitions: definitions(),
      studio: (input) => (input.action === "catalog" ? { entries: [] } : {}),
      width: 390,
      height: 844,
    });
    await openProjects();
    const newProjectWorkflow = page.getByRole("button", { name: "New project workflow" });
    await expect.element(newProjectWorkflow).toBeVisible();
    await userEvent.click(newProjectWorkflow);
    const dialog = page.getByRole("dialog", { name: "New project workflow" });
    await expect.element(dialog).toBeVisible();

    const requestText = Array.from(
      { length: 16 },
      (_, index) =>
        `Step ${index + 1}: Review the project note about deployment checks and summarize the required change.`,
    ).join("\n");
    await expect
      .element(dialog.getByRole("combobox", { name: "Chat project" }))
      .toHaveTextContent("Cox app");
    await expect.element(dialog.getByRole("combobox", { name: "Chat project" })).toBeDisabled();
    await expect.element(dialog.getByText("Project workflow", { exact: true })).toBeVisible();
    await expect.element(dialog.getByText(longWorkspace, { exact: true })).toBeVisible();
    await expect
      .element(dialog.getByText(`${longWorkspace}/.cox/workflows`, { exact: true }))
      .toBeVisible();

    const request = dialog.getByRole("textbox", { name: "What should this workflow do?" });
    await userEvent.fill(request, requestText);
    await expect.element(request).toHaveValue(requestText);
    expect(launches).toHaveLength(0);

    const start = dialog.getByRole("button", { name: "Start drafting chat" });
    await expect.element(start).toBeVisible();
    await expect.element(start).toBeInViewport();
    await expect.element(start).toBeEnabled();
    await userEvent.click(start);

    await expect.poll(() => launches.length).toBe(1);
    const launched = launches[0]!;
    const prompt = launched.initialMessage?.text ?? "";
    expect(prompt).toContain(requestText);
    expect(prompt).toContain("Destination: project");
    expect(prompt).toContain(`Project: ${longWorkspace}`);
    expect(prompt).toContain(`Project id: ${projectId}`);
    expect(launched.projectId).toBe(projectId);
    await expect.element(dialog).not.toBeInTheDocument();
    void app;
  });
});

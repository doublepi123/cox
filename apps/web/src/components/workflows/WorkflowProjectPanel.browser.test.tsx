import {
  AuthOrchestrationReadScope,
  AuthTerminalReadScope,
  ProjectId,
  type WorkflowProjectFile,
  type WorkflowStudioEntry,
  type WorkflowStudioInput,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { openWorkflowApp } from "../../../test/workflowApp";

const project = (id: string, title: string) => ({
  id: ProjectId.make(id),
  title,
  workspaceRoot: `/work/${id}`,
});

const file = (name: string, overrides: Partial<WorkflowProjectFile> = {}): WorkflowProjectFile => ({
  file: name,
  source: `export default () => "${name}";`,
  fingerprint: `${name}-fp1`,
  trusted: false,
  dependencies: [],
  ...overrides,
});

const releaseFile = (overrides: Partial<WorkflowProjectFile> = {}) =>
  file("release.ts", {
    source: "import { version } from './helpers/version.ts';\nexport default version;",
    dependencies: [{ file: "helpers/version.ts", source: "export const version = '1.2.0';" }],
    ...overrides,
  });

const entry = (overrides: Partial<WorkflowStudioEntry> = {}): WorkflowStudioEntry => ({
  name: "release",
  version: 2,
  file: "release.ts",
  fingerprint: "release.ts-fp1",
  schema: { type: "object" },
  description: "Ship a release.",
  phases: [],
  triggers: [],
  enabled: false,
  projectId: "p1",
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

const projectCalls = (calls: ReadonlyArray<WorkflowStudioInput>) =>
  calls.filter((call) => call.action === "project");

const trustCalls = (calls: ReadonlyArray<WorkflowStudioInput>) =>
  calls.filter((call) => call.action === "trust");

const catalogCalls = (calls: ReadonlyArray<WorkflowStudioInput>) =>
  calls.filter((call) => call.action === "catalog");

const startCalls = (calls: ReadonlyArray<WorkflowStudioInput>) =>
  calls.filter((call) => call.action === "start");

describe("WorkflowProjectPanel", () => {
  it("discovers project workflows, reviews full source and helpers, and loads them into the library on Run", async () => {
    const calls: Array<WorkflowStudioInput> = [];
    let files = [releaseFile(), file("loaded.ts", { trusted: true })];
    const entries = [
      entry(),
      entry({
        name: "release",
        version: 9,
        projectId: "p2",
        fingerprint: "other-project-fp",
      }),
      entry({
        name: "other",
        version: 1,
        file: "other.ts",
        fingerprint: "other-file-fp",
      }),
    ];
    await using app = await openWorkflowApp({
      projects: [project("p0", "Alpha"), project("p1", "Beta")],
      studio: (input) => {
        calls.push(input);
        if (input.action === "project") {
          return { files: input.projectId === "p1" ? [...files] : [] };
        }
        if (input.action === "trust") {
          files = files.map((candidate) =>
            candidate.file === input.file ? { ...candidate, trusted: input.enabled } : candidate,
          );
          return { files: [...files] };
        }
        if (input.action === "catalog") return { entries };
        if (input.action === "start") return { runId: "run-release" };
        return {};
      },
    });
    await openProjects();

    const projectPicker = page.getByRole("combobox", { name: "Project" });
    await expect.element(projectPicker).toHaveTextContent("Alpha");
    await expect.element(page.getByText("No project workflows yet", { exact: true })).toBeVisible();
    expect(projectCalls(calls)).toEqual([{ action: "project", projectId: "p0" }]);
    await userEvent.click(projectPicker);
    await userEvent.click(page.getByRole("option", { name: "Beta", exact: true }));

    const row = page.getByRole("button", { name: /release\.ts/ });
    const loadedRow = page.getByRole("button", { name: /loaded\.ts/ });
    await expect.element(row).toBeVisible();
    expect(projectCalls(calls)).toEqual([
      { action: "project", projectId: "p0" },
      { action: "project", projectId: "p1" },
    ]);
    await expect.element(page.getByText("1 of 2 in library", { exact: true })).toBeVisible();
    await expect.element(row).toMatchTextContent(/Not loaded/);
    await expect.element(row).toMatchTextContent(/1 helper/);
    await expect.element(loadedRow).toMatchTextContent(/In library/);
    await userEvent.click(row);

    const source = page.getByRole("region", { name: "Source" });
    await expect.element(source).toMatchTextContent(/export default version;/);
    const helpers = page.getByRole("region", { name: "Helpers" });
    await expect.element(helpers.getByText("helpers/version.ts", { exact: true })).toBeVisible();
    await expect
      .element(helpers.getByText("export const version = '1.2.0';", { exact: true }))
      .toBeVisible();
    await expect.element(page.getByText(/release\.ts-fp1/).first()).toBeVisible();
    await expect
      .element(
        page.getByText(
          "Saving or choosing Run loads this file and its helpers as Node.js code on the Cox server with access to files, credentials and the network. Review the code first.",
          { exact: true },
        ),
      )
      .toBeVisible();
    await expect
      .element(
        page.getByText(
          "Automatic triggers are separate. Enable them for this version in the workflow library.",
          { exact: true },
        ),
      )
      .toBeVisible();
    expect(trustCalls(calls)).toHaveLength(0);
    expect(startCalls(calls)).toHaveLength(0);

    const catalogsBeforeRun = catalogCalls(calls).length;
    await userEvent.click(page.getByRole("button", { name: "Run", exact: true }));
    await expect.poll(() => trustCalls(calls).length).toBe(1);
    expect(trustCalls(calls)[0]).toEqual({
      action: "trust",
      projectId: "p1",
      file: "release.ts",
      fingerprint: "release.ts-fp1",
      enabled: true,
    });
    await expect.poll(() => catalogCalls(calls).length).toBeGreaterThan(catalogsBeforeRun);

    const launcher = page.getByRole("dialog", { name: "Run release" });
    await expect.element(launcher).toBeVisible();
    await expect.element(launcher.getByText("Version 2", { exact: true })).toBeVisible();
    expect(startCalls(calls)).toHaveLength(0);
    await userEvent.click(launcher.getByRole("button", { name: "Cancel", exact: true }));
    await expect.element(launcher).not.toBeInTheDocument();

    await expect
      .element(page.getByRole("button", { name: /release\.ts/ }))
      .toHaveAttribute("aria-current", "true");
    await expect
      .element(page.getByRole("heading", { name: "release.ts", exact: true }))
      .toBeVisible();
    await expect
      .element(page.getByRole("region", { name: "Source" }))
      .toMatchTextContent(/export default version;/);
    const runButton = page.getByRole("button", { name: "Run", exact: true });
    await expect.element(runButton).toBeVisible();
    await expect.element(runButton).toBeEnabled();
    expect(trustCalls(calls)).toHaveLength(1);
    expect(startCalls(calls)).toHaveLength(0);

    await expect.element(row).toMatchTextContent(/In library/);
    await expect.element(page.getByText("2 of 2 in library", { exact: true })).toBeVisible();

    const catalogsBeforeRepeat = catalogCalls(calls).length;
    await userEvent.click(page.getByRole("button", { name: "Run", exact: true }));
    await expect.poll(() => trustCalls(calls).length).toBe(2);
    expect(trustCalls(calls)[1]).toEqual({
      action: "trust",
      projectId: "p1",
      file: "release.ts",
      fingerprint: "release.ts-fp1",
      enabled: true,
    });
    await expect.poll(() => catalogCalls(calls).length).toBeGreaterThan(catalogsBeforeRepeat);
    await expect.element(launcher).toBeVisible();
    await expect.element(launcher.getByText("Version 2", { exact: true })).toBeVisible();
    expect(startCalls(calls)).toHaveLength(0);

    await userEvent.click(launcher.getByRole("button", { name: "Run", exact: true }));
    await expect.poll(() => startCalls(calls).length).toBe(1);
    expect(startCalls(calls)[0]).toMatchObject({
      action: "start",
      workflow: "release",
      version: 2,
      input: {},
      fingerprint: "release.ts-fp1",
    });
    void app;
  });

  it("explains a problem file clearly and keeps Run disabled", async () => {
    const calls: Array<WorkflowStudioInput> = [];
    await using app = await openWorkflowApp({
      projects: [project("p1", "Alpha")],
      studio: (input) => {
        calls.push(input);
        return input.action === "project"
          ? {
              files: [
                file("broken.ts", {
                  problem: 'Unsafe import "../outside.ts": it escapes the folder.',
                }),
              ],
            }
          : {};
      },
    });
    await openProjects();

    const row = page.getByRole("button", { name: /broken\.ts/ });
    await expect.element(row).toBeVisible();
    await userEvent.click(row);
    await expect.element(page.getByText("This file cannot run yet", { exact: true })).toBeVisible();
    await expect
      .element(
        page.getByText('Unsafe import "../outside.ts": it escapes the folder.', {
          exact: true,
        }),
      )
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Run", exact: true })).toBeDisabled();
    expect(trustCalls(calls)).toHaveLength(0);
    expect(startCalls(calls)).toHaveLength(0);
    void app;
  });

  it("recovers after a stale activation failure", async () => {
    const calls: Array<WorkflowStudioInput> = [];
    let activated = false;
    let trustAttempts = 0;
    await using app = await openWorkflowApp({
      projects: [project("p1", "Alpha")],
      studio: (input) => {
        calls.push(input);
        if (input.action === "project") {
          return { files: [releaseFile({ trusted: activated })] };
        }
        if (input.action === "trust") {
          trustAttempts += 1;
          if (trustAttempts === 1) {
            throw new Error("release.ts changed since it was reviewed.");
          }
          activated = true;
          return { files: [releaseFile({ trusted: true })] };
        }
        if (input.action === "catalog") return { entries: [entry()] };
        return {};
      },
    });
    await openProjects();
    const catalogBaseline = catalogCalls(calls).length;

    await userEvent.click(page.getByRole("button", { name: /release\.ts/ }));
    await userEvent.click(page.getByRole("button", { name: "Run", exact: true }));
    const failure = page.getByText("release.ts changed since it was reviewed.", { exact: true });
    await expect.element(failure).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: /release\.ts/ }))
      .toMatchTextContent(/Not loaded/);
    expect(trustCalls(calls)).toHaveLength(1);
    expect(catalogCalls(calls)).toHaveLength(catalogBaseline);
    expect(startCalls(calls)).toHaveLength(0);
    const runButton = page.getByRole("button", { name: "Run", exact: true });
    await expect.element(runButton).toBeEnabled();

    await userEvent.click(runButton);
    await expect.poll(() => trustCalls(calls).length).toBe(2);
    const launcher = page.getByRole("dialog", { name: "Run release" });
    await expect.element(launcher).toBeVisible();
    await expect.element(launcher.getByText("Version 2", { exact: true })).toBeVisible();
    await expect.element(failure).not.toBeInTheDocument();
    await userEvent.click(launcher.getByRole("button", { name: "Cancel", exact: true }));
    await expect.element(launcher).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: /release\.ts/ }))
      .toMatchTextContent(/In library/);
    expect(catalogCalls(calls)).toHaveLength(catalogBaseline + 1);
    expect(startCalls(calls)).toHaveLength(0);
    void app;
  });

  it("reports when the project file exposes no matching workflow after activation", async () => {
    const calls: Array<WorkflowStudioInput> = [];
    await using app = await openWorkflowApp({
      projects: [project("p1", "Alpha")],
      studio: (input) => {
        calls.push(input);
        if (input.action === "project") return { files: [releaseFile()] };
        if (input.action === "trust") return { files: [releaseFile({ trusted: true })] };
        if (input.action === "catalog") {
          return {
            entries: [
              entry({ projectId: "p2", fingerprint: "other-project-fp" }),
              entry({ file: "other.ts", name: "other", fingerprint: "other-file-fp" }),
            ],
          };
        }
        return {};
      },
    });
    await openProjects();

    await userEvent.click(page.getByRole("button", { name: /release\.ts/ }));
    await userEvent.click(page.getByRole("button", { name: "Run", exact: true }));
    await expect
      .element(page.getByText("No workflow was found in this project file.", { exact: true }))
      .toBeVisible();
    expect(trustCalls(calls)).toHaveLength(1);
    expect(startCalls(calls)).toHaveLength(0);
    expect(page.getByRole("dialog", { name: "Run release" }).query()).toBeNull();
    void app;
  });

  it("asks which workflow to run when one project file defines several", async () => {
    const calls: Array<WorkflowStudioInput> = [];
    await using app = await openWorkflowApp({
      projects: [project("p1", "Alpha")],
      studio: (input) => {
        calls.push(input);
        if (input.action === "project") return { files: [releaseFile()] };
        if (input.action === "trust") return { files: [releaseFile({ trusted: true })] };
        if (input.action === "catalog") {
          return {
            entries: [
              entry({ name: "release", version: 2, fingerprint: "release-fp2" }),
              entry({ name: "hotfix", version: 1, fingerprint: "hotfix-fp1" }),
              entry({
                name: "release",
                version: 9,
                projectId: "p2",
                fingerprint: "other-project-fp",
              }),
              entry({
                name: "release",
                version: 10,
                file: "other.ts",
                fingerprint: "other-file-fp",
              }),
              entry({ name: "hotfix", version: 11, file: "other.ts", fingerprint: "hotfix-other" }),
            ],
          };
        }
        if (input.action === "start") return { runId: "run-hotfix" };
        return {};
      },
    });
    await openProjects();

    await userEvent.click(page.getByRole("button", { name: /release\.ts/ }));
    await userEvent.click(page.getByRole("button", { name: "Run", exact: true }));
    await expect.poll(() => trustCalls(calls).length).toBe(1);
    await expect.element(page.getByText("Choose a workflow to run", { exact: true })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "release v2", exact: true }))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "hotfix v1", exact: true }))
      .toBeVisible();
    expect(page.getByRole("button", { name: "release v9", exact: true }).query()).toBeNull();
    expect(page.getByRole("button", { name: "release v10", exact: true }).query()).toBeNull();
    expect(page.getByRole("button", { name: "hotfix v11", exact: true }).query()).toBeNull();
    expect(startCalls(calls)).toHaveLength(0);

    await userEvent.click(page.getByRole("button", { name: "hotfix v1", exact: true }));
    const launcher = page.getByRole("dialog", { name: "Run hotfix" });
    await expect.element(launcher).toBeVisible();
    await expect.element(launcher.getByText("Version 1", { exact: true })).toBeVisible();
    expect(startCalls(calls)).toHaveLength(0);

    await userEvent.click(launcher.getByRole("button", { name: "Run", exact: true }));
    await expect.poll(() => startCalls(calls).length).toBe(1);
    expect(startCalls(calls)[0]).toMatchObject({
      action: "start",
      workflow: "hotfix",
      version: 1,
      input: {},
      fingerprint: "hotfix-fp1",
    });
    void app;
  });

  it("removes a loaded workflow from the library after confirmation and keeps the file", async () => {
    const calls: Array<WorkflowStudioInput> = [];
    let files = [releaseFile({ trusted: true })];
    await using app = await openWorkflowApp({
      projects: [project("p1", "Alpha")],
      studio: (input) => {
        calls.push(input);
        if (input.action === "project") return { files: [...files] };
        if (input.action === "trust") {
          files = files.map((candidate) =>
            candidate.file === input.file ? { ...candidate, trusted: input.enabled } : candidate,
          );
          return { files: [...files] };
        }
        if (input.action === "catalog") return { entries: [] };
        return {};
      },
    });
    await openProjects();

    const row = page.getByRole("button", { name: /release\.ts/ });
    await expect.element(row).toBeVisible();
    await expect.element(row).toMatchTextContent(/In library/);
    await userEvent.click(row);
    const remove = page.getByRole("button", { name: "Remove from library", exact: true });
    const catalogsBeforeRemove = catalogCalls(calls).length;
    await userEvent.click(remove);

    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog).toBeVisible();
    await expect
      .element(
        dialog.getByRole("heading", { name: "Remove release.ts from the library?", exact: true }),
      )
      .toBeVisible();
    await expect
      .element(
        dialog.getByText("This turns off automatic triggers and keeps the file in your project."),
      )
      .toBeVisible();
    expect(trustCalls(calls)).toHaveLength(0);
    await userEvent.click(dialog.getByRole("button", { name: "Cancel", exact: true }));
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    expect(trustCalls(calls)).toHaveLength(0);
    await expect.element(row).toMatchTextContent(/In library/);

    await userEvent.click(remove);
    await expect.element(page.getByRole("alertdialog")).toBeVisible();
    await userEvent.click(
      page.getByRole("alertdialog").getByRole("button", { name: "Confirm", exact: true }),
    );
    await expect.poll(() => trustCalls(calls).length).toBe(1);
    expect(trustCalls(calls)[0]).toEqual({
      action: "trust",
      projectId: "p1",
      file: "release.ts",
      fingerprint: "release.ts-fp1",
      enabled: false,
    });
    await expect.element(row).toBeVisible();
    await expect.element(row).toMatchTextContent(/Not loaded/);
    await expect.poll(() => catalogCalls(calls).length).toBeGreaterThan(catalogsBeforeRemove);
    expect(startCalls(calls)).toHaveLength(0);
    void app;
  });

  it("creates and edits through WorkflowAuthor with the project and shows new saves in the library without another trust call", async () => {
    const calls: Array<WorkflowStudioInput> = [];
    let files = [releaseFile()];
    await using app = await openWorkflowApp({
      projects: [project("p1", "Alpha")],
      studio: (input) => {
        calls.push(input);
        if (input.action === "project") return { files: [...files] };
        if (input.action === "saveProject") {
          const saved: WorkflowProjectFile = {
            file: input.file,
            source: input.source,
            fingerprint: "fp-saved",
            trusted: true,
            dependencies: [],
          };
          files = [...files.filter((candidate) => candidate.file !== input.file), saved];
          return { files: [...files] };
        }
        if (input.action === "catalog") return { entries: [] };
        return {};
      },
    });
    await openProjects();

    const editDialog = page.getByRole("dialog", { name: "Edit project workflow release.ts" });
    await userEvent.click(page.getByRole("button", { name: /release\.ts/ }));
    await userEvent.click(page.getByRole("button", { name: "Edit", exact: true }));
    await expect.element(editDialog).toBeVisible();
    await expect
      .element(page.getByRole("textbox", { name: "Workflow source" }))
      .toHaveValue("import { version } from './helpers/version.ts';\nexport default version;");
    await userEvent.click(editDialog.getByRole("button", { name: "Close", exact: true }).first());
    await expect.element(editDialog).not.toBeInTheDocument();
    await expect.element(page.getByRole("region", { name: "Source" })).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "New project workflow" }));
    const author = page.getByRole("dialog", { name: "New project workflow" });
    await expect.element(author).toBeVisible();
    await expect
      .element(author.getByText("Project workflow", { exact: true }).first())
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Manual code", exact: true }));
    await expect.element(page.getByRole("textbox", { name: "File name" })).toHaveValue("");
    await expect
      .element(
        page.getByText(
          "Saving to .cox/workflows adds this workflow to the library immediately. Automatic triggers stay separate.",
          { exact: true },
        ),
      )
      .toBeVisible();
    await expect
      .element(
        author.getByText(
          "Saving loads this file and its helpers with full Node privileges on the server. Review the code before saving.",
          { exact: true },
        ),
      )
      .toBeVisible();
    const source = 'workflow("fresh", { version: 1 }, Effect.void);';
    await userEvent.fill(page.getByRole("textbox", { name: "File name" }), "fresh.ts");
    await userEvent.fill(page.getByRole("textbox", { name: "Workflow source" }), source);
    const catalogsBeforeSave = catalogCalls(calls).length;
    await userEvent.click(page.getByRole("button", { name: "Save workflow" }));
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog).toBeVisible();
    await expect
      .element(
        dialog.getByRole("heading", {
          name: "Save fresh.ts to /work/p1/.cox/workflows/fresh.ts?",
          exact: true,
        }),
      )
      .toBeVisible();
    await expect
      .element(
        dialog.getByText(
          /Workflow files run with full Node privileges on the server\. Only save source you trust\./,
        ),
      )
      .toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Confirm", exact: true }));
    await expect.poll(() => calls.filter((call) => call.action === "saveProject").length).toBe(1);
    expect(calls.find((call) => call.action === "saveProject")).toMatchObject({
      action: "saveProject",
      projectId: "p1",
      file: "fresh.ts",
      source,
    });
    const row = page.getByRole("button", { name: /fresh\.ts/ });
    await expect.element(row).toBeVisible();
    await expect.element(row).toMatchTextContent(/In library/);
    await expect.poll(() => catalogCalls(calls).length).toBeGreaterThan(catalogsBeforeSave);
    expect(trustCalls(calls)).toHaveLength(0);
    expect(startCalls(calls)).toHaveLength(0);
    await expect
      .element(page.getByRole("dialog", { name: "New project workflow" }))
      .not.toBeInTheDocument();
    void app;
  });

  it("moves between the file list and review on a narrow screen", async () => {
    await using app = await openWorkflowApp({
      projects: [project("p1", "Alpha")],
      studio: (input) => (input.action === "project" ? { files: [releaseFile()] } : {}),
      width: 420,
      height: 800,
    });
    await openProjects();

    await expect.element(page.getByRole("button", { name: /release\.ts/ })).toBeVisible();
    expect(page.getByRole("region", { name: "File review" }).query()).toBeNull();

    await userEvent.click(page.getByRole("button", { name: /release\.ts/ }));
    await expect.element(page.getByRole("region", { name: "Source" })).toBeVisible();
    expect(page.getByRole("button", { name: /release\.ts/ }).query()).toBeNull();

    await userEvent.click(page.getByRole("button", { name: "Back to files" }));
    await expect.element(page.getByRole("button", { name: /release\.ts/ })).toBeVisible();
    expect(page.getByRole("region", { name: "File review" }).query()).toBeNull();
    void app;
  });

  it("filters project files locally, clears hidden actions on no match, and resets when switching projects", async () => {
    const calls: Array<WorkflowStudioInput> = [];
    await using app = await openWorkflowApp({
      projects: [project("p1", "Alpha"), project("p2", "Beta")],
      studio: (input) => {
        calls.push(input);
        if (input.action === "project") {
          return {
            files:
              input.projectId === "p1"
                ? [releaseFile({ trusted: true }), file("loaded.ts")]
                : [file("other.ts")],
          };
        }
        return {};
      },
    });
    await openProjects();

    await userEvent.click(page.getByRole("button", { name: /release\.ts/ }));
    await expect.element(page.getByRole("region", { name: "Source" })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Remove from library", exact: true }))
      .toBeVisible();

    const search = page.getByRole("searchbox", { name: "Search files" });
    await userEvent.fill(search, "missing");
    await expect
      .element(page.getByText("No files match your search.", { exact: true }))
      .toBeVisible();
    expect(page.getByRole("region", { name: "Source" }).query()).toBeNull();
    expect(page.getByRole("button", { name: "Run", exact: true }).query()).toBeNull();
    expect(
      page.getByRole("button", { name: "Remove from library", exact: true }).query(),
    ).toBeNull();
    expect(page.getByRole("button", { name: "Edit", exact: true }).query()).toBeNull();

    await userEvent.click(page.getByRole("button", { name: "Clear search", exact: true }));
    await expect.element(search).toHaveValue("");
    await expect.element(page.getByRole("button", { name: /release\.ts/ })).toBeVisible();
    await expect.element(page.getByRole("button", { name: /loaded\.ts/ })).toBeVisible();

    await userEvent.fill(search, "release");
    await expect.element(page.getByRole("button", { name: /release\.ts/ })).toBeVisible();
    expect(page.getByRole("button", { name: /loaded\.ts/ }).query()).toBeNull();

    await userEvent.click(page.getByRole("combobox", { name: "Project" }));
    await userEvent.click(page.getByRole("option", { name: "Beta", exact: true }));
    await expect.element(page.getByRole("button", { name: /other\.ts/ })).toBeVisible();
    await expect.element(page.getByRole("searchbox", { name: "Search files" })).toHaveValue("");
    expect(page.getByRole("button", { name: /release\.ts/ }).query()).toBeNull();
    expect(projectCalls(calls)).toHaveLength(2);
    void app;
  });

  it("keeps a loaded file's filename, fingerprint and actions readable on a narrow screen", async () => {
    await using app = await openWorkflowApp({
      projects: [project("p1", "Alpha")],
      studio: (input) =>
        input.action === "project" ? { files: [releaseFile({ trusted: true })] } : {},
      width: 360,
      height: 800,
    });
    await openProjects();
    await userEvent.click(page.getByRole("button", { name: /release\.ts/ }));

    const heading = page.getByRole("heading", { name: "release.ts", exact: true });
    const edit = page.getByRole("button", { name: "Edit", exact: true });
    const remove = page.getByRole("button", { name: "Remove from library", exact: true });
    const run = page.getByRole("button", { name: "Run", exact: true });
    await expect.element(heading).toBeVisible();
    await expect.element(edit).toBeVisible();
    await expect.element(remove).toBeVisible();
    await expect.element(run).toBeVisible();
    await expect.element(page.getByText(/release\.ts-fp1/).first()).toBeVisible();

    const headingBox = heading.element().getBoundingClientRect();
    const removeBox = remove.element().getBoundingClientRect();
    const runBox = run.element().getBoundingClientRect();
    expect(runBox.top).toBeGreaterThanOrEqual(headingBox.bottom - 1);
    expect(runBox.left).toBeGreaterThanOrEqual(removeBox.right - 1);
    expect(Math.max(headingBox.right, removeBox.right, runBox.right)).toBeLessThanOrEqual(
      window.innerWidth,
    );
    void app;
  });

  it("opens project knowledge for the selected project and keeps the selection on return", async () => {
    await using app = await openWorkflowApp({
      projects: [project("p1", "Alpha"), project("p2", "Beta")],
      studio: (input) =>
        input.action === "project"
          ? { files: input.projectId === "p1" ? [releaseFile()] : [file("other.ts")] }
          : {},
    });
    await openProjects();
    await userEvent.click(page.getByRole("combobox", { name: "Project" }));
    await userEvent.click(page.getByRole("option", { name: "Beta", exact: true }));
    await expect.element(page.getByRole("button", { name: /other\.ts/ })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: /other\.ts/ }));
    await expect.element(page.getByRole("region", { name: "Source" })).toBeVisible();

    const knowledgeButton = page.getByRole("button", {
      name: "Project knowledge",
      exact: true,
    });
    await expect.element(knowledgeButton).toBeVisible();
    await userEvent.click(knowledgeButton);
    const sheet = page.getByRole("dialog", { name: "Project knowledge" });
    await expect.element(sheet).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(sheet).not.toBeInTheDocument();
    await expect.element(page.getByRole("region", { name: "Source" })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: /other\.ts/ }))
      .toHaveAttribute("aria-current", "true");
    void app;
  });

  it("shows an empty project state", async () => {
    const calls: Array<WorkflowStudioInput> = [];
    await using app = await openWorkflowApp({
      projects: [project("p1", "Alpha")],
      studio: (input) => {
        calls.push(input);
        return input.action === "project" ? { files: [] } : {};
      },
    });
    await openProjects();

    await expect
      .element(
        page.getByText(
          "Add workflow files under .cox/workflows in this project, then choose Run here.",
          { exact: true },
        ),
      )
      .toBeVisible();
    expect(projectCalls(calls)).toEqual([{ action: "project", projectId: "p1" }]);
    void app;
  });

  it("stays read-only without permission and makes no project requests", async () => {
    const calls: Array<WorkflowStudioInput> = [];
    await using app = await openWorkflowApp({
      permissions: [AuthOrchestrationReadScope, AuthTerminalReadScope],
      projects: [project("p1", "Alpha")],
      studio: (input) => {
        calls.push(input);
        return input.action === "project" ? { files: [releaseFile()] } : {};
      },
    });
    await openLibrary();

    await expect
      .element(page.getByText("Workflow library is read-only here", { exact: true }))
      .toBeVisible();
    expect(page.getByRole("button", { name: "New workflow" }).query()).toBeNull();
    expect(
      page
        .getByRole("dialog", { name: "Workflow library" })
        .getByRole("button", { name: "Projects", exact: true })
        .query(),
    ).toBeNull();
    expect(calls).toEqual([]);
    void app;
  });

  it("explains when no projects are registered on the environment", async () => {
    const calls: Array<WorkflowStudioInput> = [];
    await using app = await openWorkflowApp({
      projects: [],
      studio: (input) => {
        calls.push(input);
        return input.action === "project" ? { files: [releaseFile()] } : {};
      },
    });
    await openProjects();

    await expect
      .element(
        page.getByText(
          "Add a project to this environment to use files in its .cox/workflows folder.",
          { exact: true },
        ),
      )
      .toBeVisible();
    expect(projectCalls(calls)).toEqual([]);
    void app;
  });
});

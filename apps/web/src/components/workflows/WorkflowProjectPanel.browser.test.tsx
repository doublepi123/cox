import {
  AuthOrchestrationReadScope,
  AuthTerminalReadScope,
  ProjectId,
  type WorkflowProjectFile,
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

const releaseFile = () =>
  file("release.ts", {
    source: "import { version } from './helpers/version.ts';\nexport default version;",
    dependencies: [{ file: "helpers/version.ts", source: "export const version = '1.2.0';" }],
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

describe("WorkflowProjectPanel", () => {
  it("discovers project workflows, reviews full source and helpers, and trusts or revokes exact content", async () => {
    const calls: Array<WorkflowStudioInput> = [];
    let files = [releaseFile(), file("trusted.ts", { trusted: true })];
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
        return {};
      },
    });
    await openProjects();

    const row = page.getByRole("button", { name: /release\.ts/ });
    await expect.element(row).toBeVisible();
    expect(projectCalls(calls)).toEqual([{ action: "project", projectId: "p1" }]);
    await expect.element(page.getByText("1 of 2 trusted", { exact: true })).toBeVisible();
    await expect.element(row).toMatchTextContent(/Not trusted/);
    await expect.element(row).toMatchTextContent(/1 helper/);
    await userEvent.click(row);

    const source = page.getByRole("region", { name: "Source" });
    await expect.element(source).toMatchTextContent(/export default version;/);
    const helpers = page.getByRole("region", { name: "Helpers" });
    await expect.element(helpers.getByText("helpers/version.ts", { exact: true })).toBeVisible();
    await expect
      .element(helpers.getByText("export const version = '1.2.0';", { exact: true }))
      .toBeVisible();
    await expect.element(page.getByText(/Node\.js code on the Cox server/)).toBeVisible();
    await expect.element(page.getByText(/Automatic triggers are separate/)).toBeVisible();

    const catalogsBeforeTrust = calls.filter((call) => call.action === "catalog").length;
    await userEvent.click(page.getByRole("button", { name: "Trust", exact: true }));
    await expect.poll(() => trustCalls(calls).length).toBe(1);
    expect(trustCalls(calls)[0]).toEqual({
      action: "trust",
      projectId: "p1",
      file: "release.ts",
      fingerprint: "release.ts-fp1",
      enabled: true,
    });
    await expect.element(page.getByText("2 of 2 trusted", { exact: true })).toBeVisible();
    await expect
      .poll(() => calls.filter((call) => call.action === "catalog").length)
      .toBe(catalogsBeforeTrust + 1);
    expect(projectCalls(calls)).toHaveLength(1);

    await userEvent.click(page.getByRole("button", { name: "Revoke trust" }));
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog).toBeVisible();
    await expect
      .element(dialog.getByRole("heading", { name: "Revoke trust for release.ts?", exact: true }))
      .toBeVisible();
    await expect
      .element(dialog.getByText(/Runs will stop starting from this project version/))
      .toBeVisible();
    expect(trustCalls(calls)).toHaveLength(1);
    await userEvent.click(dialog.getByRole("button", { name: "Cancel", exact: true }));
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    expect(trustCalls(calls)).toHaveLength(1);

    await userEvent.click(page.getByRole("button", { name: "Revoke trust" }));
    await expect.element(page.getByRole("alertdialog")).toBeVisible();
    await userEvent.click(
      page.getByRole("alertdialog").getByRole("button", { name: "Confirm", exact: true }),
    );
    await expect.poll(() => trustCalls(calls).length).toBe(2);
    expect(trustCalls(calls)[1]).toEqual({
      action: "trust",
      projectId: "p1",
      file: "release.ts",
      fingerprint: "release.ts-fp1",
      enabled: false,
    });
    await expect.element(page.getByText("1 of 2 trusted", { exact: true })).toBeVisible();
    await expect
      .poll(() => calls.filter((call) => call.action === "catalog").length)
      .toBe(catalogsBeforeTrust + 2);
    void app;
  });

  it("shows problems clearly and keeps trust disabled for a broken file", async () => {
    await using app = await openWorkflowApp({
      projects: [project("p1", "Alpha")],
      studio: (input) =>
        input.action === "project"
          ? {
              files: [
                file("broken.ts", {
                  problem: 'Unsafe import "../outside.ts": it escapes the folder.',
                }),
              ],
            }
          : {},
    });
    await openProjects();

    const row = page.getByRole("button", { name: /broken\.ts/ });
    await expect.element(row).toBeVisible();
    await userEvent.click(row);
    await expect
      .element(
        page.getByText('Unsafe import "../outside.ts": it escapes the folder.', {
          exact: true,
        }),
      )
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Trust", exact: true })).toBeDisabled();
    void app;
  });

  it("reports trust failures without changing the file status", async () => {
    await using app = await openWorkflowApp({
      projects: [project("p1", "Alpha")],
      studio: (input) => {
        if (input.action === "project") return { files: [releaseFile()] };
        if (input.action === "trust") {
          throw new Error("release.ts changed since it was reviewed.");
        }
        return {};
      },
    });
    await openProjects();

    await userEvent.click(page.getByRole("button", { name: /release\.ts/ }));
    await userEvent.click(page.getByRole("button", { name: "Trust", exact: true }));
    await expect.element(page.getByText("release.ts changed since it was reviewed.")).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: /release\.ts/ }))
      .toMatchTextContent(/Not trusted/);
    void app;
  });

  it("switches projects with one discovery request each and can retry a failed load", async () => {
    const calls: Array<WorkflowStudioInput> = [];
    let projectError = "Could not read the project folder.";
    await using app = await openWorkflowApp({
      projects: [project("p1", "Alpha"), project("p2", "Beta")],
      studio: (input) => {
        calls.push(input);
        if (input.action !== "project") return {};
        if (input.projectId === "p2" && projectError !== "") throw new Error(projectError);
        if (input.projectId === "p1") return { files: [releaseFile()] };
        return { files: [file("beta.ts")] };
      },
    });
    await openProjects();

    await expect.element(page.getByRole("button", { name: /release\.ts/ })).toBeVisible();
    expect(projectCalls(calls)).toEqual([{ action: "project", projectId: "p1" }]);

    await userEvent.click(page.getByRole("combobox", { name: "Project" }));
    await userEvent.click(page.getByRole("option", { name: "Beta" }));
    await expect
      .element(page.getByText("Could not load project workflows", { exact: true }))
      .toBeVisible();
    await expect.element(page.getByText("Could not read the project folder.")).toBeVisible();
    await expect.poll(() => projectCalls(calls).length).toBe(2);
    expect(projectCalls(calls)[1]).toEqual({ action: "project", projectId: "p2" });

    projectError = "";
    await userEvent.click(page.getByRole("button", { name: "Try again" }));
    await expect.element(page.getByRole("button", { name: /beta\.ts/ })).toBeVisible();
    await expect.poll(() => projectCalls(calls).length).toBe(3);
    expect(projectCalls(calls)[2]).toEqual({ action: "project", projectId: "p2" });

    await userEvent.click(page.getByRole("combobox", { name: "Project" }));
    await userEvent.click(page.getByRole("option", { name: "Alpha" }));
    await expect.element(page.getByRole("button", { name: /release\.ts/ })).toBeVisible();
    await expect.poll(() => projectCalls(calls).length).toBe(4);
    expect(projectCalls(calls)[3]).toEqual({ action: "project", projectId: "p1" });
    void app;
  });

  it("creates and edits through WorkflowAuthor with the project and refreshes on save", async () => {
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
            trusted: false,
            dependencies: [],
          };
          files = [...files.filter((candidate) => candidate.file !== input.file), saved];
          return { files: [...files] };
        }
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
    await expect.element(page.getByRole("dialog", { name: "New project workflow" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Manual code", exact: true }));
    await expect.element(page.getByRole("textbox", { name: "File name" })).toHaveValue("");
    const source = 'workflow("fresh", { version: 1 }, Effect.void);';
    await userEvent.fill(page.getByRole("textbox", { name: "File name" }), "fresh.ts");
    await userEvent.fill(page.getByRole("textbox", { name: "Workflow source" }), source);
    await userEvent.click(page.getByRole("button", { name: "Save project draft" }));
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
    await userEvent.click(dialog.getByRole("button", { name: "Confirm", exact: true }));
    await expect.poll(() => calls.filter((call) => call.action === "saveProject").length).toBe(1);
    expect(calls.find((call) => call.action === "saveProject")).toMatchObject({
      action: "saveProject",
      projectId: "p1",
      file: "fresh.ts",
      source,
    });
    await expect.element(page.getByRole("button", { name: /fresh\.ts/ })).toBeVisible();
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

    await expect.element(page.getByText("No project workflows yet", { exact: true })).toBeVisible();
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
      .element(page.getByText("No projects registered on this environment", { exact: true }))
      .toBeVisible();
    expect(projectCalls(calls)).toEqual([]);
    void app;
  });
});

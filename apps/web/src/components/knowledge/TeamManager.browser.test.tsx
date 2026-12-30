import {
  type AgentDirectoryWrite,
  KnowledgeError,
  type TaskRole,
  type TeamProfile,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { CLAUDE_PROVIDER, CODEX_PROVIDER } from "../../../test/fakeEnvironment";
import { answerRpc, openWorkflowApp, PROJECT_ID } from "../../../test/workflowApp";
import { setLanguagePreference } from "../../i18n";

const button = (name: string) => page.getByRole("button", { name, exact: true });
const textbox = (name: string) => page.getByRole("textbox", { name, exact: true });
const combo = (name: string) => page.getByRole("combobox", { name, exact: true });
const route = `/agents?project=${PROJECT_ID}`;
type TestDirectorySnapshot = {
  revision: string;
  local: TaskRole[];
  globals: TaskRole[];
  teams: TeamProfile[];
  globalTeams: TeamProfile[];
};
const role = (id: string, name: string): TaskRole => ({
  id,
  name,
  model: null,
  instructions: `${name} responsibilities`,
  runtimeMode: "approval-required",
  skills: [],
  worktree: false,
  concurrency: 1,
  budget: null,
  shortcuts: [],
});
const lead = role("role-lead", "Lead");
const developer = role("role-developer", "Developer");
const reviewer = role("role-reviewer", "Reviewer");
const team = (id: string, name: string, isDefault: boolean): TeamProfile => ({
  id,
  name,
  description: `${name} description`,
  leadId: lead.id,
  members: [{ roleId: developer.id, assignment: "Implement", required: true }],
  strategy: "adaptive",
  parallelism: 2,
  maxSteps: 16,
  nativeParallel: false,
  isDefault,
});

function directory({
  local = [lead, developer, reviewer],
  globals = [],
  teams = [],
  globalTeams = [],
  language = "en",
  failAt,
}: {
  local?: readonly TaskRole[];
  globals?: readonly TaskRole[];
  teams?: readonly TeamProfile[];
  globalTeams?: readonly TeamProfile[];
  language?: "en" | "zh";
  failAt?: number;
} = {}) {
  setLanguagePreference(language);
  const writes: AgentDirectoryWrite[] = [];
  const snapshot: TestDirectorySnapshot = {
    revision: "0",
    local: [...local],
    globals: [...globals],
    teams: [...teams],
    globalTeams: [...globalTeams],
  };
  const read = answerRpc(WS_METHODS.projectsAgentDirectory, () => Effect.succeed(snapshot));
  const write = answerRpc(WS_METHODS.projectsAgentDirectoryWrite, (input: AgentDirectoryWrite) => {
    writes.push(input);
    if (writes.length === failAt) {
      return Effect.fail(
        new KnowledgeError({ message: "The directory changed. Refresh and retry." }),
      );
    }
    const { change } = input;
    const roleKey = input.scope === "global" ? "globals" : "local";
    const teamKey = input.scope === "global" ? "globalTeams" : "teams";
    if (change.type === "save") {
      snapshot[roleKey] = [
        ...snapshot[roleKey].filter((item) => item.id !== change.role.id),
        change.role,
      ];
    } else if (change.type === "remove") {
      snapshot[roleKey] = snapshot[roleKey].filter((item) => item.id !== change.roleId);
    } else if (change.type === "saveTeam") {
      if (change.roles?.length) {
        const added = change.roles.filter(
          (role) => !snapshot[roleKey].some((item) => item.id === role.id),
        );
        snapshot[roleKey] = [...snapshot[roleKey], ...added];
      }
      const current = snapshot[teamKey] ?? [];
      const next = current
        .filter((item) => item.id !== change.team.id)
        .map((item) => (change.team.isDefault ? { ...item, isDefault: false } : item));
      snapshot[teamKey] = [...next, change.team];
    } else {
      snapshot[teamKey] = (snapshot[teamKey] ?? []).filter((item) => item.id !== change.teamId);
    }
    snapshot.revision = String(writes.length);
    return Effect.succeed(snapshot);
  });
  return {
    writes,
    get snapshot() {
      return snapshot;
    },
    [Symbol.dispose]() {
      read[Symbol.dispose]();
      write[Symbol.dispose]();
      setLanguagePreference("system");
    },
  };
}

it("creates an adaptive team with ordered assignments, native permission and useful headroom", async () => {
  using directoryState = directory();
  await using _app = await openWorkflowApp({ route });
  await button("New team").click();
  await textbox("Name").fill("Release team");
  await textbox("Description").fill("Ship safely");
  expect(
    (page.getByRole("spinbutton", { name: /Max steps/ }).element() as HTMLInputElement).value,
  ).toBe("16");
  await page.getByRole("spinbutton", { name: "Parallelism (1–8)", exact: true }).fill("3");
  await textbox("Assignment for member 1").fill("Implement");
  await button("Add member").click();
  await combo("Member 2").selectOptions(reviewer.id);
  await textbox("Assignment for member 2").fill("Review");
  await button("Move member 2 up").click();
  await page.getByRole("checkbox", { name: "Limit cost", exact: true }).click();
  await page.getByRole("spinbutton", { name: "Cost limit amount", exact: true }).fill("42.50");
  await page.getByRole("switch", { name: "Allow native parallel", exact: true }).click();
  await button("Save").click();
  await expect.poll(() => directoryState.writes.length).toBe(1);
  const change = directoryState.writes[0]?.change;
  if (change?.type !== "saveTeam") throw new Error("Missing team write");
  expect(change.team).toMatchObject({
    name: "Release team",
    description: "Ship safely",
    leadId: lead.id,
    strategy: "adaptive",
    parallelism: 3,
    maxSteps: 16,
    maxCostUsd: 42.5,
    nativeParallel: true,
    isDefault: true,
  });
  expect(change.team.members).toEqual([
    { roleId: reviewer.id, assignment: "Review", required: true },
    { roleId: developer.id, assignment: "Implement", required: true },
  ]);
  expect(change.team.members.some((member) => member.roleId === change.team.leadId)).toBe(false);
});

it("sets one default, duplicates, edits and deletes real team records", async () => {
  const first = team("team-first", "First", true);
  const second = team("team-second", "Second", false);
  using directoryState = directory({ teams: [first, second] });
  await using _app = await openWorkflowApp({ route });
  await button("Set default").click();
  await expect.poll(() => directoryState.writes.length).toBe(1);
  expect(directoryState.writes[0]?.change).toMatchObject({
    type: "saveTeam",
    team: { id: second.id, isDefault: true },
  });
  expect(directoryState.snapshot.teams?.filter((item) => item.isDefault)).toHaveLength(1);
  await button("Duplicate Second").click();
  await expect.element(button("Edit Second copy")).toBeVisible();
  const duplicateWrite = directoryState.writes[1]?.change;
  if (duplicateWrite?.type !== "saveTeam") throw new Error("Missing duplicate");
  expect(duplicateWrite.team.id).not.toBe(second.id);
  expect(duplicateWrite.team.isDefault).toBe(false);
  await button("Edit Second copy").click();
  await textbox("Name").fill("Second renamed");
  await button("Save").click();
  await expect.poll(() => directoryState.writes.length).toBe(3);
  expect(directoryState.snapshot.teams?.some((item) => item.name === "Second renamed")).toBe(true);
  await button("Delete Second").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Confirm", exact: true }).click();
  await expect.poll(() => directoryState.writes.length).toBe(4);
  expect(directoryState.writes[3]?.change).toEqual({ type: "removeTeam", teamId: second.id });
});

it("reuses the complete AgentEditor and preserves advanced member settings", async () => {
  const existing: TaskRole = {
    ...lead,
    name: "Legacy",
    model: { instanceId: CODEX_PROVIDER.instanceId, model: CODEX_PROVIDER.models[0]!.slug },
    skills: ["pinned"],
    budget: 4321,
    shortcuts: [{ id: "shortcut-1", name: "Inspect", text: "Inspect the call chain" }],
  };
  using directoryState = directory({ local: [existing] });
  await using _app = await openWorkflowApp({ route, providers: [CODEX_PROVIDER] });
  await button("Members").click();
  await button("Edit Legacy").click();
  await expect.element(combo("Provider")).toBeVisible();
  await expect.element(combo("Model")).toBeVisible();
  await expect.element(button("Global")).toBeDisabled();
  await textbox("Name").fill("Legacy updated");
  await textbox("Role instructions").fill("Keep advanced settings");
  await page.getByText(/^Run settings/).click();
  await combo("Permissions").selectOptions("auto-accept-edits");
  await button("Save").click();
  await expect.poll(() => directoryState.writes.length).toBe(1);
  const change = directoryState.writes[0]?.change;
  if (change?.type !== "save") throw new Error("Missing member write");
  expect(change.role).toMatchObject({
    id: existing.id,
    name: "Legacy updated",
    instructions: "Keep advanced settings",
    model: existing.model,
    skills: existing.skills,
    budget: 4321,
    shortcuts: existing.shortcuts,
    runtimeMode: "auto-accept-edits",
  });
});

it("adds a global member with the full-access Codex preset before another provider", async () => {
  const codex = {
    ...CODEX_PROVIDER,
    instanceId: "office-codex",
    models: [
      ...CODEX_PROVIDER.models,
      {
        slug: "preferred",
        name: "Preferred",
        isCustom: false,
        capabilities: null,
        isDefault: true,
      },
    ],
  };
  using directoryState = directory({ local: [] });
  await using _app = await openWorkflowApp({
    route,
    providers: [CLAUDE_PROVIDER, codex],
    settings: {
      providerInstances: {
        "office-codex": { driver: "codex", enabled: true },
        claudeAgent: { driver: "claudeAgent", enabled: true },
      },
      defaultModelSelection: { instanceId: "claudeAgent", model: "claude-opus-4-6" },
    },
  });
  await button("Members").click();
  await button("Add member").click();
  await button("Review").click();
  await expect.element(textbox("Name")).toHaveValue("Code reviewer");
  await button("Global").click();
  await button("Save").click();
  await expect.poll(() => directoryState.writes.length).toBe(1);
  expect(directoryState.writes[0]).toMatchObject({
    scope: "global",
    change: {
      type: "save",
      role: {
        name: "Code reviewer",
        model: { instanceId: "office-codex", model: "preferred" },
        runtimeMode: "full-access",
      },
    },
  });
});

it("uses natural Chinese preset names without changing English preset keys", async () => {
  using _directory = directory({ local: [], language: "zh" });
  await using _app = await openWorkflowApp({ route });
  await button("成员").click();
  await button("添加成员").click();
  expect(
    (page.getByRole("dialog").getByRole("textbox").first().element() as HTMLInputElement).value,
  ).toBe("开发工程师");
  await button("取消").click();
  expect(_directory.writes).toEqual([]);
});

it("keeps template preview within mobile and desktop widths without writing", async () => {
  using directoryState = directory({ local: [] });
  await using _app = await openWorkflowApp({ route, width: 390, height: 844 });
  await button("Templates").click();
  await page.getByRole("button", { name: /Development team/ }).click();
  await expect.element(page.getByText("Creation preview", { exact: true })).toBeVisible();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  await page.viewport(1280, 800);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  await button("Cancel").click();
  expect(directoryState.writes).toEqual([]);
});

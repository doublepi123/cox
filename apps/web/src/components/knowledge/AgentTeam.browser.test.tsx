import {
  AuthSettingsWriteScope,
  AuthStandardClientScopes,
  type AgentDirectoryWrite,
  KnowledgeError,
  ProviderInstanceId,
  type TaskRole,
  type TaskSpecialty,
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
const combo = (name: string) => page.getByRole("combobox", { name, exact: true });
const route = `/agents?project=${PROJECT_ID}`;
type TestDirectorySnapshot = {
  revision: string;
  local: TaskRole[];
  globals: TaskRole[];
  teams: TeamProfile[];
  globalTeams: TeamProfile[];
};
const role = (id: string, name: string, specialty: TaskSpecialty): TaskRole => ({
  id,
  name,
  specialty,
  model: null,
  instructions: `${name} instructions`,
  runtimeMode: "approval-required",
  skills: [],
  worktree: false,
  concurrency: 1,
  budget: null,
  shortcuts: [],
});
const codex = {
  ...CODEX_PROVIDER,
  instanceId: "office-codex",
  models: [
    ...CODEX_PROVIDER.models,
    { slug: "preferred", name: "Preferred", isCustom: false, capabilities: null, isDefault: true },
  ],
};
const settings = {
  providerInstances: {
    "office-codex": { driver: "codex", enabled: true },
    claudeAgent: { driver: "claudeAgent", enabled: true },
  },
  defaultModelSelection: { instanceId: "claudeAgent", model: "claude-opus-4-6" },
};

const model = (slug: string) => ({ slug, name: slug, isCustom: false, capabilities: null });
const explicitCodex = {
  ...CODEX_PROVIDER,
  models: [
    model("gpt-6-luna"),
    {
      ...model("gpt-6.3-astra"),
      capabilities: {
        optionDescriptors: [
          {
            type: "select",
            role: "reasoning",
            id: "effort",
            label: "Effort",
            options: [
              { id: "medium", label: "Medium" },
              { id: "high", label: "High" },
            ],
          },
        ],
      },
    },
  ],
};
const explicitOther = {
  ...CLAUDE_PROVIDER,
  models: [model("xai/grok-4.7"), model("zai/glm-5.4"), model("moonshot/kimi-k3")],
};
const explicitApp = {
  route,
  providers: [explicitCodex, explicitOther],
  settings: {
    providerInstances: {
      codex: { driver: "codex" },
      claudeAgent: { driver: "claudeAgent", enabled: true },
    },
  },
};

function directory({
  local = [],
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
    } else if (change.type === "saveTeam") {
      const added = (change.roles ?? []).filter(
        (role) => !snapshot[roleKey].some((item) => item.id === role.id),
      );
      snapshot[roleKey] = [...snapshot[roleKey], ...added];
      snapshot[teamKey] = [...(snapshot[teamKey] ?? []), change.team];
    } else {
      throw new Error("Expected a member or team save");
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

it("previews without writing, then atomically creates 研发团队 with missing Codex roles and headroom", async () => {
  const existingLead = {
    ...role("global-lead", "Custom lead", "orchestrator"),
    model: { instanceId: ProviderInstanceId.make("custom"), model: "unchanged" },
  };
  using directoryState = directory({ globals: [existingLead], language: "zh" });
  await using _app = await openWorkflowApp({
    route,
    providers: [explicitOther, codex],
    settings,
  });
  await button("模板").click();
  await page.getByRole("button", { name: /研发团队/ }).click();
  await expect.element(page.getByText("创建预览", { exact: true })).toBeVisible();
  await button("取消").click();
  expect(directoryState.writes).toEqual([]);
  await button("模板").click();
  await page.getByRole("button", { name: /研发团队/ }).click();
  await button("创建团队").click();
  await expect.poll(() => directoryState.writes.length).toBe(1);
  const change = directoryState.writes[0]?.change;
  if (change?.type !== "saveTeam") throw new Error("Missing template write");
  expect(change.team).toMatchObject({
    name: "研发团队",
    leadId: existingLead.id,
    strategy: "adaptive",
    maxSteps: 16,
    nativeParallel: false,
    isDefault: true,
  });
  expect(change.team.members).toHaveLength(3);
  expect(change.team.members.some((member) => member.roleId === existingLead.id)).toBe(false);
  expect(change.roles?.map((item) => item.name)).toEqual([
    "开发工程师",
    "代码审查员",
    "测试工程师",
  ]);
  expect(change.roles?.map((item) => item.model?.instanceId)).toEqual([
    "office-codex",
    "office-codex",
    "office-codex",
  ]);
  expect(change.roles?.map((item) => item.fallbacks?.length ?? 0)).toContain(3);
  expect(directoryState.snapshot.globals).toEqual([existingLead]);
  expect(directoryState.snapshot.local).toHaveLength(3);
});

it("keeps global templates global-only while project templates can reuse global members", async () => {
  const localReviewer = role("local-reviewer", "Project reviewer", "reviewer");
  const globalExplorer = role("global-explorer", "Explorer", "explorer");
  using directoryState = directory({ local: [localReviewer], globals: [globalExplorer] });
  await using _app = await openWorkflowApp({ route, providers: [codex] });
  await button("Templates").click();
  await button("Global").click();
  await page.getByRole("button", { name: /Code review/ }).click();
  await button("Create team").click();
  await expect.poll(() => directoryState.writes.length).toBe(1);
  const change = directoryState.writes[0]?.change;
  if (change?.type !== "saveTeam") throw new Error("Missing global template write");
  expect(directoryState.writes[0]?.scope).toBe("global");
  expect(change.team).toMatchObject({
    leadId: null,
    strategy: "sequence",
    parallelism: 1,
    maxSteps: 2,
  });
  expect(change.team.members.map((member) => member.roleId)).toEqual([
    globalExplorer.id,
    change.roles?.[0]?.id,
  ]);
  expect(change.roles?.map((item) => item.name)).toEqual(["Reviewer"]);
  expect(directoryState.snapshot.local).toEqual([localReviewer]);
  expect(directoryState.snapshot.globals).toHaveLength(2);
});

it("keeps explicit model and permission choices when changing specialties and saves fallback order", async () => {
  using team = directory();
  await using _app = await openWorkflowApp(explicitApp);
  await button("Members").click();
  await button("Add member").click();
  await button("Oracle").click();
  await combo("Model").selectOptions("gpt-6-luna");
  await page.getByText(/^Run settings/).click();
  await combo("Permissions").selectOptions("auto-accept-edits");
  await button("Engineer").click();
  await page.getByText(/^Fallback models/).click();
  await button("Move down").first().click();
  await button("Save").click();
  await expect.element(button("Edit Engineer")).toBeVisible();
  const role = team.snapshot.local[0];
  expect(role).toMatchObject({
    specialty: "engineer",
    model: { model: "gpt-6-luna" },
    runtimeMode: "auto-accept-edits",
  });
  expect(role?.fallbacks?.map((item) => item.model)).toEqual([
    "gpt-6.3-astra",
    "zai/glm-5.4",
    "moonshot/kimi-k3",
  ]);
  await button("Edit Engineer").click();
  await page
    .getByRole("dialog")
    .getByText(/^Fallback models/)
    .click();
  await page
    .getByRole("button", { name: /Remove fallback model/ })
    .first()
    .click();
  await button("Save").click();
  await expect
    .poll(() => team.snapshot.local[0]?.fallbacks?.map((item) => item.model))
    .toEqual(["zai/glm-5.4", "moonshot/kimi-k3"]);
});

it("does not allow global template creation without settings access", async () => {
  using directoryState = directory();
  await using _app = await openWorkflowApp({
    route,
    permissions: AuthStandardClientScopes.filter((scope) => scope !== AuthSettingsWriteScope),
  });
  await button("Templates").click();
  await expect.element(button("Global")).toBeDisabled();
  expect(directoryState.writes).toEqual([]);
});

it("keeps the preview open with an actionable error after a conflicting atomic write", async () => {
  using directoryState = directory({ failAt: 1 });
  await using _app = await openWorkflowApp({ route, providers: [codex] });
  await button("Templates").click();
  await page.getByRole("button", { name: /Development team/ }).click();
  await button("Create team").click();
  await expect.element(page.getByRole("dialog").getByRole("alert")).toBeVisible();
  expect(page.getByRole("dialog").getByRole("alert").element().textContent).toContain(
    "directory changed",
  );
  expect(directoryState.snapshot.teams).toEqual([]);
  expect(directoryState.writes).toHaveLength(1);
  await button("Cancel").click();
});

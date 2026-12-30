import {
  AuthSettingsWriteScope,
  AuthStandardClientScopes,
  KnowledgeError,
  type AgentDirectory,
  type AgentDirectoryWrite,
  type TaskRole,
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
const preview = () => button("Preview default team").click();
const install = () => button("Install team");
const route = `/agents?project=${PROJECT_ID}`;
const model = (slug: string) => ({ slug, name: slug, isCustom: false, capabilities: null });
const codex = {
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
const other = {
  ...CLAUDE_PROVIDER,
  models: [model("xai/grok-4.7"), model("zai/glm-5.4"), model("moonshot/kimi-k3")],
};
const app = {
  route,
  providers: [codex, other],
  settings: {
    providerInstances: {
      codex: { driver: "codex" },
      claudeAgent: { driver: "claudeAgent", enabled: true },
    },
  },
};
const existing: TaskRole = {
  id: "7450ca39-e749-4a95-ad11-71c9c529ad90",
  name: "Engineer",
  model: null,
  instructions: "Keep this custom instruction",
  runtimeMode: "approval-required",
  skills: [],
  worktree: false,
  concurrency: 1,
  budget: null,
  shortcuts: [],
};

function directory(initial: readonly TaskRole[] = [], failAt?: number) {
  setLanguagePreference("en");
  const writes: AgentDirectoryWrite[] = [];
  let data: AgentDirectory = { revision: "0", local: [], globals: initial };
  const read = answerRpc(WS_METHODS.projectsAgentDirectory, () => Effect.succeed(data));
  const write = answerRpc(WS_METHODS.projectsAgentDirectoryWrite, (input: AgentDirectoryWrite) => {
    writes.push(input);
    if (input.revision !== data.revision || writes.length === failAt)
      return Effect.fail(
        new KnowledgeError({ message: "The team changed. Refresh before saving." }),
      );
    if (input.change.type !== "save") throw new Error("Unexpected deletion");
    const key = input.scope === "global" ? "globals" : "local";
    const { role } = input.change;
    data = {
      ...data,
      [key]: [...data[key].filter((item) => item.id !== role.id), role],
      revision: String(writes.length),
    };
    return Effect.succeed(data);
  });
  return {
    writes,
    get snapshot() {
      return data;
    },
    [Symbol.dispose]() {
      read[Symbol.dispose]();
      write[Symbol.dispose]();
      setLanguagePreference("system");
    },
  };
}

it("previews without writing, then installs the missing global specialties once using supported models and modes", async () => {
  using team = directory([existing]);
  await using _app = await openWorkflowApp({ ...app, width: 320 });
  await preview();
  await expect.element(install()).toBeEnabled();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  await button("Cancel").click();
  expect(team.writes).toEqual([]);
  await preview();
  await install().click();
  await expect.element(button("Edit QA")).toBeInTheDocument();
  const { globals, local } = team.snapshot;
  expect(local).toEqual([]);
  expect(globals[0]).toEqual(existing);
  expect(globals.slice(1).map((r) => [r.specialty, r.model?.model, r.runtimeMode])).toEqual([
    ["orchestrator", "gpt-6.3-astra", "full-access"],
    ["explorer", "xai/grok-4.7", "approval-required"],
    ["librarian", "gpt-6-luna", "approval-required"],
    ["oracle", "gpt-6.3-astra", "approval-required"],
    ["engineer", "zai/glm-5.4", "full-access"],
    ["designer", "gpt-6.3-astra", "full-access"],
    ["reviewer", "moonshot/kimi-k3", "approval-required"],
    ["qa", "gpt-6-luna", "approval-required"],
  ]);
  expect(globals[1]?.model?.options).toEqual([{ id: "effort", value: "high" }]);
  expect(globals[2]?.model?.options).toBeUndefined();
  expect(globals[5]?.name).toBe("Engineer 2");
  for (const role of globals.slice(1)) {
    expect(role.shortcuts).toHaveLength(2);
    expect(new Set([role.model, ...(role.fallbacks ?? [])].map((m) => m?.model)).size).toBe(4);
  }
  await preview();
  await expect.element(install()).toBeDisabled();
  expect(team.writes).toHaveLength(8);
});

it("prefers a full-access Codex orchestrator over OMO and upgrades installed defaults only on request", async () => {
  using team = directory();
  await using _app = await openWorkflowApp({
    route,
    providers: [
      { ...CODEX_PROVIDER, instanceId: "omo", driver: "omo", models: [model("cox/gpt-6.3-astra")] },
      { ...CODEX_PROVIDER, instanceId: "office-codex" },
    ],
    settings: {
      providerInstances: {
        omo: { driver: "omo", enabled: true },
        "office-codex": { driver: "codex", enabled: true },
      },
    },
  });
  await preview();
  await install().click();
  await expect.element(button("Edit QA")).toBeVisible();
  const leader = team.snapshot.globals.find((r) => r.specialty === "orchestrator");
  expect(leader).toMatchObject({
    model: { instanceId: "office-codex" },
    runtimeMode: "full-access",
  });
  if (!leader) throw new Error("Missing orchestrator");
  await button("Edit Orchestrator").click();
  await combo("Provider").selectOptions("omo");
  await page.getByText(/^Run settings/).click();
  await combo("Permissions").selectOptions("approval-required");
  await button("Save").click();
  await expect.element(button("Edit Orchestrator")).toBeVisible();
  await preview();
  await expect.element(install()).toBeDisabled();
  await page.getByRole("checkbox", { name: "Upgrade original presets", exact: true }).click();
  await install().click();
  await expect
    .poll(() => team.snapshot.globals.find((r) => r.id === leader.id))
    .toMatchObject({
      model: leader.model,
      runtimeMode: "full-access",
    });
});

it("requires opt-in for original profiles, preserves their IDs and manual settings and skips edited profiles", async () => {
  const original: TaskRole = {
    ...existing,
    name: "统筹 · Orchestrator",
    runtimeMode: "full-access",
    model: { instanceId: codex.instanceId, model: "gpt-6-luna" },
    budget: 4321,
    instructions:
      "你对任务的最终结果负责。先读项目规则、现状和已有改动，确定用户要看到的结果与验收办法。小事直接完成；复杂任务拆出依赖和文件边界。按需用 Explorer 找代码、Librarian 核对文档、Oracle 判断风险、Designer 做界面、Fixer 落地、Observer 核对图像。仅在要求会审时交给 Council 汇总真实意见。只用当前实际可用且获准的委派入口，不能派就自己做，不假称已派工。并行工作不得争写文件。亲自核查产出、跑关键路径，中文报告结果、证据和遗留风险。只要求方案时不动代码；不擅自发布或清理他人改动。",
    shortcuts: [
      {
        id: "5014dd7b-2f9c-4292-b6d3-6a1f92de7339",
        name: "拆解任务",
        text: "只做规划：列出目标、依赖、各岗位交付物和可执行的验收步骤。",
      },
      {
        id: "b089e7b7-f5e0-4be2-9b0a-b6567f021a37",
        name: "推进到验收",
        text: "按任务已授权范围执行，核对每条验收条件，给出实测证据与阻塞项。",
      },
    ],
  };
  const edited = {
    ...existing,
    id: "c18dad4d-f643-4b1b-bec1-485da2bdc137",
    name: "开发修复 · Fixer",
  };
  using team = directory([original, edited]);
  await using _app = await openWorkflowApp({ ...app, width: 390 });
  await preview();
  await install().click();
  await expect.element(button("Edit QA")).toBeInTheDocument();
  expect(team.snapshot.globals.slice(0, 2)).toEqual([original, edited]);
  await preview();
  await expect.element(install()).toBeDisabled();
  await page.getByRole("checkbox", { name: "Upgrade original presets", exact: true }).click();
  await install().click();
  await expect.element(button("Edit Orchestrator")).toBeVisible();
  const upgraded = team.snapshot.globals.find((r) => r.id === original.id);
  expect(upgraded).toMatchObject({
    specialty: "orchestrator",
    model: original.model,
    budget: 4321,
    runtimeMode: "full-access",
  });
  expect(upgraded?.shortcuts.map((s) => s.id)).toEqual(original.shortcuts.map((s) => s.id));
  expect(team.snapshot.globals.find((r) => r.id === edited.id)).toEqual(edited);
  expect(team.writes).toHaveLength(7);
});

it("keeps explicit model and permission choices when changing specialties and saves fallback order", async () => {
  using team = directory();
  await using _app = await openWorkflowApp(app);
  await button("Add agent").click();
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

it("stops on a conflicting revision and resumes only missing roles after refreshing", async () => {
  using team = directory([], 3);
  await using _app = await openWorkflowApp({
    ...app,
    providers: [codex, { ...other, auth: { status: "unauthenticated" } }],
  });
  await preview();
  await install().click();
  await expect.element(page.getByRole("dialog").getByRole("alert")).toBeVisible();
  expect(team.writes).toHaveLength(3);
  const saved = team.snapshot.globals;
  expect(saved).toHaveLength(2);
  await page.getByRole("dialog").getByRole("button", { name: "Refresh" }).click();
  await expect.element(button("Edit Explorer")).toBeVisible();
  await preview();
  await install().click();
  await expect.element(button("Edit QA")).toBeVisible();
  expect(team.snapshot.globals.slice(0, 2)).toEqual(saved);
  expect(team.snapshot.globals).toHaveLength(8);
  expect(team.snapshot.globals.every((r) => r.model?.instanceId === codex.instanceId)).toBe(true);
});

it("does not offer global installation without settings access", async () => {
  using team = directory();
  await using _app = await openWorkflowApp({
    route,
    permissions: AuthStandardClientScopes.filter((scope) => scope !== AuthSettingsWriteScope),
  });
  await expect.element(button("Add agent")).toBeVisible();
  expect(button("Preview default team").query()).toBeNull();
  expect(team.writes).toEqual([]);
});

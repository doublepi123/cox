import { type AgentDirectoryWrite, type TaskRole, WS_METHODS } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { CLAUDE_PROVIDER, CODEX_PROVIDER } from "../../../test/fakeEnvironment";
import { answerRpc, openWorkflowApp, PROJECT_ID } from "../../../test/workflowApp";
import { setLanguagePreference } from "../../i18n";

const button = (name: string) => page.getByRole("button", { name, exact: true });
const textbox = (name: string) => page.getByRole("textbox", { name, exact: true });
const permissions = () => page.getByRole("combobox", { name: "Permissions" });
const openSettings = () => page.getByText(/^Run settings/).click();
const addAgent = async () => {
  await button("Members").click();
  await button("Add member").click();
};
const route = `/agents?project=${PROJECT_ID}`;
const skill = (name: string) => ({ name, enabled: true, path: `/skills/${name}` });
const alternate = {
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

function directory(initial: readonly TaskRole[] = []) {
  setLanguagePreference("en");
  const writes: AgentDirectoryWrite[] = [];
  const snapshot = { revision: "0", local: initial, globals: [] };
  const read = answerRpc(WS_METHODS.projectsAgentDirectory, () => Effect.succeed(snapshot));
  const write = answerRpc(WS_METHODS.projectsAgentDirectoryWrite, (input: AgentDirectoryWrite) => {
    writes.push(input);
    const { change } = input;
    if (change.type === "save") snapshot.local = [change.role];
    snapshot.revision = String(writes.length);
    return Effect.succeed(snapshot);
  });
  return {
    writes,
    [Symbol.dispose]() {
      read[Symbol.dispose]();
      write[Symbol.dispose]();
      setLanguagePreference("system");
    },
  };
}

it("applies a full-access preset with the Codex driver before another default", async () => {
  using team = directory();
  await using _app = await openWorkflowApp({
    route,
    settings,
    providers: [CLAUDE_PROVIDER, alternate],
  });
  await addAgent();
  await button("Review").click();
  await button("Save").click();
  await expect.poll(() => team.writes.length).toBe(1);
  const saved = team.writes[0]?.change;
  if (saved?.type !== "save") throw new Error("Missing agent");
  expect(saved.role).toMatchObject({
    name: "Code reviewer",
    model: { instanceId: "office-codex", model: "preferred" },
    runtimeMode: "full-access",
    worktree: false,
    skills: "all",
  });
  expect(saved.role.instructions.trim()).not.toBe("");
  expect(saved.role.shortcuts[0]?.text.trim()).toBeTruthy();
  await button("Edit Code reviewer").click();
  await expect.element(textbox("Role instructions")).toHaveValue(saved.role.instructions);
  await button("Cancel").click();
  await addAgent();
  await button("Review").click();
  await expect.element(textbox("Name")).toHaveValue("Code reviewer 2");
  expect(team.writes).toHaveLength(1);
});

it("keeps provider choices and per-preset edits when switching away and back", async () => {
  using team = directory();
  await using _app = await openWorkflowApp({
    route,
    settings,
    providers: [CLAUDE_PROVIDER, alternate],
  });
  await addAgent();
  await button("Custom").click();
  await textbox("Name").fill("Accessibility");
  await textbox("Role instructions").fill("Check screen reader navigation");
  await page.getByRole("combobox", { name: "Provider" }).selectOptions("claudeAgent");
  await button("Test").click();
  await expect.element(textbox("Name")).toHaveValue("Test engineer");
  await button("Custom").click();
  await button("Save").click();
  await expect.poll(() => team.writes.length).toBe(1);
  expect(team.writes[0]?.change).toMatchObject({
    role: {
      name: "Accessibility",
      instructions: "Check screen reader navigation",
      shortcuts: [],
      model: { instanceId: "claudeAgent", model: "claude-opus-4-6" },
    },
  });
});

it("inherits the project default rather than selecting a signed-out Codex", async () => {
  using team = directory();
  await using _app = await openWorkflowApp({
    route,
    settings,
    providers: [CLAUDE_PROVIDER, { ...alternate, auth: { status: "unauthenticated" } }],
  });
  await addAgent();
  await button("Save").click();
  await expect.poll(() => team.writes.length).toBe(1);
  expect(team.writes[0]?.change).toMatchObject({
    role: { name: "Developer", model: null, runtimeMode: "full-access" },
  });
});

it("defaults every preset to full access but keeps a manual downgrade across presets and edits", async () => {
  using team = directory();
  await using _app = await openWorkflowApp({ route });
  await addAgent();
  await openSettings();
  expect(permissions().element()).toHaveValue("full-access");
  for (const preset of ["Review", "Plan", "Design", "Custom", "Test"]) {
    await button(preset).click();
    expect(permissions().element()).toHaveValue("full-access");
  }
  await permissions().selectOptions("approval-required");
  await button("Develop").click();
  await expect.element(permissions()).toHaveValue("approval-required");
  await button("Save").click();
  await expect.poll(() => team.writes.length).toBe(1);
  expect(team.writes[0]?.change).toMatchObject({ role: { runtimeMode: "approval-required" } });
  await button("Edit Developer").click();
  await openSettings();
  await expect.element(permissions()).toHaveValue("approval-required");
});

it("keeps a workspace-write Codex even when it cannot run supervised", async () => {
  using team = directory();
  await using _app = await openWorkflowApp({
    route,
    settings,
    providers: [
      CLAUDE_PROVIDER,
      { ...alternate, supportedRuntimeModes: ["auto-accept-edits", "auto"] },
    ],
  });
  await addAgent();
  await button("Save").click();
  await expect.poll(() => team.writes.length).toBe(1);
  expect(team.writes[0]?.change).toMatchObject({
    role: { model: { instanceId: "office-codex" }, runtimeMode: "auto" },
  });
});

it("uses the best available fallback for the selected provider and project", async () => {
  using team = directory();
  using _limits = answerRpc(WS_METHODS.serverGetProviderRuntimeModeLimits, () =>
    Effect.succeed({ limits: [{ mode: "auto", reason: "project-settings" }] }),
  );
  await using _app = await openWorkflowApp({
    route,
    settings,
    providers: [
      {
        ...CLAUDE_PROVIDER,
        supportedRuntimeModes: ["approval-required", "auto", "auto-accept-edits"],
      },
      { ...alternate, supportedRuntimeModes: ["approval-required"] },
    ],
  });
  await addAgent();
  await openSettings();
  await expect.element(permissions()).toHaveValue("approval-required");
  await page.getByRole("combobox", { name: "Provider" }).selectOptions("claudeAgent");
  await expect.element(permissions()).toHaveValue("auto-accept-edits");
  await expect.element(page.getByRole("option", { name: "Auto", exact: true })).toBeDisabled();
  await button("Save").click();
  await expect.poll(() => team.writes.length).toBe(1);
  expect(team.writes[0]?.change).toMatchObject({ role: { runtimeMode: "auto-accept-edits" } });
});

it("never upgrades an explicit downgrade when switching to a full-access-only provider", async () => {
  using team = directory();
  await using _app = await openWorkflowApp({
    route,
    settings,
    providers: [CLAUDE_PROVIDER, { ...alternate, supportedRuntimeModes: ["full-access"] }],
  });
  await addAgent();
  await openSettings();
  const provider = page.getByRole("combobox", { name: "Provider" });
  expect(provider.element()).toHaveValue("office-codex");
  expect(permissions().element()).toHaveValue("full-access");
  await provider.selectOptions("claudeAgent");
  await permissions().selectOptions("auto");
  await provider.selectOptions("office-codex");
  expect(permissions().element()).toHaveValue("auto");
  expect(button("Save").element()).toBeDisabled();
  expect(team.writes).toHaveLength(0);
  await permissions().selectOptions("full-access");
  await button("Save").click();
  await expect.poll(() => team.writes.length).toBe(1);
  expect(team.writes[0]?.change).toMatchObject({ role: { runtimeMode: "full-access" } });
});

it("follows new usable skills across reloads without saving a snapshot or forcing every skill", async () => {
  using team = directory();
  const skills = Array.from({ length: 12 }, (_, index) => skill(`skill-${index}`));
  {
    await using _app = await openWorkflowApp({ route, providers: [{ ...CODEX_PROVIDER, skills }] });
    await addAgent();
    await textbox("Name").fill("Engineer");
    await expect.element(button("All skills")).toHaveAttribute("aria-pressed", "true");
    await button("Save").click();
    await expect.poll(() => team.writes.length).toBe(1);
    expect(team.writes[0]).toMatchObject({
      projectId: PROJECT_ID,
      scope: "project",
      change: { type: "save", role: { skills: "all" } },
    });
  }
  await using _app = await openWorkflowApp({
    route,
    width: 320,
    height: 700,
    providers: [
      {
        ...CODEX_PROVIDER,
        skills: [
          ...skills,
          skill("new-tool"),
          { ...skill("private"), userInvocationOnly: true },
          { ...skill("disabled"), enabled: false },
        ],
      },
    ],
  });
  await button("Members").click();
  await button("Edit Engineer").click();
  await button("13 available").click();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  await expect.element(page.getByText("new-tool", { exact: true })).toBeVisible();
  expect(page.getByText("private", { exact: true }).query()).toBeNull();
  expect(page.getByText("disabled", { exact: true }).query()).toBeNull();
  await button("Pick skills").click();
  await page.getByRole("searchbox", { name: "Search skills" }).fill("new");
  await page.getByRole("checkbox", { name: "new-tool" }).click();
  await expect.element(page.getByRole("checkbox", { name: "new-tool" })).toBeChecked();
  await button("All skills").click();
  await button("Pick skills").click();
  await expect.element(page.getByRole("checkbox", { name: "new-tool" })).toBeChecked();
  await button("Cancel").click();
  expect(team.writes).toHaveLength(1);
});

it("retains legacy pins, allows removing missing skills and respects the explicit request limit", async () => {
  const skills = Array.from({ length: 12 }, (_, index) => skill(`skill-${index}`));
  using team = directory([
    {
      id: "594e5cbb-3fbe-4c27-95ff-24edd41fbb87",
      name: "Legacy",
      model: null,
      instructions: "Keep this",
      runtimeMode: "approval-required",
      skills: [...skills.slice(0, 11).map((s) => s.name), "gone"],
      worktree: false,
      concurrency: 1,
      budget: null,
      shortcuts: [],
    },
  ]);
  await using _app = await openWorkflowApp({ route, providers: [{ ...CODEX_PROVIDER, skills }] });
  await button("Members").click();
  await button("Edit Legacy").click();
  const last = page.getByRole("checkbox", { name: "skill-11" });
  await expect.element(last).toBeDisabled();
  await page.getByRole("checkbox", { name: "gone" }).click();
  await last.click();
  await button("Save").click();
  await expect.poll(() => team.writes.length).toBe(1);
  expect(team.writes[0]?.change).toMatchObject({
    role: { skills: skills.map((s) => s.name), instructions: "Keep this" },
  });
});

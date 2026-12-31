import type { TaskRole, TeamProfile } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../../test/render";
import { setLanguagePreference } from "../../i18n";
import { TeamEditor } from "./TeamEditor";
import { newTeamDraft, type TeamGroup } from "./TeamManagerData";

it("shows legacy team queue defaults and saves independent validated limits", async () => {
  setLanguagePreference("en");
  using _language = { [Symbol.dispose]: () => setLanguagePreference("system") };
  const role: TaskRole = {
    id: "7ae88eca-fb84-438c-9f56-50739a06fea1",
    name: "Research",
    model: null,
    instructions: "Inspect",
    runtimeMode: "approval-required",
    skills: [],
    worktree: false,
    concurrency: 2,
    budget: null,
    shortcuts: [],
  };
  const group: TeamGroup = {
    scope: "project",
    label: "Project",
    roles: [role],
    availableRoles: [role],
    teams: [],
    canWrite: true,
  };
  const { maxActiveTasks, workerLimit, ...legacy } = newTeamDraft(group);
  expect([maxActiveTasks, workerLimit]).toEqual([2, 6]);
  const writes: TeamProfile[] = [];
  await using _screen = await render(
    <TeamEditor
      initial={{ ...legacy, name: "Team" }}
      initialScope="project"
      groups={[group]}
      saving={false}
      close={() => {}}
      save={async (team) => {
        writes.push(team);
      }}
    />,
  );
  await expect.element(page.getByText("Advanced settings & limits", { exact: true })).toBeVisible();
  const tasks = page.getByRole("spinbutton", { name: /Active tasks/ });
  const workers = page.getByRole("spinbutton", { name: /Team workers/ });
  const save = page.getByRole("button", { name: "Save", exact: true });
  await expect.element(tasks).toHaveValue(2);
  await expect.element(workers).toHaveValue(6);
  await tasks.fill("9");
  await expect.element(save).toBeDisabled();
  await tasks.fill("3");
  await workers.fill("1.5");
  await expect.element(save).toBeDisabled();
  await workers.fill("16");
  await save.click();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ maxActiveTasks: 3, workerLimit: 16, parallelism: 1 });
});

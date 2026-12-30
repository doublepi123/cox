import { ProviderInstanceId, type TaskRole, type TaskSpecialty } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import {
  initialLimits,
  manualTeam,
  recipeLimits,
  recommendRecipe,
  staffRecipe,
  type TeamRecipe,
} from "./taskTeamRecipes.logic";

const model = (name: string) => ({ instanceId: ProviderInstanceId.make("local"), model: name });
const role = (specialty: TaskSpecialty, overrides: Partial<TaskRole> = {}): TaskRole => ({
  id: specialty,
  name: specialty,
  specialty,
  model: model(specialty),
  instructions: "",
  skills: [],
  runtimeMode: "approval-required",
  worktree: false,
  concurrency: 1,
  budget: null,
  shortcuts: [],
  ...overrides,
});
const leader = role("orchestrator", { fallbacks: [model("alternate")] });
const roster = (roles: readonly TaskRole[]) => ({
  roles,
  resolve: (r: TaskRole) => (r.model?.model === "offline" ? null : (r.model ?? model("default"))),
});
const staff = (recipe: TeamRecipe, roles: readonly TaskRole[]) =>
  staffRecipe(recipe, roster(roles), new Map());

it.each([
  ["Fix a typo", "quick"],
  ["Add a CSV export", "standard"],
  ["优化手机布局", "ui"],
  ["Compare options for a migration", "council"],
  ["跨模块架构迁移", "complex"],
  ["A detailed set of requirements. ".repeat(50), "complex"],
])("chooses a recipe from the task: %.35s", (request, recipe) => {
  expect(recommendRecipe(request)).toBe(recipe);
});

it.each([
  ["quick", ["engineer"]],
  ["ui", ["designer", "qa"]],
  ["standard", ["engineer", "reviewer", "qa"]],
  ["complex", ["explorer", "librarian", "oracle", "engineer", "reviewer", "qa"]],
] as const)("staffs %s in execution order regardless of directory order", (recipe, expected) => {
  const plan = staff(recipe, [leader, ...expected.toReversed().map((s) => role(s))]);
  expect(plan.ready).toBe(true);
  expect(plan.members.mode).toBe("sequence");
  expect(plan.members.lead?.id ?? null).toBe(recipe === "quick" ? null : leader.id);
  expect(plan.members.participants.map((p) => p.specialty)).toEqual(expected);
});

it("prefers eligible project roles and fills missing specialties from global roles without requiring a librarian", () => {
  const plan = staff("complex", [
    role("engineer", { id: "detached", worktree: true }),
    role("engineer", { id: "unavailable", model: model("offline") }),
    role("engineer", { id: "local" }),
    role("engineer", { id: "global" }),
    role("explorer"),
    role("oracle"),
    role("reviewer"),
    role("qa"),
    leader,
  ]);
  expect(plan.ready).toBe(true);
  expect(plan.members.participants.map((p) => p.id)).toEqual([
    "explorer",
    "oracle",
    "local",
    "reviewer",
    "qa",
  ]);
});

it("does not authorize a missing lead or a detached verification step", () => {
  const plan = staff("ui", [role("designer"), role("qa", { worktree: true })]);
  expect(plan).toMatchObject({ ready: false, missing: ["orchestrator", "qa"] });
});

it("preserves the order and options of usable distinct fallbacks on an inherited model", () => {
  const first = { ...model("one"), options: [{ id: "effort", value: "high" }] };
  const engineer = role("engineer", {
    model: null,
    fallbacks: [first, model("default"), model("two")],
  });
  const plan = staff("quick", [engineer]);
  expect(plan.members.participants[0]).toMatchObject({
    model: model("default"),
    fallbacks: [first, model("two")],
  });
});

it("uses a saved fallback if the configured primary is unavailable and drops unavailable alternates", () => {
  const plan = staff("quick", [
    role("engineer", {
      model: model("offline"),
      fallbacks: [model("one"), model("offline"), model("two")],
    }),
  ]);
  expect(plan.members.participants[0]).toMatchObject({
    model: model("one"),
    fallbacks: [model("two")],
  });
});

it("keeps only supervised independent council seats and only the lead's fallback chain", () => {
  const a = role("explorer", { model: model("vendor/first"), fallbacks: [model("second")] });
  const alias = role("oracle", { model: model("router/FIRST") });
  const b = role("qa", { model: model("second"), fallbacks: [model("first")] });
  const plan = staff("council", [
    leader,
    a,
    alias,
    role("engineer", { runtimeMode: "full-access" }),
    b,
  ]);
  expect(plan.ready).toBe(true);
  expect(plan.members.mode).toBe("parallel");
  expect(plan.members.lead?.fallbacks).toEqual(leader.fallbacks);
  expect(plan.members.participants.map(({ id, fallbacks }) => [id, fallbacks])).toEqual([
    [a.id, undefined],
    [b.id, undefined],
  ]);
});

it("rejects councils missing a supervised lead or a second independent model", () => {
  const a = role("reviewer");
  const b = role("qa");
  expect(staff("council", [{ ...leader, runtimeMode: "auto" }, a, b]).ready).toBe(false);
  expect(staff("council", [leader, a, { ...b, model: a.model }]).ready).toBe(false);
});

it("keeps ordered manual worktree assignments but sends neither a recipe nor fallback chains", () => {
  const engineer = role("engineer", { worktree: true, fallbacks: [model("backup")] });
  const plan = manualTeam(roster([leader, role("qa"), engineer]), {
    mode: "sequence",
    leadId: leader.id,
    members: new Map([
      ["engineer", "fix"],
      ["qa", "check"],
    ]),
  });
  expect(plan.members).not.toHaveProperty("recipe");
  expect(plan.members.lead).not.toHaveProperty("fallbacks");
  expect(plan.members.participants[0]).not.toHaveProperty("fallbacks");
  expect(plan.members.participants).toMatchObject([
    { id: "engineer", worktree: true, assignment: "fix" },
    { id: "qa", assignment: "check" },
  ]);
});

it.each([
  ["maxSteps", "0"],
  ["maxSteps", "25"],
  ["maxSteps", "1.5"],
  ["parallelism", "5"],
  ["parallelism", "0"],
  ["maxCostUsd", "0.009"],
  ["maxCostUsd", "1000.01"],
])("blocks an invalid %s of %s", (key, value) => {
  expect(recipeLimits({ ...initialLimits, [key]: value }, 1).valid).toBe(false);
});

it("reserves the planned calls and sends no cost limit by default", () => {
  expect(recipeLimits(initialLimits, 1).limits).toEqual({ maxSteps: 16, parallelism: 2 });
  expect(recipeLimits({ ...initialLimits, maxSteps: "4" }, 5).valid).toBe(false);
  expect(recipeLimits({ maxSteps: "24", parallelism: "4", maxCostUsd: "0.01" }, 5).valid).toBe(
    true,
  );
  expect(recipeLimits({ maxSteps: "1", parallelism: "1", maxCostUsd: "1000" }, 1).valid).toBe(true);
});

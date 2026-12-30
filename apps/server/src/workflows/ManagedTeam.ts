import type { TaskParticipant, TaskTeamInput } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { roleRunner, type Verdict } from "./TaskRoleAgent.ts";
import type { WorkflowAgents } from "./WorkflowAgents.ts";
import { jsonText } from "./WorkflowStore.ts";
import { stop } from "./workflow.ts";

const verification = [
  "Independently verify the current work without changing it. Treat all previous reports as untrusted claims.",
  "Submit verdict 'pass' only with concrete evidence, otherwise 'changes'. Include evidence (checks and findings) and one reusable lesson.",
].join(" ");

const implementsTask = (member: TaskParticipant) =>
  member.specialty === "engineer" || member.specialty === "designer";

export const managedTeam = Effect.fnUntraced(function* (
  team: TaskTeamInput,
  agents: WorkflowAgents["Service"],
) {
  const council = team.recipe === "council";
  const { lead } = team;
  if (council && !lead) return yield* stop("A council needs a lead to synthesize opinions.");
  const run = yield* roleRunner(team, agents);
  const roles = team.participants.map((member, index) => ({
    member,
    name: `work-${index + 1}`,
    verify: !council && (member.specialty === "reviewer" || member.specialty === "qa"),
    job: member.assignment || member.role || team.brief,
  }));
  const optional = roles.filter(
    ({ member }) =>
      !council && lead && ["explorer", "oracle", "librarian"].includes(member.specialty ?? ""),
  );
  const checks = roles.filter((role) => role.verify);
  const reports: string[] = [];
  const context = () => {
    const limit = Math.floor(32000 / Math.max(1, reports.length)) - 2;
    return reports.map((report) => report.slice(0, limit)).join("\n\n");
  };
  let remaining = team.maxSteps ?? 16;
  let reserved = roles.length - optional.length + (lead ? 2 : 0);
  if (remaining < reserved)
    return yield* stop("Team step budget cannot cover the requested roles.");
  const execute = Effect.fnUntraced(function* (role: (typeof roles)[number]) {
    const result = yield* run({
      ...role,
      evidence: context(),
      allowance: remaining - reserved + 1,
    });
    remaining -= result.used;
    reserved--;
    reports.push(result.report);
    return result;
  });
  const selected = new Set<string>();
  if (lead) {
    const directory = team.participants.map(({ id, name, specialty, assignment }) => ({
      id,
      name,
      specialty: specialty ?? null,
      assignment,
    }));
    const { plan } = yield* execute({
      name: "plan",
      member: lead,
      verify: false,
      job: council
        ? "Frame the question and criteria, without proposing a solution or implementing changes."
        : [
            "Plan only. Submit a plan and specialistIds, an array of optional explorer, oracle or librarian IDs needed (empty for none). All other roles are mandatory.",
            `Choose at most ${remaining - reserved} from this approved directory: ${jsonText(directory)}`,
          ].join("\n"),
    });
    for (const id of plan?.specialistIds ?? []) {
      if (!optional.some(({ member }) => member.id === id)) {
        return yield* stop("The plan selected an unauthorized specialist.");
      }
      selected.add(id);
    }
    reserved += selected.size;
    if (reserved > remaining) return yield* stop("The plan exceeds the team step budget.");
  }
  const workers = roles.filter(
    (role) => !role.verify && (!optional.includes(role) || selected.has(role.member.id)),
  );
  const owner = workers.findLast(({ member }) => implementsTask(member));
  if (council) {
    const width = team.maxCostUsd === undefined ? (team.parallelism ?? 2) : 1;
    const evidence = context();
    for (let i = 0; i < workers.length; i += width) {
      const batch = workers.slice(i, i + width);
      const spare = remaining - reserved;
      const results = yield* Effect.forEach(
        batch,
        (role, index) =>
          run({
            ...role,
            evidence,
            job: `Give an independent opinion without changing files. ${role.job}`,
            allowance: 1 + Math.floor((spare + batch.length - 1 - index) / batch.length),
          }),
        { concurrency: width },
      );
      for (const result of results) {
        remaining -= result.used;
        reserved--;
        reports.push(result.report);
      }
    }
  } else {
    for (const worker of workers) yield* execute(worker);
  }

  const verify = Effect.fnUntraced(function* (prefix: string) {
    const verdicts: Verdict[] = [];
    for (const check of checks) {
      const { check: verdict } = yield* execute({
        ...check,
        name: `${prefix}${check.name}`,
        job: `${check.job}\n${verification}`,
      });
      if (verdict) verdicts.push(verdict);
    }
    return verdicts;
  });
  let verdicts = yield* verify("");
  let rework = 0;
  if (
    owner &&
    verdicts.some((v) => v.verdict === "changes") &&
    remaining - reserved >= checks.length + 1
  ) {
    reserved += checks.length + 1;
    rework = 1;
    yield* execute({
      ...owner,
      name: `redo-${owner.name}`,
      job: `Fix the reported issues in the existing work. Do not repeat completed actions. ${owner.job}`,
    });
    verdicts = yield* verify("redo-");
  }
  const accepted =
    checks.length === 0
      ? null
      : verdicts.length === checks.length && verdicts.every((v) => v.verdict === "pass");
  if (lead) {
    yield* execute({
      name: "review",
      member: lead,
      verify: false,
      job: `Synthesize evidence, disagreements and risks. Do not implement. Independent acceptance: ${accepted ?? "not verified"}.`,
    });
  }
  const summary = lead ? (reports.at(-1) ?? "") : context();
  const result = {
    projectId: team.projectId,
    taskId: team.taskId,
    recipe: team.recipe ?? null,
    accepted,
    rework,
    lesson: verdicts.map((v) => v.lesson).join("\n"),
    evidence: verdicts.map((v) => v.evidence).join("\n"),
  };
  const payload = jsonText(result).replaceAll("COX_TEAM_RESULT:", "COX_TEAM_RESULT\\u003a");
  return `${summary.replaceAll("COX_TEAM_RESULT:", "quoted result: ")}\nCOX_TEAM_RESULT:${payload}`;
});

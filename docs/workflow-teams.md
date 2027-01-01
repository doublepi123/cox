# Use a saved team in a project workflow

Open **Teams → My teams** and save a project or global team with a reviewer. Give the reviewer a specific model. Save this definition as a **project** workflow and run it from the library:

```ts
Cox.workflow(
  "team-review",
  {
    version: 1,
    payload: Schema.Struct({ teamId: Cox.TeamId, change: Schema.String }),
    returns: Schema.String,
  },
  Effect.fn(function* ({ teamId, change }) {
    const review = yield* Cox.teamAgent("review", {
      teamId,
      specialty: "reviewer",
      brief: `Review this change without editing files: ${change}`,
      timeout: "20 minutes",
    });
    return review.value;
  }),
);
```

The launcher offers a picker for the required top-level `teamId: Cox.TeamId` field. Select a team explicitly. Only its ID travels in the input. To pin a team, omit the field and pass its saved ID directly to `teamAgent`. Existing `agent` steps never inherit a team.

Use `roleId` instead of `specialty` to choose one exact member, including the lead. Each call runs **one** supervised turn, not the whole task-team plan. It uses the role's primary model, skills, instructions and team assignment, in the owning project's root with `approval-required`. It accepts `brief`, optional `returns` and `timeout`, not thread, project, model or permission overrides. Reserve the step name and its companion `<name>:team` for that call.

Missing or ambiguous roles, roles without models, individual token budgets and extra worktrees stop the run instead of substituting a different agent. Global teams can use only global roles. The server checks the directory again after queuing. If it changed, review the team and start a fresh run.

The workflow determines which members run and in what order. Team steps share the role's concurrency pool and respect team parallelism and the per-run team step limit. Sequential or cost-limited teams run one step at a time. A cost limit checks recorded run usage **before** each new turn; it cannot cap the cost of a turn already started.

**Active tasks** (default 2, range 1–8) limits concurrent deliveries and workflow calls. **Team workers** (default 6, range 1–16) limits concurrent Cox-managed turns across them. These are separate from parallelism inside a task. Global teams share capacity across projects without sharing their conversations. Project teams have independent queues. Provider-native helpers do not occupy additional Cox worker slots.

## Run the full saved team

Use `Cox.runTeam` instead of `teamAgent` when the saved team's scheduler should plan, assign, verify and summarize the work. In the project workflow above, replace the body with:

```ts
Effect.fn(function* ({ teamId, change }) {
  const report = yield* Cox.runTeam("assessment", {
    teamId,
    brief: `Assess this change: ${change}`,
  });
  if (report.accepted !== true) return yield* Cox.stop("Independent approval required.");
  return report.value;
});
```

`value` is the team's report. `accepted` is `true` for successful independent verification, `false` for unsuccessful verification or unmerged edits with checks, and `null` without a verifier. A completed call alone does not mean approval. Inspect isolated worktrees manually; the scheduler never merges them.

Give each call a unique name of 1–80 ASCII letters, digits, hyphens or underscores. The name records admission; `@team:<name>:` prefixes that call's agent steps, including retries. The calls run inside the admitted project workflow, not as separately started tasks. Multiple calls to the same team share its run-wide step budget with `teamAgent`; leave enough steps for all members and the lead's plan and summary. Full calls take an exclusive team slot while their internal work follows the saved strategy and parallelism.

Only `teamId` and `brief` are accepted. The server pins the directory revision and checks it before each turn. The scheduler keeps saved model choices (including explicit fallback models), assignments, skills, worktrees, concurrency and cost limits. Native parallel helpers, missing models and individual token budgets are unsupported and stop the run.

`teamAgent` and `runTeam` keep the supervised role boundary. Codex can read within its sandbox without prompting; the server declines requests for additional tool permissions instead of sending them to the user. A `runTeam` worker can propose one risky action to its lead before doing it. Both the review and the continuation count against the budget. An approval continues the original thread with no new permissions. This does not change a regular `agent` step or replace user acceptance of a delivery.

## Use a read-only role from the project directory

When a trusted project workflow selects a role with `Cox.agents`, pass the returned `member.model` directly to `Cox.agent` or `Cox.agent.try` with the selected `projectId` and `member.runtimeMode`. An `approval-required` role then runs under the same noninteractive, read-only boundary, including when queued with `Cox.within`. An unsupported operation must be reported as blocked, not silently granted. The workflow can use `Cox.ask` for a decision.

This binding belongs to the current run. A role cannot be redirected to another project, environment or worktree, or switched to a more permissive mode. A separately constructed model selection, even with the same name, is an ordinary agent, not a role credential. A continued thread keeps its original permissions. This does not approve requests already pending in a running thread.

## Keep a role responsible for an entire delivery

In a task's **Activity**, select a saved role, write the request, choose **Follow through to verification**, set **Maximum turns**, and preview before sending. The same choice is available when starting a task with its owner or linking a chat handoff to a member's task. A note does not notify an agent. A single request does not authorize another paid turn. A read-only consultation is not a delivery. Existing conversations are never converted or restarted automatically.

The limit includes the owner's turns, a possible receipt correction, verification and rework. It is not a limit on tokens, tool calls or the cost of a single turn. A role or task with a separate token budget cannot use this mode. An unfinished batch stays on the original execution thread. Each checkpoint records evidence and remaining work. A user decision waits for an explicit answer; opening progress does not send another request. Use the task's stop control to cancel the whole run.

When the selected role is the task's assigned owner, removing or replacing that owner stops the next turn. Use **Stop** to interrupt work already in progress. Adding a note does not revoke the assignment. You can also explicitly ask a role to follow through on an unassigned task.

For a root checkout, a separate read-only turn checks the original assignment against the candidate and the recorded batches. An isolated worktree stays on the original thread for a self-check and still needs manual integration. Neither path accepts the result on the user's behalf or authorizes publication. If the limit is reached, a checkpoint repeats, permissions change, or the outcome is uncertain, inspect the delivery record before starting more work. A fresh dispatch has its own budget and thread; explicitly include any prior evidence it needs.

Saved teams can also report a partial batch for a delivery item. A worker with a new checkpoint, evidence and a next step continues in the same thread, using only unreserved calls in the team's existing budget. Dependent work waits for that item to finish.

import { createFileRoute } from "@tanstack/react-router";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { TaskCenter } from "../components/knowledge/TaskCenter";

const environment = Schema.decodeUnknownOption(EnvironmentId);
const project = Schema.decodeUnknownOption(ProjectId);
const workspaceTab = Schema.decodeUnknownOption(
  Schema.Literals(["tasks", "chat", "teams", "members", "settings"]),
);

type TaskSearch = {
  readonly env?: EnvironmentId | undefined;
  readonly project?: ProjectId | undefined;
  readonly space?: string | undefined;
  readonly tab?: "tasks" | "chat" | "teams" | "members" | "settings" | undefined;
  readonly task?: string | undefined;
  readonly all?: boolean | undefined;
  readonly plan?: string | undefined;
  readonly compose?: boolean | undefined;
  readonly team?: string | undefined;
  readonly template?: boolean | undefined;
  readonly inbox?: boolean | undefined;
  readonly sourceDocument?: string | undefined;
};

export const Route = createFileRoute("/_chat/tasks")({
  validateSearch: (raw: Record<string, unknown>): TaskSearch => ({
    env: Option.getOrUndefined(environment(raw.env)),
    project: Option.getOrUndefined(project(raw.project)),
    space: typeof raw.space === "string" && raw.space ? raw.space : undefined,
    tab: Option.getOrUndefined(workspaceTab(raw.tab)),
    task: typeof raw.task === "string" && raw.task ? raw.task : undefined,
    all: raw.all === true || undefined,
    plan: typeof raw.plan === "string" && raw.plan ? raw.plan : undefined,
    compose: raw.compose === true || undefined,
    team: raw.compose === true && typeof raw.team === "string" ? raw.team : undefined,
    template: raw.tab === "teams" && raw.template === true ? true : undefined,
    inbox: raw.inbox === true || undefined,
    sourceDocument:
      typeof raw.sourceDocument === "string" && raw.sourceDocument ? raw.sourceDocument : undefined,
  }),
  component: TaskCenter,
});

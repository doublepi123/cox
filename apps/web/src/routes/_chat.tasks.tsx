import { createFileRoute } from "@tanstack/react-router";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { TaskCenter } from "../components/knowledge/TaskCenter";

const environment = Schema.decodeUnknownOption(EnvironmentId);
const project = Schema.decodeUnknownOption(ProjectId);

export const Route = createFileRoute("/_chat/tasks")({
  validateSearch: (raw: Record<string, unknown>) => ({
    env: Option.getOrUndefined(environment(raw.env)),
    project: Option.getOrUndefined(project(raw.project)),
    task: typeof raw.task === "string" && raw.task ? raw.task : undefined,
  }),
  component: TaskCenter,
});

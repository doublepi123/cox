import {
  type KnowledgeChange,
  KnowledgeError,
  type OrchestrationV2ThreadShell,
  type Project,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { isAbsolutePath } from "@t3tools/shared/path";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ServerConfig from "../config.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import type { KnowledgeScope } from "./ProjectKnowledge.ts";
import * as ProjectService from "./ProjectService.ts";

export function knowledgeScopeForProject(
  projectId: ProjectId,
  project: Option.Option<Project>,
  stateDir: string,
): Effect.Effect<KnowledgeScope, KnowledgeError> {
  if (
    Option.isNone(project) ||
    project.value.id !== projectId ||
    project.value.deletedAt !== null ||
    !isAbsolutePath(project.value.workspaceRoot)
  ) {
    return Effect.fail(new KnowledgeError({ message: "Project is unavailable." }));
  }
  return Effect.succeed({ stateDir, projectId, workspaceRoot: project.value.workspaceRoot });
}

export const resolveKnowledgeScope = Effect.fn("KnowledgeAccess.resolveKnowledgeScope")(function* (
  projectId: ProjectId,
) {
  const projects = yield* ProjectService.ProjectService;
  const project = yield* projects.getById(projectId).pipe(
    Effect.tapError((cause) => Effect.logError("Could not read the project.", cause)),
    Effect.mapError(() => new KnowledgeError({ message: "Could not read the project." })),
  );
  const { stateDir } = yield* ServerConfig.ServerConfig;
  return yield* knowledgeScopeForProject(projectId, project, stateDir);
});

type KnowledgeThread = Pick<OrchestrationV2ThreadShell, "projectId" | "deletedAt">;

export function makeValidateKnowledgeChange<R>(
  readThread: (threadId: ThreadId) => Effect.Effect<KnowledgeThread | null, KnowledgeError, R>,
) {
  const validateThread = Effect.fn("KnowledgeAccess.validateThread")(function* (
    projectId: ProjectId,
    threadId: ThreadId,
  ) {
    const thread = yield* readThread(threadId);
    if (thread === null || thread.deletedAt !== null || thread.projectId !== projectId) {
      return yield* new KnowledgeError({ message: "Thread is unavailable in this project." });
    }
  });

  return Effect.fn("KnowledgeAccess.validateKnowledgeChange")(function* (
    projectId: ProjectId,
    change: KnowledgeChange,
  ) {
    if (change.type === "pin") {
      yield* validateThread(projectId, change.threadId);
    } else if (change.type === "task") {
      if (change.action === "assign") yield* validateThread(projectId, change.threadId);
      if (change.action === "references") {
        for (const link of change.links) {
          if (link.kind !== "workflowRun" && !link.threadId) {
            return yield* new KnowledgeError({ message: "Missing thread reference." });
          }
          if (link.threadId) yield* validateThread(projectId, link.threadId);
        }
      }
    } else if (change.type === "create" || change.type === "update") {
      const { source, threadId } = change.fields;
      if (threadId != null) yield* validateThread(projectId, threadId);
      if (source != null && source.threadId !== threadId) {
        yield* validateThread(projectId, source.threadId);
      }
    }
  });
}

export const validateKnowledgeChange = makeValidateKnowledgeChange((threadId) =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    return yield* threads.getThreadShell(threadId).pipe(
      Effect.tapError((cause) => Effect.logError("Could not read the thread.", cause)),
      Effect.mapError(() => new KnowledgeError({ message: "Could not read the thread." })),
    );
  }),
);

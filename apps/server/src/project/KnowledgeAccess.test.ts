import { describe, expect, it } from "@effect/vitest";
import { KnowledgeError, type Project, ProjectId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";

import {
  knowledgeScopeForProject,
  makeValidateKnowledgeChange,
  validateTaskSettlement,
} from "./KnowledgeAccess.ts";

const projectId = ProjectId.make("project:knowledge");
const timestamp = "2026-12-01T00:00:00.000Z";
const project: Project = {
  id: projectId,
  title: "Knowledge",
  workspaceRoot: "/workspace/project",
  defaultModelSelection: null,
  scripts: [],
  createdAt: timestamp,
  updatedAt: timestamp,
  deletedAt: null,
};

describe("project knowledge access", () => {
  it.effect("only resolves registered live projects with an absolute workspace root", () =>
    Effect.gen(function* () {
      const stateDir = "/state";
      expect(yield* knowledgeScopeForProject(projectId, Option.some(project), stateDir)).toEqual({
        projectId,
        stateDir,
        workspaceRoot: project.workspaceRoot,
      });
      for (const [id, record] of [
        [ProjectId.make("/unregistered/path"), Option.none()],
        [ProjectId.make("project:other"), Option.some(project)],
        [projectId, Option.some({ ...project, deletedAt: timestamp })],
        [projectId, Option.some({ ...project, workspaceRoot: "../elsewhere" })],
      ] as const) {
        const error = yield* knowledgeScopeForProject(id, record, stateDir).pipe(Effect.flip);
        expect(error).toBeInstanceOf(KnowledgeError);
      }
    }),
  );

  const id = "f42ad194-0188-45f2-8ca7-f50efe78eeae";
  const local = ThreadId.make("thread:local");
  const foreign = ThreadId.make("thread:foreign");
  const deleted = ThreadId.make("thread:deleted");
  const missing = ThreadId.make("thread:missing");
  it.effect("only blocks completion for active turns owned by the task, including retries", () =>
    Effect.gen(function* () {
      const executions = [{ threadId: local, messageId: "mine" }];
      const runs = [
        { userMessageId: "other", status: "running" },
        { userMessageId: "mine", status: "failed" },
      ] as const;
      yield* validateTaskSettlement(executions, () => Effect.succeed(runs));
      for (const status of ["queued", "running", "waiting"] as const) {
        const error = yield* validateTaskSettlement(executions, () =>
          Effect.succeed([...runs, { userMessageId: "mine", status }]),
        ).pipe(Effect.flip);
        expect(error).toBeInstanceOf(KnowledgeError);
      }
    }),
  );
  const threads = new Map<ThreadId, { projectId: ProjectId; deletedAt: DateTime.Utc | null }>([
    [local, { projectId, deletedAt: null }],
    [foreign, { projectId: ProjectId.make("project:other"), deletedAt: null }],
    [deleted, { projectId, deletedAt: DateTime.makeUnsafe(timestamp) }],
  ]);
  const validateKnowledgeChange = makeValidateKnowledgeChange((threadId) =>
    Effect.succeed(threads.get(threadId) ?? null),
  );

  it.effect("checks both the message source and execution thread, even when one is local", () =>
    Effect.gen(function* () {
      const fields = { kind: "todo", title: "Review", threadId: local } as const;
      const messageId = "message:origin";
      const create = yield* validateKnowledgeChange(projectId, {
        type: "create",
        fields: { ...fields, source: { threadId: foreign, messageId } },
      }).pipe(Effect.flip);
      const update = yield* validateKnowledgeChange(projectId, {
        type: "update",
        id,
        fields: { ...fields, threadId: foreign, source: { threadId: local, messageId } },
      }).pipe(Effect.flip);
      expect(create).toBeInstanceOf(KnowledgeError);
      expect(update).toBeInstanceOf(KnowledgeError);
    }),
  );

  it.effect("only permits pins on live threads in the selected project", () =>
    Effect.gen(function* () {
      for (const threadId of [local, foreign, deleted, missing]) {
        const result = yield* validateKnowledgeChange(projectId, {
          type: "pin",
          id,
          threadId,
          pinned: true,
        }).pipe(Effect.result);
        expect(Result.isSuccess(result)).toBe(threadId === local);
      }
    }),
  );

  it.effect("validates execution owners and references against the task project", () =>
    Effect.gen(function* () {
      for (const threadId of [local, foreign, deleted, missing]) {
        const key = { type: "task", id } as const;
        const result = yield* validateKnowledgeChange(projectId, {
          ...key,
          action: "assign",
          threadId,
          messageId: "msg",
          fromId: null,
        }).pipe(Effect.result);
        const link = yield* validateKnowledgeChange(projectId, {
          ...key,
          action: "references",
          links: [{ kind: "thread", id: threadId, threadId }],
        }).pipe(Effect.result);
        expect(Result.isSuccess(result)).toBe(threadId === local);
        expect(Result.isSuccess(link)).toBe(threadId === local);
      }
    }),
  );
});

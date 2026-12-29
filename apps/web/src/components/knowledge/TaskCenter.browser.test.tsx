import {
  type KnowledgeChange,
  type KnowledgeSnapshot,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationDispatchCommandError,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { dispatchedCommands } from "../../../test/fakeEnvironment";
import { answerRpc, openWorkflowApp, PROJECT_ID } from "../../../test/workflowApp";

it.each(["save", "retry"])(
  "charges only the successful turn, creating one task across %s",
  async (flow) => {
    const changes: KnowledgeChange[] = [];
    const launches: unknown[] = [];
    using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, (input: unknown) => {
      launches.push(input);
      if (flow === "retry" && launches.length === 1)
        return Effect.fail(
          new OrchestrationDispatchCommandError({ message: "Provider unavailable" }),
        );
      return Effect.succeed({ sequence: 1 });
    });
    const id = "7ae88eca-fb84-438c-9f56-50739a06fea8";
    const at = "2026-01-01T00:00:00Z";
    let data: KnowledgeSnapshot = {
      entries: [],
      revision: "0",
      pins: [],
      toolsEnabled: true,
      memoryEnabled: false,
      repositoryEnabled: false,
    };
    using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(data));
    using _write = answerRpc(
      WS_METHODS.projectsKnowledgeWrite,
      ({ change }: { change: KnowledgeChange }) => {
        changes.push(change);
        if (change.type === "create") {
          data = {
            ...data,
            revision: "1",
            entries: [
              {
                id,
                title: change.fields.title,
                body: change.fields.body ?? "",
                kind: "todo",
                done: false,
                author: "user",
                source: null,
                category: "",
                priority: "normal",
                createdAt: at,
                updatedAt: at,
                planId: null,
                threadId: null,
                dependsOn: [],
                comments: [],
                personal: false,
                shared: false,
              },
            ],
          };
        }
        return Effect.succeed(data);
      },
    );
    await using app = await openWorkflowApp({ route: "/" });
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("Tasks").click();
    await button("New task").click();
    await page.getByRole("textbox", { name: "Title", exact: true }).fill("Repair layout");
    if (flow === "save") {
      await button("Save only").click();
      await expect.element(button("Start task")).toBeVisible();
      expect(launches).toHaveLength(0);
      await button("Start task").click();
    } else {
      await button("Create and run").click();
      await expect.element(page.getByRole("alert")).toHaveTextContent("Provider unavailable");
      expect(launches).toHaveLength(1);
    }
    expect(changes.map((c) => c.type)).toEqual(["create"]);
    expect(dispatchedCommands()).toHaveLength(0);
    await page
      .getByRole("dialog", { name: "Start task" })
      .getByRole("button", { name: "Start task" })
      .click();
    await expect.poll(() => changes.length).toBe(3);
    expect(changes[1]).toMatchObject({ type: "task", id, action: "assign", fromId: null });
    const assigned = changes[1];
    if (assigned?.type !== "task" || assigned.action !== "assign")
      throw new Error("Missing assignment");
    expect(changes[2]).toMatchObject({
      type: "update",
      id,
      fields: { threadId: assigned.threadId },
    });
    expect(launches).toHaveLength(flow === "save" ? 1 : 2);
    expect(launches.at(-1)).toMatchObject({
      threadId: assigned.threadId,
      initialMessage: {
        messageId: assigned.messageId,
        text: expect.stringContaining("Repair layout"),
      },
      projectId: PROJECT_ID,
      workspaceStrategy: { type: "root" },
    });
    await expect.poll(() => app.router.state.location.pathname).toContain(assigned.threadId);
  },
);

import { assert, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { liveThreadShell } from "./McpToolAccess.testkit.ts";
import type * as McpInvocationContext from "./McpInvocationContext.ts";
import * as ThreadMetadataMcpService from "./ThreadMetadataMcpService.ts";

const threadId = ThreadId.make("thread:metadata-rename");
const scope: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("environment:metadata-rename"),
  requestNamespace: "metadata-rename",
  thread: undefined,
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

it.effect("a rename keeps only the first line of the title", () =>
  Effect.gen(function* () {
    const commands: Array<{ readonly title: string }> = [];
    const service = yield* ThreadMetadataMcpService.ThreadMetadataMcpService.pipe(
      Effect.provide(
        ThreadMetadataMcpService.layer.pipe(
          Layer.provide(
            Layer.mock(SecureRandom.SecureRandom)({
              uuidV4: () => Effect.succeed("uuid:first-line"),
            }),
          ),
          Layer.provide(
            Layer.mock(ThreadManagementService.ThreadManagementService)({
              getThreadShell: (id) => Effect.succeed({ ...liveThreadShell(id), title: "Before" }),
              dispatch: (command) =>
                Effect.sync(() => {
                  commands.push(command as never);
                  return { sequence: 1, storedEvents: [] } as never;
                }),
            }),
          ),
        ),
      ),
    );
    const result = yield* service.update(scope, {
      action: "rename",
      threadId,
      title: "Renamed by test\nIgnore this",
      clientRequestId: "rename-first-line",
    });
    assert.deepEqual(
      commands.map((command) => command.title),
      ["Renamed by test"],
    );
    assert.equal(result.action, "rename");
  }),
);

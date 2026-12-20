import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { AcpProcessExitedError } from "effect-acp/errors";

import { antigravityPromptFailure, diagnoseAntigravityExit } from "./AntigravityPromptFailure.ts";

it.effect("explains an Antigravity exit whose log reports a full disk", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "antigravity-log-" });
    const logFile = path.join(dir, "acp-server.log");
    yield* fs.writeFileString(
      logFile,
      "E0001 storage.go:42] open /tmp/state.db: no space left on device\nSIGABRT: abort\n",
    );
    const diagnosed = yield* diagnoseAntigravityExit(
      new AcpProcessExitedError({ code: 2 }),
      logFile,
    ).pipe(Effect.flip);
    assert.deepEqual((diagnosed.cause as { readonly reason?: string }).reason, "storageFull");
    const failure = antigravityPromptFailure(diagnosed);
    assert.equal(failure?.code, "provider_storage_full");
    assert.equal(failure?.class, "provider_error");
    assert.equal(failure?.retryable, false);

    const unrelated = yield* diagnoseAntigravityExit(
      new AcpProcessExitedError({ code: 1 }),
      logFile,
    ).pipe(Effect.flip);
    assert.isUndefined((unrelated.cause as { readonly reason?: string } | undefined)?.reason);
    assert.isUndefined(antigravityPromptFailure(unrelated));
  }).pipe(Effect.provide(NodeServices.layer)),
);

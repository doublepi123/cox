import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { antigravitySessionBelongsToOtherWorkspace } from "./AntigravitySessionFiles.ts";

const SESSION_ID = "047c62f6-607b-44db-bfbe-f83b67e9e8b1";

it.layer(NodeServices.layer)("antigravitySessionBelongsToOtherWorkspace", (it) => {
  it.effect("is true only when cwd is not the session's recorded workspace", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const profileDirectory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-profile-" });
      const checkout = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-checkout-" });
      const worktree = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-worktree-" });
      const conversations = path.join(profileDirectory, "antigravity-acp", "conversations");
      const belongsElsewhere = (sessionId: string, cwd: string) =>
        antigravitySessionBelongsToOtherWorkspace({ profileDirectory, sessionId, cwd });

      expect(yield* belongsElsewhere(SESSION_ID, worktree)).toBe(false);
      yield* fs.makeDirectory(conversations, { recursive: true });
      yield* fs.writeFileString(
        path.join(conversations, `${SESSION_ID}.meta`),
        JSON.stringify({ cwd: checkout }),
      );
      expect(yield* belongsElsewhere(SESSION_ID, checkout)).toBe(false);
      expect(yield* belongsElsewhere(SESSION_ID, worktree)).toBe(true);
      expect(yield* belongsElsewhere("not-a-session", worktree)).toBe(false);
    }),
  );
});

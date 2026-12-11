import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as ProcessRunner from "../processRunner.ts";
import { resolveServerEnvironmentLabel } from "./ServerEnvironmentLabel.ts";

it.effect("decodes systemd escapes in a double-quoted PRETTY_HOSTNAME", () =>
  Effect.gen(function* () {
    const label = yield* resolveServerEnvironmentLabel({ cwdBaseName: "project" }).pipe(
      Effect.provideService(ProcessRunner.ProcessRunner, {
        run: () => Effect.die("Unexpected command probe for a valid PRETTY_HOSTNAME"),
      }),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Hostname, "devbox"),
      Effect.provide(
        FileSystem.layerNoop({
          exists: () => Effect.succeed(true),
          readFileString: () =>
            Effect.succeed('PRETTY_HOSTNAME="Bob\\"s \\\\ \\`box\\` \\$HOME"\n'),
        }),
      ),
    );
    assert.equal(label, 'Bob"s \\ `box` $HOME');
  }),
);

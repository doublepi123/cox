import * as NodeServices from "@effect/platform-node/NodeServices";
import { it as effectIt } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { CommandAvailability, WindowsShellEnvironment } from "@t3tools/shared/shell";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import { assert, it, vi } from "vite-plus/test";

import { fixPath, hydratePosixHome, PosixProbeTimeoutError, PosixShellProbe } from "./os-jank.ts";

effectIt.effect.skipIf(process.platform === "win32")(
  "keeps the event loop free while the login shell runs",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const server = yield* Effect.acquireRelease(
        Effect.sync(() => NodeNet.createServer((socket) => socket.end("answer"))),
        (server) => Effect.sync(() => server.close()),
      );
      yield* Effect.callback<void>((resume) => {
        server.listen(0, "127.0.0.1", () => resume(Effect.void));
      });
      const { port } = server.address() as NodeNet.AddressInfo;
      const shell = `${directory}/login-shell`;
      yield* fs.writeFileString(
        shell,
        `#!/bin/sh
"${process.execPath}" -e 'require("node:net").connect(${port}, "127.0.0.1").resume()' || exit 1
export PATH="/opt/tools/bin:/usr/bin"
eval "$2"
`,
        { mode: 0o755 },
      );
      const env: NodeJS.ProcessEnv = { SHELL: shell, PATH: "/usr/bin" };
      yield* fixPath().pipe(Effect.provideService(HostProcess.Environment, env));
      assert.equal(env.PATH, "/opt/tools/bin:/usr/bin");
    }).pipe(Effect.provide(NodeServices.layer)),
);

it("hydrates HOME independently of a blank process HOME", () => {
  const originalHome = process.env.HOME;
  const env: NodeJS.ProcessEnv = { HOME: " " };

  try {
    process.env.HOME = " ";
    hydratePosixHome(env);
  } finally {
    if (originalHome === undefined) {
      delete process.env.HOME;
    } else {
      process.env.HOME = originalHome;
    }
  }

  assert.equal(env.HOME, NodeOS.userInfo().homedir);
});

it("preserves an explicitly configured HOME", () => {
  const env: NodeJS.ProcessEnv = { HOME: "/custom/home" };

  hydratePosixHome(env, () => {
    throw new Error("HOME lookup should not run");
  });

  assert.equal(env.HOME, "/custom/home");
});

effectIt.effect("hydrates PATH when the desktop handoff is absent", () =>
  Effect.gen(function* () {
    const env: NodeJS.ProcessEnv = { SHELL: "/bin/bash", PATH: "/usr/bin" };
    const probe = vi.fn(() =>
      Effect.succeed("__T3CODE_ENV_PATH_START__\n/opt/tools/bin\n__T3CODE_ENV_PATH_END__\n"),
    );
    for (const shellEnvironmentPrepared of [true, false]) {
      yield* fixPath({ shellEnvironmentPrepared }).pipe(
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HostProcess.Environment, env),
        Effect.provideService(PosixShellProbe, probe),
        Effect.provide(NodeServices.layer),
      );
      assert.equal(probe.mock.calls.length, shellEnvironmentPrepared ? 0 : 1);
    }
    assert.equal(env.PATH, "/opt/tools/bin:/usr/bin");
  }),
);

// The inherited PATH already holds the absolute fallback dirs, so each case only
// depends on whether the fixture HOME has ~/.local/bin, not on this host.
effectIt.effect("falls back to existing CLI dirs when probes return no PATH", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const cases = [
      {
        localBin: true,
        inherited: (home: string) =>
          `${home}/.nvm/bin:/usr/local/bin:/usr/bin:/opt/homebrew/bin:/usr/bin`,
        probe: "",
        expected: (home: string) =>
          `${home}/.nvm/bin:/usr/local/bin:/usr/bin:/opt/homebrew/bin:${home}/.local/bin`,
      },
      {
        localBin: false,
        inherited: () => "/usr/local/bin:/opt/homebrew/bin:/usr/bin",
        probe: "",
        expected: () => "/usr/local/bin:/opt/homebrew/bin:/usr/bin",
      },
      {
        localBin: true,
        inherited: () => "/usr/bin",
        probe: "__T3CODE_ENV_PATH_START__\n/opt/tools/bin\n__T3CODE_ENV_PATH_END__\n",
        expected: () => "/opt/tools/bin:/usr/bin",
      },
    ];

    for (const testCase of cases) {
      const home = yield* fileSystem.makeTempDirectoryScoped();
      if (testCase.localBin) {
        yield* fileSystem.makeDirectory(`${home}/.local/bin`, { recursive: true });
      }
      const env: NodeJS.ProcessEnv = {
        HOME: home,
        SHELL: "/bin/zsh",
        PATH: testCase.inherited(home),
      };

      yield* fixPath().pipe(
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provideService(HostProcess.Environment, env),
        Effect.provideService(PosixShellProbe, () => Effect.succeed(testCase.probe)),
      );

      assert.equal(env.PATH, testCase.expected(home));
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

effectIt.effect("waits longer for a login shell that times out at startup", () =>
  Effect.gen(function* () {
    const env: NodeJS.ProcessEnv = { SHELL: "/bin/zsh", PATH: "/usr/bin" };
    yield* fixPath().pipe(
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Environment, env),
      Effect.provideService(PosixShellProbe, (file, _args, timeout) =>
        Duration.toSeconds(timeout) < 8
          ? Effect.fail(new PosixProbeTimeoutError({ message: file }))
          : Effect.succeed("__T3CODE_ENV_PATH_START__\n/opt/tools/bin\n__T3CODE_ENV_PATH_END__\n"),
      ),
      Effect.provide(NodeServices.layer),
    );
    assert.equal(env.PATH, "/opt/tools/bin:/usr/bin");
  }),
);

effectIt.effect("waits longer for only one hung login shell", () =>
  Effect.gen(function* () {
    const env: NodeJS.ProcessEnv = { SHELL: "/bin/zsh", PATH: "/usr/bin" };
    const timeouts: number[] = [];
    yield* fixPath().pipe(
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Environment, env),
      Effect.provideService(PosixShellProbe, (file, _args, timeout) => {
        timeouts.push(Duration.toSeconds(timeout));
        return Effect.fail(new PosixProbeTimeoutError({ message: file }));
      }),
      Effect.provide(NodeServices.layer),
    );
    assert.deepEqual(
      timeouts.filter((timeout) => timeout > 5),
      [20],
    );
  }),
);

effectIt.effect("keeps mise's PATH record with the login shell PATH", () =>
  Effect.gen(function* () {
    const env: NodeJS.ProcessEnv = { SHELL: "/bin/bash", PATH: "/usr/bin" };
    yield* fixPath().pipe(
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Environment, env),
      Effect.provideService(PosixShellProbe, () =>
        Effect.succeed(
          [
            "__T3CODE_ENV_PATH_START__",
            "/home/me/.local/bin:/mise/installs/claude/latest:/mise/shims",
            "__T3CODE_ENV_PATH_END__",
            "__T3CODE_ENV___MISE_DIFF_START__",
            "mise-diff",
            "__T3CODE_ENV___MISE_DIFF_END__",
          ].join("\n"),
        ),
      ),
      Effect.provide(NodeServices.layer),
    );
    assert.equal(env.__MISE_DIFF, "mise-diff");
  }),
);

effectIt.effect(
  "hydrates missing tool configuration from the login shell and keeps explicit values",
  () =>
    Effect.gen(function* () {
      const probe = () =>
        Effect.succeed(
          [
            "__T3CODE_ENV_PATH_START__",
            "/opt/homebrew/bin",
            "__T3CODE_ENV_PATH_END__",
            "__T3CODE_ENV_JAVA_HOME_START__",
            "/opt/homebrew/opt/openjdk@17",
            "__T3CODE_ENV_JAVA_HOME_END__",
            "__T3CODE_ENV_COX_FEATURE_FLAGS_START__",
            "tanstack_source",
            "__T3CODE_ENV_COX_FEATURE_FLAGS_END__",
            ...["AZURE_CONFIG_DIR", "GH_CONFIG_DIR", "GLAB_CONFIG_DIR"].flatMap((key) => [
              `__T3CODE_ENV_${key}_START__`,
              `/shell/${key}`,
              `__T3CODE_ENV_${key}_END__`,
            ]),
          ].join("\n"),
        );
      const missing: NodeJS.ProcessEnv = { SHELL: "/bin/zsh", PATH: "/usr/bin" };
      const explicit: NodeJS.ProcessEnv = {
        SHELL: "/bin/zsh",
        PATH: "/usr/bin",
        JAVA_HOME: "/custom/jdk",
        COX_FEATURE_FLAGS: "",
        GH_CONFIG_DIR: "/explicit/gh",
      };

      for (const env of [missing, explicit]) {
        yield* fixPath().pipe(
          Effect.provideService(HostProcess.Platform, "darwin"),
          Effect.provideService(HostProcess.Environment, env),
          Effect.provideService(PosixShellProbe, probe),
          Effect.provide(NodeServices.layer),
        );
      }

      assert.equal(missing.JAVA_HOME, "/opt/homebrew/opt/openjdk@17");
      assert.equal(explicit.JAVA_HOME, "/custom/jdk");
      assert.equal(missing.COX_FEATURE_FLAGS, "tanstack_source");
      assert.equal(explicit.COX_FEATURE_FLAGS, "");
      assert.equal(missing.AZURE_CONFIG_DIR, "/shell/AZURE_CONFIG_DIR");
      assert.equal(missing.GH_CONFIG_DIR, "/shell/GH_CONFIG_DIR");
      assert.equal(missing.GLAB_CONFIG_DIR, "/shell/GLAB_CONFIG_DIR");
      assert.equal(explicit.GH_CONFIG_DIR, "/explicit/gh");
    }),
);

effectIt.effect("re-reading an fnm login shell does not pile up its multishell folders", () =>
  Effect.gen(function* () {
    const env: NodeJS.ProcessEnv = { SHELL: "/bin/bash", PATH: "/usr/bin" };
    let count = 0;
    const probe = vi.fn(() => {
      const next = "/run/user/1000/fnm_multishells/" + ++count;
      return Effect.succeed(
        [
          "__T3CODE_ENV_PATH_START__",
          next + "/bin:" + env.PATH,
          "__T3CODE_ENV_PATH_END__",
          "__T3CODE_ENV_FNM_MULTISHELL_PATH_START__",
          next,
          "__T3CODE_ENV_FNM_MULTISHELL_PATH_END__",
        ].join("\n") + "\n",
      );
    });
    for (let read = 0; read < 3; read++) {
      yield* fixPath().pipe(
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HostProcess.Environment, env),
        Effect.provideService(PosixShellProbe, probe),
        Effect.provide(NodeServices.layer),
      );
    }
    assert.equal(probe.mock.calls.length, 3);
    assert.equal(env.PATH, "/run/user/1000/fnm_multishells/3/bin:/usr/bin");
  }),
);

effectIt.effect("replaces a Path-spelled Windows PATH instead of adding a second key", () =>
  Effect.gen(function* () {
    const env: NodeJS.ProcessEnv = { Path: "C:\\Windows" };

    yield* fixPath().pipe(
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provideService(HostProcess.Environment, env),
      Effect.provideService(WindowsShellEnvironment, () => Effect.succeed({ PATH: "C:\\Tools" })),
      Effect.provideService(CommandAvailability, () => Effect.succeed(true)),
      Effect.provide(NodeServices.layer),
    );

    assert.deepEqual(env, { PATH: "C:\\Tools;C:\\Windows" });
  }),
);

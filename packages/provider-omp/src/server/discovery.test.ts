import { DatabaseSync } from "node:sqlite";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { expect } from "vite-plus/test";
import { OmpSettings } from "../settings.ts";
import { ompDisabledProviders } from "./discovery.ts";

const settings = Schema.decodeSync(OmpSettings);

it.layer(NodeServices.layer)("OMP catalog discovery", (it) => {
  it.effect(
    "does not enable inherited credentials or unconfigured public catalogs for Cox bindings",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const agent = yield* fs.makeTempDirectoryScoped();
        const disabled = yield* ompDisabledProviders(settings({ provider: "cox" }), agent, path, {
          args: ["--provider", "cox", "--model", "cox-ms-main"],
          cwd: undefined,
          env: {
            OPENAI_API_KEY: "inherited",
            ZENMUX_API_KEY: "inherited",
            OLLAMA_HOST: "inherited",
          },
        });
        expect(disabled).toEqual(
          expect.arrayContaining([
            "openai",
            "ollama",
            "zenmux",
            "openrouter",
            "commandcode",
            "factory-droid",
          ]),
        );
        expect(disabled).not.toContain("cox");
        expect(disabled).not.toContain("web");
        expect(yield* fs.readDirectory(agent)).toEqual([]);
      }),
  );

  it.effect(
    "honors explicit models, role chains and agents without undoing native exclusions",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const agent = yield* fs.makeTempDirectoryScoped();
        const cwd = yield* fs.makeTempDirectoryScoped();
        yield* fs.writeFileString(
          path.join(agent, "config.yml"),
          "disabledProviders: [openai, my-private-provider]\n",
        );
        yield* fs.writeFileString(
          path.join(cwd, "roles.yml"),
          "modelRoles: {smol: 'openrouter/fast:high'}\ntask: {agentModelOverrides: {scout: 'google/flash'}}\nretry: {fallbackChains: {default: ['anthropic/claude']}}\n",
        );
        yield* fs.writeFileString(
          path.join(cwd, "extra.yml"),
          "disabledProviders: [{path: /work, providers: [google]}]\n",
        );
        const disabled = yield* ompDisabledProviders(settings({ provider: "cox" }), agent, path, {
          args: [
            "--config",
            "roles.yml",
            "--config=extra.yml",
            "--models",
            "openai/gpt,zenmux/vendor/model",
            "--slow=deepseek/model",
          ],
          cwd,
          env: {},
        });
        expect(disabled).toEqual(
          expect.arrayContaining([
            "openai",
            "my-private-provider",
            "commandcode",
            { path: "/work", providers: ["google"] },
          ]),
        );
        for (const id of ["openrouter", "google", "anthropic", "zenmux", "deepseek"])
          expect(disabled).not.toContain(id);
      }),
  );

  it.effect(
    "disables providers added in v19.8.16 until explicitly configured and enforces their disables",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const agent = yield* fs.makeTempDirectoryScoped();
        const defaults = yield* ompDisabledProviders(settings({}), agent, path, {
          args: [],
          cwd: undefined,
          env: {},
        });
        expect(defaults).toEqual(
          expect.arrayContaining(["stepfun", "stepfun-cn", "stepfun-plan", "stepfun-plan-cn"]),
        );
        expect(defaults).not.toContain("web");
        const isolated = [
          ["STEPFUN_CN_API_KEY", "stepfun-cn", ["stepfun", "stepfun-plan", "stepfun-plan-cn"]],
          ["STEPFUN_PLAN_API_KEY", "stepfun-plan", ["stepfun", "stepfun-cn", "stepfun-plan-cn"]],
          ["STEPFUN_PLAN_CN_API_KEY", "stepfun-plan-cn", ["stepfun", "stepfun-cn", "stepfun-plan"]],
        ] as const;
        for (const [variable, enabled, blocked] of isolated) {
          const disabled = yield* ompDisabledProviders(settings({}), agent, path, {
            args: [],
            cwd: undefined,
            env: { [variable]: "fixture" },
          });
          expect(disabled).not.toContain(enabled);
          for (const id of blocked) expect(disabled).toContain(id);
        }
        yield* fs.writeFileString(
          path.join(agent, "config.yml"),
          "disabledProviders: [stepfun-cn]\n",
        );
        const explicit = yield* ompDisabledProviders(settings({}), agent, path, {
          args: [],
          cwd: undefined,
          env: {
            STEPFUN_CN_API_KEY: "fixture",
            STEPFUN_PLAN_API_KEY: "fixture",
            STEPFUN_PLAN_CN_API_KEY: "fixture",
          },
        });
        expect(explicit).toContain("stepfun-cn");
        expect(explicit).not.toContain("stepfun-plan");
        expect(explicit).not.toContain("stepfun-plan-cn");
      }),
  );

  it.effect("re-reads independent models, logins and provider credentials for each launch", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const agent = yield* fs.makeTempDirectoryScoped();
      const discover = ompDisabledProviders(settings({ provider: "openai" }), agent, path, {
        args: [],
        cwd: undefined,
        env: { GEMINI_API_KEY: "fixture", HF_TOKEN: "fixture", ZENMUX_API_KEY: " " },
      });
      expect(yield* discover).toEqual(
        expect.arrayContaining(["zenmux", "openai-codex", "openrouter"]),
      );
      yield* fs.writeFileString(
        path.join(agent, "models.yml"),
        "providers: {openrouter: {apiKey: 'EXAMPLE'}}\n",
      );
      const db = new DatabaseSync(path.join(agent, "agent.db"));
      try {
        db.exec(
          "CREATE TABLE auth_credentials(provider TEXT, disabled_cause TEXT); INSERT INTO auth_credentials VALUES ('openai-codex', NULL), ('zenmux', 'removed')",
        );
      } finally {
        db.close();
      }
      const disabled = yield* discover;
      for (const id of ["openai", "google", "huggingface", "openai-codex", "openrouter"])
        expect(disabled).not.toContain(id);
      expect(disabled).toContain("zenmux");
    }),
  );
});

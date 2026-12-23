import "vite-plus/test/config";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The server bundle embeds Pi's extension as source text.
import * as NodeFS from "node:fs";
import { defineConfig, mergeConfig } from "vite-plus";
import baseConfig from "../../vite.config.ts";
import {
  isExternalCliDependency,
  shouldBundleCliDependency,
} from "../../scripts/lib/cli-external-packages.ts";
import { WeightedShardSequencer } from "./src/testUtils/weightedShardSequencer.ts";

export { shouldBundleCliDependency };
const { projects: _rootTestProjects, ...baseTestConfig } = baseConfig.test ?? {};
const { run: _rootRunConfig, ...basePackageConfig } = baseConfig;
export default mergeConfig(
  { ...basePackageConfig, test: baseTestConfig },
  defineConfig({
    run: {
      tasks: {
        "build:with-web": {
          command: "node scripts/cli.ts build",
          dependsOn: ["@t3tools/web#build"],
          cache: false,
        },
        // A local tsbuildinfo is leftover build state, not a typecheck input.
        "typecheck:cached": {
          command: "tsc --noEmit --incremental",
          cache: { input: [{ auto: true }, "!*.tsbuildinfo"] },
        },
      },
    },
    pack: {
      entry: [
        "src/bin.ts",
        "src/claude-history-worker.ts",
        "src/persistence/databaseMigrationHead.ts",
        "src/localServiceUpdate/activation.ts",
      ],
      outDir: "dist",
      sourcemap: true,
      clean: true,
      // jsonc-parser's UMD main requires its own files at runtime, which the bundle cannot follow.
      alias: { "jsonc-parser": "jsonc-parser/lib/esm/main.js" },
      deps: {
        alwaysBundle: shouldBundleCliDependency,
        neverBundle: isExternalCliDependency,
        onlyBundle: false,
      },
      banner: { js: "#!/usr/bin/env node\n" },
      define: {
        __T3CODE_PI_MCP_EXTENSION__: JSON.stringify(
          NodeFS.readFileSync(
            new URL("../../packages/provider-pi/src/server/mcpExtension.ts", import.meta.url),
            "utf8",
          ),
        ),
        __T3CODE_BUILD_CHANNEL__: JSON.stringify("dev"),
        __T3CODE_TELEMETRY_CHANNEL__: JSON.stringify("dev"),
      },
    },
    test: {
      fileParallelism: false,
      sequence: { sequencer: WeightedShardSequencer },
      setupFiles: ["./src/testUtils/gitConfig.setup.ts"],
      hookTimeout: 120000,
      testTimeout: 120000,
    },
  }),
);

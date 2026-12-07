import * as NodeAssert from "node:assert/strict";

import * as Schema from "effect/Schema";
import { describe, it } from "vite-plus/test";

import { OpenCodeSettings } from "../settings.ts";
import { withOpenCodeModelDefaults } from "./modelDefaults.ts";

const decodeSettings = Schema.decodeUnknownSync(OpenCodeSettings);

function configContent(environment: ReturnType<typeof withOpenCodeModelDefaults>) {
  const value = environment.find((variable) => variable.name === "OPENCODE_CONFIG_CONTENT")?.value;
  return value === undefined ? undefined : JSON.parse(value);
}

describe("withOpenCodeModelDefaults", () => {
  it("adds the models to the instance's inline configuration and keeps its other keys", () => {
    const environment = withOpenCodeModelDefaults(
      decodeSettings({ model: "anthropic/claude-sonnet-5-5", smallModel: "openai/gpt-6-mini" }),
      [
        {
          name: "OPENCODE_CONFIG_CONTENT",
          value: '{"model":"a/b","share":"disabled"}',
          sensitive: false,
        },
        { name: "OTHER", value: "1", sensitive: false },
      ],
      { OPENCODE_CONFIG_CONTENT: '{"inherited":true}' },
    );

    NodeAssert.deepStrictEqual(configContent(environment), {
      model: "anthropic/claude-sonnet-5-5",
      small_model: "openai/gpt-6-mini",
      share: "disabled",
    });
    NodeAssert.ok(environment.some((variable) => variable.name === "OTHER"));
  });

  it("builds on the inherited configuration when the instance sets none", () => {
    const environment = withOpenCodeModelDefaults(
      decodeSettings({ smallModel: "openai/gpt-6-mini" }),
      [],
      { OPENCODE_CONFIG_CONTENT: '{"autoupdate":false}' },
    );

    NodeAssert.deepStrictEqual(configContent(environment), {
      autoupdate: false,
      small_model: "openai/gpt-6-mini",
    });
  });

  it("leaves the environment alone without models or with configuration OpenCode must reject", () => {
    const environment = [{ name: "OPENCODE_CONFIG_CONTENT", value: "{", sensitive: true }];

    NodeAssert.equal(withOpenCodeModelDefaults(decodeSettings({}), environment, {}), environment);
    NodeAssert.equal(
      withOpenCodeModelDefaults(decodeSettings({ model: "a/b" }), environment, {}),
      environment,
    );
  });

  it("accepts only provider/model references", () => {
    NodeAssert.equal(
      decodeSettings({ model: "openrouter/anthropic/claude" }).model,
      "openrouter/anthropic/claude",
    );
    for (const model of ["claude-sonnet", "a/b#high", "/model", "a/b c"]) {
      NodeAssert.throws(() => decodeSettings({ model }));
    }
  });
});

import { describe, expect, it } from "vite-plus/test";
import { ompLiveRoleModels } from "./OmpSettingsSection";

describe("OMP live provider models", () => {
  it("offers discovered slugs and their thinking descriptor levels", () => {
    const discovered = [
      {
        slug: "anthropic/claude-sonnet",
        name: "Claude Sonnet",
        isCustom: false,
        capabilities: {
          optionDescriptors: [
            {
              id: "thinking",
              label: "Thinking",
              type: "select",
              options: [
                { id: "low", label: "Low" },
                { id: "high", label: "High" },
              ],
            },
          ],
        },
      },
    ] satisfies Parameters<typeof ompLiveRoleModels>[0];
    expect(ompLiveRoleModels(discovered)).toEqual([
      {
        slug: "anthropic/claude-sonnet",
        name: "Claude Sonnet",
        modelId: "anthropic/claude-sonnet",
        thinkingLevels: ["low", "high"],
      },
    ]);
  });
});

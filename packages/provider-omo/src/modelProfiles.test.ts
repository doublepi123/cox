import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { OmoSettings } from "./settings.ts";
import { OMO_MODEL_PROFILE_CANDIDATES, resolveOmoModelProfile } from "./modelProfiles.ts";

const candidates = OMO_MODEL_PROFILE_CANDIDATES["geeky-normal"];

describe("OmO main-agent model profiles", () => {
  it("keeps stored instances in manual mode unless they explicitly opt in", () => {
    const decode = Schema.decodeUnknownSync(OmoSettings);
    expect(decode({}).modelProfile).toBe("manual");
    expect(decode({ modelProfile: "daily-heavy" }).modelProfile).toBe("daily-heavy");
  });

  it("follows the OMO Native v5.1.188 builtin profile lanes", () => {
    expect(
      Object.fromEntries(
        Object.entries(OMO_MODEL_PROFILE_CANDIDATES).map(([profile, lane]) => [
          profile,
          lane.map(([id, thinking]) => `${id} ${thinking}`),
        ]),
      ),
    ).toEqual({
      "daily-normal": ["claude-opus-5-6 medium", "claude-fable-5-2 medium", "kimi-k3.1-pro max"],
      "daily-heavy": ["claude-opus-5-6 xhigh", "claude-fable-5-2 high", "claude-fable-5-1 xhigh"],
      "geeky-normal": [
        "gpt-6.3-astra medium",
        "gpt-6.2-astra medium",
        "gpt-6.2-sol-fast medium",
        "gpt-6.2-sol medium",
        "gpt-6.1-sol-fast medium",
        "gpt-6.1-sol medium",
        "gpt-5.6-sol medium",
      ],
      "geeky-heavy": ["gpt-6.3-astra high", "gpt-6.2-astra high"],
    });
  });

  it("walks both model and provider priority rather than using inventory order", () => {
    const tokenModel = { provider: "openai", id: "gpt-6.2-astra", reasoning: true };
    const subscriptionModel = { ...tokenModel, provider: "chatgpt-subscription" };
    expect(resolveOmoModelProfile(candidates, [tokenModel, subscriptionModel], undefined)).toEqual({
      model: subscriptionModel,
      thinking: "medium",
    });
    expect(resolveOmoModelProfile(candidates, [tokenModel], undefined)).toEqual({
      model: tokenModel,
      thinking: "medium",
    });
  });

  it("skips unsupported effort and picks the next eligible model", () => {
    const available = { provider: "openai", id: "gpt-6.2-sol", reasoning: true };
    expect(
      resolveOmoModelProfile(
        candidates,
        [
          {
            provider: "openai",
            id: "gpt-6.2-astra",
            reasoning: true,
            thinkingLevelMap: { medium: null },
          },
          available,
        ],
        undefined,
      ),
    ).toEqual({ model: available, thinking: "medium" });
  });

  it("limits managed resolution to allowed exact runtime IDs, including mapped opaque IDs", () => {
    const outside = { provider: "openai", id: "gpt-6.2-astra", reasoning: true };
    const forbidden = { provider: "cox", id: "gpt-6.2-astra", reasoning: true };
    const mapped = { provider: "cox", id: "cox-ms-abc", reasoning: true };
    const inventory = [outside, forbidden, mapped];
    const mappedIds = { "cox/cox-ms-abc": "gpt-6.2-sol" };
    expect(
      resolveOmoModelProfile(candidates, inventory, new Set(["cox/cox-ms-abc"]), mappedIds),
    ).toEqual({ model: mapped, thinking: "medium" });
    expect(
      resolveOmoModelProfile(candidates, inventory, new Set(["openai/gpt-6.2-astra"]), mappedIds),
    ).toBeUndefined();
    expect(
      resolveOmoModelProfile(candidates, inventory, new Set(["cox/cox-ms-abc"])),
    ).toBeUndefined();
  });
});

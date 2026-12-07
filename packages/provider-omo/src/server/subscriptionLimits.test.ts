import { expect, it } from "vite-plus/test";
import { omoSubscriptionLimits } from "./subscriptionLimits.ts";

const recordedChatGptAccount = {
  provider: "chatgpt-subscription",
  account: "default",
  windows: [
    {
      id: "codex:primary",
      label: "7d",
      windowMinutes: 10080,
      usedPercent: 99,
      resetsAt: "2026-10-21T03:29:11.000Z",
    },
  ],
  reportedAt: "2026-10-15T02:58:10.412Z",
};

it("decodes the recorded Senpi subscription response and keeps account windows distinct", () => {
  expect(
    omoSubscriptionLimits({
      accounts: [
        recordedChatGptAccount,
        {
          ...recordedChatGptAccount,
          account: "second",
          error: "rate limited",
        },
      ],
    }),
  ).toEqual({
    checkedAt: "2026-10-15T02:58:10.412Z",
    windows: [
      ["default", "ChatGPT 7d"],
      ["second", "ChatGPT (second) 7d"],
    ].map(([slot, label]) => ({
      id: JSON.stringify(["chatgpt-subscription", slot, "codex:primary"]),
      label,
      kind: "weekly",
      usedPercent: 99,
      windowDurationMins: 10080,
      resetsAt: "2026-10-21T03:29:11.000Z",
    })),
  });
});

it("leaves unreported accounts and percentages unknown", () => {
  expect(omoSubscriptionLimits({ accounts: [] })).toBeUndefined();
  expect(
    omoSubscriptionLimits({
      accounts: [
        {
          ...recordedChatGptAccount,
          windows: [{ id: "codex:primary", label: "7d" }],
        },
      ],
    }),
  ).toBeUndefined();
});

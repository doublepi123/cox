import { ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { buildThreadFindInput } from "./threadFind";

const threadId = ThreadId.make("thread-1");
const providerInstanceId = ProviderInstanceId.make("provider-1");
const skills = [{ name: "review", displayName: "Review" }];

describe("buildThreadFindInput", () => {
  it("sends the translated None selected label with server skill labels", () => {
    const input = buildThreadFindInput({
      threadId,
      query: "File PR",
      theme: "dark",
      start: undefined,
      offset: 0,
      skills,
      serverSkills: true,
      providerInstanceId,
      noneSelectedLabel: "Nichts ausgewählt",
    });
    expect(input).toEqual({
      threadId,
      query: "File PR",
      theme: "dark",
      noneSelectedLabel: "Nichts ausgewählt",
      providerInstanceId,
    });
    expect("skills" in input).toBe(false);
  });

  it("sends the translated None selected label with skill labels and pagination", () => {
    const input = buildThreadFindInput({
      threadId,
      query: "File PR",
      theme: "light",
      start: { entryId: "entry-1", occurrence: 2 },
      offset: 1,
      skills,
      serverSkills: false,
      providerInstanceId,
      noneSelectedLabel: "Nichts ausgewählt",
    });
    expect(input).toEqual({
      threadId,
      query: "File PR",
      theme: "light",
      noneSelectedLabel: "Nichts ausgewählt",
      start: { entryId: "entry-1", occurrence: 2 },
      offset: 1,
      skills: [{ name: "review", displayName: "Review" }],
    });
  });
});

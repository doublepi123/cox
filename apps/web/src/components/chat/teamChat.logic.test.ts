import { expect, it } from "vite-plus/test";
import { routesToTeam, teamMention } from "./teamChat.logic";

it("recognizes explicit dispatch prefixes without claiming paths, email or role names", () => {
  expect(teamMention(" @team: review")).toEqual({ kind: "team", body: "review" });
  expect(teamMention("@成员：检查")).toEqual({ kind: "member", body: "检查" });
  for (const prompt of [
    "@team/file.ts",
    "@team.ts",
    "@members",
    "hello @team",
    "person@team",
    "@Reviewer review this",
  ]) {
    expect(routesToTeam(prompt, "")).toBe(false);
  }
});

it("only routes normal prose with a pinned recipient and leaves commands alone", () => {
  expect(routesToTeam("Continue", "")).toBe(false);
  expect(routesToTeam("Continue", "member:a")).toBe(true);
  expect(routesToTeam("  /compact", "team:b")).toBe(false);
  expect(routesToTeam("  ", "team:b")).toBe(false);
});

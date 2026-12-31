import { expect, it } from "vite-plus/test";
import { parseTeamHandoff, routesToTeam, teamMention } from "./teamChat.logic";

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

it("distinguishes instructions from questions, quoted examples and cancelled handoffs", () => {
  for (const text of [
    "能不能把方案交给研发团队执行？",
    "把方案交给研发团队执行吗",
    "请不要把方案交给研发团队执行",
    "把方案交给研发团队执行，先别派发",
    "请解释如何把方案交给研发团队执行",
    "“把刚才讨论的方案交给研发团队执行”是什么意思",
    "开发团队有哪些成员",
    "请帮我分析团队管理页面",
    "给团队页面添加一个搜索按钮",
    "Please don't send this to the review team",
    "/plan 把刚才讨论的方案交给研发团队执行",
  ])
    expect(routesToTeam(text, ""), text).toBe(false);
});

it("uses explicit recipients, separates consultation and only requests history for references", () => {
  expect(parseTeamHandoff("请帮我把上面的方案交给前端体验组实施")).toEqual({
    recipient: "前端体验组",
    reference: true,
    consult: false,
  });
  expect(parseTeamHandoff("让研发团队修复移动端的样式")).toEqual({
    recipient: "研发团队",
    reference: false,
    consult: false,
  });
  expect(parseTeamHandoff("把这个需求交给 QA 执行")).toEqual({
    recipient: "QA",
    reference: true,
    consult: false,
  });
  expect(parseTeamHandoff("问问研发团队这个方案是否可行")).toEqual({
    recipient: "研发团队",
    reference: true,
    consult: true,
  });
  expect(parseTeamHandoff("Please hand the previous plan to the Review team")).toEqual({
    recipient: "Review team",
    reference: true,
    consult: false,
  });
});

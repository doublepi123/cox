import type { KnowledgeEntry, KnowledgeSnapshot } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import {
  conversationRows,
  deliveryStatus,
  proposeDeliveries,
  statusEntries,
  statusQuestion,
} from "./teamConversation";

it("keeps validation steps and acceptance with the requested outcome", () => {
  const text = "先修复手机登录页遮挡，再补回归测试，然后给我验收";
  expect(proposeDeliveries(text)).toMatchObject({
    sequential: false,
    items: [{ title: "修复手机登录页遮挡", body: text }],
  });
  expect(proposeDeliveries(text, true)).toMatchObject({
    sequential: true,
    items: [
      { title: "先修复手机登录页遮挡" },
      { title: "补回归测试", body: "补回归测试\n给我验收" },
    ],
  });
  expect(proposeDeliveries("修复首页，更新文档，优化搜索", true).items).toHaveLength(3);
  const work = "帮我看看任务列表的样式，修复手机上按钮被遮挡的问题";
  expect(proposeDeliveries(work).items).toHaveLength(1);
  expect(statusQuestion(work)).toBe(false);
  expect(proposeDeliveries("修复登录页，另外整理发布说明").items).toHaveLength(2);
});

it("proposes editable independent deliverables and recognizes explicit ordering", () => {
  expect(
    proposeDeliveries("修复登录页，优化搜索，另外更新文档").items.map((row) => row.title),
  ).toEqual(["修复登录页", "优化搜索", "更新文档"]);
  expect(
    proposeDeliveries("请做两件事：1. 紧急修复首页 2. 有空更新文档").items.map(
      (item) => item.priority,
    ),
  ).toEqual(["high", "low"]);
  expect(proposeDeliveries("先整理清单再安排评审")).toMatchObject({
    sequential: true,
    items: [{ body: "先整理清单" }, { body: "安排评审" }],
  });
  expect(proposeDeliveries("A\nB\nC")).toMatchObject({ sequential: false });
  expect(proposeDeliveries("Upgrade to v2.3.4").items).toHaveLength(1);
  expect(statusQuestion("昨天交给你的几个任务怎么样了？")).toBe(true);
  expect(statusQuestion("添加进度条")).toBe(false);
});

it("answers yesterday from local dates, not old tasks or another team's reports", () => {
  const at = new Date(2026, 1, 1, 0, 1).toISOString();
  const yesterday = new Date(2026, 0, 31, 23, 59).toISOString();
  const entry: KnowledgeEntry = {
    id: "a",
    kind: "todo",
    title: "Review",
    body: "",
    category: "",
    author: "user",
    priority: "normal",
    createdAt: yesterday,
    updatedAt: at,
    planId: null,
    threadId: null,
    dependsOn: [],
    comments: [],
    personal: false,
    shared: false,
    done: false,
    source: null,
    task: {
      ownerTeamId: "team",
      submittedAt: at,
      runs: [
        { id: "1", teamId: "private", title: "other", at },
        { id: "2", teamId: "team", title: "here", at },
      ],
    },
  };
  const question = {
    id: "q",
    kind: "note",
    teamId: "team",
    text: "昨天的任务怎么样了",
    at,
  } as const;
  const snapshot: KnowledgeSnapshot = {
    revision: "r",
    pins: [],
    memoryEnabled: false,
    repositoryEnabled: false,
    toolsEnabled: true,
    entries: [
      entry,
      { ...entry, id: "b", createdAt: at },
      { ...entry, id: "c", task: { ownerTeamId: "other" } },
    ],
    teamMessages: [question, { ...question, teamId: "other", id: "not-shared" }],
  };
  const { rows, tasks } = conversationRows(snapshot, "team");
  expect(rows.map((row) => row.key)).toEqual(["task:a", "task:b", "message:q"]);
  expect(tasks[0]?.task.runs?.map((run) => run.id)).toEqual(["2"]);
  expect(statusEntries(tasks, question).map((task) => task.id)).toEqual(["a"]);
  expect(deliveryStatus(entry, snapshot.entries, true)).toBe("待验收");
});

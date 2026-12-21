import { describe, expect, it } from "vite-plus/test";

import {
  findTerminalTurnFoldAssistantIndex,
  selectRetainedTurnFoldAssistantIds,
  selectTurnFoldSteerAnswerIds,
  turnItemFoldReplyEntry,
  type TurnFoldReplyEntry,
} from "./turnFoldReplies.ts";

describe("turnFoldReplies", () => {
  it("counts a turn item as work unless it is reasoning or an interactive request", () => {
    const entry = (item: object) => turnItemFoldReplyEntry(item as never);
    expect(entry({ type: "reasoning" })).toEqual({ kind: "reasoning" });
    expect(entry({ type: "secret_request" })).toEqual({ kind: "interactive-pause" });
    expect(entry({ type: "dynamic_tool", toolName: "watch_pull_request" })).toEqual({
      kind: "work",
      toolName: "watch_pull_request",
    });
    expect(entry({ type: "a_future_item_type" }).kind).toBe("work");
    expect(turnItemFoldReplyEntry(undefined).kind).toBe("work");
  });

  it("keeps the assistant context immediately before an answered question", () => {
    const entries: TurnFoldReplyEntry[] = [
      { kind: "assistant", id: "early", text: "Checking the codebase." },
      { kind: "work" },
      {
        kind: "assistant",
        id: "context",
        text: "The pin icon is just the hover button on the highlighted row.",
      },
      { kind: "reasoning" },
      { kind: "work", toolName: "AskUserQuestion" },
      { kind: "question-answer" },
      { kind: "work" },
      { kind: "assistant", id: "final", text: "Sol round 2 is running." },
    ];
    expect([...selectRetainedTurnFoldAssistantIds(entries)]).toEqual(["context"]);
  });

  it("keeps the assistant message right before a steer after an interactive pause or direct reply", () => {
    const pauseSteer: TurnFoldReplyEntry[] = [
      {
        kind: "assistant",
        id: "m1",
        text: "Please create the Cloudflare API token with the link and paste it below.",
      },
      { kind: "work", toolName: "mcp__t3-code__request_secret" },
      { kind: "interactive-pause" },
      { kind: "steer" },
      { kind: "work" },
      { kind: "assistant", id: "m2", text: "DNS is live over HTTPS." },
    ];
    expect([...selectRetainedTurnFoldAssistantIds(pauseSteer)]).toEqual(["m1"]);

    const noisySteer: TurnFoldReplyEntry[] = [
      { kind: "assistant", id: "m1", text: "Checking the files now." },
      { kind: "steer" },
      { kind: "assistant", id: "m2", text: "Updated." },
    ];
    expect([...selectRetainedTurnFoldAssistantIds(noisySteer)]).toEqual([]);
  });

  describe("a short sign-off after an answer", () => {
    const answer = {
      kind: "assistant",
      id: "answer",
      text: "Closed #25391, #24213, and #16016 as fixed, plus #16252 since it no longer occurs, each with a reason comment; #25623 was already closed, and #25632 is now updated with main merged in at 0a511f7.",
    } as const;
    const watch = { kind: "work", toolName: "mcp__t3-code__watch_pull_request" } as const;
    const retained = (...entries: TurnFoldReplyEntry[]) => [
      ...selectRetainedTurnFoldAssistantIds([
        ...entries,
        { kind: "assistant", id: "final", text: "Watching #25632." },
      ]),
    ];

    it("keeps the answer when only housekeeping separates them", () => {
      expect(retained(answer, watch)).toEqual(["answer"]);
      expect(retained(answer, { kind: "reasoning" })).toEqual(["answer"]);
      expect(
        retained(answer, watch, { kind: "assistant", id: "note", text: "The watch is on." }),
      ).toEqual(["answer"]);
      expect(
        retained({ ...answer, text: `Let me know if you want changes. ${answer.text}` }, watch),
      ).toEqual(["answer"]);
      expect(
        retained({ ...answer, text: `Now I'm confident the fix is right. ${answer.text}` }, watch),
      ).toEqual(["answer"]);
      // A long structured reply is an answer even when it opens like a progress note.
      expect(
        retained(
          {
            ...answer,
            text: `I'm reviewing the diff. Findings:\n\n- **Finding 1:** ${answer.text}\n- **Finding 2:** ${answer.text}`,
          },
          watch,
        ),
      ).toEqual(["answer"]);
    });

    it("keeps a long report before a short sign-off, including OMP todo and shell cleanup", () => {
      const report = { ...answer, text: "开发单共涉及 11 个仓库。".repeat(1_200).slice(0, 14_083) };
      const signoff = {
        kind: "assistant",
        id: "done",
        text: "已完成全部 11 仓的静态审阅，完整分层结论见上条报告。".repeat(5).slice(0, 131),
      } as const;
      const cleanup = [
        turnItemFoldReplyEntry({ type: "dynamic_tool", toolName: "todo" }),
        turnItemFoldReplyEntry({ type: "command_execution" }),
      ];
      for (const work of [[], cleanup]) {
        expect([...selectRetainedTurnFoldAssistantIds([report, ...work, signoff])]).toEqual([
          "answer",
        ]);
      }
    });

    it("ignores repeated housekeeping and commentary without losing the preceding answer", () => {
      expect(
        retained(
          answer,
          watch,
          { kind: "work", toolName: "TodoWrite" },
          { kind: "work", toolName: "omp.todo" },
          { kind: "reasoning" },
          { ...answer, id: "progress", phase: "commentary" },
          { kind: "work", toolName: "task_update" },
          { kind: "work", toolName: "close_agent" },
          { kind: "work", toolName: "preview_close" },
        ),
      ).toEqual(["answer"]);
    });

    it("requires report structure across multiple ordinary tools, not just a long progress note", () => {
      const report = { ...answer, text: `## Findings\n\n- ${answer.text}\n- ${answer.text}` };
      const plain = { ...answer, text: answer.text.repeat(3) };
      const edit = { kind: "work" } as const;
      expect(retained(plain, edit)).toEqual(["answer"]);
      expect(retained(plain, edit, edit)).toEqual([]);
      expect(retained(report, edit, edit, edit)).toEqual(["answer"]);
      expect(retained({ ...report, phase: "commentary" }, edit, edit)).toEqual([]);
      expect(retained({ ...plain, text: `Let me check the diff. ${plain.text}` }, edit)).toEqual(
        [],
      );
      expect(retained(answer, edit)).toEqual([]);
    });

    it("keeps explicit final answers across further work and a full terminal answer", () => {
      expect([
        ...selectRetainedTurnFoldAssistantIds([
          { ...answer, phase: "final_answer", text: "P0: stale cache." },
          { kind: "work" },
          { kind: "work" },
          { ...answer, id: "final", phase: "final_answer", text: `## Review\n${answer.text}` },
        ]),
      ]).toEqual(["answer"]);
    });

    it("leaves the answer folded when the sign-off is not what hid it", () => {
      const cases: Record<string, TurnFoldReplyEntry[]> = {
        "real work ran in between": [answer, { kind: "work" }],
        "a delegation ran in between": [
          answer,
          { kind: "work", toolName: "mcp__t3-code__delegate_task" },
        ],
        "the provider tagged it as commentary": [{ ...answer, phase: "commentary" }, watch],
        "it is a progress note": [
          {
            ...answer,
            text: `Let me check the changed files, run the unit tests, and read the logs. ${answer.text}`,
          },
          watch,
        ],
        "it is not much longer than the sign-off": [{ ...answer, text: "Pushed the fix." }, watch],
      };
      for (const [name, entries] of Object.entries(cases)) {
        expect(retained(...entries), name).toEqual([]);
      }
    });

    it("keeps nothing extra when the last reply is a full answer", () => {
      expect([
        ...selectRetainedTurnFoldAssistantIds([
          answer,
          watch,
          { kind: "assistant", id: "final", text: `### Final review\n\n${answer.text}` },
        ]),
      ]).toEqual([]);
    });

    it("excludes delivery=async messages from terminal selection and keeps them inline", () => {
      const asyncNote: TurnFoldReplyEntry = {
        kind: "assistant",
        id: "async-note",
        text: "Background job finished.",
        delivery: "async",
      };
      // A trailing async notification does not displace the thin sign-off as terminal, so the
      // substantive answer before the sign-off is still retained alongside the async note.
      const withTrailingAsync: TurnFoldReplyEntry[] = [
        answer,
        watch,
        { kind: "assistant", id: "final", text: "Watching #25632." },
        asyncNote,
      ];
      expect(findTerminalTurnFoldAssistantIndex(withTrailingAsync)).toBe(2);
      expect([...selectRetainedTurnFoldAssistantIds(withTrailingAsync)]).toEqual([
        "async-note",
        "answer",
      ]);

      // When the only assistant message is async, there is no terminal reply boundary.
      const onlyAsync: TurnFoldReplyEntry[] = [{ kind: "work" }, asyncNote];
      expect(findTerminalTurnFoldAssistantIndex(onlyAsync)).toBe(-1);
      expect([...selectRetainedTurnFoldAssistantIds(onlyAsync)]).toEqual(["async-note"]);

      // Async notifications between steer and steer replies do not break steer-answer detection.
      const steeredWithAsync: TurnFoldReplyEntry[] = [
        { kind: "steer" },
        asyncNote,
        { kind: "assistant", id: "steer-ans", text: "Handled steer." },
        { kind: "assistant", id: "confirm", text: "All set." },
      ];
      expect([...selectTurnFoldSteerAnswerIds(steeredWithAsync)]).toEqual(["steer-ans"]);
      expect([
        ...selectTurnFoldSteerAnswerIds(steeredWithAsync, { includeConfirmingReply: true }),
      ]).toEqual(["steer-ans", "confirm"]);
    });
  });
});

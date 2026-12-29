import { EnvironmentId, MessageId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import type { ChatMessage } from "../../types";
import { TimelineRowCtx } from "./timelineRowContext";
import { UserMessageRow } from "./TimelineUserMessageRow";

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");

const message: ChatMessage = {
  id: MessageId.make("msg-1"),
  role: "user",
  text: "",
  attachments: [
    {
      type: "file",
      id: "file-1",
      name: "notes.pdf",
      mimeType: "application/pdf",
      sizeBytes: 2048,
    },
  ],
  runId: null,
  streaming: false,
  createdAt: "2026-03-17T19:12:28.000Z",
  updatedAt: "2026-03-17T19:12:28.000Z",
};

describe("user file attachment actions", () => {
  it("keeps the download button a phone-sized touch target at 390px", async () => {
    const originalWidth = window.innerWidth;
    const originalHeight = window.innerHeight;
    await page.viewport(390, 844);
    try {
      await using screen = await render(
        <TimelineRowCtx
          value={{
            pendingApprovals: new Map(),
            respondingRequestIds: [],
            canOperateThread: true,
            onRespondToApproval: undefined,
            onCiteAssistantText: undefined,
            onAskAssistantTextInSideChat: undefined,
            citationRequest: null,
            listRef: { current: null },
            timestampFormat: "locale",
            routeThreadKey: "local",
            threadRef: null,
            markdownCwd: undefined,
            resolvedTheme: "light",
            workspaceRoot: undefined,
            skills: [],
            runs: [],
            activeThreadEnvironmentId: ENVIRONMENT_ID,
            onRevertToTurnCount: vi.fn(),
            onUseArtifactTemplate: vi.fn(),
            onSendAppMessage: undefined,
            onAppFullscreenChange: vi.fn(),
            onRunShellCommand: undefined,
            findActive: false,
            onImageExpand: vi.fn(),
            onOpenToolDiff: undefined,
            renderHtmlRender: undefined,
            turnItemSource: undefined,
            onOpenThread: vi.fn(),
            workflowOpening: null,
            onForkFromRun: undefined,
            onEditOmoReply: undefined,
            onToggleTurnFold: vi.fn(),
            onToggleAttemptFold: vi.fn(),
            onFileOpen: vi.fn(),
            onFileDownload: vi.fn(),
            openPullRequest: vi.fn(),
            onToggleWorkGroup: vi.fn(),
            onToggleWorkEntry: vi.fn(),
            onCancelWorktreeSetup: null,
            retryableWorkspacePreparationRunIds: new Set(),
            onRetryWorkspacePreparation: null,
            onWorktreeSetupWorkLocally: null,
            onOpenWorktreeSetupTerminal: null,
            workGroupViewState: { scrollPositions: new Map(), expandedEntries: new Set() },
          }}
        >
          <UserMessageRow
            row={{
              kind: "message",
              id: "row-1",
              createdAt: message.createdAt,
              message,
              showAssistantMeta: false,
              showAssistantCopyButton: false,
              assistantCopyStreaming: false,
            }}
          />
        </TimelineRowCtx>,
        { router: false },
      );

      const download = screen.getByRole("button", { name: "Download notes.pdf" }).element();
      expect(download.getBoundingClientRect().width).toBeGreaterThanOrEqual(44);
      expect(download.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    } finally {
      await page.viewport(originalWidth, originalHeight);
    }
  });
});

import {
  codexFeedbackNotice,
  type CodexFeedbackSubmission,
} from "@t3tools/client-runtime/state/threads";
import { MessageSquareIcon } from "lucide-react";

import { translateCurrent } from "../../i18n";
import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

export function feedbackBannerItem(
  submission: CodexFeedbackSubmission,
  onDismiss: () => void,
): ComposerBannerStackItem | null {
  const notice = codexFeedbackNotice(submission);
  if (!notice) return null;
  const localizedNotice =
    submission.status === "uploading"
      ? { title: translateCurrent("Sending feedback to OpenAI..."), description: undefined }
      : submission.status === "sent"
        ? {
            title: translateCurrent("Feedback sent to OpenAI"),
            description: translateCurrent("Thread ID: {id}", { id: submission.feedbackId }),
          }
        : {
            title: translateCurrent("Could not send feedback to OpenAI"),
            description: notice.description,
          };
  return {
    id: `feedback:${submission.id}`,
    variant:
      submission.status === "failed" ? "error" : submission.status === "sent" ? "success" : "info",
    icon: <MessageSquareIcon />,
    ...localizedNotice,
    actions:
      submission.status === "sent" ? (
        <Button
          size="xs"
          variant="ghost"
          onClick={() => {
            void writeTextToClipboard(
              submission.feedbackId,
              translateCurrent("Codex feedback thread ID"),
            ).catch((error: unknown) => {
              toastManager.add({
                type: "error",
                title: translateCurrent("Could not copy thread ID"),
                description:
                  error instanceof Error ? error.message : translateCurrent("An error occurred."),
              });
            });
          }}
        >
          {translateCurrent("Copy ID")}
        </Button>
      ) : undefined,
    ...(submission.status !== "uploading"
      ? { dismissLabel: translateCurrent("Dismiss feedback notice"), onDismiss }
      : {}),
  };
}

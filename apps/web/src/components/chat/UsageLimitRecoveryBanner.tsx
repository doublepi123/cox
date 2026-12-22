import {
  type OrchestrationV2LimitRecovery,
  type OrchestrationV2LimitRecoveryUpdate,
  type RunId,
} from "@t3tools/contracts";
import { type TimestampFormat } from "@t3tools/contracts/settings";
import { deadlineStore } from "@t3tools/client-runtime/clock";
import { limitRecoveryOwnsSnooze } from "@t3tools/client-runtime/state/thread-execution";
import {
  CHATGPT_USAGE_LIMIT_CODE,
  CHATGPT_WORKSPACE_USAGE_LIMIT_CODE,
} from "@t3tools/shared/usageLimits";
import { GaugeIcon } from "lucide-react";
import { useState } from "react";
import { useDeadlinePassed } from "../../hooks/useDeadline";
import { translateCurrent, useTranslation } from "../../i18n";
import { OpenAI } from "../Icons";
import { ChatGptUsageButton } from "../settings/ChatGptUsageButton";
import { Button, InlineButton } from "../ui/button";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { toastManager } from "../ui/toast";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";
import { copyAdminRequest } from "./ThreadErrorBanner";

type RecoveryProps = {
  runId: RunId;
  errorCode: string | null;
  resetAt: string | null;
  isRetry: boolean;
  stoppedAt: string;
  settled: boolean;
  requestPending: boolean;
  snoozedUntil: string | null;
  recovery: OrchestrationV2LimitRecovery | null;
  timestampFormat: TimestampFormat;
  onChange: (recovery: OrchestrationV2LimitRecoveryUpdate) => Promise<void>;
};

function recoverySchedule(props: RecoveryProps) {
  const { runId, resetAt, stoppedAt, settled, requestPending, recovery, snoozedUntil } = props;
  const canSchedule =
    !settled && !requestPending && resetAt !== null && Date.parse(resetAt) > Date.parse(stoppedAt);
  const resumes =
    canSchedule && recovery?.runId === runId && recovery.resetAt === resetAt && recovery.autoResume;
  const displayAt =
    resumes && resetAt && snoozedUntil && Date.parse(snoozedUntil) > Date.parse(resetAt)
      ? snoozedUntil
      : resetAt;
  return { canSchedule, resumes, displayAt };
}

export function useUsageLimitRecoveryBannerItem(props: RecoveryProps | null) {
  useTranslation();
  const displayAt = props ? recoverySchedule(props).displayAt : null;
  const passed = useDeadlinePassed(displayAt ? Date.parse(displayAt) : null);
  return props ? usageLimitRecoveryBannerItem(props, passed) : null;
}

export function usageLimitRecoveryBannerItem(
  props: RecoveryProps,
  passed?: boolean,
): ComposerBannerStackItem {
  const { runId, errorCode, resetAt, timestampFormat } = props;
  const { canSchedule, resumes, displayAt } = recoverySchedule(props);
  const workspaceLimit = errorCode === CHATGPT_WORKSPACE_USAGE_LIMIT_CODE;
  const chatGptLimit = workspaceLimit || errorCode === CHATGPT_USAGE_LIMIT_CODE;
  const recoveryActions = canSchedule ? (
    <RecoveryActions key={`${runId}:${resetAt}`} {...props} />
  ) : null;
  const deadlinePassed = passed ?? (displayAt !== null && Date.parse(displayAt) <= Date.now());
  const resumesUpcoming = resumes && !deadlinePassed;
  const shownAt = resumesUpcoming ? displayAt : resetAt;
  const resetDescription =
    props.isRetry && deadlinePassed
      ? translateCurrent("Waiting to retry")
      : shownAt
        ? translateCurrent(
            resumesUpcoming ? "Resumes {time}" : deadlinePassed ? "Reset {time}" : "Resets {time}",
            { time: formatUpcomingTimestamp(shownAt, timestampFormat) },
          )
        : translateCurrent("Reset time unavailable; retry manually");
  if (!chatGptLimit) {
    return {
      id: `usage-limit-recovery:${runId}`,
      variant: "warning",
      group: "environment",
      icon: <GaugeIcon />,
      title: translateCurrent("Usage limit reached"),
      description: resetDescription,
      actions: recoveryActions,
    };
  }
  return {
    id: `usage-limit-recovery:${runId}`,
    variant: "warning",
    group: "environment",
    icon: <OpenAI aria-hidden="true" />,
    title: translateCurrent("ChatGPT usage limit reached"),
    description: workspaceLimit
      ? translateCurrent(
          "You've reached your workspace's limit for using your ChatGPT plan in other apps.",
        )
      : resetDescription,
    actions: (
      <>
        {workspaceLimit && props.isRetry && resumes ? (
          <span className="text-muted-foreground">{resetDescription}</span>
        ) : null}
        {recoveryActions}
        {workspaceLimit ? (
          <Button size="xs" variant="ghost" onClick={copyAdminRequest}>
            {translateCurrent("Copy request for admin")}
          </Button>
        ) : (
          <ChatGptUsageButton size="xs" variant="ghost" />
        )}
      </>
    ),
  };
}

function RecoveryActions({ runId, resetAt, recovery, snoozedUntil, onChange }: RecoveryProps) {
  const { t } = useTranslation();
  const [pendingAction, setPendingAction] = useState<"resume" | "snooze" | null>(null);
  const pending = pendingAction !== null;

  const scheduled =
    recovery?.runId === runId && recovery.resetAt === resetAt && recovery.autoResume;
  // The server leaves snoozedUntil in place after the timer wakes the thread,
  // so a snooze whose reset has passed is no longer active.
  const resetPassed = useDeadlinePassed(resetAt === null ? null : Date.parse(resetAt));
  const snoozed =
    limitRecoveryOwnsSnooze({ runId, resetAt, recovery, snoozedUntil }) && !resetPassed;
  async function toggle(action: "resume" | "snooze") {
    if (resetAt === null) return;
    if (action === "snooze" && !snoozed && Date.parse(resetAt) <= Date.now()) {
      toastManager.add({
        type: "error",
        title: translateCurrent("Could not snooze thread"),
        description: translateCurrent("The reset time has passed. Retry the thread manually."),
      });
      // The deadline timer can lag after a throttled tab or sleep; disable now.
      deadlineStore(Date.parse(resetAt)).refresh();
      return;
    }
    setPendingAction(action);
    try {
      await onChange({
        runId,
        resetAt,
        ...(action === "resume" ? { autoResume: !scheduled } : { snooze: !snoozed }),
      });
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: translateCurrent(
          action === "resume" ? "Could not change auto-resume" : "Could not snooze thread",
        ),
        description:
          cause instanceof Error ? cause.message : translateCurrent("An error occurred."),
      });
    }
    setPendingAction(null);
  }
  // Inline errors would widen the actions column and crush the title.
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1">
      <InlineButton touchTarget="padded" disabled={pending} onClick={() => void toggle("resume")}>
        {pendingAction === "resume"
          ? t("Saving...")
          : scheduled
            ? t("Cancel auto-resume")
            : resetPassed
              ? t("Resume now")
              : t("Resume at reset")}
      </InlineButton>
      <InlineButton
        touchTarget="padded"
        disabled={pending || (!snoozed && resetPassed)}
        onClick={() => void toggle("snooze")}
      >
        {pendingAction === "snooze"
          ? t("Saving...")
          : snoozed
            ? t("Wake now")
            : t("Snooze until reset")}
      </InlineButton>
    </span>
  );
}

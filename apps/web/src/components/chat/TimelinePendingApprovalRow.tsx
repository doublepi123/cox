import { useTranslation } from "../../i18n";
import {
  FULL_ACCESS_OVERRIDE_QUESTION,
  fullAccessOverrideExplanation,
} from "@t3tools/client-runtime/state/thread-requests";
import { ShieldIcon } from "lucide-react";
import { memo, use } from "react";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { type PendingApproval } from "../../session-logic";
import { InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ApprovalText } from "./ApprovalText";
import { ComposerPendingApprovalActions } from "./ComposerPendingApprovalActions";
import { TimelineRowCtx } from "./timelineRowContext";

const APPROVAL_PRESENTATION = {
  command: { label: "Command approval", detailLabel: "Command" },
  "file-change": { label: "File change approval", detailLabel: "File change" },
  "file-read": { label: "File read approval", detailLabel: "File to read" },
  permission: { label: "App permission approval", detailLabel: "Permission request" },
  "mcp-elicitation": { label: "App access approval", detailLabel: "App access request" },
} satisfies Record<PendingApproval["requestKind"], { label: string; detailLabel: string }>;

export const TimelinePendingApprovalRow = memo(function TimelinePendingApprovalRow({
  approval,
}: {
  approval: PendingApproval;
}) {
  const { t: translateUi } = useTranslation();
  const { respondingRequestIds, canOperateThread, onRespondToApproval, activeThreadEnvironmentId } =
    use(TimelineRowCtx);
  const coarsePointer = useMediaQuery({ pointer: "coarse" });
  const presentation = APPROVAL_PRESENTATION[approval.requestKind];
  const title = translateUi(presentation.label);
  const detailLabel = translateUi(presentation.detailLabel);
  const canRespond = approval.responseCapability === "live";
  const actions = onRespondToApproval ? (
    <ComposerPendingApprovalActions
      presentation={coarsePointer ? "touch" : "inline"}
      environmentId={activeThreadEnvironmentId}
      requestId={approval.requestId}
      disabled={!canOperateThread}
      isResponding={respondingRequestIds.includes(approval.requestId)}
      canRespond={canRespond}
      options={approval.options}
      onRespondToApproval={onRespondToApproval}
    />
  ) : null;
  return (
    <div
      role="group"
      aria-label={title}
      data-v2-item-type="approval_request"
      className="my-1.5 flex min-w-0 flex-col gap-2.5 rounded-xl border border-border/60 bg-card p-3 text-xs"
    >
      <div className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-1">
        <div className="flex min-w-0 flex-1 items-start gap-2">
          <ShieldIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="min-w-0 text-sm font-medium text-foreground wrap-anywhere">
              {title}
            </span>
            {approval.appName ? (
              <span className="min-w-0 truncate text-muted-foreground">{approval.appName}</span>
            ) : null}
          </div>
        </div>
        {approval.fullAccessOverride ? (
          <span className="ms-auto">
            <Popover>
              <PopoverTrigger
                openOnHover
                render={<InlineButton tone="muted" touchTarget="expanded" />}
              >
                {FULL_ACCESS_OVERRIDE_QUESTION}
              </PopoverTrigger>
              <PopoverPopup
                aria-label={FULL_ACCESS_OVERRIDE_QUESTION}
                tooltipStyle
                side="top"
                presentation="approval"
              >
                {fullAccessOverrideExplanation(approval.fullAccessOverride)}
              </PopoverPopup>
            </Popover>
          </span>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-background px-2.5 py-2">
        <ApprovalText
          text={approval.detail || title}
          label={detailLabel}
          {...(approval.requestKind === "command"
            ? {}
            : { className: "font-sans text-muted-foreground" })}
        />
      </div>
      {approval.reason ? (
        <p className="text-muted-foreground select-text wrap-anywhere">{approval.reason}</p>
      ) : null}
      {canRespond ? (
        actions ? (
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">{actions}</div>
        ) : null
      ) : (
        <p className="text-warning-foreground">
          {translateUi("Provider process is gone. Interrupt or restart the run to respond.")}
        </p>
      )}
    </div>
  );
});

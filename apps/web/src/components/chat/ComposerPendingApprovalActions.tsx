import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { type TranslationKey, useTranslation } from "../../i18n";
import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type ProviderApprovalDecision,
  type ProviderApprovalOption,
  type RuntimeRequestId,
} from "@t3tools/contracts";
import { memo } from "react";
import { EllipsisIcon, TriangleAlertIcon } from "lucide-react";
import { Button, InlineButton } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";

import { composerFloatingLayerProps } from "./composerEventScope";
import {
  triggerMobileHapticSelection,
  useIsCompactPhoneViewport,
} from "../../mobile/mobileShellBridge";
import { useEnvironmentScope } from "../../state/session";

interface ComposerPendingApprovalActionsProps {
  presentation?: "composer" | "inline" | "touch";
  environmentId: EnvironmentId;
  requestId: RuntimeRequestId;
  isResponding: boolean;
  canRespond: boolean;
  disabled?: boolean;
  options?: ReadonlyArray<ProviderApprovalOption> | undefined;
  onRespondToApproval: (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
  ) => Promise<unknown>;
}

const DEFAULT_APPROVAL_OPTIONS = [
  { decision: "cancel", label: "Cancel" },
  { decision: "decline", label: "Decline" },
  { decision: "acceptForSession", label: "Always allow this session" },
  { decision: "accept", label: "Approve" },
] satisfies ReadonlyArray<ProviderApprovalOption>;

const LOCALIZED_APPROVAL_OPTION_LABELS: ReadonlySet<string> = new Set<TranslationKey>([
  "Approve",
  "Decline",
  "Deny",
  "Cancel",
  "Allow once",
  "Always allow",
  "Always allow this session",
  "Allow all edits this session",
  "Allow for this thread",
]);

export const ComposerPendingApprovalActions = memo(function ComposerPendingApprovalActions({
  presentation = "composer",
  environmentId,
  requestId,
  isResponding,
  canRespond,
  disabled = false,
  options = DEFAULT_APPROVAL_OPTIONS,
  onRespondToApproval,
}: ComposerPendingApprovalActionsProps) {
  const { t } = useTranslation();
  const compactPhone = useIsCompactPhoneViewport();
  const canRememberApproval = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const optionLabel = (label: string) =>
    LOCALIZED_APPROVAL_OPTION_LABELS.has(label) ? t(label) : label;
  const primaryOptions = options.filter(
    (option) => option.decision === "decline" || option.decision === "accept",
  );
  const moreOptions = options.filter(
    (option) =>
      option.decision !== "decline" &&
      option.decision !== "accept" &&
      (option.scope !== "project" || canRememberApproval),
  );
  const respond = (decision: ProviderApprovalDecision) => {
    if (disabled || isResponding || !canRespond) return;
    triggerMobileHapticSelection();
    void onRespondToApproval(requestId, decision);
  };

  return (
    <div className="contents max-sm:flex max-sm:max-h-[min(55dvh,calc(var(--visual-viewport-height,100dvh)-9rem))] max-sm:min-w-0 max-sm:flex-wrap max-sm:items-center max-sm:gap-2 max-sm:overflow-y-auto max-sm:overscroll-contain [&_button]:max-sm:min-h-11 [&_button]:max-sm:min-w-11">
      {primaryOptions.map((option) => {
        const buttonProps = {
          disabled: disabled || isResponding || !canRespond,
          "aria-description": option.warning,
          onClick: () => respond(option.decision),
        };
        const content = (
          <>
            {option.warning ? <TriangleAlertIcon className="size-3 shrink-0" /> : null}
            <span
              className={presentation === "composer" ? "max-w-40 truncate" : "whitespace-normal"}
            >
              {optionLabel(option.label)}
            </span>
          </>
        );
        const button =
          presentation === "inline" ? (
            <InlineButton
              key={option.decision}
              {...buttonProps}
              touchTarget="padded"
              tone={option.decision === "accept" ? "default" : "muted"}
            >
              {content}
            </InlineButton>
          ) : (
            <Button
              key={option.decision}
              {...buttonProps}
              size={presentation === "touch" ? "multiline" : "xs"}
              variant={option.decision === "accept" ? "default" : "outline"}
              flexible={presentation === "touch"}
            >
              {content}
            </Button>
          );
        return option.warning ? (
          <SharedTooltipTrigger
            key={option.decision}
            render={button}
            side="top"
            label={option.warning}
          />
        ) : (
          button
        );
      })}
      {moreOptions.length > 0 ? (
        <Menu>
          <MenuTrigger
            disabled={disabled || isResponding || !canRespond}
            render={
              presentation === "inline" ? (
                <InlineButton tone="muted" aria-label={t("More approval options")} />
              ) : (
                <Button
                  size={presentation === "touch" ? "icon" : "icon-xs"}
                  variant="outline"
                  aria-label={t("More approval options")}
                />
              )
            }
          >
            {presentation === "inline" ? t("More") : <EllipsisIcon />}
          </MenuTrigger>
          <MenuPopup {...composerFloatingLayerProps} side="top" align="end" width="content">
            {moreOptions.map((option) => {
              const item = (
                <MenuItem
                  key={option.decision}
                  density={presentation === "touch" || compactPhone ? "touch" : "default"}
                  disabled={disabled || isResponding || !canRespond}
                  aria-description={option.warning}
                  onClick={() => respond(option.decision)}
                >
                  {option.warning ? <TriangleAlertIcon className="size-3 text-warning" /> : null}
                  <span className="min-w-0 whitespace-normal wrap-break-word">
                    {option.scope === "project"
                      ? t("Always allow in this project")
                      : optionLabel(option.label)}
                  </span>
                </MenuItem>
              );
              return option.warning ? (
                <SharedTooltipTrigger
                  key={option.decision}
                  render={item}
                  side="top"
                  label={option.warning}
                />
              ) : (
                item
              );
            })}
          </MenuPopup>
        </Menu>
      ) : null}
    </div>
  );
});

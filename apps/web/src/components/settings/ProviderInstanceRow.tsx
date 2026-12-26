import type {
  ProviderInstanceConfig,
  ProviderInstanceId,
  ServerProvider,
} from "@t3tools/contracts";
import type { ProviderClientDefinition } from "@t3tools/provider-core/client";
import {
  AlertTriangleIcon,
  ArrowDownIcon,
  ArrowUpCircleIcon,
  ArrowUpIcon,
  CopyIcon,
} from "lucide-react";
import { useTranslation } from "../../i18n";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  type ProjectOverrideControl,
  providerInstanceView,
  ProviderTitleIcon,
} from "./ProviderInstanceParts";
import { getProviderVersionLabel } from "./providerStatus";

/** A link can open a provider whose row is scrolled out of the list. Leaves the page where it is. */
function scrollIntoList(row: HTMLElement | null) {
  const list = row?.closest<HTMLElement>("[data-slot=scroll-area-viewport]");
  if (!row || !list) return;
  const bounds = list.getBoundingClientRect();
  const { left, right, top, bottom } = row.getBoundingClientRect();
  if (left < bounds.left || right > bounds.right) list.scrollLeft += left - bounds.left - 24;
  if (top < bounds.top || bottom > bounds.bottom) list.scrollTop += top - bounds.top - 24;
}

/** A provider beside the open one: its version, and whether it is signed in and working. */
export function ProviderInstanceRow({
  instanceId,
  instance,
  provider,
  driverOption,
  projectOverride,
  isUpdateDispatching = false,
  isUpdating = false,
  managedUpdateProgress,
  managedUpdateProblem,
  selected,
  onSelect,
  onMove,
  canMoveUp = false,
  canMoveDown = false,
  onRunVersionAction,
}: {
  readonly instanceId?: ProviderInstanceId | undefined;
  readonly instance: ProviderInstanceConfig;
  readonly provider: ServerProvider | undefined;
  readonly driverOption?: Pick<ProviderClientDefinition, "label"> | undefined;
  readonly projectOverride: ProjectOverrideControl | undefined;
  readonly isUpdateDispatching?: boolean | undefined;
  readonly isUpdating?: boolean | undefined;
  readonly managedUpdateProgress?: string | null | undefined;
  readonly managedUpdateProblem?: string | null | undefined;
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly onMove?: ((instanceId: ProviderInstanceId, direction: -1 | 1) => void) | undefined;
  readonly canMoveUp?: boolean | undefined;
  readonly canMoveDown?: boolean | undefined;
  readonly onRunVersionAction?: (() => void) | undefined;
}) {
  const { t, language } = useTranslation();
  const view = providerInstanceView(
    {
      instance,
      provider,
      projectOverride,
      driverOption,
      isUpdating: isUpdating || isUpdateDispatching,
      managedUpdateProgress,
      managedUpdateProblem,
    },
    language,
  );
  const {
    name,
    enabled,
    statusDotClassName,
    summary,
    versionLabel,
    versionAdvisory,
    isReinstall,
    hasCompatibilityWarning,
    updateProgress,
    updateProblem,
    inlineStatusDetail,
    statusDiagnostic,
    updateCommand,
    updateTitle,
    latestVersionLabel,
    documentationUrl,
  } = view;
  const { copyToClipboard } = useCopyToClipboard<{ providerName: string }>({
    onCopy: ({ providerName }) => {
      toastManager.add({
        type: "success",
        title: t("{provider} update command copied", { provider: providerName }),
        description: t("Run it in a terminal when you are ready to update."),
      });
    },
    onError: (error, { providerName }) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("Could not copy {provider} update command", { provider: providerName }),
          description: error.message,
        }),
      );
    },
  });
  const VersionAdvisoryIcon =
    hasCompatibilityWarning || isReinstall ? AlertTriangleIcon : ArrowUpCircleIcon;
  const versionAdvisoryNode =
    versionAdvisory && updateTitle ? (
      <span className="pointer-events-auto relative shrink-0">
        <Popover>
          <SharedTooltipTrigger
            render={
              <PopoverTrigger
                render={
                  <Button
                    type="button"
                    size="icon-micro"
                    variant="ghost-muted"
                    aria-label={t("{status}, view details", {
                      status: updateProgress ? t("Updating") : updateTitle,
                    })}
                  >
                    {updateProgress ? (
                      <Spinner tone="muted" size="sm" />
                    ) : (
                      <VersionAdvisoryIcon
                        aria-hidden
                        className={cn(
                          "size-3.5",
                          (hasCompatibilityWarning || isReinstall) && "text-warning",
                        )}
                      />
                    )}
                  </Button>
                }
              />
            }
            side="top"
            label={updateProgress ? t("Updating") : updateTitle}
          />
          <PopoverPopup side="bottom" align="end" width="md" aria-label={updateTitle}>
            <div className="grid min-w-0 gap-3">
              <div className="grid gap-0.5">
                <p className="text-sm leading-tight font-semibold text-foreground">{updateTitle}</p>
                <p
                  className={cn(
                    "text-xs leading-snug [overflow-wrap:anywhere]",
                    versionAdvisory.emphasis === "strong"
                      ? "text-warning"
                      : "text-muted-foreground",
                  )}
                >
                  {versionAdvisory.detail}
                </p>
              </div>
              {versionLabel || latestVersionLabel ? (
                <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-xs">
                  {versionLabel ? (
                    <>
                      <dt className="text-muted-foreground">{t("Installed version")}</dt>
                      <dd className="font-mono">{versionLabel}</dd>
                    </>
                  ) : null}
                  {latestVersionLabel ? (
                    <>
                      <dt className="text-muted-foreground">
                        {t(
                          versionAdvisory.targetVersion ? "Recommended version" : "Latest version",
                        )}
                      </dt>
                      <dd className="font-mono">{latestVersionLabel}</dd>
                    </>
                  ) : null}
                </dl>
              ) : null}
              {onRunVersionAction ? (
                <div className="grid">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={isUpdating || isUpdateDispatching}
                    onClick={onRunVersionAction}
                  >
                    {isUpdating || isUpdateDispatching
                      ? t("Updating")
                      : versionAdvisory.targetVersion
                        ? t("Install {name}", {
                            name:
                              getProviderVersionLabel(versionAdvisory.targetVersion) ??
                              versionAdvisory.targetVersion,
                          })
                        : t(isReinstall ? "Reinstall" : "Update now")}
                  </Button>
                </div>
              ) : null}
              {updateProgress || updateProblem ? (
                <p
                  aria-live="polite"
                  className={cn(
                    "text-xs leading-snug [overflow-wrap:anywhere]",
                    updateProblem ? "text-warning" : "text-muted-foreground",
                  )}
                >
                  {updateProgress ?? updateProblem}
                </p>
              ) : null}
              {updateCommand ? (
                <div className="flex min-w-0 items-center gap-1 rounded-md border border-border/70 bg-muted/40 py-0.5 pr-0.5 pl-2">
                  <code className="min-w-0 flex-1 truncate font-mono text-2xs text-foreground">
                    {updateCommand}
                  </code>
                  <SharedTooltipTrigger
                    render={
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost-muted"
                        onClick={() => copyToClipboard(updateCommand, { providerName: name })}
                        aria-label={t("Copy update command")}
                      >
                        <CopyIcon className="size-3" />
                      </Button>
                    }
                    side="top"
                    label={t("Copy command")}
                  />
                </div>
              ) : null}
              {!onRunVersionAction && !updateCommand && documentationUrl?.startsWith("https://") ? (
                <Button
                  size="xs"
                  variant="outline"
                  render={<a href={documentationUrl} target="_blank" rel="noreferrer" />}
                >
                  {t("Open docs")}
                </Button>
              ) : null}
            </div>
          </PopoverPopup>
        </Popover>
      </span>
    ) : null;

  const statusText = updateProgress
    ? t("Updating · {status}", { status: updateProgress })
    : updateProblem
      ? updateProblem
      : summary.headline;

  return (
    <div
      data-slot="settings-row"
      className={cn(
        "group relative flex w-full shrink-0 items-center gap-1 rounded-lg transition-colors @min-[48rem]/providers:w-full max-sm:min-h-11",
        selected
          ? "bg-foreground/[0.08] forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2"
          : "hover:bg-foreground/[0.04]",
      )}
    >
      <button
        ref={selected ? scrollIntoList : undefined}
        type="button"
        aria-label={t("Select {name}", { name })}
        aria-pressed={selected}
        aria-current={selected ? "true" : undefined}
        onClick={onSelect}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring max-sm:min-h-11"
      >
        {/* As wide as an icon with its initials badge, so every name starts at the same place. */}
        <span className={cn("flex w-8 shrink-0 justify-center", !enabled && "opacity-50")}>
          <ProviderTitleIcon instance={instance} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span
              dir="auto"
              className={cn(
                "min-w-0 truncate text-sm font-medium",
                enabled ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {name}
            </span>
            {versionLabel ? (
              <span className="max-w-24 shrink-0 truncate text-xs text-muted-foreground tabular-nums">
                {versionLabel}
              </span>
            ) : null}
          </span>
          <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
            <span
              aria-hidden
              className={cn("size-1.5 shrink-0 rounded-full", statusDotClassName)}
            />
            <span
              tabIndex={statusDiagnostic ? 0 : undefined}
              className={cn("min-w-0 truncate", updateProblem && "text-warning")}
            >
              {statusText}
              {!updateProgress && !updateProblem && hasCompatibilityWarning && inlineStatusDetail
                ? ` · ${inlineStatusDetail}`
                : null}
            </span>
          </span>
        </span>
      </button>

      <span className="flex h-5 shrink-0 items-center gap-0.5 pr-1 max-sm:h-11 max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11">
        {versionAdvisoryNode}
        {onMove !== undefined && instanceId !== undefined && (canMoveUp || canMoveDown) ? (
          <>
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon-micro"
                  variant="ghost-muted"
                  disabled={!canMoveUp}
                  onClick={() => onMove(instanceId, -1)}
                  aria-label={t("Move {name} up", { name })}
                />
              }
              side="top"
              label={t("Move up")}
            >
              <ArrowUpIcon className="size-3" />
            </SharedTooltipTrigger>
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon-micro"
                  variant="ghost-muted"
                  disabled={!canMoveDown}
                  onClick={() => onMove(instanceId, 1)}
                  aria-label={t("Move {name} down", { name })}
                />
              }
              side="top"
              label={t("Move down")}
            >
              <ArrowDownIcon className="size-3" />
            </SharedTooltipTrigger>
          </>
        ) : null}
      </span>
    </div>
  );
}

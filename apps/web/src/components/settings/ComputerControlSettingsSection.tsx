import type { DesktopComputerPermission, DesktopComputerUseState } from "@t3tools/contracts";
import { CheckCircle2Icon, CircleAlertIcon, CircleHelpIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useDesktopComputerUse } from "../../hooks/useDesktopComputerUse";
import { useTranslation } from "../../i18n";
import {
  DESKTOP_COMPUTER_AGENT_SUPPORT_UNKNOWN,
  DESKTOP_COMPUTER_PERMISSIONS,
  desktopComputerChromeStateFromStatus,
  desktopComputerDesktopBlockReason,
  desktopComputerDiagnostics,
  desktopComputerPermissionLabel,
  hasMacOs15InputMonitoringPane,
  missingDesktopComputerPermissions,
  type DesktopComputerAgentSupport,
  type DesktopComputerChromeState,
  type DesktopComputerDiagnostic,
  type DesktopComputerDiagnosticId,
} from "../../lib/desktopComputerUse";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const DIAGNOSTIC_LABEL_KEYS: Record<DesktopComputerDiagnosticId, string> = {
  desktop: "Desktop connection",
  engine: "Engine",
  restart: "Restart needed",
  permissions: "System grants",
  mcpTools: "Agent MCP tools",
  imageInput: "Model image input",
  appPath: "Application path",
  chrome: "Linked Chrome",
};

function diagnosticValue(
  check: DesktopComputerDiagnostic,
  state: DesktopComputerUseState,
  agentSupport: DesktopComputerAgentSupport,
  chromeState: DesktopComputerChromeState,
  platform: string | undefined,
  translate: (key: string) => string,
): string {
  if (check.id === "desktop") {
    return check.status === "ok" ? translate("Connected") : translate("Not supported");
  }
  if (check.id === "engine") {
    if (state.engine === "ready") return translate("Ready");
    if (state.engine === "downloading") return translate("Downloading…");
    if (state.engine === "error") return translate("Error");
    return translate("Missing");
  }
  if (check.id === "permissions") {
    return DESKTOP_COMPUTER_PERMISSIONS.map((permission) => {
      const status = state.permissions[permission];
      return `${translate(desktopComputerPermissionLabel(permission, platform))}: ${
        status === "granted"
          ? translate("Granted")
          : status === "denied"
            ? translate("Missing")
            : translate("Unknown")
      }`;
    }).join(", ");
  }
  if (check.id === "mcpTools") {
    return agentSupport.mcpTools === "supported"
      ? translate("Supported")
      : agentSupport.mcpTools === "unsupported"
        ? translate("Not supported")
        : translate("Unknown");
  }
  if (check.id === "imageInput") {
    return agentSupport.imageInput === "supported"
      ? translate("Supported")
      : agentSupport.imageInput === "unsupported"
        ? translate("Not supported")
        : translate("Unknown");
  }
  if (check.id === "appPath") return state.appPath ?? translate("Unknown");
  if (check.id === "chrome") {
    return chromeState === "connected"
      ? translate("Connected")
      : chromeState === "disconnected"
        ? translate("Not connected")
        : chromeState === "unavailable"
          ? translate("Unavailable")
          : translate("Unknown");
  }
  return check.status === "ok" ? translate("Ready") : translate("Unknown");
}

function ComputerDiagnostics({
  state,
  agentSupport,
  chromeState,
  platform,
}: {
  readonly state: DesktopComputerUseState;
  readonly agentSupport: DesktopComputerAgentSupport;
  readonly chromeState: DesktopComputerChromeState;
  readonly platform: string | undefined;
}) {
  const { t } = useTranslation();
  const checks = desktopComputerDiagnostics({ state, agentSupport, chrome: chromeState });
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      <p className="font-medium text-foreground/80">{t("Computer control diagnostics")}</p>
      <ul className="space-y-0.5">
        {checks
          .filter((check) => check.id !== "restart")
          .map((check) => (
            <li key={check.id}>
              {`${t(DIAGNOSTIC_LABEL_KEYS[check.id])}: ${diagnosticValue(
                check,
                state,
                agentSupport,
                chromeState,
                platform,
                t,
              )}`}
            </li>
          ))}
      </ul>
    </div>
  );
}

function permissionNames(
  permissions: readonly DesktopComputerPermission[],
  translate: (key: string) => string,
  platform: string | undefined,
): string {
  return permissions
    .map((permission) => translate(desktopComputerPermissionLabel(permission, platform)))
    .join(", ");
}

function PermissionGuideRow({
  permission,
  state,
  checking,
  platform,
  onOpenSettings,
}: {
  readonly permission: DesktopComputerPermission;
  readonly state: DesktopComputerUseState;
  readonly checking: boolean;
  readonly platform: string | undefined;
  readonly onOpenSettings: (permission: DesktopComputerPermission) => void;
}) {
  const { t } = useTranslation();
  const isWindows = platform === "win32";
  const status = state.permissions[permission];
  const label = t(desktopComputerPermissionLabel(permission, platform));
  const description = isWindows
    ? permission === "screenRecording"
      ? t("Lets Cox see the screen and window content.")
      : permission === "accessibility"
        ? t("Lets Cox read interface elements and operate windows.")
        : t(
            "Lets Cox send clicks and keys in the background; Ctrl+Alt+Shift+Esc stops input from any app.",
          )
    : permission === "screenRecording"
      ? t("Lets Cox see the screen and window content.")
      : permission === "accessibility"
        ? t(
            "Lets Cox read interface elements and operate windows, including sending clicks and keys.",
          )
        : hasMacOs15InputMonitoringPane(state.macosVersion)
          ? t(
              "On macOS 15+, open Privacy & Security → Input Monitoring. Input control uses the Accessibility grant; Input Monitoring lets Control+Option+Command+Escape stop input from any app.",
            )
          : t(
              "Input control uses the Accessibility grant. Input Monitoring lets Control+Option+Command+Escape stop input from any app.",
            );
  const hint =
    isWindows && status === "denied" && !checking
      ? permission === "screenRecording"
        ? t("No display was found. Re-check after connecting a display.")
        : permission === "input"
          ? t(
              "The stop shortcut could not start. Close other apps that capture Ctrl+Alt+Shift+Esc, then Re-check.",
            )
          : null
      : null;
  return (
    <li className="flex min-w-0 flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h3 className="text-sm font-medium text-foreground">{label}</h3>
          <span
            className={
              status === "granted" && !checking
                ? "inline-flex items-center gap-1 text-xs text-success-foreground"
                : "inline-flex items-center gap-1 text-xs text-warning-foreground"
            }
          >
            {checking ? (
              <Spinner size="sm" tone="muted" />
            ) : status === "granted" ? (
              <CheckCircle2Icon aria-hidden className="size-3.5" />
            ) : status === "denied" ? (
              <CircleAlertIcon aria-hidden className="size-3.5" />
            ) : (
              <CircleHelpIcon aria-hidden className="size-3.5" />
            )}
            {checking
              ? t("Checking…")
              : status === "granted"
                ? isWindows
                  ? t("Ready")
                  : t("Granted")
                : status === "denied"
                  ? isWindows
                    ? t("Not ready")
                    : t("Missing")
                  : t("Unknown")}
          </span>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">{description}</p>
        {hint ? <p className="text-xs leading-relaxed text-warning-foreground">{hint}</p> : null}
        {!isWindows ? (
          <p className="text-xs text-foreground/75">
            {t("Authorize {appName} for {permission}", {
              appName: state.appName,
              permission: label,
            })}
          </p>
        ) : null}
        {!isWindows && state.appPath ? (
          <code dir="ltr" className="block wrap-anywhere text-xs text-muted-foreground">
            {state.appPath}
          </code>
        ) : null}
      </div>
      {!isWindows && status !== "granted" && window.coxDesktop?.openComputerUseSettings ? (
        <div className="shrink-0">
          <Button
            size="sm"
            variant="outline"
            aria-label={t("Open System Settings for {permission}", { permission: label })}
            onClick={() => onOpenSettings(permission)}
          >
            {t("Open System Settings")}
          </Button>
        </div>
      ) : null}
    </li>
  );
}

export interface ComputerControlSettingsSectionProps {
  readonly agentSupport?: DesktopComputerAgentSupport | undefined;
  readonly threadId?: string | undefined;
}

export function ComputerControlSettingsSection({
  agentSupport,
  threadId,
}: ComputerControlSettingsSectionProps = {}) {
  const { t } = useTranslation();
  const computer = useDesktopComputerUse();
  const [guideOpen, setGuideOpen] = useState(false);
  const [chromeStatus, setChromeStatus] = useState<{
    readonly threadId: string;
    readonly state: DesktopComputerChromeState;
  } | null>(null);
  useEffect(() => {
    const bridge = window.coxDesktop;
    if (!bridge?.browserLinkStatus || threadId === undefined) return;
    let disposed = false;
    const refresh = () => {
      void bridge.browserLinkStatus?.(threadId).then(
        (status) => {
          if (disposed) return;
          const next = desktopComputerChromeStateFromStatus(status);
          setChromeStatus((current) =>
            current?.threadId === threadId && current.state === next
              ? current
              : { threadId, state: next },
          );
        },
        () => {
          if (disposed) return;
          setChromeStatus((current) =>
            current?.threadId === threadId && current.state === "unknown"
              ? current
              : { threadId, state: "unknown" },
          );
        },
      );
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      disposed = true;
      window.removeEventListener("focus", refresh);
    };
  }, [threadId]);
  const state = computer.state;
  if (!state?.supported || !window.coxDesktop?.getComputerUse) return null;
  const diagnosticsAgentSupport = agentSupport ?? DESKTOP_COMPUTER_AGENT_SUPPORT_UNKNOWN;
  const chromeState: DesktopComputerChromeState =
    !window.coxDesktop.browserLinkStatus || threadId === undefined
      ? window.coxDesktop.startBrowserLink
        ? "unknown"
        : "unavailable"
      : chromeStatus?.threadId === threadId
        ? chromeStatus.state
        : "unknown";
  const platform = window.coxDesktop.platform;
  const isWindows = platform === "win32";
  const missing = missingDesktopComputerPermissions(state);
  const missingNames = permissionNames(missing, t, platform);
  const desktopBlockReason = desktopComputerDesktopBlockReason(state);
  const desktopReady = desktopBlockReason === null;
  const agentWarning =
    agentSupport === undefined
      ? null
      : agentSupport.mcpTools === "unsupported"
        ? t("This agent cannot use computer control. Choose an agent with MCP tool support.")
        : agentSupport.mcpTools === "unknown"
          ? t(
              "Computer control support for this agent is unknown. Wait for the session to connect.",
            )
          : agentSupport.imageInput === "unsupported"
            ? t("This model cannot read images. Choose a model with image input.")
            : agentSupport.imageInput === "unknown"
              ? t("Image input support for this model is unknown. Choose a model with image input.")
              : null;
  const restartNeeded = !isWindows && state.restartRequired;
  const engineMessage =
    state.engine === "missing"
      ? t("Computer control engine is missing.")
      : state.engine === "downloading"
        ? t("Downloading the computer control engine…")
        : state.engine === "error"
          ? t("Computer control engine error")
          : null;
  const enabledSwitch = (
    <Switch
      checked={state.enabled}
      disabled={!window.coxDesktop.setComputerUseEnabled}
      aria-label={t("Computer control")}
      onCheckedChange={(checked) => {
        void computer.setEnabled(checked);
      }}
    />
  );
  const hasSecondaryAction = state.stopped || (state.enabled && !desktopReady);
  const launchRefused = !isWindows && state.engine === "error" && state.restartRequired;
  const restartActionAvailable =
    restartNeeded && (launchRefused || (state.engine === "ready" && missing.length === 0));
  return (
    <>
      <SettingsSection title={t("Computer control")}>
        <SettingsRow
          id="computer-control"
          title={t("Computer control")}
          description={t(
            "Agents can view the screen, control apps, and use the clipboard without further Cox confirmation.",
          )}
          status={
            state.stopped ? (
              <p className="text-warning-foreground">{t("Computer control was stopped")}</p>
            ) : desktopReady ? (
              agentWarning ? (
                <p className="text-warning-foreground" role="status">
                  {agentWarning}
                </p>
              ) : (
                <p className="text-success-foreground">{t("Ready to use computer control")}</p>
              )
            ) : desktopBlockReason === "stop-shortcut" ? (
              <p className="text-warning-foreground" role="status">
                {t("Input is paused until the global stop shortcut works again.")}
              </p>
            ) : state.enabled && engineMessage ? (
              <div className="space-y-0.5">
                <p
                  className={
                    state.engine === "error" ? "text-destructive" : "text-warning-foreground"
                  }
                >
                  {engineMessage}
                </p>
                {state.engineMessage ? (
                  <p className="wrap-anywhere">{state.engineMessage}</p>
                ) : null}
                {launchRefused ? (
                  <p className="text-warning-foreground">
                    {t("Quit and reopen Cox to start the computer control engine.")}
                  </p>
                ) : null}
              </div>
            ) : state.enabled && restartNeeded && !isWindows ? (
              <div className="space-y-0.5">
                <p className="text-warning-foreground">
                  {launchRefused
                    ? t("Quit and reopen Cox to start the computer control engine.")
                    : t("Restart Cox to finish setting up computer control.")}
                </p>
                {missing.length > 0 ? (
                  <p>{t("Missing: {permissions}", { permissions: missingNames })}</p>
                ) : null}
              </div>
            ) : state.enabled ? (
              <div className="space-y-0.5">
                <p className="text-warning-foreground">
                  {desktopBlockReason === "not-ready" && missing.length === 0
                    ? t("Computer control is not ready yet.")
                    : isWindows
                      ? t("Enabled, waiting for setup")
                      : t("Enabled, waiting for permission")}
                </p>
                {missing.length > 0 ? (
                  <p>{t("Missing: {permissions}", { permissions: missingNames })}</p>
                ) : null}
              </div>
            ) : null
          }
          control={
            hasSecondaryAction ? (
              <div className="flex items-center justify-end gap-2">
                {state.stopped ? (
                  <Button size="sm" variant="outline" onClick={() => void computer.resume()}>
                    {t("Resume")}
                  </Button>
                ) : desktopBlockReason === "stop-shortcut" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={computer.checking || !window.coxDesktop.recheckComputerUse}
                    onClick={() => void computer.recheck()}
                  >
                    {t("Re-check")}
                  </Button>
                ) : restartActionAvailable && window.coxDesktop.restartForComputerUse ? (
                  <Button size="sm" variant="outline" onClick={() => void computer.restart()}>
                    {t("Restart Cox")}
                  </Button>
                ) : (
                  <Button size="sm" variant="outline" onClick={() => setGuideOpen(true)}>
                    {isWindows ? t("Set up computer control") : t("Set up permissions")}
                  </Button>
                )}
                {enabledSwitch}
              </div>
            ) : (
              enabledSwitch
            )
          }
        >
          {computer.error ? (
            <p className="pt-2 text-xs text-destructive" role="alert">
              {computer.error}
            </p>
          ) : null}
          <div className="pt-3">
            <ComputerDiagnostics
              state={state}
              agentSupport={diagnosticsAgentSupport}
              chromeState={chromeState}
              platform={platform}
            />
          </div>
        </SettingsRow>
      </SettingsSection>
      <Dialog open={guideOpen} onOpenChange={setGuideOpen}>
        <DialogPopup width="xl" bottomStickOnMobile={false}>
          <DialogHeader>
            <DialogTitle>{t("Set up computer control")}</DialogTitle>
            <DialogDescription>
              {isWindows
                ? t(
                    "Windows needs no extra permissions. Apps running as administrator can't be controlled unless Cox also runs as administrator.",
                  )
                : t(
                    "Authorize {appName} in macOS Privacy & Security. You can finish these permissions later.",
                    { appName: state.appName },
                  )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            {!isWindows && state.restartRequired ? (
              <div className="flex flex-col gap-3 rounded-lg bg-warning-surface p-3 text-warning-foreground sm:flex-row sm:items-center sm:justify-between">
                <p className="text-xs leading-relaxed" role="alert">
                  {launchRefused
                    ? t("Quit and reopen Cox to start the computer control engine.")
                    : t("macOS requires quitting and reopening Cox for the grant to take effect.")}
                </p>
                {window.coxDesktop.restartForComputerUse ? (
                  <Button
                    size="sm"
                    variant="warning-outline"
                    onClick={() => void computer.restart()}
                  >
                    {t("Restart Cox")}
                  </Button>
                ) : null}
              </div>
            ) : null}
            {computer.error ? (
              <p className="text-xs text-destructive" role="alert">
                {computer.error}
              </p>
            ) : null}
            {engineMessage ? (
              <div className="space-y-1 text-xs" role="status">
                <p
                  className={
                    state.engine === "error" ? "text-destructive" : "text-warning-foreground"
                  }
                >
                  {engineMessage}
                </p>
                {state.engineMessage ? (
                  <p className="wrap-anywhere text-muted-foreground">{state.engineMessage}</p>
                ) : null}
              </div>
            ) : null}
            <div className="border-b border-border/60 pb-3">
              <ComputerDiagnostics
                state={state}
                agentSupport={diagnosticsAgentSupport}
                chromeState={chromeState}
                platform={platform}
              />
            </div>
            <ul className="divide-y divide-border/60">
              {(["screenRecording", "accessibility", "input"] as const).map((permission) => (
                <PermissionGuideRow
                  key={permission}
                  permission={permission}
                  state={state}
                  checking={computer.checking}
                  platform={platform}
                  onOpenSettings={(next) => void computer.openSettings(next)}
                />
              ))}
            </ul>
          </DialogPanel>
          <DialogFooter variant="bare" layout="between">
            <Button
              size="sm"
              variant="ghost-muted"
              disabled={computer.checking || !window.coxDesktop.recheckComputerUse}
              onClick={() => void computer.recheck()}
            >
              <span className={computer.checking ? "opacity-0" : undefined}>{t("Re-check")}</span>
              {computer.checking ? (
                <span className="absolute inset-0 flex items-center justify-center">
                  <Spinner size="sm" tone="muted" />
                </span>
              ) : null}
            </Button>
            <DialogClose render={<Button size="sm" variant="outline" />}>
              {t("Set up later")}
            </DialogClose>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}

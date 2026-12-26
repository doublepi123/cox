import { translateCurrent, useTranslation } from "../../i18n";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";
import { AuthProvidersManageScope } from "@t3tools/contracts";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import { useEnvironmentScope } from "../../state/session";

import type {
  EnvironmentId,
  ProviderInstanceId,
  ProviderInstallState,
  ServerProvider,
} from "@t3tools/contracts";

import { CheckIcon, ChevronRightIcon } from "lucide-react";
import { Children, useState, type ReactNode } from "react";

import { useFinishedToast } from "../../hooks/useFinishedToast";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

import { Button } from "../ui/button";
import { ChatGptConnectionButton } from "./ChatGptConnectionButton";

import { OpenAI } from "../Icons";
import { Spinner } from "../ui/spinner";
import { DownloadProgress } from "./ProviderSetupSection";
import { RedactedSensitiveText } from "./RedactedSensitiveText";
import { SignInStatus } from "./ProviderAuthenticationSection";
import { SettingsRow } from "./settingsLayout";
import { AddCodexAccountDialog } from "./AddCodexAccountDialog";
import { getOnboardingProviderState } from "../../onboarding/providerReadiness.logic";
import { getProviderSummary } from "./providerStatus";

const noop = () => undefined;
type CodexAction = "install" | "update" | "cancel";

interface CodexSetupSectionProps {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly provider: ServerProvider | undefined;
  readonly notAdded?: boolean;
  readonly mode: "managed" | "existing";
  readonly enabled: boolean;
  readonly readOnly?: boolean;
  readonly presentation?: "settings" | "onboarding";
  readonly onModeChange: (mode: "managed" | "existing") => void;
  readonly autoStart?: boolean;
  readonly displayName?: string | undefined;
  readonly showReleaseStatus?: boolean;
  readonly onAutoStartConsumed?: () => void;
  readonly onSignInCancelled?: (() => void) | undefined;
}
export function CodexSetupSection(props: CodexSetupSectionProps) {
  const { t, language } = useTranslation();
  const [requested, setRequested] = useState(false);
  const existingState = getOnboardingProviderState(props.provider);
  const existingReady = props.enabled && existingState === "ready";
  const existingAuthenticated = props.provider?.auth.status === "authenticated";
  const existingChecking = existingState === "checking" && props.notAdded !== true;
  const existingSummary = getProviderSummary(props.provider, language);
  const content =
    props.mode === "existing" && props.presentation === "onboarding" ? (
      <CodexWelcomeCard
        title={props.displayName || props.provider?.displayName || "Codex"}
        description={
          existingReady ? (
            props.provider?.auth.email?.trim() ? (
              <>
                {t("Signed in as")}{" "}
                <RedactedSensitiveText
                  value={props.provider.auth.email.trim()}
                  ariaLabel={t("Toggle account email visibility")}
                  revealTooltip={t("Click to reveal email")}
                  hideTooltip={t("Click to hide email")}
                  className="break-all"
                />
                .
              </>
            ) : (
              t("Connected with your Codex CLI.")
            )
          ) : existingChecking ? (
            t("Checking your Codex CLI...")
          ) : props.provider?.installed ? (
            existingSummary.headline
          ) : (
            t("Code with your ChatGPT subscription.")
          )
        }
        control={
          existingReady ? (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-success-foreground">
              <CheckIcon className="size-3.5" />
              {t("Ready")}
            </span>
          ) : existingChecking ? (
            <span className="text-xs text-muted-foreground">{t("Checking...")}</span>
          ) : existingAuthenticated ? (
            <span className="text-xs text-muted-foreground">{existingSummary.headline}</span>
          ) : (
            <ChatGptConnectionButton
              size="sm"
              disabled={props.readOnly}
              onClick={() => {
                setRequested(true);
                props.onModeChange("managed");
              }}
            >
              {t("Continue with ChatGPT")}
            </ChatGptConnectionButton>
          )
        }
        secondaryControl={
          !existingAuthenticated && !existingReady && !existingChecking ? (
            <Button size="sm" variant="ghost-muted" onClick={() => props.onModeChange("existing")}>
              {t("Use existing CLI")}
            </Button>
          ) : null
        }
      />
    ) : props.mode === "existing" ? (
      props.provider?.setup?.canInstall && !props.readOnly ? (
        <ManagedCodexSetup {...props} allowExistingCli={false} />
      ) : null
    ) : !props.provider?.setup?.canAuthenticate ? (
      props.presentation === "onboarding" ? (
        <CodexWelcomeCard
          title={props.displayName || props.provider?.displayName || "Codex"}
          description={<CodexSignInDescription />}
          control={
            <span className="inline-flex min-w-0 min-w-44">
              <Button size="sm" variant="outline" disabled>
                {t("Open sign-in page")}
              </Button>
            </span>
          }
          secondaryControl={
            <Button size="sm" variant="ghost-muted" disabled>
              {t("Cancel")}
            </Button>
          }
        />
      ) : (
        <SettingsRow
          title={t("ChatGPT account")}
          description={<SignInStatus busy>{t("Preparing sign-in…")}</SignInStatus>}
        />
      )
    ) : (
      <ManagedCodexSetup
        key={`${props.environmentId}:${props.instanceId}`}
        {...props}
        autoStart={requested || props.autoStart === true}
        onAutoStartConsumed={() => {
          setRequested(false);
          props.onAutoStartConsumed?.();
        }}
      />
    );
  return content;
}
export function AddManagedCodexAccountDialog({
  environmentId,
  onClose,
  onAccountCreated,
}: {
  readonly environmentId: EnvironmentId;
  readonly onClose: () => void;
  readonly onAccountCreated?:
    | ((instanceId: ProviderInstanceId, displayName: string) => void)
    | undefined;
}) {
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  return (
    <AddCodexAccountDialog
      environmentId={environmentId}
      onClose={onClose}
      onAccountCreated={onAccountCreated}
      renderSetup={(instanceId, provider) => (
        <ManagedCodexSetup
          key={instanceId}
          environmentId={environmentId}
          instanceId={instanceId}
          provider={provider}
          mode="managed"
          enabled
          readOnly={!canManageProviders}
          autoStart
          onAutoStartConsumed={noop}
          onModeChange={noop}
          onSignInCancelled={onClose}
          allowExistingCli={false}
        />
      )}
    />
  );
}
function CodexReleaseCheckNotice({
  state,
  installed,
}: {
  readonly state: ProviderInstallState | null;
  readonly installed: boolean;
}) {
  const { t } = useTranslation();
  const reason = state?.releaseCheckError?.trim();
  if (!reason) return null;
  return (
    <p role="status" className="text-xs leading-relaxed text-warning-foreground">
      {installed
        ? t("The installed Codex CLI is still available. Update check failed: {reason}", {
            reason,
          })
        : t("Could not check for Codex updates: {reason}", { reason })}
    </p>
  );
}

function CodexReleaseSourceLabel({ source }: { readonly source: "github" | "npm" }) {
  return <>{source === "npm" ? "npm Registry" : "GitHub"}</>;
}

function ManagedCodexSetup({
  environmentId,
  instanceId,
  provider,
  readOnly,
  mode,
  showReleaseStatus = true,
  onModeChange,
  allowExistingCli = true,
}: CodexSetupSectionProps & { readonly allowExistingCli?: boolean }) {
  const { t } = useTranslation();
  const target = { environmentId, input: { instanceId } };
  const installation = useEnvironmentQuery(serverEnvironment.providerInstallState(target));
  const startInstall = useAtomCommand(serverEnvironment.startProviderInstall, "install Codex");
  const cancelInstall = useAtomCommand(
    serverEnvironment.cancelProviderInstall,
    t("cancel Codex installation"),
  );
  const refresh = useAtomCommand(serverEnvironment.refreshProviders, "refresh Codex");
  const [pending, setPending] = useState<CodexAction | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const state = installation.data;
  const installing =
    state?.phase === "downloading" || state?.phase === "extracting" || state?.phase === "verifying";
  const managedRuntime =
    state?.source === "managed" &&
    (mode === "managed" || !provider?.installed || provider.version === state.installedVersion);
  const installed =
    ((mode === "managed" || managedRuntime) && state?.installedVersion != null) ||
    provider?.installed === true;
  const canUpdate =
    managedRuntime &&
    state?.installedVersion != null &&
    provider?.versionAdvisory?.status === "behind_latest";
  const canRetryReleaseCheck =
    managedRuntime === true && installed && (state?.releaseCheckError?.trim().length ?? 0) > 0;
  const operationId = state?.operationId;
  const downloadPercent =
    state?.phase === "downloading" && state.totalBytes !== null && state.totalBytes > 0
      ? Math.min(100, (state.downloadedBytes / state.totalBytes) * 100)
      : null;
  const authenticated = provider?.auth.status === "authenticated";
  useFinishedToast(
    {
      running: installing && authenticated,
      succeeded: state?.phase === "succeeded",
    },
    t("Updated Codex"),
  );
  if (mode === "existing" && installed && !managedRuntime && !installing) return null;
  const install = async (action: "install" | "update") => {
    setPending(action);
    const result = await startInstall(target);
    if (result._tag === "Success") await refresh(target);
    setPending(null);
  };
  const cancel = async () => {
    if (!operationId) return;
    setPending("cancel");
    await cancelInstall({ environmentId, input: { instanceId, operationId } });
    setPending(null);
  };
  const checkForUpdates = async () => {
    setChecking(true);
    setCheckError(null);
    try {
      const result = await refresh(target);
      if (result._tag === "Failure") setCheckError(atomCommandFailureMessage(result));
    } catch (error) {
      setCheckError(error instanceof Error ? error.message : String(error));
    }
    setChecking(false);
  };
  return (
    <section className="space-y-2">
      <SettingsRow
        title={t("Codex runtime")}
        description={t(
          state?.message ??
            (installed
              ? "Codex is installed on this computer."
              : "Cox downloads and manages the local Codex CLI."),
        )}
        status={
          downloadPercent !== null ||
          (showReleaseStatus && (state?.releaseSource || state?.releaseCheckError)) ||
          checkError ? (
            <>
              {downloadPercent !== null ? (
                <DownloadProgress label={t("Codex download")} percent={downloadPercent} />
              ) : null}
              {showReleaseStatus && state?.releaseSource ? (
                <span>
                  {t("Update source")}: <CodexReleaseSourceLabel source={state.releaseSource} />
                </span>
              ) : null}
              {showReleaseStatus ? (
                <CodexReleaseCheckNotice state={state} installed={installed === true} />
              ) : null}
              {checkError ? (
                <p role="status" className="text-xs leading-relaxed text-warning-foreground">
                  {t("Could not check for Codex updates: {reason}", { reason: checkError })}
                </p>
              ) : null}
            </>
          ) : undefined
        }
        control={
          <div className="flex flex-wrap gap-2">
            {(!installed || canUpdate) && !installing && (
              <Button
                size="sm"
                disabled={
                  readOnly || pending !== null || installing || !provider?.setup?.canInstall
                }
                onClick={() => void install(canUpdate ? "update" : "install")}
              >
                {pending === "install" || pending === "update" ? <Spinner aria-hidden /> : null}
                {t(
                  pending === "install" || pending === "update"
                    ? "Installing…"
                    : canUpdate
                      ? "Update Codex"
                      : "Install Codex",
                )}
              </Button>
            )}
            {canRetryReleaseCheck && !canUpdate && !installing && (
              <Button
                size="sm"
                variant="outline"
                disabled={readOnly || pending !== null || checking || installing}
                onClick={() => void checkForUpdates()}
              >
                {checking ? <Spinner aria-hidden /> : null}
                {t(checking ? "Checking…" : "Retry update check")}
              </Button>
            )}
            {installing && operationId && (
              <Button
                size="sm"
                variant="outline"
                aria-label={t("Cancel installation")}
                disabled={readOnly || pending !== null}
                onClick={() => void cancel()}
              >
                {pending === "cancel" ? <Spinner aria-hidden /> : null}
                {t("Cancel")}
              </Button>
            )}
            {allowExistingCli && (
              <Button
                size="sm"
                variant="ghost"
                disabled={readOnly || pending !== null || installing}
                onClick={() => onModeChange("existing")}
              >
                {t("Use existing CLI")}
              </Button>
            )}
          </div>
        }
      />
      {mode === "managed" && installed && provider && (
        <ProviderAuthenticationSection
          environmentId={environmentId}
          environmentLabel={t("this computer")}
          instanceId={instanceId}
          provider={provider}
          readOnly={readOnly === true}
          justInstalled={state?.phase === "succeeded"}
        />
      )}
      {installation.error && (
        <p role="alert" className="px-3 text-sm text-destructive">
          {t("Could not read local Codex installation status.")}
        </p>
      )}
    </section>
  );
}
export function CodexManagedRuntimeFields({
  environmentId,
  instanceId,
  provider,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly provider: ServerProvider | undefined;
}) {
  const { t } = useTranslation();
  const installation = useEnvironmentQuery(
    serverEnvironment.providerInstallState({
      environmentId,
      input: { instanceId },
    }),
  );
  const paths = provider?.runtimePaths;
  const releaseSource = installation.data?.releaseSource;
  const releaseCheckError = installation.data?.releaseCheckError;
  const installed = provider?.installed === true || installation.data?.installedVersion != null;
  return (
    <>
      {releaseSource || releaseCheckError ? (
        <SettingsRow
          title={t("Update source")}
          description={t("Where Cox looks for Codex updates.")}
          status={
            <CodexReleaseCheckNotice state={installation.data ?? null} installed={installed} />
          }
          control={
            <span className="text-sm text-muted-foreground" data-codex-release-source>
              {releaseSource ? (
                <CodexReleaseSourceLabel source={releaseSource} />
              ) : (
                t("Not reported")
              )}
            </span>
          }
        />
      ) : null}
      <ManagedPathRow
        title={t("Command")}
        description={t("The copy of Codex that Cox installed.")}
        path={installation.data?.executablePath}
        missing={installation.error ? t("Could not read runtime path") : t("Not installed")}
      />
      <ManagedPathRow
        title={t("Config folder")}
        description={t("Where Codex keeps its settings and sessions.")}
        path={paths?.homePath}
        missing={t("Unavailable")}
      />
      {paths?.shadowHomePath ? (
        <ManagedPathRow
          title={t("Account folder")}
          description={t(
            "Holds this account's sign-in. Everything else is shared with the config folder.",
          )}
          path={paths.shadowHomePath}
          missing={null}
        />
      ) : null}
    </>
  );
}

/** A path Cox picks, shown to be read and copied, not edited. */
function ManagedPathRow({
  title,
  description,
  path,
  missing,
}: {
  readonly title: string;
  readonly description: string;
  readonly path: string | null | undefined;
  readonly missing: string | null;
}) {
  return (
    <SettingsRow
      title={title}
      description={description}
      control={
        path ? (
          <code className="max-w-full text-xs break-all text-muted-foreground select-all sm:max-w-80">
            {path}
          </code>
        ) : (
          <span className="text-xs text-muted-foreground">{missing}</span>
        )
      }
    />
  );
}
function CodexSignInDescription({
  label = translateCurrent("Complete sign-in in your browser."),
  expanded = false,
  controls,
  onToggle,
}: {
  readonly label?: string;
  readonly expanded?: boolean;
  readonly controls?: string;
  readonly onToggle?: () => void;
}) {
  const { t: translateUi } = useTranslation();
  if (!onToggle) return <div className="leading-relaxed">{label}</div>;
  return (
    <button
      type="button"
      className="inline-flex items-center gap-1.5 rounded-sm text-left leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      aria-label={translateUi("Having trouble signing in?")}
      aria-expanded={expanded}
      aria-controls={controls}
      onClick={onToggle}
    >
      {label}
      <ChevronRightIcon aria-hidden className={`size-3 shrink-0 ${expanded ? "rotate-90" : ""}`} />
    </button>
  );
}
function CodexWelcomeCard({
  title,
  description,
  control,
  secondaryControl,
  children,
}: {
  readonly title: string;
  readonly description: ReactNode;
  readonly control?: ReactNode;
  readonly secondaryControl?: ReactNode;
  readonly children?: ReactNode;
}) {
  const footer = Children.toArray(children);
  return (
    <div className="rounded-lg border border-border bg-background px-4 py-4">
      <div className="flex flex-wrap items-center gap-3">
        <OpenAI className="size-5 shrink-0 fill-foreground" />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium">{title}</h3>
          <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{description}</div>
        </div>
        {control || secondaryControl ? (
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 has-[button]:w-full has-[button]:flex-col-reverse has-[button]:items-end sm:has-[button]:w-auto sm:has-[button]:flex-row sm:has-[button]:items-center">
            {secondaryControl}
            {control}
          </div>
        ) : null}
      </div>
      {footer.length > 0 ? (
        <div className="ml-8 mt-2 flex flex-wrap items-center gap-2">{footer}</div>
      ) : null}
    </div>
  );
}

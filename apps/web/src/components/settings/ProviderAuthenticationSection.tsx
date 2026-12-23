import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useTranslation } from "../../i18n";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ProviderAuthRespondInput,
  ProviderAuthResponse,
  ProviderInstanceId,
  ServerProvider,
} from "@t3tools/contracts";
import { lazy, Suspense, useRef, useState } from "react";
import { CopyIcon } from "lucide-react";
import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { ensureLocalApi } from "../../localApi";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

import { SettingsRow } from "./settingsLayout";
import { RedactedSensitiveText } from "./RedactedSensitiveText";
const ProviderAuthTerminal = lazy(() => import("./ProviderAuthTerminal"));
export function ProviderAuthenticationSection({
  environmentId,
  environmentLabel,
  instanceId,
  provider,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly provider: ServerProvider;
  readonly readOnly: boolean;
}) {
  const { t } = useTranslation();
  const target = { environmentId, input: { instanceId } };
  const query = useEnvironmentQuery(serverEnvironment.providerAuthState(target));
  const commands = { reportFailure: false, reportDefect: false };
  const start = useAtomCommand(serverEnvironment.startProviderAuth, commands);
  const respond = useAtomCommand(serverEnvironment.respondProviderAuth, commands);
  const complete = useAtomCommand(serverEnvironment.completeProviderAuth, commands);
  const cancel = useAtomCommand(serverEnvironment.cancelProviderAuth, commands);
  const logout = useAtomCommand(serverEnvironment.logoutProviderAuth, commands);
  const removeMethod = useAtomCommand(serverEnvironment.removeProviderAuthMethod, commands);
  const [methodId, setMethodId] = useState("");
  const [draft, setDraft] = useState({ id: "", values: {} as Record<string, string> });
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const terminalQueue = useRef<ProviderAuthRespondInput[]>([]);
  const terminalSending = useRef(false);
  const auth = query.data;
  const interaction = auth?.interaction;
  const active =
    auth?.phase === "starting" || auth?.phase === "waiting" || auth?.phase === "verifying";
  const signedIn =
    provider.auth.status === "authenticated" ||
    (provider.auth.status === "unknown" && auth?.phase === "succeeded");
  const isDiscovering =
    provider.driver === "acpRegistry" &&
    !active &&
    !signedIn &&
    !query.error &&
    auth?.methods === undefined;
  const needsExternalSetup =
    !active &&
    !signedIn &&
    (provider.setup?.canAuthenticate === false ||
      (provider.driver === "acpRegistry" && auth?.methods?.length === 0));
  const accountDescription = active
    ? auth?.phase === "starting"
      ? (auth.message ?? t("Starting sign-in…"))
      : ((interaction ? null : auth?.message) ??
        (auth?.phase === "verifying"
          ? t("Checking your account…")
          : interaction?.type === "terminal"
            ? t("Complete sign-in in the terminal below.")
            : interaction?.type === "credentials"
              ? t("Enter your credentials below.")
              : t("Finish signing in in your browser.")))
    : signedIn
      ? t("Signed in.")
      : isDiscovering
        ? t("Discovering sign-in methods…")
        : needsExternalSetup
          ? t("No in-app sign-in advertised. Follow the provider's docs to finish setup.")
          : t("Sign in on {environment}.", { environment: environmentLabel });
  const statusMessage = auth?.phase === "failed" ? auth.message : null;
  const disabled = readOnly || pending || query.error !== null || isDiscovering;
  const selectedMethod = auth?.methods?.find((method) => method.id === methodId);
  const draftId = `${auth?.flowId ?? ""}:${interaction?.id ?? ""}`;
  const values = draft.id === draftId ? draft.values : {};
  const url =
    interaction?.type === "browser" || interaction?.type === "deviceCode"
      ? interaction.url
      : auth?.authorizationUrl;
  const pastesCode =
    provider.driver === "antigravity" &&
    URL.parse(url ?? "")?.searchParams.get("redirect_uri") ===
      "https://antigravity.google/oauth-callback";
  async function run(command: () => Promise<AtomCommandResult<unknown, unknown>>) {
    if (pendingRef.current) return false;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    let succeeded = false;
    try {
      const result = await command();
      if (result._tag === "Success") succeeded = true;
      else if (!isAtomCommandInterrupted(result)) {
        const failure = squashAtomCommandFailure(result);
        setError(
          failure instanceof Error ? failure.message : t("Provider sign-in failed. Try again."),
        );
      }
    } catch {
      setError(t("Provider sign-in failed. Try again."));
    }
    pendingRef.current = false;
    setPending(false);
    return succeeded;
  }
  async function send(response: ProviderAuthResponse) {
    if (!auth?.flowId || !interaction) return false;
    return run(() =>
      respond({
        environmentId,
        input: { instanceId, flowId: auth.flowId!, interactionId: interaction.id, response },
      }),
    );
  }
  async function openBrowser() {
    if (!url || readOnly) return;
    const requiresConsent = interaction?.type === "browser" && interaction.requiresConsent;
    // Reserve tabs before awaiting consent; browsers block later opens.
    const pending = requiresConsent ? window.open("", "_blank") : null;
    if (pending) pending.opener = null;
    try {
      if (requiresConsent && !(await send({ type: "browser", action: "accept" }))) {
        pending?.close();
        return;
      }
      if (pending) pending.location.href = url;
      else await ensureLocalApi().shell.openExternal(url);
      setError(null);
    } catch {
      pending?.close();
      setError(t("Could not open the sign-in page. Copy the link and open it in your browser."));
    }
  }
  function updateDraft(name: string, value: string) {
    setDraft({ id: draftId, values: { ...values, [name]: value } });
  }
  return (
    <SettingsRow
      title={t("Account")}
      description={
        signedIn && !active && provider.auth.email?.trim() ? (
          <span>
            {t("Signed in as")}{" "}
            <RedactedSensitiveText
              key={provider.auth.email}
              value={provider.auth.email}
              ariaLabel={t("Toggle account email visibility")}
              revealTooltip={t("Click to reveal email")}
              hideTooltip={t("Click to hide email")}
              className="max-w-full truncate"
            />
          </span>
        ) : (
          <span role="status">{accountDescription}</span>
        )
      }
      status={
        statusMessage ? (
          <p role="status" className="[overflow-wrap:anywhere]">
            {statusMessage}
          </p>
        ) : undefined
      }
      control={
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {!active && (auth?.methods?.length ?? 0) > 1 ? (
            <Select
              value={auth?.methods?.some((method) => method.id === methodId) ? methodId : ""}
              disabled={disabled}
              onValueChange={(value) => setMethodId(value ?? "")}
            >
              <div className="min-w-44 max-w-full">
                <SelectTrigger fill size="sm" aria-label={t("Sign-in method")}>
                  <SelectValue>
                    {t(
                      auth?.methods?.find((method) => method.id === methodId)?.name ??
                        "Provider default",
                    )}
                  </SelectValue>
                </SelectTrigger>
              </div>
              <SelectPopup>
                <SelectItem value="">{t("Provider default")}</SelectItem>
                {auth?.methods?.map((method) => (
                  <SelectItem key={method.id} value={method.id}>
                    {t(method.name)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
          {!active && selectedMethod?.canRemove ? (
            <Button
              size="sm"
              variant="ghost-muted"
              disabled={disabled}
              onClick={() => {
                void ensureLocalApi()
                  .dialogs.confirm(
                    t("Remove the incomplete connection {name}?", { name: selectedMethod.name }),
                  )
                  .then((confirmed) => {
                    if (!confirmed) return;
                    void run(() =>
                      removeMethod({
                        environmentId,
                        input: { instanceId, methodId: selectedMethod.id },
                      }),
                    ).then((removed) => {
                      if (removed) setMethodId("");
                    });
                  });
              }}
            >
              {t("Remove connection")}
            </Button>
          ) : null}
          {url ? (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() => void openBrowser()}
              >
                {t("Open browser")}
              </Button>
              <SharedTooltipTrigger
                render={
                  <Button
                    aria-label={t("Copy sign-in link")}
                    size="icon-sm"
                    variant="ghost-muted"
                    disabled={disabled}
                    onClick={() => {
                      // Copy during the click to retain clipboard activation; consent must still be
                      // recorded before use.
                      const copied = writeTextToClipboard(url, t("Provider sign-in link"));
                      void (async () => {
                        await copied;
                        if (interaction?.type === "browser" && interaction.requiresConsent)
                          await send({ type: "browser", action: "accept" });
                      })().catch(() => setError(t("Could not copy the sign-in link.")));
                    }}
                  >
                    <CopyIcon />
                  </Button>
                }
                label={t("Copy sign-in link")}
              />
            </>
          ) : null}
          <>
            {needsExternalSetup && provider.setup?.documentationUrl ? (
              <Button
                size="sm"
                variant="outline"
                render={
                  <a href={provider.setup.documentationUrl} target="_blank" rel="noreferrer" />
                }
              >
                {t("Open docs")}
              </Button>
            ) : active && auth?.flowId ? (
              <Button
                size="sm"
                variant="ghost-muted"
                aria-label={t("Cancel sign-in")}
                disabled={disabled}
                onClick={() =>
                  void run(() =>
                    cancel({ environmentId, input: { instanceId, flowId: auth.flowId! } }),
                  )
                }
              >
                {t("Cancel")}
              </Button>
            ) : !active && !needsExternalSetup && provider.setup?.canAuthenticate !== false ? (
              <Button
                size="sm"
                variant="outline"
                disabled={disabled || !provider.enabled || !provider.installed || !auth}
                onClick={() =>
                  void run(() =>
                    start({
                      environmentId,
                      input: {
                        instanceId,
                        ...(methodId && auth?.methods?.some((method) => method.id === methodId)
                          ? { methodId }
                          : {}),
                      },
                    }),
                  )
                }
              >
                {t(
                  signedIn
                    ? "Change account"
                    : auth?.phase === "failed" || auth?.phase === "cancelled"
                      ? "Retry sign-in"
                      : "Sign in",
                )}
              </Button>
            ) : null}
            {!active && signedIn && (provider.auth.canLogout ?? provider.setup?.canAuthenticate) ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={disabled || !auth}
                onClick={() => {
                  void ensureLocalApi()
                    .dialogs.confirm(
                      t(
                        "Sign out of {provider} on {environment}? This stops running threads that share this sign-in. Thread history is kept.",
                        {
                          provider: provider.displayName ?? provider.driver,
                          environment: environmentLabel,
                        },
                      ),
                    )
                    .then((confirmed) => {
                      if (confirmed) void run(() => logout(target));
                    });
                }}
              >
                {t("Sign out")}
              </Button>
            ) : null}
          </>
        </div>
      }
    >
      {interaction?.type === "terminal" ||
      interaction?.type === "credentials" ||
      interaction?.type === "deviceCode" ||
      (url && (interaction?.type === "browser" ? interaction.acceptsCallback : !interaction)) ||
      error ||
      query.error ? (
        <>
          {interaction?.type === "deviceCode" ? (
            <p className="py-2 text-sm text-muted-foreground">
              {t("Enter code")}{" "}
              <code className="select-all font-mono text-foreground">{interaction.userCode}</code>{" "}
              {t("in your browser.")}
            </p>
          ) : null}
          {interaction?.type === "terminal" ? (
            <div className="py-2">
              <Suspense
                fallback={
                  <p className="text-xs text-muted-foreground">{t("Loading sign-in terminal…")}</p>
                }
              >
                <ProviderAuthTerminal
                  key={`${auth?.flowId}:${interaction.id}`}
                  output={interaction.output}
                  outputOffset={interaction.outputOffset}
                  onResponse={(response) => {
                    if (readOnly || !auth?.flowId) return;
                    for (
                      let offset = 0;
                      offset < Math.max(1, response.data.length);
                      offset += 4096
                    ) {
                      terminalQueue.current.push({
                        instanceId,
                        flowId: auth.flowId,
                        interactionId: interaction.id,
                        response: {
                          ...response,
                          data: response.data.slice(offset, offset + 4096),
                        },
                      });
                    }
                    if (terminalSending.current) return;
                    terminalSending.current = true;
                    void (async () => {
                      while (terminalQueue.current.length > 0) {
                        const input = terminalQueue.current.shift()!;
                        const result = await respond({ environmentId, input });
                        if (result._tag !== "Success") {
                          terminalQueue.current = [];
                          if (!isAtomCommandInterrupted(result))
                            setError(t("The provider sign-in terminal is no longer available."));
                          break;
                        }
                      }
                    })()
                      .catch(() => {
                        terminalQueue.current = [];
                        setError(t("Could not send input to the provider sign-in terminal."));
                      })
                      .finally(() => {
                        terminalSending.current = false;
                      });
                  }}
                />
              </Suspense>
            </div>
          ) : null}
          {interaction?.type === "credentials" ? (
            <form
              className="grid gap-2 py-2 text-sm leading-normal"
              onSubmit={(event) => {
                event.preventDefault();
                void send({ type: "credentials", values }).then((sent) => {
                  if (sent) setDraft({ id: "", values: {} });
                });
              }}
            >
              {interaction.fields.map((field) => (
                <label key={field.name} className="grid gap-1">
                  {field.label}
                  <Input
                    size="sm"
                    type={field.secret ? "password" : "text"}
                    autoComplete="off"
                    value={values[field.name] ?? ""}
                    disabled={disabled}
                    maxLength={16384}
                    onChange={(event) => updateDraft(field.name, event.target.value)}
                  />
                </label>
              ))}
              <span className="inline-flex min-w-0 w-fit">
                <Button type="submit" size="sm" variant="outline" disabled={disabled}>
                  {t("Connect")}
                </Button>
              </span>
            </form>
          ) : null}
          {url && (interaction?.type === "browser" ? interaction.acceptsCallback : !interaction) ? (
            <form
              className="grid gap-2 py-2 text-sm leading-normal"
              onSubmit={(event) => {
                event.preventDefault();
                if (!auth?.flowId || !values.callback?.trim()) return;
                void run(() =>
                  complete({
                    environmentId,
                    input: { instanceId, flowId: auth.flowId!, callbackUrl: values.callback! },
                  }),
                ).then((sent) => {
                  if (sent) setDraft({ id: "", values: {} });
                });
              }}
            >
              <label className="grid gap-1">
                {pastesCode
                  ? t(
                      "After Google sign-in, paste the code shown on the Antigravity page, or that page's full URL.",
                    )
                  : t("If the final localhost page does not load, paste its full URL here.")}
                <Input
                  size="sm"
                  id={`provider-callback-${instanceId}`}
                  type={pastesCode ? "text" : "url"}
                  autoComplete="off"
                  value={values.callback ?? ""}
                  disabled={disabled}
                  maxLength={16384}
                  onChange={(event) => updateDraft("callback", event.target.value)}
                />
              </label>
              <span className="inline-flex min-w-0 w-fit">
                <Button
                  type="submit"
                  size="sm"
                  variant="outline"
                  disabled={disabled || !values.callback?.trim()}
                >
                  {t("Continue")}
                </Button>
              </span>
            </form>
          ) : null}
          {error || query.error ? (
            <p role="alert" className="py-2 text-xs text-destructive">
              {error ?? query.error}
            </p>
          ) : null}
        </>
      ) : null}
    </SettingsRow>
  );
}

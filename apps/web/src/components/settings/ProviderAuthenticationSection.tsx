import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isDiscoveringSignInMethods,
  isProviderSignedIn,
  isProviderSignInActive,
  providerAccountHasContent,
  providerNames,
  providerUsesCredentials,
  signsInOutsideApp,
} from "@t3tools/client-runtime/provider-sign-in";
import {
  isProviderCheckPending,
  isProviderSnapshotHealthy,
} from "@t3tools/client-runtime/state/provider-instance-display";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ProviderAuthMethod,
  ProviderAuthRespondInput,
  ProviderAuthResponse,
  ProviderAuthState,
  ProviderInstanceId,
  ServerProvider,
} from "@t3tools/contracts";
import { isWebUrl } from "@t3tools/shared/url";
import { lazy, Suspense, useRef, useState, type ReactNode } from "react";
import { CheckIcon, ChevronDownIcon, CopyIcon, ExternalLinkIcon } from "lucide-react";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useFinishedToast } from "../../hooks/useFinishedToast";
import { useTranslation } from "../../i18n";
import { ensureLocalApi } from "../../localApi";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";

import { SettingsRow } from "./settingsLayout";
import { RedactedSensitiveText } from "./RedactedSensitiveText";
const ProviderAuthTerminal = lazy(() => import("./ProviderAuthTerminal"));

type AccountAction =
  | "start"
  | "open"
  | "respond"
  | "callback"
  | "cancel"
  | "signOut"
  | "removeMethod";

/** A key the provider can use in place of a sign-in. */
export interface SignInKeyChoice {
  /** Such as "Use API key". */
  readonly action: string;
  /** Such as "Sign in, or use an API key." */
  readonly choice: string;
  readonly onUse: () => void;
}

/** Named before a sign-in so it isn't done on the wrong environment. Null with only one. */
export function useSignInPlace(environmentId: EnvironmentId): string | null {
  const { environments } = useEnvironments();
  if (environments.length < 2) return null;
  return environments.find((entry) => entry.environmentId === environmentId)?.label ?? null;
}

function providerAccountStatusText(
  provider: ServerProvider,
  auth: Pick<ProviderAuthState, "phase" | "methods"> | null,
  options: {
    readonly discovering: boolean;
    readonly checking?: boolean;
    readonly environment?: string | null;
  },
  t: (key: string, values?: Readonly<Record<string, string | number>>) => string,
): string {
  const { name, program } = providerNames(provider);
  if (isProviderSignedIn(provider, auth)) return t("Signed in.");
  if (!provider.enabled) return t("Turn on {provider} to sign in.", { provider: name });
  if (options.checking || isProviderCheckPending(provider)) {
    return t("Checking {provider}…", { provider: name });
  }
  if (options.discovering) return t("Checking how to sign in…");
  if (signsInOutsideApp(provider, auth)) {
    return provider.auth.status === "unauthenticated"
      ? t("Sign in to {provider} outside Cox.", { provider: name })
      : t("If {provider} needs an account, sign in outside Cox.", { provider: name });
  }
  if (!provider.installed) return t("Install {program} to sign in.", { program });
  if (provider.auth.status === "unknown") {
    return t("Cox can't tell whether you're signed in.");
  }
  if (providerUsesCredentials(provider)) return t("Not connected.");
  const environment = options.environment ?? null;
  return environment === null
    ? t("Sign in to use it here.")
    : t("Sign in to use it on {environment}.", { environment });
}

/** The account row of a provider's page. Null where `providerAccountHasContent` says so. */
export function ProviderAuthenticationSection({
  environmentId,
  environmentLabel,
  instanceId,
  provider,
  readOnly,
  justInstalled = false,
  signInKey,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly provider: ServerProvider;
  readonly readOnly: boolean;
  /** The program was installed, which the provider's own next check has yet to report. */
  readonly justInstalled?: boolean;
  readonly signInKey?: SignInKeyChoice | undefined;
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
  const [pending, setPending] = useState<AccountAction | null>(null);
  const pendingRef = useRef(false);
  const terminalQueue = useRef<ProviderAuthRespondInput[]>([]);
  const terminalSending = useRef(false);
  const auth = query.data;
  const interaction = auth?.interaction;
  const active = isProviderSignInActive(auth);
  const signedIn = isProviderSignedIn(provider, auth);
  const isDiscovering = !query.error && isDiscoveringSignInMethods(provider, auth);
  const needsExternalSetup = signsInOutsideApp(provider, auth);
  const usesCredentials = providerUsesCredentials(provider);
  const { name } = providerNames(provider);
  const signInPlace = useSignInPlace(environmentId);
  useFinishedToast(
    { running: active, succeeded: auth?.phase === "succeeded" },
    t("Signed in to {provider}", { provider: name }),
  );
  const canStart = provider.enabled && provider.installed;
  const methods = auth?.methods ?? [];
  const keyMethod = methods.length === 2 ? methods.find(({ id }) => id === "apiKey") : undefined;
  const keyText =
    keyMethod === undefined
      ? signInKey
      : { action: t("Use API key"), choice: t("Sign in, or use an API key.") };
  const signInMethods = methods.filter((method) => method !== keyMethod);
  const waitsForBrowser =
    active &&
    auth?.phase === "waiting" &&
    (auth.authorizationUrl !== null ||
      interaction?.type === "browser" ||
      interaction?.type === "deviceCode");
  // The environment works or the browser does; other steps wait for the user, right below.
  const showsProgress = active && (auth?.phase !== "waiting" || waitsForBrowser);
  const accountDescription = active
    ? auth?.phase === "starting"
      ? (auth.message ?? (usesCredentials ? t("Connecting…") : t("Starting sign-in…")))
      : waitsForBrowser
        ? t("Waiting for you to finish in your browser…")
        : ((interaction ? null : auth?.message) ??
          (auth?.phase === "verifying"
            ? usesCredentials
              ? t("Checking credentials and loading models…")
              : t("Checking your account…")
            : interaction?.type === "terminal"
              ? t("Complete sign-in in the terminal below.")
              : interaction?.type === "credentials"
                ? t("Enter your credentials below.")
                : t("Finish signing in in your browser.")))
    : canStart &&
        keyText &&
        provider.auth.status === "unauthenticated" &&
        (signInPlace === null || needsExternalSetup)
      ? keyText.choice
      : providerAccountStatusText(
          provider,
          auth,
          {
            discovering: isDiscovering,
            checking: justInstalled && !provider.installed,
            environment: signInPlace,
          },
          t,
        );
  const problem = error ?? query.error ?? (auth?.phase === "failed" ? auth.message : null);
  const disabled = readOnly || pending !== null || query.error !== null || isDiscovering;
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
  async function run(
    action: AccountAction,
    command: () => Promise<AtomCommandResult<unknown, unknown>>,
  ) {
    if (pendingRef.current) return false;
    pendingRef.current = true;
    setPending(action);
    setError(null);
    let succeeded = false;
    try {
      const result = await command();
      if (result._tag === "Success") succeeded = true;
      else if (!isAtomCommandInterrupted(result)) {
        const failure = squashAtomCommandFailure(result);
        setError(thrownErrorMessage(failure, t("Provider sign-in failed. Try again.")));
      }
    } catch {
      setError(t("Provider sign-in failed. Try again."));
    }
    pendingRef.current = false;
    setPending(null);
    return succeeded;
  }
  async function send(response: ProviderAuthResponse, action: AccountAction = "respond") {
    if (!auth?.flowId || !interaction) return false;
    return run(action, () =>
      respond({
        environmentId,
        input: { instanceId, flowId: auth.flowId!, interactionId: interaction.id, response },
      }),
    );
  }
  async function openBrowser() {
    if (!url || readOnly) return;
    if (!isWebUrl(url)) {
      setError(t("This sign-in link is not a web address, so it was not opened."));
      return;
    }
    const requiresConsent = interaction?.type === "browser" && interaction.requiresConsent;
    // Reserve tabs before awaiting consent; browsers block later opens.
    const pending = requiresConsent ? window.open("", "_blank") : null;
    if (pending) pending.opener = null;
    try {
      if (requiresConsent && !(await send({ type: "browser", action: "accept" }, "open"))) {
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
  function updateDraft(fieldName: string, value: string) {
    setDraft({ id: draftId, values: { ...values, [fieldName]: value } });
  }
  function startSignIn(method?: string) {
    void run("start", () =>
      start({
        environmentId,
        input: {
          instanceId,
          ...(method === undefined ? {} : { methodId: method }),
        },
      }),
    );
  }
  async function signOut() {
    const question = t(
      "Sign out of {provider} on {environment}? This stops running threads that share this sign-in. Thread history is kept.",
      { provider: name, environment: environmentLabel },
    );
    const confirmed = await ensureLocalApi().dialogs.confirm(question);
    if (confirmed && (await run("signOut", () => logout(target)))) {
      toastManager.add({
        type: "success",
        title: t("Signed out of {provider}", { provider: name }),
      });
    }
  }
  // What went wrong with an action taken here stays, even once the row has nothing else to say.
  if (!providerAccountHasContent(provider, auth) && error === null) return null;
  const documentationUrl = needsExternalSetup ? provider.setup?.documentationUrl : undefined;
  const email = signedIn && !active ? provider.auth.email?.trim() : undefined;
  return (
    <SettingsRow
      title={t("Account")}
      description={
        email ? (
          <span className="flex min-w-0 items-baseline gap-1 whitespace-nowrap">
            {t("Signed in as")} <AccountEmail email={email} />
          </span>
        ) : (
          <SignInStatus busy={showsProgress}>{accountDescription}</SignInStatus>
        )
      }
      status={
        problem ? (
          <p role="alert" className="text-destructive [overflow-wrap:anywhere]">
            {problem}
          </p>
        ) : undefined
      }
      control={
        query.error ? (
          <Button size="sm" variant="outline" disabled={query.isPending} onClick={query.refresh}>
            {query.isPending ? <Spinner aria-hidden /> : null}
            {t("Retry")}
          </Button>
        ) : active ? (
          !url && !auth?.flowId ? undefined : (
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              {url ? (
                <>
                  <Button size="sm" disabled={disabled} onClick={() => void openBrowser()}>
                    {t("Open sign-in page")}
                    {pending === "open" ? <Spinner aria-hidden /> : <ExternalLinkIcon />}
                  </Button>
                  <CopySignInLinkButton
                    url={url}
                    disabled={disabled}
                    onCopy={() => {
                      if (interaction?.type === "browser" && interaction.requiresConsent)
                        void send({ type: "browser", action: "accept" });
                    }}
                    onError={() => setError(t("Could not copy the sign-in link."))}
                  />
                </>
              ) : null}
              {auth?.flowId ? (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t("Cancel sign-in")}
                  disabled={disabled}
                  onClick={() =>
                    void run("cancel", () =>
                      cancel({ environmentId, input: { instanceId, flowId: auth.flowId! } }),
                    )
                  }
                >
                  {pending === "cancel" ? <Spinner aria-hidden /> : null}
                  {t("Cancel")}
                </Button>
              ) : null}
            </div>
          )
        ) : needsExternalSetup ? (
          documentationUrl ? (
            <Button
              size="sm"
              variant="outline"
              render={<a href={documentationUrl} target="_blank" rel="noreferrer" />}
            >
              {t("Open docs")}
              <ExternalLinkIcon />
            </Button>
          ) : undefined
        ) : (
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
                      void run("removeMethod", () =>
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
            {signedIn ? (
              <ProviderAccountMenu
                switchLabel={
                  provider.setup?.canAuthenticate !== false && canStart
                    ? usesCredentials
                      ? t("Reconnect")
                      : t("Switch account")
                    : null
                }
                methods={signInMethods}
                signInKey={signInKey}
                pending={pending === "start" || pending === "signOut"}
                disabled={disabled || !auth}
                onSwitch={(method) => startSignIn(method ?? (methodId || undefined))}
                onSignOut={
                  (provider.auth.canLogout ?? provider.setup?.canAuthenticate)
                    ? () => void signOut()
                    : null
                }
              />
            ) : provider.setup?.canAuthenticate !== false ? (
              <>
                {keyText ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={readOnly || (keyMethod !== undefined && (disabled || !canStart))}
                    onClick={() => (keyMethod ? startSignIn(keyMethod.id) : signInKey?.onUse())}
                  >
                    {keyText.action}
                  </Button>
                ) : null}
                <StartSignInButton
                  label={
                    auth?.phase === "failed" || auth?.phase === "cancelled"
                      ? usesCredentials
                        ? t("Retry connection")
                        : t("Retry sign-in")
                      : usesCredentials
                        ? t("Connect")
                        : t("Sign in")
                  }
                  methods={signInMethods}
                  // Only the next step stands out: not one that waits for another row, or may be done.
                  primary={
                    canStart &&
                    (provider.auth.status === "unauthenticated" ||
                      !isProviderSnapshotHealthy(provider))
                  }
                  pending={pending === "start"}
                  disabled={disabled || !canStart || !auth}
                  onStart={(method) => startSignIn(method ?? (methodId || undefined))}
                />
              </>
            ) : null}
          </div>
        )
      }
    >
      {interaction?.type === "terminal" ||
      interaction?.type === "credentials" ||
      interaction?.type === "deviceCode" ||
      (url && (interaction?.type === "browser" ? interaction.acceptsCallback : !interaction)) ? (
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
                void run("callback", () =>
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
                  {pending === "callback" ? <Spinner aria-hidden /> : null}
                  {t("Continue")}
                </Button>
              </span>
            </form>
          ) : null}
        </>
      ) : null}
    </SettingsRow>
  );
}

/** An account's address, blurred until it is clicked. */
export function AccountEmail({ email }: { readonly email: string }) {
  const { t } = useTranslation();
  return (
    <RedactedSensitiveText
      key={email}
      value={email}
      ariaLabel={t("Toggle account email visibility")}
      revealTooltip={t("Click to reveal email")}
      hideTooltip={t("Click to hide email")}
      className="max-w-full truncate"
    />
  );
}

/** What a sign-in is doing, with a spinner while it waits on the environment or the browser. */
export function SignInStatus({
  busy,
  children,
}: {
  readonly busy: boolean;
  readonly children: ReactNode;
}) {
  return (
    <span role="status" className="flex items-start gap-1.5">
      {busy ? (
        <span className="mt-0.75 shrink-0">
          <Spinner size="xs" aria-hidden />
        </span>
      ) : null}
      <span className="min-w-0">{children}</span>
    </span>
  );
}

/** For a browser other than the one "Open sign-in page" would use. */
export function CopySignInLinkButton({
  url,
  disabled = false,
  onCopy,
  onError,
}: {
  readonly url: string;
  readonly disabled?: boolean;
  readonly onCopy?: () => void;
  readonly onError: () => void;
}) {
  const { t } = useTranslation();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: "Provider sign-in link",
    onCopy: () => onCopy?.(),
    onError: () => onError(),
  });
  const label = isCopied ? t("Copied") : t("Copy sign-in link");
  return (
    <SharedTooltipTrigger
      render={
        <Button
          aria-label={label}
          size="icon-sm"
          variant="ghost-muted"
          disabled={disabled}
          // Copy during the click to retain clipboard activation; consent must still be
          // recorded before use.
          onClick={() => copyToClipboard(url, undefined)}
        >
          {isCopied ? <CheckIcon /> : <CopyIcon />}
        </Button>
      }
      label={label}
    />
  );
}

/** Starts a sign-in, asking how first when the provider offers several ways. */
function StartSignInButton({
  label,
  methods,
  primary,
  pending,
  disabled,
  onStart,
}: {
  readonly label: string;
  readonly methods: ReadonlyArray<ProviderAuthMethod>;
  readonly primary: boolean;
  readonly pending: boolean;
  readonly disabled: boolean;
  readonly onStart: (method?: string) => void;
}) {
  const { t } = useTranslation();
  const variant = primary ? "default" : "outline";
  if (methods.length <= 1) {
    return (
      <Button size="sm" variant={variant} disabled={disabled} onClick={() => onStart()}>
        {pending ? <Spinner aria-hidden /> : null}
        {label}
      </Button>
    );
  }
  return (
    <Menu>
      <MenuTrigger disabled={disabled} render={<Button size="sm" variant={variant} />}>
        {label}
        {pending ? <Spinner aria-hidden /> : <ChevronDownIcon />}
      </MenuTrigger>
      <MenuPopup align="end">
        <div className="max-w-72">
          <SignInMethodItems label={t("Sign in with")} methods={methods} onStart={onStart} />
        </div>
      </MenuPopup>
    </Menu>
  );
}

function SignInMethodItems({
  label,
  methods,
  onStart,
}: {
  readonly label: string;
  readonly methods: ReadonlyArray<ProviderAuthMethod>;
  readonly onStart: (method: string) => void;
}) {
  return (
    <MenuGroup>
      <MenuGroupLabel>{label}</MenuGroupLabel>
      {methods.map((method) => (
        <MenuItem key={method.id} onClick={() => onStart(method.id)}>
          <span className="min-w-0">
            {method.name}
            {method.description ? (
              <span className="block text-xs text-pretty text-muted-foreground">
                {method.description}
              </span>
            ) : null}
          </span>
        </MenuItem>
      ))}
    </MenuGroup>
  );
}

/** Switches or signs out of the account that is signed in. */
export function ProviderAccountMenu({
  switchLabel,
  methods = [],
  signInKey,
  pending,
  disabled,
  signOutDisabled = disabled,
  onSwitch,
  onSignOut,
}: {
  /** Null where another account can't be chosen. */
  readonly switchLabel: string | null;
  readonly methods?: ReadonlyArray<ProviderAuthMethod>;
  readonly signInKey?: SignInKeyChoice | undefined;
  readonly pending: boolean;
  readonly disabled: boolean;
  readonly signOutDisabled?: boolean;
  readonly onSwitch: (method?: string) => void;
  readonly onSignOut: (() => void) | null;
}) {
  const { t } = useTranslation();
  if (switchLabel === null && onSignOut === null) return null;
  if (switchLabel === null || (onSignOut === null && methods.length <= 1 && !signInKey)) {
    return (
      <Button
        size="sm"
        variant="outline"
        disabled={switchLabel === null ? signOutDisabled : disabled}
        onClick={() => (switchLabel === null ? onSignOut?.() : onSwitch())}
      >
        {pending ? <Spinner aria-hidden /> : null}
        {switchLabel ?? t("Sign out")}
      </Button>
    );
  }
  return (
    <Menu>
      <MenuTrigger
        disabled={disabled && signOutDisabled}
        render={<Button size="sm" variant="outline" aria-label={t("Manage account")} />}
      >
        {t("Manage")}
        {pending ? <Spinner aria-hidden /> : <ChevronDownIcon />}
      </MenuTrigger>
      <MenuPopup align="end">
        <div className="max-w-72">
          {methods.length > 1 ? (
            <SignInMethodItems label={switchLabel} methods={methods} onStart={onSwitch} />
          ) : (
            <MenuItem disabled={disabled} onClick={() => onSwitch()}>
              {switchLabel}
            </MenuItem>
          )}
          {signInKey ? <MenuItem onClick={signInKey.onUse}>{signInKey.action}</MenuItem> : null}
          {onSignOut ? (
            <>
              <MenuSeparator />
              <MenuItem variant="destructive" disabled={signOutDisabled} onClick={onSignOut}>
                {t("Sign out")}
              </MenuItem>
            </>
          ) : null}
        </div>
      </MenuPopup>
    </Menu>
  );
}

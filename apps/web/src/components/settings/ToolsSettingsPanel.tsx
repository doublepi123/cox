import {
  mcpServerTransportSummary,
  suggestMcpServerName,
  type AgentMcpServer,
  type AgentMcpServerSource,
  type EnvironmentId,
  type McpGatewayServer,
  type McpServerConfig,
} from "@t3tools/contracts";
import { AuthSettingsWriteScope } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useTranslation } from "../../i18n";
import { EllipsisIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useMcpSignInDialog } from "../chat/McpSignInDialog";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { McpServerIcon } from "../McpServerIcon";
import { useMcpServerDialog } from "./McpServerDialog";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";

/**
 * Settings → Tools: the environment's own MCP servers, which every agent there gets, the sign-ins
 * T3 holds for them, and the servers agents load from their own configs, ready to add.
 */
export function ToolsSettingsPanel() {
  const { t } = useTranslation();
  const { environment } = useSettingsScope();
  if (environment === null) {
    return (
      <SettingsPageContainer>
        <SettingsSection id="mcp-servers" title={t("MCP servers")}>
          {null}
        </SettingsSection>
      </SettingsPageContainer>
    );
  }
  return (
    <ToolsSections key={environment.environmentId} environmentId={environment.environmentId} />
  );
}

function ToolsSections({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const { t } = useTranslation();
  const { scope } = useSettingsScope();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  // Changing servers and reading other agents' configs both need the providers permission.
  const canManage = useAtomValue(
    serverEnvironment.mcpGatewaySignInStart.permissionAtom(environmentId),
  );
  const configs = settings?.mcpServers ?? {};
  const names = new Set(Object.keys(configs));
  // A server just added at an address signs in as soon as its row shows it offers one.
  const [signInNext, setSignInNext] = useState<string | null>(null);
  const servers = useMcpServerDialog({
    environmentId,
    names,
    onAdded: (name, config) => {
      if (config.transport.type === "http") setSignInNext(name);
    },
  });
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  // Servers are environment-wide, like the other settings a project scope can't change.
  const canEdit =
    canManage &&
    canWriteSettings &&
    settings !== null &&
    scope.kind !== "project" &&
    scope.kind !== "checkout";
  const lockedReason = (_name: string): string | undefined => undefined;
  const addLockedReason: string | undefined = undefined;

  return (
    <SettingsPageContainer>
      <SettingsSection
        id="mcp-servers"
        title={t("MCP servers")}
        headerAction={
          canManage ? (
            <Button size="sm" variant="outline" disabled={!canEdit} onClick={servers.add}>
              <PlusIcon aria-hidden />
              <>{t("Add server")}</>
            </Button>
          ) : null
        }
      >
        <McpServerRows
          environmentId={environmentId}
          configs={configs}
          canManage={canManage}
          canEdit={canEdit}
          lockedReason={lockedReason}
          onEdit={servers.edit}
          signInNext={signInNext}
          onSignInNextHandled={() => setSignInNext(null)}
        />
      </SettingsSection>
      {canManage ? (
        <AgentMcpServerRows
          environmentId={environmentId}
          configs={configs}
          canAdd={canEdit}
          addLockedReason={addLockedReason}
          onImport={servers.importServer}
        />
      ) : null}
      {servers.dialog}
    </SettingsPageContainer>
  );
}

/** Own entries only: a name such as `constructor` would otherwise read `Object.prototype`. */
const configOf = (configs: Readonly<Record<string, McpServerConfig>>, name: string) =>
  Object.hasOwn(configs, name) ? configs[name] : undefined;

function McpServerRows({
  environmentId,
  configs,
  canManage,
  canEdit,
  lockedReason,
  onEdit,
  signInNext,
  onSignInNextHandled,
}: {
  readonly environmentId: EnvironmentId;
  readonly configs: Readonly<Record<string, McpServerConfig>>;
  readonly canManage: boolean;
  readonly canEdit: boolean;
  /** Why an administrator's policy keeps this server as it is, if it does. */
  readonly lockedReason: (name: string) => string | undefined;
  readonly onEdit: (name: string, config: McpServerConfig) => void;
  readonly signInNext: string | null;
  readonly onSignInNextHandled: () => void;
}) {
  const { t } = useTranslation();
  const query = useEnvironmentQuery(
    serverEnvironment.mcpGatewayServers({ environmentId, input: {} }),
  );
  if (query.data === null) {
    return query.error === null ? (
      <SettingsRow
        title={<>{t("Checking your MCP servers…")}</>}
        role="status"
        aria-live="polite"
        aria-busy="true"
      />
    ) : (
      <SettingsRow
        title={<>{t("Couldn't check your MCP servers")}</>}
        description={<span role="alert">{query.error}</span>}
        control={
          <Button variant="outline" size="sm" onClick={() => query.refresh()}>
            <>{t("Try again")}</>
          </Button>
        }
      />
    );
  }
  if (query.data.servers.length === 0) {
    return (
      <SettingsRow
        title={<>{t("No MCP servers")}</>}
        description={<>{t("Add one here, or from the servers your agents use below.")}</>}
      />
    );
  }
  return query.data.servers.map((server) => (
    <McpGatewayServerRow
      key={server.name}
      environmentId={environmentId}
      server={server}
      config={configOf(configs, server.name)}
      canManage={canManage}
      canEdit={canEdit}
      lockedReason={lockedReason(server.name)}
      onEdit={onEdit}
      signInNext={signInNext === server.name}
      onSignInNextHandled={onSignInNextHandled}
      onRecheck={() => query.refresh()}
    />
  ));
}

function McpGatewayServerRow({
  environmentId,
  server,
  config,
  canManage,
  canEdit,
  lockedReason,
  onEdit,
  signInNext,
  onSignInNextHandled,
  onRecheck,
}: {
  readonly environmentId: EnvironmentId;
  readonly server: McpGatewayServer;
  readonly config: McpServerConfig | undefined;
  readonly canManage: boolean;
  /** Changing the server also needs settings:write, and the environment selected. */
  readonly canEdit: boolean;
  /** Its settings are locked: no Edit or Remove, since Remove signs out before saving. */
  readonly lockedReason: string | undefined;
  readonly onEdit: (name: string, config: McpServerConfig) => void;
  /** It was just added: start its sign-in if it offers one. */
  readonly signInNext: boolean;
  readonly onSignInNextHandled: () => void;
  readonly onRecheck: () => void;
}) {
  const { t } = useTranslation();
  const m = t;
  const start = useAtomCommand(serverEnvironment.mcpGatewaySignInStart);
  const complete = useAtomCommand(serverEnvironment.mcpGatewaySignInComplete);
  const signOut = useAtomCommand(serverEnvironment.mcpGatewaySignOut);
  const save = useAtomCommand(serverEnvironment.updateSettings);
  const [signingOut, setSigningOut] = useState(false);
  const [removing, setRemoving] = useState<"confirm" | "busy" | null>(null);
  const input = { server: server.name };
  const { begin, dialog } = useMcpSignInDialog({
    server: server.name,
    start: async () => {
      const result = await start({ environmentId, input });
      return result._tag === "Failure"
        ? { ok: false, message: formatEnvironmentQueryError(result.cause) }
        : { ok: true, value: result.value.authorizationUrl };
    },
    complete: async (callbackUrl) => {
      const result = await complete({ environmentId, input: { ...input, callbackUrl } });
      return result._tag === "Failure"
        ? { ok: false, message: formatEnvironmentQueryError(result.cause) }
        : { ok: true, value: result.value };
    },
  });
  const leave = async () => {
    setSigningOut(true);
    const result = await signOut({ environmentId, input });
    setSigningOut(false);
    toastManager.add(
      result._tag === "Failure"
        ? {
            type: "error",
            title: t("Couldn't sign out of {server}", { server: server.name }),
            description: formatEnvironmentQueryError(result.cause),
          }
        : { type: "success", title: t("Signed out of {server}", { server: server.name }) },
    );
  };
  const remove = async () => {
    setRemoving("busy");
    // The sign-in goes first: a removed server's grant would outlive it, unreachable. Any HTTP
    // server, since another client may have signed it in after this list was read.
    const signedOut =
      config?.transport.type === "http" ? await signOut({ environmentId, input }) : undefined;
    const result =
      signedOut?._tag === "Failure"
        ? signedOut
        : await save({
            environmentId,
            input: { patch: { mcpServers: { [server.name]: null } } },
          });
    setRemoving(null);
    toastManager.add(
      result._tag === "Failure"
        ? {
            type: "error",
            title: t("Couldn't remove {server}", { server: server.name }),
            description: formatEnvironmentQueryError(result.cause),
          }
        : { type: "success", title: t("Removed {server}", { server: server.name }) },
    );
  };

  const offersSignIn = server.signIn === "signed-out" && server.unavailable === undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the sign-in a save asked for starts once the environment reports the new server's status
  useEffect(() => {
    if (!signInNext) return;
    onSignInNextHandled();
    if (offersSignIn && canManage) void begin();
  }, [signInNext, offersSignIn, canManage, begin, onSignInNextHandled]);

  const signInControl =
    server.signIn === "signed-in" ? (
      <Button
        variant="outline"
        size="sm"
        disabled={signingOut}
        aria-busy={signingOut}
        aria-label={t("Sign out of {server}", { server: server.name })}
        onClick={() => void leave()}
      >
        {signingOut ? <>{t("Signing out…")}</> : <>{t("Sign out")}</>}
      </Button>
    ) : offersSignIn ? (
      <Button
        size="sm"
        aria-label={t("Sign in to {server}", { server: server.name })}
        onClick={() => void begin()}
      >
        <>{t("Sign in")}</>
      </Button>
    ) : server.signIn === "unreachable" ? (
      <Button
        variant="outline"
        size="sm"
        aria-label={t("Check {server} again", { server: server.name })}
        onClick={onRecheck}
      >
        <>{t("Check again")}</>
      </Button>
    ) : null;
  const control = !canManage ? null : (
    <div className="flex items-center gap-1.5">
      {signInControl}
      {config === undefined ? null : (
        <Menu>
          <MenuTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost"
                disabled={!canEdit}
                aria-label={t("More for {server}", { server: server.name })}
              />
            }
          >
            <EllipsisIcon aria-hidden />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={() => onEdit(server.name, config)}>
              <>{t("Edit")}</>
            </MenuItem>
            <MenuItem variant="destructive" onClick={() => setRemoving("confirm")}>
              <>{t("Remove")}</>
            </MenuItem>
          </MenuPopup>
        </Menu>
      )}
    </div>
  );

  return (
    <>
      <SettingsRow
        title={
          <McpServerTitle
            name={server.name}
            icon={server.icon}
            command={config?.transport.type === "stdio"}
          />
        }
        description={server.summary}
        status={<McpGatewayServerStatus server={server} config={config} />}
        control={control}
      />
      {dialog}
      <AlertDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open && removing !== "busy") setRemoving(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <>{t("Remove {server}?", { server: server.name })}</>
            </AlertDialogTitle>
            <AlertDialogDescription>
              {server.signIn === "signed-in" ? (
                <>{t("Agents stop getting it from Cox, and Cox signs out of it.")}</>
              ) : (
                <>{t("Agents stop getting it from Cox.")}</>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              disabled={removing === "busy"}
              render={<Button variant="outline" disabled={removing === "busy"} />}
            >
              <>{t("Cancel")}</>
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={removing === "busy"}
              onClick={() => void remove()}
            >
              {removing === "busy" && <Spinner size="sm" />}
              <>{t("Remove")}</>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

function McpGatewayServerStatus({
  server,
  config,
}: {
  readonly server: McpGatewayServer;
  readonly config: McpServerConfig | undefined;
}) {
  const { t } = useTranslation();
  // Without an OAuth sign-in, the Labs switch changes nothing for the server.
  const unavailable =
    server.unavailable === "labs-off" &&
    (server.signIn === "no-sign-in" || server.signIn === "unreachable")
      ? undefined
      : server.unavailable;
  switch (unavailable) {
    case "turned-off":
      return server.signIn === "signed-in" ? (
        <>{t("Turned off in settings. Cox still holds its sign-in.")}</>
      ) : (
        <>{t("Turned off in settings.")}</>
      );
    case "runs-locally":
      return <>{t("Runs on this machine; agents start it themselves.")}</>;
    case "insecure-address":
      return <>{t("Plain HTTP to another machine; Cox won't send it a sign-in.")}</>;
    case "labs-off":
      return server.signIn === "signed-in" ? (
        <>{t("Signed in. Turn on Labs → MCP gateway for agents to use it.")}</>
      ) : (
        <>{t("Turn on Labs → MCP gateway to sign in here.")}</>
      );
    case undefined:
      switch (server.signIn) {
        case "signed-in":
          return <>{t("Signed in. Every agent reaches it through Cox.")}</>;
        case "signed-out":
          return <>{t("Signs in with OAuth. Sign in once and every agent can use it.")}</>;
        case "unreachable":
          return <>{t("Couldn't reach it to check for a sign-in.")}</>;
        case "no-sign-in":
          return config?.transport.type === "http" && config.transport.headers.length > 0 ? (
            <>{t("Uses the headers set here. Every agent gets it.")}</>
          ) : (
            <>{t("Needs no sign-in. Every agent gets it.")}</>
          );
      }
  }
}

function AgentMcpServerRows({
  environmentId,
  configs,
  canAdd,
  addLockedReason,
  onImport,
}: {
  readonly environmentId: EnvironmentId;
  readonly configs: Readonly<Record<string, McpServerConfig>>;
  readonly canAdd: boolean;
  readonly addLockedReason: string | undefined;
  readonly onImport: (server: AgentMcpServer, name: string) => void;
}) {
  const { t } = useTranslation();
  const query = useEnvironmentQuery(
    serverEnvironment.agentMcpServers({ environmentId, input: {} }),
  );
  const [agentFilter, setAgentFilter] = useState<string>("all");
  const section = (children: ReactNode, filter?: ReactNode) => (
    <SettingsSection
      id="agent-mcp-servers"
      title={t("Found in your agents")}
      description={
        <>
          {t(
            "Servers your agents load from their own configs. Add one to Cox and every agent gets it, with one sign-in kept by Cox. The agent's own config stays as it is.",
          )}
        </>
      }
      headerAction={filter}
    >
      {children}
    </SettingsSection>
  );
  if (query.data === null) {
    return section(
      query.error === null ? (
        <SettingsRow
          title={<>{t("Reading your agents' configs…")}</>}
          role="status"
          aria-live="polite"
          aria-busy="true"
        />
      ) : (
        <SettingsRow
          title={<>{t("Couldn't read your agents' configs")}</>}
          description={<span role="alert">{query.error}</span>}
          control={
            <Button variant="outline" size="sm" onClick={() => query.refresh()}>
              <>{t("Try again")}</>
            </Button>
          }
        />
      ),
    );
  }
  const names = new Set(Object.keys(configs));
  // Added when T3 has it at the same address under the agent's name, or the suffixed name an
  // import picks when that one is taken; another server sharing the name is offered.
  const inT3 = (server: AgentMcpServer) => {
    if (server.transport === undefined) return false;
    const base = suggestMcpServerName(server.name, new Set());
    const summary = mcpServerTransportSummary(server.transport);
    return Object.entries(configs).some(
      ([name, config]) =>
        (name === base ||
          (name.startsWith(`${base}-`) && /^\d+$/.test(name.slice(base.length + 1)))) &&
        mcpServerTransportSummary(config.transport) === summary,
    );
  };
  // The agents found, once each, in the order they first appear.
  const agents = [
    ...new Map(
      query.data.servers
        .flatMap((server) => server.sources)
        .map((source) => [source.driver, source]),
    ).values(),
  ];
  const shown = agents.some((source) => source.driver === agentFilter) ? agentFilter : "all";
  const servers = query.data.servers
    .filter((server) => shown === "all" || server.sources.some((source) => source.driver === shown))
    .toSorted((left, right) => Number(inT3(left)) - Number(inT3(right)));
  if (servers.length === 0) {
    return section(
      <SettingsRow
        title={<>{t("No MCP servers found")}</>}
        description={
          <>
            {t(
              "None of Claude, Codex, Grok Build, Kiro, Antigravity or fx names one in its config.",
            )}
          </>
        }
      />,
    );
  }
  const filter =
    agents.length < 2 ? undefined : (
      <Select
        value={shown}
        onValueChange={(value) => {
          if (value !== null) setAgentFilter(value);
        }}
      >
        <div className="min-w-40">
          <SelectTrigger aria-label={t("Show servers from")} size="sm">
            <SelectValue>
              {shown === "all" ? (
                <>{t("All agents")}</>
              ) : (
                <AgentOption source={agents.find((source) => source.driver === shown)} />
              )}
            </SelectValue>
          </SelectTrigger>
        </div>
        <SelectPopup>
          <SelectItem value="all">
            <>{t("All agents")}</>
          </SelectItem>
          {agents.map((source) => (
            <SelectItem key={source.driver} value={source.driver}>
              <AgentOption source={source} />
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    );
  const rows = servers.map((server) => {
    const sources = server.sources
      .map((source) =>
        source.project === undefined ? source.agent : `${source.agent} · ${source.project}`,
      )
      .join(", ");
    const added = inT3(server);
    return (
      <SettingsRow
        key={`${server.name}\n${server.sources.map((source) => `${source.file}:${source.project ?? ""}`).join("\n")}`}
        title={
          <McpServerTitle
            name={server.name}
            icon={server.icon}
            command={server.transport?.type === "stdio"}
          />
        }
        description={
          server.transport === undefined ? undefined : mcpServerTransportSummary(server.transport)
        }
        status={
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <AgentIcons sources={server.sources} />
            {added
              ? t("Already in Cox. From {agents}.", { agents: sources })
              : server.unsupported === "sse"
                ? t("Uses SSE, which Cox doesn't support. From {agents}.", { agents: sources })
                : t("From {agents}.", { agents: sources })}
          </span>
        }
        control={
          added || server.transport === undefined ? null : (
            <Button
              size="sm"
              variant="outline"
              aria-label={t("Add {server} to Cox", { server: server.name })}
              disabled={!canAdd}
              onClick={() => onImport(server, suggestMcpServerName(server.name, names))}
            >
              <>{t("Add to Cox")}</>
            </Button>
          )
        }
        serverScoped
      />
    );
  });
  return section(rows, filter);
}

/** A server's name with its icon: the one it advertises or its site's, else what kind it is. */
function McpServerTitle({
  name,
  icon,
  command,
}: {
  readonly name: string;
  readonly icon: string | undefined;
  readonly command: boolean;
}) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <McpServerIcon icon={icon} command={command} />
      <span className="min-w-0 truncate">{name}</span>
    </span>
  );
}

/** The agents whose configs name a server, once each; their names follow in the text. */
function AgentIcons({ sources }: { readonly sources: ReadonlyArray<AgentMcpServerSource> }) {
  const agents = [...new Map(sources.map((source) => [source.driver, source])).values()];
  return (
    <span aria-hidden className="inline-flex items-center gap-1">
      {agents.map((source) => (
        <ProviderInstanceIcon
          key={source.driver}
          driverKind={source.driver}
          displayName={source.agent}
          badgeContent="none"
          iconClassName="size-3.5"
        />
      ))}
    </span>
  );
}

/** An agent with its logo, as the filter lists it. */
function AgentOption({ source }: { readonly source: AgentMcpServerSource | undefined }) {
  if (source === undefined) return null;
  return (
    <span className="inline-flex items-center gap-2">
      <ProviderInstanceIcon
        driverKind={source.driver}
        displayName={source.agent}
        badgeContent="none"
        iconClassName="size-3.5"
      />
      {source.agent}
    </span>
  );
}

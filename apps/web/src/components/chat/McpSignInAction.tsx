import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type McpStartupFailure,
  type ProviderThreadId,
  type ThreadId,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { writeAgentMcpServerOff } from "@t3tools/client-runtime/state/server";
import { isAgentMcpServerOff, isT3McpServer } from "@t3tools/shared/agentTools";
import { type KeyboardEvent } from "react";

import { useTranslation } from "../../i18n";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { InlineButton } from "../ui/button";
import { useMcpSignInDialog } from "./McpSignInDialog";

const stopRowToggle = (event: KeyboardEvent<HTMLElement>) => event.stopPropagation();

/**
 * Signs an MCP server in from the notice that says it needs one. The agent keeps the
 * credential, or Cox does when the Labs MCP gateway serves the server. "Don't ask again" stops
 * the notice in new threads on this environment, until the server is signed in.
 */
export function McpSignInAction({
  environmentId,
  threadId,
  providerThreadId,
  server,
  noticeAt,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly providerThreadId: ProviderThreadId;
  readonly server: string;
  /** When the environment raised the notice, in epoch milliseconds. */
  readonly noticeAt: number;
}) {
  const { t, language } = useTranslation();
  const allowed = useAtomValue(threadEnvironment.mcpSignInStart.permissionAtom(environmentId));
  const signedIn = useAtomValue(
    threadEnvironment.mcpSignedInAtom(environmentId, { threadId, server, noticeAt }),
  );
  const canDismiss = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const dismissedServers = settings?.dismissedMcpSignIns;
  const ownServer = settings !== null && !isT3McpServer(settings, server) && !server.includes(".");
  const turnedOff = settings !== null && isAgentMcpServerOff(settings, server);
  const disableServerLabel =
    language === "zh" ? `为 Cox 代理停用 ${server}` : `Disable ${server} for Cox agents`;
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  if (!allowed) return null;

  return (
    <>
      {signedIn ? (
        <span className="shrink-0 text-sm text-success-foreground">{t("Signed in")}</span>
      ) : turnedOff ? (
        <span className="shrink-0 text-sm text-muted-foreground">{t("Turned off")}</span>
      ) : (
        <>
          <McpSessionSignIn
            environmentId={environmentId}
            target={{ threadId, providerThreadId }}
            server={server}
          />
          {canDismiss && settings !== null && ownServer ? (
            <InlineButton
              aria-label={disableServerLabel}
              onClick={(event) => {
                event.stopPropagation();
                void writeAgentMcpServerOff(
                  environmentId,
                  settings.disabledAgentMcpServers,
                  { server, off: true },
                  (disabledAgentMcpServers) =>
                    updateSettings({
                      environmentId,
                      input: { patch: { disabledAgentMcpServers } },
                    }),
                );
              }}
              onKeyDown={stopRowToggle}
            >
              {t("Disable")}
            </InlineButton>
          ) : canDismiss && dismissedServers !== undefined && !dismissedServers.includes(server) ? (
            <InlineButton
              aria-label={t("Don't ask to sign in to {server} again", { server })}
              onClick={(event) => {
                event.stopPropagation();
                void updateSettings({
                  environmentId,
                  input: { patch: { dismissedMcpSignIns: [...dismissedServers, server] } },
                });
              }}
              onKeyDown={stopRowToggle}
            >
              {t("Don't ask again")}
            </InlineButton>
          ) : null}
        </>
      )}
    </>
  );
}

export function McpSessionSignIn({
  environmentId,
  target,
  server,
}: {
  readonly environmentId: EnvironmentId;
  readonly target: McpStartupFailure["signIn"];
  readonly server: string;
}) {
  const { t } = useTranslation();
  const start = useAtomCommand(threadEnvironment.mcpSignInStart, { reportFailure: false });
  const complete = useAtomCommand(threadEnvironment.mcpSignInComplete, { reportFailure: false });
  const input = target && { ...target, server };
  const { begin, dialog } = useMcpSignInDialog(
    input
      ? {
          server,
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
        }
      : null,
  );
  return (
    <>
      {target ? (
        <InlineButton
          aria-label={t("Sign in to {server}", { server })}
          onClick={(event) => {
            event.stopPropagation();
            void begin();
          }}
          onKeyDown={stopRowToggle}
        >
          {t("Sign in")}
        </InlineButton>
      ) : null}
      {dialog}
    </>
  );
}

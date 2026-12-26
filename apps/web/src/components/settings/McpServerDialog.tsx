import type { AgentMcpServer, EnvironmentId, McpServerConfig, ProjectId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useTranslation } from "../../i18n";
import { PlusIcon, XIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { formatEnvironmentQueryError } from "../../state/query";
import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { ArgumentRows } from "./ArgumentRows";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";
import {
  draftProblem,
  draftProblemCopy,
  EVERY_AGENT_NOTE,
  initialDraft,
  keepsSavedValue,
  newVariableDraft,
  PROJECT_AGENTS_NOTE,
  saveServerDraft,
  siblingServers,
  takenServerNames,
  type McpServerDraft,
  type McpServerDraftProblem,
  type McpServerFormMode,
  type McpVariableDraft,
} from "@t3tools/client-runtime/mcp-server-form";
import { appAtomRegistry } from "../../rpc/atomRegistry";

const TOUCH_INPUT_CLASS =
  "max-sm:[&_[data-slot=input-control]]:h-11 max-sm:[&_[data-slot=input]]:h-11";
const TOUCH_TOGGLE_CLASS =
  "max-sm:[&_[data-slot=toggle]]:h-11 max-sm:[&_[data-slot=toggle]]:min-h-11";

/** Adding, editing and importing an environment's MCP servers, which every agent there gets. */
export function useMcpServerDialog(options: {
  readonly environmentId: EnvironmentId;
  /** Kept for callers written before the form read the servers from settings. */
  readonly names?: ReadonlySet<string>;
  /** After a server is added, by hand or from an agent's config. */
  readonly onAdded?: (name: string, config: McpServerConfig) => void;
}) {
  const [session, setSession] = useState<{
    readonly mode: McpServerFormMode;
    readonly id: number;
  } | null>(null);
  // Never reset, so a save that finishes late can't match a dialog opened after it.
  const sessions = useRef(0);
  const open = (mode: McpServerFormMode) => setSession({ mode, id: ++sessions.current });
  const dialog = (
    <Dialog
      open={session !== null}
      onOpenChange={(next) => {
        if (!next) setSession(null);
      }}
    >
      <DialogPopup>
        {session === null ? null : (
          <McpServerForm
            key={session.id}
            mode={session.mode}
            environmentId={options.environmentId}
            {...(options.onAdded === undefined ? {} : { onAdded: options.onAdded })}
            // A save that finishes after this dialog was replaced leaves the new one open.
            onClose={() => setSession((current) => (current?.id === session.id ? null : current))}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
  return {
    add: () => open({ kind: "add" }),
    edit: (name: string, config: McpServerConfig, projectId?: ProjectId) =>
      open({ kind: "edit", name, config, projectId }),
    importServer: (server: AgentMcpServer, name: string) => open({ kind: "import", name, server }),
    dialog,
  };
}

function McpServerForm({
  mode,
  environmentId,
  onAdded,
  onClose,
}: {
  readonly mode: McpServerFormMode;
  readonly environmentId: EnvironmentId;
  readonly onAdded?: (name: string, config: McpServerConfig) => void;
  readonly onClose: () => void;
}) {
  const { t } = useTranslation();
  const formId = useId();
  const save = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const signOut = useAtomCommand(serverEnvironment.mcpGatewaySignOut, { reportFailure: false });
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const names = new Set(Object.keys(siblingServers(settings, mode)));
  const [draft, setDraft] = useState(() => initialDraft(mode, settings));
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const taken = takenServerNames(mode, names);
  // Another client or an agent can remove the server while this is open, and saving would add it
  // back. Once gone it stays gone, so a replacement with the same name is never overwritten.
  const [removed, setRemoved] = useState(false);
  if (!removed && mode.kind === "edit" && !names.has(mode.name)) setRemoved(true);
  const problem = attempted ? draftProblem(draft, taken) : undefined;

  const update = (patch: Partial<McpServerDraft>) =>
    setDraft((current) => ({ ...current, ...patch }));
  const updateVariable = (id: number, patch: Partial<McpVariableDraft>) =>
    update({
      variables: draft.variables.map((variable) =>
        variable.id === id ? { ...variable, ...patch } : variable,
      ),
    });

  const submit = async () => {
    setAttempted(true);
    if (removed || draftProblem(draft, taken) !== undefined) return;
    setSaving(true);
    setFailure(null);
    const { name, config, result } = await saveServerDraft(mode, draft, {
      signOut: (input) => signOut({ environmentId, input }),
      save: (patch) => save({ environmentId, input: { patch } }),
      hasServer: (server) =>
        Object.hasOwn(
          siblingServers(
            appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId)),
            mode,
          ),
          server,
        ),
      canSetStartup: false,
    });
    setSaving(false);
    if (result === null) {
      setRemoved(true);
      return;
    }
    if (result._tag === "Failure") {
      setFailure(formatEnvironmentQueryError(result.cause));
      return;
    }
    onClose();
    if (mode.kind !== "edit") onAdded?.(name, config);
    toastManager.add({
      type: "success",
      title:
        mode.kind === "edit"
          ? t("Saved {server}", { server: name })
          : t("Added {server}", { server: name }),
    });
  };

  const http = draft.kind === "http";
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {mode.kind === "add"
            ? t("Add an MCP server")
            : mode.kind === "edit"
              ? t("Edit {server}", { server: mode.name })
              : t("Add {server} to Cox", { server: mode.name })}
        </DialogTitle>
        <DialogDescription>
          {mode.kind === "import" ? (
            <>{t("Every agent gets it from Cox. The agent's own config stays as it is.")}</>
          ) : (
            <>
              {t(mode.kind === "edit" && mode.projectId ? PROJECT_AGENTS_NOTE : EVERY_AGENT_NOTE)}
            </>
          )}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <form
          id={formId}
          className="grid gap-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <Field label={<>{t("Name")}</>} problem={problem?.field === "name" ? problem : undefined}>
            <Input
              value={draft.name}
              disabled={mode.kind === "edit"}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={problem?.field === "name"}
              onChange={(event) => update({ name: event.target.value })}
            />
          </Field>
          {mode.kind === "add" ? (
            <div className={TOUCH_TOGGLE_CLASS}>
              <ToggleGroup
                aria-label={t("How Cox reaches it")}
                value={[draft.kind]}
                onValueChange={(values) => {
                  const kind = values[0];
                  if (kind === "stdio" || kind === "http") update({ kind });
                }}
              >
                <ToggleGroupItem value="stdio">
                  <>{t("Command")}</>
                </ToggleGroupItem>
                <ToggleGroupItem value="http">
                  <>{t("URL")}</>
                </ToggleGroupItem>
              </ToggleGroup>
            </div>
          ) : null}
          {http ? (
            <Field label={<>{t("URL")}</>} problem={problem?.field === "url" ? problem : undefined}>
              <Input
                value={draft.url}
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                placeholder="https://"
                aria-invalid={problem?.field === "url"}
                onChange={(event) => update({ url: event.target.value })}
              />
            </Field>
          ) : (
            <>
              <Field
                label={<>{t("Command")}</>}
                problem={problem?.field === "command" ? problem : undefined}
              >
                <Input
                  dir="ltr"
                  value={draft.command}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="npx"
                  aria-invalid={problem?.field === "command"}
                  onChange={(event) => update({ command: event.target.value })}
                />
              </Field>
              <ArgumentRows rows={draft.args} onChange={(args) => update({ args })}>
                {({ title, description, addButton, list }) => (
                  <div className="grid gap-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Label render={<span />} className="grow basis-0">
                        {title}
                      </Label>
                      {addButton}
                    </div>
                    {list}
                    <p className="text-xs text-muted-foreground">{description}</p>
                  </div>
                )}
              </ArgumentRows>
            </>
          )}
          <div className="grid gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label render={<span />} className="grow basis-0">
                {http ? <>{t("Headers")}</> : <>{t("Environment variables")}</>}
              </Label>
              <Button
                type="button"
                size="sm-touch"
                variant="outline"
                onClick={() => update({ variables: [...draft.variables, newVariableDraft()] })}
              >
                <PlusIcon aria-hidden />
                {http ? <>{t("Add header")}</> : <>{t("Add variable")}</>}
              </Button>
            </div>
            {draft.variables.map((variable) => (
              <VariableRow
                key={variable.id}
                variable={variable}
                http={http}
                problem={
                  problem?.field === "variable" && problem.id === variable.id ? problem : undefined
                }
                onChange={(patch) => updateVariable(variable.id, patch)}
                onRemove={() =>
                  update({ variables: draft.variables.filter(({ id }) => id !== variable.id) })
                }
              />
            ))}
            <p className="text-xs text-muted-foreground">
              <>
                {t(
                  "Write ${NAME} to read a value from the environment's variables instead of saving it here.",
                )}
              </>
            </p>
          </div>
          {http ? (
            <div className="grid gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label render={<span />}>
                  <>{t("Client registration")}</>
                </Label>
                <div className={TOUCH_TOGGLE_CLASS}>
                  <ToggleGroup
                    aria-label={t("Client registration")}
                    value={[draft.oauth.manual ? "manual" : "automatic"]}
                    onValueChange={(values) => {
                      const choice = values[0];
                      if (choice === "automatic" || choice === "manual") {
                        update({ oauth: { ...draft.oauth, manual: choice === "manual" } });
                      }
                    }}
                  >
                    <ToggleGroupItem value="automatic">
                      <>{t("Automatic")}</>
                    </ToggleGroupItem>
                    <ToggleGroupItem value="manual">
                      <>{t("Manual")}</>
                    </ToggleGroupItem>
                  </ToggleGroup>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                {draft.oauth.manual ? (
                  <>
                    {t(
                      "Use a client you registered with the server, for servers such as Google's that don't let Cox register one.",
                    )}
                  </>
                ) : (
                  <>
                    {t(
                      "Cox registers a client itself when the server signs in with OAuth and allows it.",
                    )}
                  </>
                )}
              </p>
              {draft.oauth.manual ? (
                <>
                  <Field
                    label={<>{t("Client ID")}</>}
                    problem={problem?.field === "clientId" ? problem : undefined}
                  >
                    <Input
                      value={draft.oauth.clientId}
                      autoComplete="off"
                      spellCheck={false}
                      aria-invalid={problem?.field === "clientId"}
                      onChange={(event) =>
                        update({ oauth: { ...draft.oauth, clientId: event.target.value } })
                      }
                    />
                  </Field>
                  <Field label={<>{t("Client secret")}</>}>
                    <Input
                      type="password"
                      value={draft.oauth.clientSecret}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={
                        draft.oauth.secretSaved
                          ? t("Saved. Type to replace it.")
                          : t("Only if the client has one")
                      }
                      onChange={(event) =>
                        update({ oauth: { ...draft.oauth, clientSecret: event.target.value } })
                      }
                    />
                  </Field>
                  <Field
                    label={<>{t("Issuer, if not the server's own")}</>}
                    problem={problem?.field === "issuer" ? problem : undefined}
                  >
                    <Input
                      value={draft.oauth.issuer}
                      inputMode="url"
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="https://"
                      aria-invalid={problem?.field === "issuer"}
                      onChange={(event) =>
                        update({ oauth: { ...draft.oauth, issuer: event.target.value } })
                      }
                    />
                  </Field>
                  <Field
                    label={<>{t("Token endpoint, if not on the issuer's address")}</>}
                    problem={problem?.field === "tokenEndpoint" ? problem : undefined}
                  >
                    <Input
                      value={draft.oauth.tokenEndpoint}
                      inputMode="url"
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="https://"
                      aria-invalid={problem?.field === "tokenEndpoint"}
                      onChange={(event) =>
                        update({ oauth: { ...draft.oauth, tokenEndpoint: event.target.value } })
                      }
                    />
                  </Field>
                </>
              ) : null}
            </div>
          ) : null}
          {mode.kind === "import" && mode.server.dropped.length > 0 ? (
            <p className="text-xs text-muted-foreground">
              <>
                {t("Cox doesn't keep these settings: {settings}.", {
                  settings: mode.server.dropped.join(", "),
                })}
              </>
            </p>
          ) : null}
          {removed ? (
            <p role="alert" className="text-sm text-destructive-foreground">
              {t("This MCP server no longer exists.")}
            </p>
          ) : null}
          {failure !== null ? (
            <p role="alert" className="text-sm text-destructive-foreground">
              {failure}
            </p>
          ) : null}
        </form>
      </DialogPanel>
      <DialogFooter variant="bare">
        <Button size="touch" variant="outline" onClick={onClose}>
          <>{t("Cancel")}</>
        </Button>
        <Button
          size="touch"
          type="submit"
          form={formId}
          disabled={saving || removed}
          aria-busy={saving}
        >
          {mode.kind === "edit" ? <>{t("Save")}</> : <>{t("Add server")}</>}
        </Button>
      </DialogFooter>
    </>
  );
}

function Field({
  label,
  problem,
  children,
}: {
  readonly label: React.ReactNode;
  readonly problem?: McpServerDraftProblem | undefined;
  readonly children: React.ReactNode;
}) {
  return (
    <label className={cn("grid gap-1.5 text-sm", TOUCH_INPUT_CLASS)}>
      <span className="font-medium">{label}</span>
      {children}
      {problem === undefined ? null : <ProblemText problem={problem} />}
    </label>
  );
}

function ProblemText({ problem }: { readonly problem: McpServerDraftProblem }) {
  const { t } = useTranslation();
  return (
    <span role="alert" className="text-xs text-destructive-foreground">
      {t(draftProblemCopy(problem))}
    </span>
  );
}

function VariableRow({
  variable,
  http,
  problem,
  onChange,
  onRemove,
}: {
  readonly variable: McpVariableDraft;
  readonly http: boolean;
  readonly problem: McpServerDraftProblem | undefined;
  readonly onChange: (patch: Partial<McpVariableDraft>) => void;
  readonly onRemove: () => void;
}) {
  const { t } = useTranslation();
  const saved = keepsSavedValue(variable);
  return (
    <div className={cn("grid gap-1", TOUCH_INPUT_CLASS)}>
      <div className="flex min-w-0 flex-wrap items-center gap-2 sm:flex-nowrap">
        <div className="sm:w-44 sm:shrink-0">
          <Input
            size="sm"
            value={variable.name}
            autoComplete="off"
            spellCheck={false}
            // oxlint-disable-next-line t3code/no-untranslated-copy -- example names, which stay English
            placeholder={http ? "Authorization" : "API_KEY"}
            aria-label={http ? t("Header name") : t("Variable name")}
            aria-invalid={problem?.reason === "name" || problem?.reason === "duplicate"}
            onChange={(event) => onChange({ name: event.target.value })}
          />
        </div>
        <div className="min-w-0 flex-1">
          <Input
            dir="ltr"
            size="sm"
            type={variable.sensitive ? "password" : "text"}
            value={variable.value}
            autoComplete="off"
            spellCheck={false}
            placeholder={saved ? t("Saved. Type to replace it.") : t("Value")}
            aria-label={
              variable.name.trim()
                ? http
                  ? t("Value of header {name}", { name: variable.name })
                  : t("Value of {name}", { name: variable.name })
                : t("Value")
            }
            aria-invalid={problem?.reason === "value"}
            onChange={(event) => onChange({ value: event.target.value })}
          />
        </div>
        <label className="flex shrink-0 cursor-pointer items-center gap-2 text-sm max-sm:min-h-11 max-sm:min-w-11">
          <Checkbox
            checked={variable.sensitive}
            // A saved secret becomes plain text only once its value is typed again.
            disabled={saved}
            onCheckedChange={(checked) => onChange({ sensitive: checked })}
          />
          <>{t("Secret")}</>
        </label>
        <span className="inline-flex shrink-0 max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11">
          <Button
            type="button"
            size="icon-sm"
            variant="ghost-destructive"
            aria-label={
              variable.name.trim()
                ? t("Remove {name}", { name: variable.name })
                : http
                  ? t("Remove header")
                  : t("Remove variable")
            }
            onClick={onRemove}
          >
            <XIcon aria-hidden />
          </Button>
        </span>
      </div>
      {problem === undefined ? null : <ProblemText problem={problem} />}
    </div>
  );
}

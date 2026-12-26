import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { translateCurrent, useTranslation } from "../../i18n";
import { ACP_REGISTRY_MAX_AGENTS, AuthProvidersManageScope } from "@t3tools/contracts";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  AcpRegistryPrepareResult,
  AcpRegistrySearchAgent,
  EnvironmentId,
  ProviderInstanceConfig,
} from "@t3tools/contracts";
import { ChevronDownIcon, ExternalLinkIcon, SearchIcon } from "lucide-react";
import { type FormEvent, type Ref, useState } from "react";

import { useDeadlinePassed } from "../../hooks/useDeadline";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertAction, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";

import { isConfiguredAcpRegistryAgent } from "./AddProviderInstanceDialog.logic";
import { ProviderDriverKind } from "@t3tools/contracts";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { providerClients } from "./providerDriverMeta";

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message.trim()
    ? error.message
    : translateCurrent("The agent could not be downloaded. Try again.");
}

const ACP_REGISTRY_SEARCH_DEBOUNCE_MS = 300;
const FIRST_CLASS_REGISTRY_AGENT_IDS = new Set(
  providerClients.definitions.flatMap((definition) => definition.acpRegistryAgentIds ?? []),
);

function applyAcpRegistryPrepareResult(
  agent: AcpRegistrySearchAgent,
  prepared: AcpRegistryPrepareResult,
): AcpRegistrySearchAgent {
  return {
    ...agent,
    id: prepared.agentId,
    version: prepared.version,
    distribution: prepared.distribution,
  };
}

const ACP_REGISTRY_QUERY_LIMIT = 120;

/**
 * Registry search and agent preparation. Owned by the dialog, which needs the
 * loading and preparing state for its layout and navigation, and rendered by
 * AcpRegistrySearchStep. Pass `enabled: false` while the step is hidden so the
 * search is not kept subscribed.
 */
export function useAcpRegistrySearch(environmentId: EnvironmentId, enabled: boolean) {
  const [input, setInput] = useState<{
    readonly text: string;
    readonly submitted: string;
    readonly typedAt: number | null;
  }>({ text: "", submitted: "", typedAt: null });
  const typingSettled = useDeadlinePassed(
    input.typedAt === null ? null : input.typedAt + ACP_REGISTRY_SEARCH_DEBOUNCE_MS,
  );
  const submittedQuery = typingSettled ? input.text.trim() : input.submitted;
  const [preparingId, setPreparingId] = useState<string | null>(null);
  const [prepareError, setPrepareError] = useState<{
    readonly agentId: string;
    readonly message: string;
  } | null>(null);
  const search = useEnvironmentQuery(
    enabled
      ? serverEnvironment.searchAcpRegistry({
          environmentId,
          input: submittedQuery
            ? { query: submittedQuery }
            : { query: "", limit: ACP_REGISTRY_MAX_AGENTS },
        })
      : null,
  );
  const prepareAgent = useAtomCommand(serverEnvironment.prepareAcpRegistryAgent, {
    reportFailure: false,
  });

  return {
    query: input.text,
    search,
    preparingId,
    prepareError,
    type: (text: string) => {
      setPrepareError(null);
      setInput({
        text: text.slice(0, ACP_REGISTRY_QUERY_LIMIT),
        submitted: submittedQuery,
        typedAt: Date.now(),
      });
    },
    submit: () => {
      const trimmed = input.text.trim();
      setPrepareError(null);
      setInput({ text: trimmed, submitted: trimmed, typedAt: null });
      if (trimmed === submittedQuery) search.refresh();
    },
    prepare: async (
      agent: AcpRegistrySearchAgent,
      onPrepared: (agent: AcpRegistrySearchAgent) => void,
    ) => {
      if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
      setPrepareError(null);
      setPreparingId(agent.id);
      const result = await prepareAgent({ environmentId, input: { agentId: agent.id } });
      setPreparingId(null);
      if (result._tag === "Success") {
        onPrepared(applyAcpRegistryPrepareResult(agent, result.value));
        return;
      }
      if (!isAtomCommandInterrupted(result)) {
        setPrepareError({
          agentId: agent.id,
          message: errorMessage(squashAtomCommandFailure(result)),
        });
      }
    },
  };
}

export type AcpRegistrySearch = ReturnType<typeof useAcpRegistrySearch>;

interface AcpRegistrySearchStepProps {
  readonly environmentId: EnvironmentId;
  readonly registry: AcpRegistrySearch;
  readonly providerInstances: Readonly<Record<string, ProviderInstanceConfig>>;
  readonly onPrepared: (agent: AcpRegistrySearchAgent) => void;
  readonly onManualConfiguration: () => void;
  readonly onLocalConfiguration?: () => void;
  readonly searchInputRef?: Ref<HTMLInputElement>;
}

export function AcpRegistrySearchStep({
  environmentId,
  registry,
  providerInstances,
  onPrepared,
  onManualConfiguration,
  onLocalConfiguration,
  searchInputRef,
}: AcpRegistrySearchStepProps) {
  const { t } = useTranslation();
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const { query, search, preparingId, prepareError } = registry;

  const handleSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    registry.submit();
  };

  const handlePrepare = (agent: AcpRegistrySearchAgent) => {
    void registry.prepare(agent, onPrepared);
  };

  const results =
    search.data?.agents.filter((agent) => !FIRST_CLASS_REGISTRY_AGENT_IDS.has(agent.id)) ?? null;
  const isInitialSearch = search.isPending && results === null;
  const isRefreshing = search.isPending && results !== null;
  const resultCount = results?.length ?? 0;

  return (
    <section className="grid gap-3" aria-labelledby="acp-registry-search-heading">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-medium text-foreground" id="acp-registry-search-heading">
            {t("More agents")}
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t("Agents from the ACP Registry, an open list of coding agents.")}
          </p>
        </div>
        <Menu>
          <MenuTrigger
            render={<Button size="sm" variant="outline" disabled={preparingId !== null} />}
          >
            {t("Set up manually")}
            <ChevronDownIcon aria-hidden />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={onLocalConfiguration}>{t("Run a local command")}</MenuItem>
            <MenuItem onClick={onManualConfiguration}>{t("Enter a registry ID")}</MenuItem>
          </MenuPopup>
        </Menu>
      </div>

      <form onSubmit={handleSearch}>
        <InputGroup>
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          {/* Native search inputs clear on Escape even during IME composition. */}
          <InputGroupInput
            ref={searchInputRef}
            aria-label={t("Search ACP Registry")}
            enterKeyHint="search"
            disabled={preparingId !== null}
            onChange={(event) => registry.type(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.defaultPrevented) return;
              if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
              const composing = event.nativeEvent.isComposing || event.keyCode === 229;
              if (!composing && !query && !event.repeat) return;
              event.stopPropagation();
              if (composing) return;
              event.preventDefault();
              if (query) registry.type("");
            }}
            maxLength={ACP_REGISTRY_QUERY_LIMIT}
            placeholder={t("Search agents…")}
            size="sm"
            role="searchbox"
            type="text"
            value={query}
          />
        </InputGroup>
      </form>

      <div className="sr-only" role="status">
        {isInitialSearch
          ? t("Searching the ACP Registry.")
          : isRefreshing
            ? t("Refreshing ACP Registry results.")
            : results
              ? t("{count} compatible {kind} found.", {
                  count: resultCount,
                  kind: resultCount === 1 ? "agent" : "agents",
                })
              : ""}
      </div>

      {search.error ? (
        <Alert variant="error" role="status" aria-live="polite">
          <AlertDescription>{search.error}</AlertDescription>
          <AlertAction>
            <Button
              size="xs"
              variant="outline"
              disabled={search.isPending}
              onClick={search.refresh}
            >
              {t("Try again")}
            </Button>
          </AlertAction>
        </Alert>
      ) : null}

      {isInitialSearch ? (
        <div className="flex min-h-28 items-center justify-center gap-2 text-sm text-muted-foreground">
          <Spinner aria-hidden size="sm" />
          {t("Loading agents…")}
        </div>
      ) : null}

      {results ? (
        results.length === 0 ? (
          <div className="flex min-h-28 flex-col items-center justify-center rounded-2xl border border-dashed px-4 text-center">
            <p className="text-sm font-medium">{t("No compatible agents found")}</p>
            <p className="mt-1 text-xs text-muted-foreground">{t("Try a broader search.")}</p>
          </div>
        ) : (
          <div>
            {results.map((agent) => (
              <AcpRegistryAgentRow
                agent={agent}
                alreadyAdded={isConfiguredAcpRegistryAgent(providerInstances, agent.id)}
                canAdd={canManageProviders && preparingId === null}
                error={prepareError?.agentId === agent.id ? prepareError.message : null}
                isPreparing={preparingId === agent.id}
                key={agent.id}
                onChoose={handlePrepare}
              />
            ))}
          </div>
        )
      ) : null}
    </section>
  );
}

function AcpRegistryAgentRow({
  agent,
  alreadyAdded,
  canAdd,
  error,
  isPreparing,
  onChoose,
}: {
  readonly agent: AcpRegistrySearchAgent;
  readonly alreadyAdded: boolean;
  readonly canAdd: boolean;
  readonly error: string | null;
  readonly isPreparing: boolean;
  readonly onChoose: (agent: AcpRegistrySearchAgent) => void;
}) {
  const { t } = useTranslation();
  const progressLabel = agent.distribution === "binary" ? t("Downloading…") : t("Preparing…");
  const aboutUrl = agent.website || agent.repository;
  return (
    <article className="min-w-0 py-2.5">
      <div className="flex min-w-0 items-center justify-between gap-3">
        <div className="grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3">
          <ProviderInstanceIcon
            driverKind={ProviderDriverKind.make("acpRegistry")}
            displayName={agent.name}
            acpRegistryAgentId={agent.id}
            acpRegistryIconUrl={agent.icon ?? undefined}
            iconClassName="size-6 rounded-md text-muted-foreground"
          />
          <h4 dir="auto" className="min-w-0 truncate text-sm font-medium text-foreground">
            {agent.name}
          </h4>
          {agent.description ? (
            <p dir="auto" className="col-start-2 mt-0.5 truncate text-xs text-muted-foreground">
              {agent.description}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {aboutUrl ? (
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost-muted"
                  aria-label={t("About {name}", { name: agent.name })}
                  render={<a href={aboutUrl} target="_blank" rel="noreferrer" />}
                >
                  <ExternalLinkIcon />
                </Button>
              }
              label={t("About {name}", { name: agent.name })}
            />
          ) : null}
          {alreadyAdded ? (
            <span className="px-2 text-xs text-muted-foreground">{t("Added")}</span>
          ) : (
            <Button
              aria-label={
                isPreparing
                  ? agent.distribution === "binary"
                    ? t("Downloading {name}", { name: agent.name })
                    : t("Preparing {name}", { name: agent.name })
                  : t("Choose {name}", { name: agent.name })
              }
              disabled={!canAdd}
              onClick={() => onChoose(agent)}
              size="sm"
              variant="outline"
            >
              {isPreparing ? (
                <>
                  <Spinner aria-hidden />
                  {progressLabel}
                </>
              ) : (
                t("Choose")
              )}
            </Button>
          )}
        </div>
      </div>
      {error ? (
        <p role="alert" className="mt-1 ps-9 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </article>
  );
}

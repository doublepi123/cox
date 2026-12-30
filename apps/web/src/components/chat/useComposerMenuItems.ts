import { projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import {
  legacyThreadPullRequestKey,
  threadPullRequestKeyOf,
} from "@t3tools/client-runtime/thread-pull-requests";
import {
  matchComposerProjectItems,
  matchComposerThreadItems,
} from "@t3tools/client-runtime/composerThreadItems";
import {
  composerSearchQuery,
  settleComposerSearch,
} from "@t3tools/client-runtime/composer-editor/trigger-continuation";
import { translateCurrent, useTranslation } from "../../i18n";

import { useState } from "react";
import type {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  PullRequestListInput,
  ProviderInstanceId,
  ServerProvider,
  ServerProviderSlashCommand,
  ServerProviderSlashCommandSubcommand,
  ThreadId,
  ThreadPullRequestLink,
} from "@t3tools/contracts";
import {
  composerPullRequestsFromLinks,
  filterComposerPullRequestMatches,
  withLinkedComposerPullRequestsFirst,
} from "@t3tools/shared/composerPullRequestMatches";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";
import { matchesPullRequestQuery } from "@t3tools/shared/pullRequestComposerTrigger";

import type { ComposerTrigger } from "../../composer-logic";
import type { DraftId } from "../../composerDraftStore";
import { basenameOfPath } from "../../pierre-icons";
import {
  dedupeSlashMenuItems,
  getProviderSkillsForSlashMenu,
  getProviderSlashCommandsForSlashMenu,
} from "@t3tools/client-runtime/providerSkills";
import { searchProviderSkills } from "../../providerSkillSearch";
import { useProjects, useThreadShells } from "~/state/entities";

import {
  pullRequestEnvironment,
  usePullRequestList,
  type EnvironmentQueryTarget,
} from "~/state/pullRequests";
import { useEnvironmentQuery, useEnvironmentQueryData } from "~/state/query";
import { projectKnowledgeQuery } from "../knowledge/useProjectKnowledge";
import { teamMenuItems } from "./teamChat.logic";
import { useComposerPathSearch, useDebouncedValue, useThreadSearch } from "~/state/queries";
import { rankPullRequestMatches } from "../pullRequest/pullRequestList.logic";
import type { ComposerCommandItem } from "./ComposerCommandMenu";
import { matchComposerModelItems } from "./composerModelMentions";
import type { ModelEsque } from "./providerIconUtils";
import type { ProviderInstanceEntry } from "../../providerInstances";
import {
  searchSlashCommandItems,
  slashCommandItemsForPromptPosition,
} from "./composerSlashCommandSearch";

const COMPOSER_PULL_REQUEST_LIST_LIMIT = 99;
const COMPOSER_PULL_REQUEST_RESULT_LIMIT = 12;
const EMPTY_PULL_REQUEST_LIST_TARGETS: ReadonlyArray<EnvironmentQueryTarget<PullRequestListInput>> =
  [];

function providerSlashCommandDescription(command: ServerProviderSlashCommand): string {
  const description = command.description ?? translateCurrent("Run provider command");
  const hint = command.input?.hint;
  return hint === undefined || command.description === undefined
    ? (command.description ?? hint ?? translateCurrent("Run provider command"))
    : `${description} · ${hint}`;
}

function providerSubcommandDescription(
  parent: ServerProviderSlashCommand,
  subcommand: ServerProviderSlashCommandSubcommand,
): string {
  const details = [subcommand.description, subcommand.usage].filter(
    (part): part is string => part !== undefined && part.length > 0,
  );
  return details.length > 0 ? details.join(" · ") : providerSlashCommandDescription(parent);
}

function isProviderSlashCommandVisible(
  command: ServerProviderSlashCommand,
  availability: {
    readonly compactSlashCommandAvailable: boolean;
    readonly freshSessionAvailable: boolean;
    readonly sideChatAvailable: boolean;
    readonly computerTaskAvailable: boolean;
  },
): boolean {
  return (
    (command.name !== "compact" || availability.compactSlashCommandAvailable) &&
    command.name !== "fork" &&
    (command.name !== "clear" || !availability.freshSessionAvailable) &&
    (command.name !== "computer" ||
      !availability.sideChatAvailable ||
      !availability.computerTaskAvailable)
  );
}

/** Builds the @, /, $ and # suggestion lists, running the searches each trigger needs. */
export function useComposerMenuItems({
  composerTrigger,
  dispatchProjectId,
  environmentId,

  gitCwd,
  activeThreadId,
  pullRequestProjectId,
  pullRequestRepository,
  threadPullRequests,
  planModeUiEnabled,
  sideChatAvailable,
  computerTaskAvailable,
  sideChatDisabledReason,
  freshSessionAvailable,
  forkAvailable,
  secretAvailable,
  compactSlashCommandAvailable,
  slashCommandAtPromptStart,
  selectedProvider,
  selectedProviderSkills,
  selectedProviderSlashCommands,
  showSkillsInSlashMenu,
  modelMentions,
}: {
  readonly composerTrigger: ComposerTrigger | null;
  readonly dispatchProjectId?: ProjectId | null;
  readonly environmentId: EnvironmentId;

  readonly gitCwd: string | null;
  readonly activeThreadId: ThreadId | null;
  readonly pullRequestProjectId: ProjectId | null;
  readonly pullRequestRepository: string | null;
  readonly threadPullRequests: ReadonlyArray<ThreadPullRequestLink> | undefined;
  readonly planModeUiEnabled: boolean;
  readonly sideChatAvailable: boolean;
  readonly computerTaskAvailable: boolean;
  readonly sideChatDisabledReason: string | null;
  readonly freshSessionAvailable: boolean;
  readonly forkAvailable: boolean;
  readonly secretAvailable?: boolean;
  readonly compactSlashCommandAvailable: boolean;
  readonly slashCommandAtPromptStart: boolean;
  readonly selectedProvider: ProviderDriverKind;
  readonly selectedProviderSkills: ServerProvider["skills"];
  readonly selectedProviderSlashCommands: ServerProvider["slashCommands"];
  readonly showSkillsInSlashMenu: boolean;
  readonly questionAttachmentTarget: DraftId | null;
  readonly modelMentions?: {
    readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
    readonly modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  };
}) {
  const { t, language } = useTranslation();
  const directory = useEnvironmentQueryData(
    dispatchProjectId && composerTrigger?.kind === "path"
      ? projectKnowledgeQuery(environmentId, dispatchProjectId)
      : null,
  );
  // Thread mentions rank by recency as of when the composer mounted.
  const [now] = useState(() => Date.now());
  const composerTriggerKind = composerTrigger?.kind ?? null;
  const pathTriggerQuery =
    composerTrigger?.kind === "path" ? composerSearchQuery(composerTrigger) : "";
  const pullRequestTriggerQuery =
    composerTrigger?.kind === "pull-request" ? composerTrigger.query : "";
  const pullRequestTextQuery =
    composerTriggerKind === "pull-request" &&
    pullRequestTriggerQuery.length > 0 &&
    !/^\d+$/u.test(pullRequestTriggerQuery)
      ? pullRequestTriggerQuery
      : null;
  const debouncedPullRequestTextQuery = useDebouncedValue(pullRequestTextQuery, 180);
  const settledPullRequestTextQuery =
    pullRequestTextQuery === debouncedPullRequestTextQuery ? pullRequestTextQuery : null;
  const isPathTrigger = composerTriggerKind === "path";
  const environmentThreadShells = useThreadShells(isPathTrigger);
  const projects = useProjects();
  // Mounts older settled threads matching the mention, which shells may leave out.
  const { isPending: isThreadSearchPending } = useThreadSearch(
    isPathTrigger ? [environmentId] : [],
    pathTriggerQuery,
    { titlesOnly: true },
  );
  const workspaceEntries = useComposerPathSearch({
    environmentId,
    cwd: isPathTrigger ? gitCwd : null,
    query: isPathTrigger ? pathTriggerQuery : null,
  });

  const pullRequestListTargets =
    composerTriggerKind !== "pull-request" ||
    pullRequestProjectId === null ||
    (pullRequestTextQuery !== null && settledPullRequestTextQuery === null)
      ? EMPTY_PULL_REQUEST_LIST_TARGETS
      : [
          {
            environmentId,
            input: {
              state: "all" as const,
              projectId: pullRequestProjectId,
              limit: COMPOSER_PULL_REQUEST_LIST_LIMIT,
              ...(settledPullRequestTextQuery === null
                ? {}
                : { query: settledPullRequestTextQuery }),
            },
          },
        ];
  const pullRequestLookup = usePullRequestList(pullRequestListTargets);
  const pullRequestTriggerNumber = (() => {
    if (composerTrigger?.kind !== "pull-request" || composerTrigger.query.length === 0) {
      return null;
    }
    const number = Number(composerTrigger.query);
    return Number.isSafeInteger(number) && number > 0 ? number : null;
  })();
  const debouncedPullRequestNumber = useDebouncedValue(pullRequestTriggerNumber, 180);
  const settledPullRequestNumber =
    pullRequestTriggerNumber === debouncedPullRequestNumber ? pullRequestTriggerNumber : null;
  const recentHasExactPullRequest =
    settledPullRequestNumber !== null &&
    pullRequestLookup.data?.entries.some(
      (entry) =>
        entry.projectId === pullRequestProjectId &&
        entry.repository.trim().toLowerCase() === pullRequestRepository?.trim().toLowerCase() &&
        entry.number === settledPullRequestNumber,
    ) === true;
  const exactPullRequestLookup = useEnvironmentQuery(
    settledPullRequestNumber === null ||
      pullRequestProjectId === null ||
      pullRequestRepository === null ||
      recentHasExactPullRequest
      ? null
      : pullRequestEnvironment.detail({
          environmentId,
          input: {
            projectId: pullRequestProjectId,
            repository: pullRequestRepository,
            number: settledPullRequestNumber,
          },
        }),
  );

  const linkedPullRequests =
    pullRequestProjectId === null
      ? []
      : composerPullRequestsFromLinks(threadPullRequests ?? [], pullRequestProjectId);

  const results = ((): ComposerCommandItem[] => {
    if (!composerTrigger) return [];
    if (composerTrigger.kind === "path") {
      const dispatch = dispatchProjectId
        ? teamMenuItems(directory, pathTriggerQuery, language === "zh")
        : [];
      return [
        ...dispatch.filter((item) => !item.target),
        ...matchComposerThreadItems({
          shells: environmentThreadShells,
          environmentId,

          excludeThreadId: activeThreadId,
          query: pathTriggerQuery,
          now,
        }),
        ...matchComposerModelItems({
          instanceEntries: modelMentions?.instanceEntries ?? [],
          modelOptionsByInstance: modelMentions?.modelOptionsByInstance ?? new Map<never, never>(),
          query: pathTriggerQuery,
        }),
        ...dispatch.filter((item) => item.target),
        ...matchComposerProjectItems({ projects, environmentId, query: pathTriggerQuery }).map(
          (item) => ({
            ...item,
            pathKind: "directory" as const,
            searchTarget: { environmentId, cwd: gitCwd, query: pathTriggerQuery.trim() },
          }),
        ),
        ...workspaceEntries.entries.map((entry) => ({
          id: `path:${entry.kind}:${entry.path}`,
          type: "path" as const,
          path: projectPanelPath(entry.path),
          pathKind: entry.kind,
          searchTarget: workspaceEntries.searchedTarget,
          label: basenameOfPath(entry.path).normalize("NFC"),
          description: entry.path
            .slice(0, Math.max(0, entry.path.lastIndexOf("/")))
            .normalize("NFC"),
        })),
      ];
    }
    if (composerTrigger.kind === "slash-command") {
      const subcommandMatch = /^([^\s]+)\s$/u.exec(composerTrigger.query);
      if (subcommandMatch !== null) {
        const commandName = subcommandMatch[1]!.toLowerCase();
        const providerCommand = selectedProviderSlashCommands.find(
          (command) =>
            command.name.toLowerCase() === commandName ||
            (command.aliases ?? []).some((alias) => alias.toLowerCase() === commandName),
        );
        if (
          providerCommand === undefined ||
          providerCommand.subcommands === undefined ||
          providerCommand.subcommands.length === 0 ||
          !isProviderSlashCommandVisible(providerCommand, {
            compactSlashCommandAvailable,
            freshSessionAvailable,
            sideChatAvailable,
            computerTaskAvailable,
          })
        ) {
          return [];
        }
        return providerCommand.subcommands.map((subcommand) => ({
          id: `provider-slash-command:${selectedProvider}:${providerCommand.name}:${subcommand.name}`,
          type: "provider-slash-command" as const,
          provider: selectedProvider,
          command: {
            name: `${providerCommand.name} ${subcommand.name}`,
            ...(subcommand.description === undefined
              ? {}
              : { description: subcommand.description }),
            ...(subcommand.usage === undefined ? {} : { input: { hint: subcommand.usage } }),
          },
          label: `/${providerCommand.name} ${subcommand.name}`,
          description: providerSubcommandDescription(providerCommand, subcommand),
        }));
      }
      const builtInSlashCommandItems = [
        {
          id: "slash:model",
          type: "slash-command",
          command: "model",
          label: "/model",
          description: t("Switch response model for this thread"),
        },
        ...(secretAvailable
          ? ([
              {
                id: "slash:secret",
                type: "slash-command",
                command: "secret",
                label: "/secret",
                description: t("Add a secret"),
              },
            ] as const)
          : []),
        ...(planModeUiEnabled
          ? ([
              {
                id: "slash:plan",
                type: "slash-command",
                command: "plan",
                label: "/plan",
                description: t("Switch this thread into plan mode"),
              },
              {
                id: "slash:default",
                type: "slash-command",
                command: "default",
                label: "/default",
                description: t("Switch this thread back to normal build mode"),
              },
            ] as const)
          : []),
        ...(sideChatAvailable
          ? ([
              {
                id: "slash:side",
                type: "slash-command",
                command: "side",
                label: "/side",
                description: sideChatDisabledReason ?? t("Ask a side question in a new side chat"),
              },
              {
                id: "slash:btw",
                type: "slash-command",
                command: "btw",
                label: "/btw",
                description: sideChatDisabledReason ?? t("Same as /side"),
              },
            ] as const)
          : []),
        ...(sideChatAvailable && computerTaskAvailable
          ? ([
              {
                id: "slash:computer",
                type: "slash-command",
                command: "computer",
                label: "/computer",
                description:
                  sideChatDisabledReason ?? t("Run one computer step in an isolated side chat"),
              },
            ] as const)
          : []),
        ...(forkAvailable
          ? ([
              {
                id: "slash:fork",
                type: "slash-command",
                command: "fork",
                label: "/fork",
                description: t("Fork from the last response"),
              },
            ] as const)
          : []),
        ...(freshSessionAvailable
          ? ([
              {
                id: "slash:clear",
                type: "slash-command",
                command: "clear",
                label: "/clear",
                description: t("Start a fresh session; earlier messages stay visible"),
              },
            ] as const)
          : []),
      ] satisfies ReadonlyArray<Extract<ComposerCommandItem, { type: "slash-command" }>>;
      const slashMenuSkills = getProviderSkillsForSlashMenu(
        selectedProviderSkills,
        showSkillsInSlashMenu,
      );
      const providerSlashCommandItems = getProviderSlashCommandsForSlashMenu(
        selectedProviderSlashCommands,
        selectedProviderSkills,
        selectedProvider,
        showSkillsInSlashMenu,
      ).map((command) => ({
        id: `provider-slash-command:${selectedProvider}:${command.name}`,
        type: "provider-slash-command" as const,
        provider: selectedProvider,
        command,
        label: `/${command.name}`,
        description: providerSlashCommandDescription(command),
      }));
      const query = composerTrigger.query.trim().toLowerCase();
      const skillItems = slashMenuSkills.map((skill) => ({
        id: `skill:${selectedProvider}:${skill.name}`,
        type: "skill" as const,
        provider: selectedProvider,
        skill,
        label: `/skill:${skill.name}`,
        description:
          skill.shortDescription ??
          skill.description ??
          (skill.scope ? t("{scope} skill", { scope: skill.scope }) : ""),
      }));
      const visibleProviderSlashCommandItems = providerSlashCommandItems.filter((item) =>
        isProviderSlashCommandVisible(item.command, {
          compactSlashCommandAvailable,
          freshSessionAvailable,
          sideChatAvailable,
          computerTaskAvailable,
        }),
      );
      const slashCommandItems = slashCommandItemsForPromptPosition(
        [...builtInSlashCommandItems, ...visibleProviderSlashCommandItems, ...skillItems],
        slashCommandAtPromptStart,
      );
      return dedupeSlashMenuItems(searchSlashCommandItems(slashCommandItems, query));
    }
    if (composerTrigger.kind === "skill") {
      return searchProviderSkills(selectedProviderSkills, composerTrigger.query).map((skill) => ({
        id: `skill:${selectedProvider}:${skill.name}`,
        type: "skill" as const,
        provider: selectedProvider,
        skill,
        label: formatProviderSkillDisplayName(skill),
        description:
          skill.shortDescription ??
          skill.description ??
          (skill.scope ? t("{scope} skill", { scope: skill.scope }) : t("Run provider skill")),
      }));
    }
    if (
      composerTrigger.kind === "pull-request" &&
      pullRequestProjectId !== null &&
      pullRequestRepository !== null
    ) {
      const exactPullRequest =
        exactPullRequestLookup.data?.number === pullRequestTriggerNumber
          ? [
              {
                ...exactPullRequestLookup.data,
                // Only the host: the URL's full repository path would not match the project's selector.
                host: legacyThreadPullRequestKey(exactPullRequestLookup.data).host,
              },
            ]
          : [];
      const matches = /^\d*$/u.test(composerTrigger.query)
        ? filterComposerPullRequestMatches({
            keyOf: threadPullRequestKeyOf,
            entries: [...exactPullRequest, ...(pullRequestLookup.data?.entries ?? [])],
            linked: linkedPullRequests,
            projectId: pullRequestProjectId,
            repository: pullRequestRepository,
            query: composerTrigger.query,
            limit: COMPOSER_PULL_REQUEST_RESULT_LIMIT,
          })
        : withLinkedComposerPullRequestsFirst({
            keyOf: threadPullRequestKeyOf,
            matches: rankPullRequestMatches(
              (pullRequestLookup.data?.entries ?? []).filter((entry) => {
                if (
                  entry.projectId !== pullRequestProjectId ||
                  entry.repository.trim().toLowerCase() !==
                    pullRequestRepository.trim().toLowerCase()
                ) {
                  return false;
                }
                const provider = pullRequestLookup.data?.providers.find(
                  (candidate) => candidate.host === entry.host,
                );
                return (
                  provider?.searchesOnHost === true ||
                  matchesPullRequestQuery(entry, composerTrigger.query)
                );
              }),
              composerTrigger.query,
            ),
            linked: linkedPullRequests,
            query: composerTrigger.query,
            limit: COMPOSER_PULL_REQUEST_RESULT_LIMIT,
          });
      return matches.map((pullRequest) => ({
        id: `pull-request:${pullRequest.projectId}:${threadPullRequestKeyOf(pullRequest)}`,
        type: "pull-request",
        pullRequest: {
          number: pullRequest.number,
          title: pullRequest.title,
          url: pullRequest.url,
          headBranch: pullRequest.headBranch,
          baseBranch: pullRequest.baseBranch,
          state: pullRequest.state,
          isDraft: pullRequest.isDraft,
        },
        label: `#${pullRequest.number}`,
        description:
          pullRequest.repository.trim().toLowerCase() === pullRequestRepository.trim().toLowerCase()
            ? pullRequest.title
            : `${pullRequest.repository} · ${pullRequest.title}`,
      }));
    }
    return [];
  })();
  const { items, trigger: settledTrigger } = settleComposerSearch({
    trigger: composerTrigger,
    results,
    isPending: workspaceEntries.isPending || isThreadSearchPending,
  });
  const isLoading =
    (composerTriggerKind === "path" && workspaceEntries.isPending) ||
    (composerTriggerKind === "pull-request" &&
      pullRequestProjectId !== null &&
      pullRequestRepository !== null &&
      (pullRequestLookup.isPending ||
        pullRequestTextQuery !== debouncedPullRequestTextQuery ||
        pullRequestTriggerNumber !== debouncedPullRequestNumber ||
        exactPullRequestLookup.isPending));
  const emptyState = (() => {
    if (composerTriggerKind === "skill") {
      return t("No skills found. Try / to browse provider commands.");
    }
    if (composerTriggerKind === "pull-request") {
      if (pullRequestProjectId === null || pullRequestRepository === null) {
        return t("Pull requests are not available for this project.");
      }
      if (
        pullRequestLookup.error !== null ||
        pullRequestLookup.data?.errors.some((error) => error.projectId === pullRequestProjectId)
      ) {
        return t("Pull requests could not be read for this project.");
      }
      return composerTrigger?.query
        ? t("No pull request matches {query}.", { query: composerTrigger.query })
        : t("No pull requests found in this repository.");
    }
    return composerTriggerKind === "path"
      ? t("No matching files or folders.")
      : t("No matching command.");
  })();

  return { items, settledTrigger, isLoading, emptyState };
}

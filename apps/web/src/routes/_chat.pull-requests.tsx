import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import { createFileRoute } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import { createFileRoute } from "@tanstack/react-router";

import { type PullRequestListSort } from "../components/pullRequest/pullRequestListPreferences";
import { SORT_OPTIONS } from "../components/pullRequest/pullRequestListOptions";
import { type PullRequestsSearch } from "../components/pullRequest/usePullRequestListView";
import { PullRequestsPage } from "../components/pullRequest/PullRequestsPage";

const MAX_SEARCH_LABEL_CANDIDATES = 100;
const decodeEnvironmentId = Schema.decodeUnknownOption(EnvironmentId);
const decodeProjectId = Schema.decodeUnknownOption(ProjectId);

function searchString(value: unknown) {
  return typeof value === "string" ? sliceSearchText(value.trim()) || undefined : undefined;
}

function sliceSearchText(value: string) {
  return value.slice(0, splitsSurrogatePair(value, 200) ? 199 : 200);
}

function pullRequestSearchLabels(raw: unknown): PullRequestsSearch["labels"] {
  const values = (Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : []).slice(
    0,
    MAX_SEARCH_LABEL_CANDIDATES,
  );
  const labels: Array<string> = [];
  const seen = new Set<string>();
  for (const rawValue of values) {
    if (typeof rawValue !== "string") continue;
    const value = sliceSearchText(rawValue.trim());
    const key = value.toLowerCase();
    if (value.length === 0 || seen.has(key)) continue;
    labels.push(value);
    seen.add(key);
    if (labels.length === 10) break;
  }
  return labels.length === 0 ? undefined : labels;
}

export function validatePullRequestsSearch(raw: Record<string, unknown>): PullRequestsSearch {
  return {
    ...(typeof raw.selectedUrl === "string" ? { selectedUrl: raw.selectedUrl.slice(0, 4096) } : {}),
    involvement:
      raw.involvement === "reviewing" || raw.involvement === "authored" ? raw.involvement : "all",
    state:
      raw.state === "closed" || raw.state === "merged" || raw.state === "all" ? raw.state : "open",
    sort: SORT_OPTIONS.find((option) => option.value === raw.sort)?.value as
      | PullRequestListSort
      | undefined,
    repository: searchString(raw.repository),
    number:
      typeof raw.number === "number" && Number.isSafeInteger(raw.number) && raw.number > 0
        ? raw.number
        : undefined,
    projectId: Option.getOrUndefined(decodeProjectId(raw.projectId)),
    environmentId: Option.getOrUndefined(decodeEnvironmentId(raw.environmentId)),
    host: searchString(raw.host),
    selectedProjectId: Option.getOrUndefined(decodeProjectId(raw.selectedProjectId)),
    selectedHost: searchString(raw.selectedHost),
    selectedEnvironmentId: Option.getOrUndefined(decodeEnvironmentId(raw.selectedEnvironmentId)),
    q: typeof raw.q === "string" && raw.q ? sliceSearchText(raw.q) : undefined,
    draft: raw.draft === "only" || raw.draft === "hide" ? raw.draft : undefined,
    review:
      raw.review === "approved" ||
      raw.review === "changes-requested" ||
      raw.review === "review-required" ||
      raw.review === "none"
        ? raw.review
        : undefined,
    checks: raw.checks === "passing" || raw.checks === "failing" ? raw.checks : undefined,
    author:
      typeof raw.author === "string" && raw.author.trim()
        ? sliceSearchText(raw.author.trim())
        : undefined,
    labels: pullRequestSearchLabels(raw.labels),
  };
}

export const Route = createFileRoute("/_chat/pull-requests")({
  validateSearch: validatePullRequestsSearch,
  component: PullRequestsPage,
});

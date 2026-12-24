import type { EnvironmentId, WorkflowRun } from "@t3tools/contracts";
import { ArrowUpRightIcon, SearchIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useTranslation } from "../../i18n";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Spinner } from "../ui/spinner";
import { useWorkflowStudio } from "./useWorkflowStudio";

const STATUS_LABELS: Record<WorkflowRun["status"], string> = {
  running: "Running",
  waiting: "Waiting",
  paused: "Paused",
  completed: "Completed",
  stopped: "Stopped",
  skipped: "Skipped",
  cancelled: "Cancelled",
};

const STATUS_VARIANTS: Record<WorkflowRun["status"], "success" | "warning" | "info" | "secondary"> =
  {
    running: "info",
    waiting: "info",
    paused: "warning",
    completed: "success",
    stopped: "secondary",
    skipped: "secondary",
    cancelled: "secondary",
  };

const messageOf = (cause: unknown) =>
  cause instanceof Error && cause.message.trim().length > 0
    ? cause.message
    : typeof cause === "string" && cause.trim().length > 0
      ? cause
      : "The workflow search failed.";

/**
 * Compact deep search over workflow history: run titles, results, steps, logs and agent
 * messages. It asks the server only when submitted, shows every returned result, and opens the
 * picked run through the caller.
 */
export function WorkflowSearch({
  environmentId,
  onOpen,
}: {
  readonly environmentId: EnvironmentId;
  readonly onOpen: (runId: string) => void;
}) {
  const { t: gt, language } = useTranslation();
  const { allowed, call } = useWorkflowStudio(environmentId);
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [searched, setSearched] = useState<string | null>(null);
  const [runs, setRuns] = useState<ReadonlyArray<WorkflowRun> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);

  if (!allowed && open) setOpen(false);
  useEffect(
    () => () => {
      requestRef.current += 1;
    },
    [],
  );

  const search = async () => {
    const normalized = query.trim();
    if (!allowed || normalized === "" || loading) return;
    const request = requestRef.current + 1;
    requestRef.current = request;
    setLoading(true);
    setError(null);
    await call({ action: "search", query: normalized })
      .then((result) => {
        if (requestRef.current !== request) return;
        setRuns(result.runs ?? []);
        setSearched(normalized);
      })
      .catch((cause: unknown) => {
        if (requestRef.current !== request) return;
        setRuns(null);
        setSearched(normalized);
        setError(messageOf(cause));
      })
      .finally(() => {
        if (requestRef.current === request) setLoading(false);
      });
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            size="sm"
            variant="outline"
            disabled={!allowed}
            aria-label={gt("Search workflow runs")}
          />
        }
      >
        <SearchIcon />
        <span className="hidden sm:inline">{gt("Search runs")}</span>
      </PopoverTrigger>
      <PopoverPopup align="end" width="md" padding="compact" aria-label={gt("Workflow run search")}>
        <div className="flex flex-col gap-2">
          <form
            className="flex min-w-0 items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void search();
            }}
          >
            <div className="min-w-0 flex-1">
              <Input
                type="search"
                size="sm"
                autoFocus
                dir="auto"
                aria-label={gt("Search all workflow runs")}
                placeholder={gt("Titles, results, steps, logs…")}
                value={query}
                onChange={(event) => {
                  setQuery(event.currentTarget.value);
                  if (error !== null) setError(null);
                }}
              />
            </div>
            <Button type="submit" size="sm" disabled={!allowed || query.trim() === "" || loading}>
              {loading ? <Spinner size="sm" /> : <SearchIcon />}
              {gt("Search")}
            </Button>
          </form>

          {error !== null ? (
            <div role="alert" className="flex flex-col items-start gap-2 text-xs">
              <p className="font-medium text-destructive-foreground">
                {gt("Could not search workflow runs")}
              </p>
              <p className="break-words text-muted-foreground">{error}</p>
              <Button
                size="xs"
                variant="outline"
                disabled={loading || query.trim() === ""}
                onClick={() => void search()}
              >
                {gt("Try again")}
              </Button>
            </div>
          ) : loading ? (
            <p role="status" className="flex items-center gap-2 py-1 text-xs text-muted-foreground">
              <Spinner size="sm" tone="muted" />
              {gt("Searching runs…")}
            </p>
          ) : runs === null ? (
            <p className="text-xs text-muted-foreground">
              {gt(
                "Search run titles, results, steps, logs and agent messages. Workflow inputs are never searched.",
              )}
            </p>
          ) : runs.length === 0 ? (
            <p role="status" className="py-1 text-xs text-muted-foreground">
              {gt("No runs matched that search.")}
            </p>
          ) : (
            <>
              <p role="status" className="text-[11px] text-muted-foreground">
                {gt("{count} matching runs", { count: runs.length })}
                {searched === null ? "" : ` ${gt("Results for {query}", { query: searched })}`}
              </p>
              <ul aria-label={gt("Search results")} className="max-h-80 space-y-1 overflow-y-auto">
                {runs.map((run) => {
                  const title = run.title.trim() || run.workflow;
                  const age = formatRelativeTimeLabel(run.startedAt, nowMs, language);
                  return (
                    <li key={run.runId}>
                      <button
                        type="button"
                        onClick={() => {
                          setOpen(false);
                          onOpen(run.runId);
                        }}
                        className="flex w-full min-w-0 items-start gap-2 rounded-md border border-transparent px-2 py-1.5 text-start outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                      >
                        <span className="min-w-0 flex-1">
                          <span
                            dir="auto"
                            className="line-clamp-2 block break-words text-sm font-medium"
                          >
                            {title}
                          </span>
                          <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-muted-foreground">
                            <span dir="auto" className="min-w-0 truncate">
                              {run.workflow}
                            </span>
                            <span aria-hidden>·</span>
                            <time dateTime={run.startedAt} className="tabular-nums">
                              {age === "" ? run.startedAt : age}
                            </time>
                          </span>
                        </span>
                        <span className="mt-0.5 shrink-0">
                          <Badge size="sm" variant={STATUS_VARIANTS[run.status]}>
                            {gt(STATUS_LABELS[run.status])}
                          </Badge>
                        </span>
                        <ArrowUpRightIcon
                          aria-hidden
                          className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                        />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

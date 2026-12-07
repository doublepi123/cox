import { trimAsciiWhitespace, type EnvironmentId } from "@t3tools/contracts";
import type { AsyncResult } from "effect/reactivity";
import { ChevronDownIcon, GitBranchIcon } from "lucide-react";
import { useDeferredValue, useEffect, useEffectEvent, useState } from "react";

import { usePaginatedBranches } from "../state/queries";
import { useEnvironmentQuery, useEnvironmentQuerySelector } from "../state/query";
import { useAtomCommand } from "../state/use-atom-command";
import { vcsEnvironment } from "../state/vcs";
import { BranchPicker, BranchPickerRefItem } from "./BranchPicker";
import {
  resolveBranchTriggerLabel,
  sanitizeNewRefName,
  shouldIncludeBranchPickerItem,
} from "./BranchToolbar.logic";
import { MiddleTruncate } from "./ui/middle-truncate";
import { Button } from "./ui/button";
import { ComboboxTrigger } from "./ui/combobox";
import { useTranslation } from "../i18n";

const hasStatusSnapshot = (result: AsyncResult.AsyncResult<unknown, unknown>) =>
  result._tag !== "Initial";

export function WorktreeBaseBranchPicker({
  environmentId,
  cwd,
  value,
  onValueChange,
  startFromOrigin,
  onStartFromOriginChange,
  disabled = false,
  id,
}: {
  environmentId: EnvironmentId;
  cwd: string | null;
  value: string;
  onValueChange: (branch: string) => void;
  startFromOrigin: boolean;
  onStartFromOriginChange: (checked: boolean) => void;
  disabled?: boolean;
  id?: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  if (disabled && open) {
    setOpen(false);
    setQuery("");
  }
  const refreshLocalStatusForPicker = useAtomCommand(vcsEnvironment.refreshLocalStatusForPicker, {
    reportFailure: false,
  });
  const statusReady = useEnvironmentQuerySelector(
    open && cwd !== null ? vcsEnvironment.status({ environmentId, input: { cwd } }) : null,
    hasStatusSnapshot,
  );
  const reconcileRefs = useEffectEvent(() => {
    if (cwd !== null) void refreshLocalStatusForPicker({ environmentId, input: { cwd } });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the first status snapshot is the baseline for ref reconciliation
  useEffect(() => {
    if (statusReady) reconcileRefs();
  }, [statusReady]);
  const deferredQuery = useDeferredValue(trimAsciiWhitespace(query));
  const branches = usePaginatedBranches({
    environmentId,
    cwd,
    query: sanitizeNewRefName(deferredQuery),
  });
  const listedSelectedRef = value
    ? branches.refs.find((branch) => branch.name === value)
    : undefined;
  const selectedRefQuery = useEnvironmentQuery(
    cwd && value && startFromOrigin && listedSelectedRef === undefined
      ? vcsEnvironment.listRefs({
          environmentId,
          input: { cwd, query: value, limit: 10 },
        })
      : null,
  );
  const selectedRef =
    listedSelectedRef ?? selectedRefQuery.data?.refs.find((branch) => branch.name === value);
  const label = resolveBranchTriggerLabel({
    translate: t,
    activeWorktreePath: null,
    effectiveEnvMode: "worktree",
    resolvedActiveBranch: value || null,
    resolvedActiveBranchIsRemote: selectedRef ? selectedRef.isRemote === true : null,
    startFromOrigin,
  });
  const branchByName = new Map(branches.refs.map((branch) => [branch.name, branch]));
  const items = [...branchByName.keys()];
  const normalizedQuery = trimAsciiWhitespace(query).toLowerCase();
  const filteredItems = items.filter((itemValue) =>
    shouldIncludeBranchPickerItem({
      itemValue,
      normalizedQuery,
      createBranchItemValue: null,
      checkoutPullRequestItemValue: null,
    }),
  );
  const hasNextPage = branches.data?.nextCursor != null;
  const statusText =
    branches.error ??
    (branches.isLoadingFirstPage
      ? t("Loading refs...")
      : branches.isFetchingNextPage
        ? t("Loading more refs...")
        : hasNextPage
          ? t("Showing {count} of {total} refs", {
              count: branches.refs.length,
              total: branches.data?.totalCount ?? 0,
            })
          : null);
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setQuery("");
  };
  return (
    <BranchPicker
      items={items}
      filteredItems={filteredItems}
      value={value || null}
      query={query}
      onQueryChange={setQuery}
      open={open}
      onOpenChange={handleOpenChange}
      onSelectItem={(name) => {
        onValueChange(name);
        handleOpenChange(false);
      }}
      hasNextPage={hasNextPage}
      isFetchingNextPage={branches.isFetchingNextPage}
      onLoadNext={branches.loadNext}
      statusText={statusText}
      isLoadingRefs={branches.isLoadingFirstPage}
      originControl={{ checked: startFromOrigin, onCheckedChange: onStartFromOriginChange }}
      popupProps={{ align: "start", side: "bottom", className: "flex w-80 flex-col" }}
      renderItem={(name, index) => {
        const branch = branchByName.get(name);
        return branch ? (
          <BranchPickerRefItem
            branch={branch}
            projectCwd={cwd}
            index={index}
            onClick={() => {
              onValueChange(branch.name);
              handleOpenChange(false);
            }}
          />
        ) : null;
      }}
    >
      <div className="grid w-full">
        <ComboboxTrigger
          id={id}
          disabled={disabled || !cwd}
          render={<Button variant="outline" size="sm" />}
        >
          <GitBranchIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="flex-1 text-left">
            <MiddleTruncate value={label} />
          </span>
          <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
        </ComboboxTrigger>
      </div>
    </BranchPicker>
  );
}

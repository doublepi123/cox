import type { PullRequestInvolvement, PullRequestListState } from "@t3tools/contracts";
import {
  CalendarArrowDownIcon,
  CalendarArrowUpIcon,
  ClockIcon,
  EyeIcon,
  LayersIcon,
  ListChecksIcon,
  Maximize2Icon,
  Minimize2Icon,
  PenLineIcon,
  UserLockIcon,
} from "lucide-react";

import { translateCurrent } from "../../i18n";
import type { PullRequestFilterOption } from "./PullRequestListFilters";
import type { PullRequestListSort } from "./pullRequestListPreferences";
import { PullRequestGlyph } from "./pullRequestIcons";

export const INVOLVEMENT_TABS = [
  {
    value: "all",
    get label() {
      return translateCurrent("All");
    },
    Icon: LayersIcon,
  },
  {
    value: "reviewing",
    get label() {
      return translateCurrent("Reviewing");
    },
    Icon: EyeIcon,
  },
  {
    value: "authored",
    get label() {
      return translateCurrent("Authored");
    },
    Icon: PenLineIcon,
  },
] as const satisfies ReadonlyArray<PullRequestFilterOption<PullRequestInvolvement>>;

export const STATE_TABS = [
  {
    value: "all",
    get label() {
      return translateCurrent("All");
    },
    Icon: LayersIcon,
  },
  {
    value: "open",
    get label() {
      return translateCurrent("Open");
    },
    Icon: PullRequestGlyph.pullRequest,
  },
  {
    value: "closed",
    get label() {
      return translateCurrent("Closed");
    },
    Icon: PullRequestGlyph.closed,
  },
  {
    value: "merged",
    get label() {
      return translateCurrent("Merged");
    },
    Icon: PullRequestGlyph.merged,
  },
] as const satisfies ReadonlyArray<PullRequestFilterOption<PullRequestListState>>;

export const SORT_OPTIONS = [
  {
    value: "ready",
    get label() {
      return translateCurrent("Merge readiness");
    },
    Icon: ListChecksIcon,
  },
  {
    value: "blocked",
    get label() {
      return translateCurrent("Blocked on me");
    },
    Icon: UserLockIcon,
  },
  {
    value: "updated",
    get label() {
      return translateCurrent("Recently updated");
    },
    Icon: ClockIcon,
  },
  {
    value: "newest",
    get label() {
      return translateCurrent("Newest shown");
    },
    Icon: CalendarArrowDownIcon,
  },
  {
    value: "oldest",
    get label() {
      return translateCurrent("Oldest shown");
    },
    Icon: CalendarArrowUpIcon,
  },
  {
    value: "largest",
    get label() {
      return translateCurrent("Largest shown");
    },
    Icon: Maximize2Icon,
  },
  {
    value: "smallest",
    get label() {
      return translateCurrent("Smallest shown");
    },
    Icon: Minimize2Icon,
  },
] as const satisfies ReadonlyArray<PullRequestFilterOption<PullRequestListSort>>;

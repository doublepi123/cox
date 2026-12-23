import {
  findSearchTokenRanges,
  splitSearchText,
  type SearchMatchHint,
  type SearchMatchHintField,
  type SearchRange,
} from "@t3tools/shared/paletteSearch";
import { cn } from "~/lib/utils";
import { markdownProseDirection, textDirection } from "~/textDirection";
import { useTranslation } from "~/i18n";

const HINT_LABEL_KEYS: Record<SearchMatchHintField, string> = {
  "pull-request": "PR",
  issue: "Issue",
  branch: "Branch",
  project: "Project",
  environment: "Environment",
  reference: "ID or link",
};

/** `text` with each range in semibold foreground. */
function HighlightedSearchText(props: {
  text: string;
  ranges: ReadonlyArray<SearchRange>;
  direction: ReturnType<typeof textDirection>;
}) {
  return (
    <bdi className="min-w-0 truncate" dir={props.direction}>
      {splitSearchText(props.text, props.ranges).map((part) =>
        part.highlighted ? (
          <mark className="bg-transparent font-semibold text-foreground" key={part.start}>
            {part.text}
          </mark>
        ) : (
          part.text
        ),
      )}
    </bdi>
  );
}

/** Why a row matched when its title does not show it: the field and its match. */
export function SearchMatchHintLine(props: { hint: SearchMatchHint }) {
  const { t } = useTranslation();
  return (
    <span className="flex min-w-0 gap-1 text-xs text-muted-foreground/85">
      <span className="shrink-0 text-muted-foreground/70">
        {t(HINT_LABEL_KEYS[props.hint.field])}:
      </span>{" "}
      <HighlightedSearchText
        text={props.hint.text}
        ranges={props.hint.ranges}
        direction={textDirection(props.hint.text)}
      />
    </span>
  );
}

export function ThreadSearchMatchExcerpt(props: {
  match: {
    readonly source: "user" | "assistant";
    readonly snippet: string;
    readonly query: string;
  };
}) {
  const { t } = useTranslation();
  const isUser = props.match.source === "user";
  return (
    <span className="flex min-w-0 gap-1 text-xs text-muted-foreground/85">
      <span className={cn("shrink-0", isUser ? "text-info-foreground" : "text-success-foreground")}>
        {t(isUser ? "You" : "Agent")}:
      </span>{" "}
      <HighlightedSearchText
        text={props.match.snippet}
        ranges={findSearchTokenRanges(props.match.snippet, props.match.query)}
        direction={markdownProseDirection(props.match.snippet)}
      />
    </span>
  );
}

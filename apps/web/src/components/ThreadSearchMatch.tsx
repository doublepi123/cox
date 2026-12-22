import {
  findSearchTokenRanges,
  splitSearchText,
  type SearchMatchHint,
  type SearchMatchHintField,
  type SearchRange,
} from "@t3tools/shared/paletteSearch";
import { textDirection } from "~/textDirection";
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
function HighlightedSearchText(props: { text: string; ranges: ReadonlyArray<SearchRange> }) {
  return (
    <bdi dir={textDirection(props.text)}>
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
    <span className="truncate text-xs text-muted-foreground/85">
      <span className="text-muted-foreground/70">{t(HINT_LABEL_KEYS[props.hint.field])}:</span>{" "}
      <HighlightedSearchText text={props.hint.text} ranges={props.hint.ranges} />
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
    <span className="truncate text-xs text-muted-foreground/85">
      <span className={isUser ? "text-info-foreground" : "text-success-foreground"}>
        {t(isUser ? "You" : "Agent")}:
      </span>{" "}
      <HighlightedSearchText
        text={props.match.snippet}
        ranges={findSearchTokenRanges(props.match.snippet, props.match.query)}
      />
    </span>
  );
}

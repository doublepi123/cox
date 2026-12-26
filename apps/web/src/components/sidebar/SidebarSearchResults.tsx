import { ArrowUpLeftIcon } from "lucide-react";
import { createStore, useStore } from "zustand";
import { useTranslation } from "../../i18n";
import { cn } from "~/lib/utils";
import { textDirection } from "../../textDirection";
import { SidebarMenuButton } from "../ui/sidebar";

export const createSearchHighlight = () =>
  createStore(() => ({
    key: null as string | null,
    isKeyboard: false,
    scrollIntoView: true,
  }));

export type SearchHighlight = ReturnType<typeof createSearchHighlight>;

export function activeSearchResultIndex(
  keys: readonly string[],
  key: string | null,
  recent: boolean,
) {
  const index = key === null ? -1 : keys.indexOf(key);
  return recent ? index : Math.max(0, index);
}

export const searchResultElementId = (index: number) => `sidebar-thread-search-result-${index}`;

const scrollRecentSearchIntoView = (node: HTMLElement | null) => {
  node?.scrollIntoView({ block: "nearest" });
};

export function SidebarRecentSearches(props: {
  queries: readonly string[];
  highlight: SearchHighlight;
  onHighlight: (index: number) => void;
  onSelect: (query: string) => void;
}) {
  const { t } = useTranslation();
  const { key, isKeyboard } = useStore(props.highlight);
  const activeIndex = activeSearchResultIndex(props.queries, key, true);
  return (
    <ul
      id="sidebar-thread-search-results"
      role="listbox"
      aria-label={t("Recent searches")}
      className="flex flex-col gap-px"
    >
      {props.queries.map((query, index) => (
        <li
          key={query}
          role="presentation"
          className="group/recent-search"
          ref={index === 0 ? scrollRecentSearchIntoView : undefined}
        >
          <SidebarMenuButton
            type="button"
            role="option"
            tabIndex={-1}
            id={searchResultElementId(index)}
            aria-selected={activeIndex === index}
            isActive={activeIndex === index}
            ref={activeIndex === index && isKeyboard ? scrollRecentSearchIntoView : undefined}
            onMouseMove={() => props.onHighlight(index)}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => props.onSelect(query)}
          >
            <span className="min-w-0 flex-1 truncate" dir={textDirection(query) ?? "auto"}>
              {query}
            </span>
            <ArrowUpLeftIcon
              aria-hidden
              className={cn(
                "size-3.5 rtl:-scale-x-100",
                activeIndex !== index && "opacity-60 group-hover/recent-search:opacity-100",
              )}
            />
          </SidebarMenuButton>
        </li>
      ))}
    </ul>
  );
}

import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useTheme } from "../../hooks/useTheme";
import { flushSync } from "react-dom";
import { useTranslation } from "../../i18n";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
} from "react";
import {
  GlobeIcon,
  CircleAlertIcon,
  ChevronRightIcon,
  ArchiveIcon,
  BellIcon,
  BotIcon,
  Layers3Icon,
  PlugIcon,
  CalendarClockIcon,
  FileDiffIcon,
  FolderTreeIcon,
  GitBranchIcon,
  InfoIcon,
  MessageSquareTextIcon,
  MessagesSquareIcon,
  PanelsTopLeftIcon,
  KeyboardIcon,
  KeyRoundIcon,
  PaletteIcon,
  SearchIcon,
  Settings2Icon,
  ShieldCheckIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";

import { mcpFailuresByEnvironmentAtom } from "../../state/presentation";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { SidebarContent, SidebarInput } from "../ui/sidebar";
import { scrollToSettingsTarget } from "./settingsLayout";
import { useSettingsSectionPrefetch } from "./useSettingsSectionPrefetch";
import {
  searchSettings,
  revealSettingsSearchTarget,
  settingsNavGroups,
  SETTINGS_SECTION_LABELS,
  type SettingsPath,
  type SettingsSearchItem,
} from "./settingsSearch";
import {
  useAvailableSettingsSearchItems,
  useHasSecretProvidersEnvironment,
} from "./useAvailableSettingsSearchItems";
import { workspaceAreaProps } from "../../lib/workspaceFocus";

const SETTINGS_SECTION_ICONS: Readonly<
  Record<SettingsPath, ComponentType<{ className?: string }>>
> = {
  "/settings/browser": GlobeIcon,
  "/settings/general": Settings2Icon,
  "/settings/diagnostics": WrenchIcon,
  "/settings/appearance": PaletteIcon,
  "/settings/chat": MessageSquareTextIcon,
  "/settings/notifications": BellIcon,
  "/settings/diffs": FileDiffIcon,
  "/settings/projects": PanelsTopLeftIcon,
  "/settings/keybindings": KeyboardIcon,
  "/settings/providers": BotIcon,
  "/settings/model-services": Layers3Icon,
  "/settings/tools": PlugIcon,
  "/settings/threads": MessagesSquareIcon,
  "/settings/scheduled-tasks": CalendarClockIcon,
  "/settings/source-control": GitBranchIcon,
  "/settings/worktrees": FolderTreeIcon,
  "/settings/access": ShieldCheckIcon,
  "/settings/secrets": KeyRoundIcon,
  "/settings/maintenance": WrenchIcon,
  "/settings/about": InfoIcon,
  "/settings/archived": ArchiveIcon,
};

// Detail pages without a nav entry highlight the page that links to them.
const SETTINGS_DETAIL_PAGE_PARENTS: Readonly<Record<string, SettingsPath>> = {
  "/settings/diagnostics": "/settings/maintenance",
  "/settings/open-source-licenses": "/settings/about",
};

const SETTINGS_NAV_GROUP_TINTS: Readonly<Record<string, string>> = {
  Preferences: "[--settings-group-tint:color-mix(in_srgb,var(--primary)_70%,var(--foreground))]",
  "AI & automation": "[--settings-group-tint:color-mix(in_srgb,var(--info)_70%,var(--foreground))]",
  "Projects & code":
    "[--settings-group-tint:color-mix(in_srgb,var(--success)_68%,var(--foreground))]",
  System:
    "[--settings-group-tint:color-mix(in_srgb,var(--foreground)_75%,var(--sidebar-muted-foreground))]",
};

const SETTINGS_MENU_BUTTON_CLASSES =
  "peer/menu-button flex w-full cursor-pointer items-center gap-[var(--sidebar-control-gap)] overflow-hidden text-left ring-ring transition-[width,height,padding] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset hover:bg-sidebar-row-hover hover:text-sidebar-foreground active:bg-sidebar-row-active active:text-sidebar-foreground disabled:pointer-events-none disabled:opacity-64 aria-disabled:pointer-events-none aria-disabled:opacity-64 data-[active=true]:bg-sidebar-row-selected data-[active=true]:font-medium data-[active=true]:text-sidebar-foreground [&>span:last-child]:truncate [&>svg:not([class*='size-'])]:size-4 [&>svg]:shrink-0 forced-colors:data-[active=true]:bg-[Highlight] forced-colors:data-[active=true]:text-[HighlightText] forced-colors:data-[active=true]:forced-color-adjust-none forced-colors:data-[active=true]:[&_*]:text-[HighlightText] forced-colors:data-[active=true]:[&>svg]:text-[HighlightText]";

// Attached only to the highlighted result, so it runs whenever the highlight lands on a row.
function scrollResultIntoView(row: HTMLElement | null) {
  row?.scrollIntoView({ block: "nearest" });
}

function SettingsSectionIcon({
  to,
  className,
  tinted = false,
}: {
  to: SettingsPath;
  className?: string;
  tinted?: boolean;
}) {
  const Icon = SETTINGS_SECTION_ICONS[to];
  return (
    <Icon
      className={cn(
        "size-4 shrink-0",
        tinted
          ? "text-[color:var(--settings-group-tint,var(--sidebar-muted-foreground))]"
          : "text-(--sidebar-icon-color)",
        className,
      )}
    />
  );
}

export interface SettingsMenuSnapshot {
  readonly query: string;
  readonly activeResultIndex: number;
  readonly scrollTop: number;
  readonly focusTarget:
    | { readonly kind: "search" }
    | { readonly kind: "section"; readonly path: SettingsPath }
    | null;
}

export function SettingsSidebarNav({
  pathname,
  layout = "sidebar",
  initialMenuSnapshot: initialMenuSnapshotProp = null,
  onMenuSnapshotChange,
}: {
  pathname: string;
  layout?: "sidebar" | "menu";
  initialMenuSnapshot?: SettingsMenuSnapshot | null;
  onMenuSnapshotChange?: (snapshot: SettingsMenuSnapshot) => void;
}) {
  const { t, language } = useTranslation();
  const { appearanceMode } = useTheme();
  const isMenuLayout = layout === "menu";
  const navArea = workspaceAreaProps("settings-nav", 0, t("Settings sections"));
  const navigate = useNavigate();
  const preloadSection = useSettingsSectionPrefetch();
  const currentHash = useLocation({ select: (location) => location.hash });
  const activePath = SETTINGS_DETAIL_PAGE_PARENTS[pathname] ?? pathname;
  const mcpIssues = useAtomValue(mcpFailuresByEnvironmentAtom);
  const navGroups = settingsNavGroups(useHasSecretProvidersEnvironment());
  const compactSearchButtonRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const lastPointerTypeRef = useRef<string | null>(null);
  const isNarrow = useMediaQuery("(width < 48rem)");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [initialMenuSnapshot] = useState(() => (isMenuLayout ? initialMenuSnapshotProp : null));
  const [query, setQuery] = useState(initialMenuSnapshot?.query ?? "");
  const [compactSearchOpen, setCompactSearchOpen] = useState(false);
  const [activeResultIndex, setActiveResultIndex] = useState(
    initialMenuSnapshot?.activeResultIndex ?? 0,
  );
  const [scrollActiveResult, setScrollActiveResult] = useState(initialMenuSnapshot === null);
  const searchableItems = useAvailableSettingsSearchItems();
  const results = searchSettings(query, searchableItems, language);
  const isSearching = query.trim().length > 0;
  const hasResults = results.length > 0;
  const maxResultIndex = Math.max(results.length - 1, 0);
  // Persist the clamp so a shrink-then-recover of results keeps the clamped highlight.
  if (activeResultIndex > maxResultIndex) {
    setScrollActiveResult(true);
    setActiveResultIndex(maxResultIndex);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window keydown listener for the find and slash search shortcuts
  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const isFindShortcut =
        (event.code === "KeyF" || event.key.toLowerCase() === "f") &&
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey;
      const isSlashShortcut =
        (event.code === "Slash" ? event.key !== "?" : event.key === "/") &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey;
      if (!isFindShortcut && !isSlashShortcut) return;

      const target = event.target;
      if (
        target instanceof HTMLElement &&
        ((isSlashShortcut &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.isContentEditable)) ||
          target.closest(
            '[role="dialog"]:not([data-app-modal]), [aria-modal="true"]:not([data-app-modal]), [data-slot$="popup"]:not([data-app-modal]), [data-context-menu="true"], [data-keybinding-capture]',
          ) !== null)
      ) {
        return;
      }

      event.preventDefault();
      setCompactSearchOpen(true);
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses the search input DOM node after the compact search opens
  useEffect(() => {
    if (compactSearchOpen) searchInputRef.current?.focus();
  }, [compactSearchOpen]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores the phone menu scroll and focus against the real scroll viewport
  useLayoutEffect(() => {
    if (!isMenuLayout) return;
    const viewport = contentRef.current?.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
    if (!viewport) return;
    if (initialMenuSnapshot) viewport.scrollTop = initialMenuSnapshot.scrollTop;
    const focusTarget = initialMenuSnapshot?.focusTarget ?? null;
    if (focusTarget?.kind === "search") {
      searchInputRef.current?.focus({ preventScroll: true });
    } else if (focusTarget?.kind === "section") {
      const section = Array.from(
        contentRef.current?.querySelectorAll<HTMLElement>("[data-settings-section]") ?? [],
      ).find((element) => element.dataset.settingsSection === focusTarget.path);
      section?.focus({ preventScroll: true });
    }
  }, [isMenuLayout, initialMenuSnapshot]);

  const saveMenuSnapshot = (
    nextQuery: string,
    nextActiveResultIndex: number,
    focusTarget: SettingsMenuSnapshot["focusTarget"],
  ) => {
    if (!isMenuLayout || !onMenuSnapshotChange) return;
    const viewport = contentRef.current?.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
    onMenuSnapshotChange({
      query: nextQuery,
      activeResultIndex: nextActiveResultIndex,
      scrollTop: viewport?.scrollTop ?? 0,
      focusTarget,
    });
  };

  const handleSectionClick = (to: SettingsPath) => {
    if (isMenuLayout) {
      saveMenuSnapshot(
        query,
        activeResultIndex,
        lastPointerTypeRef.current === "touch" ? null : { kind: "section", path: to },
      );
    }
    setCompactSearchOpen(false);
    void navigate({
      to,
      hash: "",
      replace: true,
      hashScrollIntoView: false,
    });
  };

  const clearSearch = () => {
    setQuery("");
    setScrollActiveResult(true);
    setActiveResultIndex(0);
  };
  if (!isMenuLayout && isNarrow && isSearching && !compactSearchOpen) clearSearch();
  const handleSearchResultClick = (item: SettingsSearchItem, index: number) => {
    if (isMenuLayout) {
      setScrollActiveResult(false);
      setActiveResultIndex(index);
      saveMenuSnapshot(
        query,
        index,
        lastPointerTypeRef.current === "touch" ? null : { kind: "search" },
      );
      if (!onMenuSnapshotChange) clearSearch();
    }
    setCompactSearchOpen(false);
    const targetId = item.targetId ?? item.id;
    revealSettingsSearchTarget(targetId);
    if (pathname === item.to && currentHash.replace(/^#/, "") === targetId) {
      scrollToSettingsTarget(targetId);
      return;
    }
    void navigate({
      to: item.to,
      hash: targetId,
      replace: true,
      hashScrollIntoView: false,
      state: { settingsTargetHighlight: true },
    });
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    lastPointerTypeRef.current = "keyboard";
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" && (query || event.repeat)) {
      event.preventDefault();
      event.stopPropagation();
      clearSearch();
      return;
    }
    if (results.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const next = (activeResultIndex + 1) % results.length;
      setScrollActiveResult(true);
      setActiveResultIndex(next);
      const result = results[next];
      if (result) preloadSection(result.to);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      const next = (activeResultIndex - 1 + results.length) % results.length;
      setScrollActiveResult(true);
      setActiveResultIndex(next);
      const result = results[next];
      if (result) preloadSection(result.to);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const result = results[activeResultIndex];
      if (result) handleSearchResultClick(result, activeResultIndex);
    }
  };

  const handleNavKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    lastPointerTypeRef.current = "keyboard";
    if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (isSearching && event.target instanceof Node && event.currentTarget.contains(event.target)) {
      event.preventDefault();
      event.stopPropagation();
      clearSearch();
      searchInputRef.current?.focus();
      return;
    }
    if (isMenuLayout || !compactSearchOpen || !isNarrow) return;
    event.preventDefault();
    event.stopPropagation();
    flushSync(() => setCompactSearchOpen(false));
    if (event.target === searchInputRef.current) compactSearchButtonRef.current?.focus();
  };
  const showLabels = isMenuLayout || compactSearchOpen;
  const isTouchSearch = isMenuLayout || isNarrow;
  const compactSectionValue = (to: SettingsPath): string | null => {
    if (!isMenuLayout) return null;
    if (to === "/settings/general") return language === "zh" ? "简体中文" : t("English");
    if (to === "/settings/appearance") {
      return appearanceMode === "system"
        ? t("System")
        : appearanceMode === "light"
          ? t("Light")
          : t("Dark");
    }
    return null;
  };
  const searchField = (
    <div
      className={cn(
        "flex w-full items-stretch border border-sidebar-border text-sidebar-foreground transition-[border-color,box-shadow] focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20",
        isMenuLayout
          ? "h-[46px] min-h-[46px] gap-2.5 rounded-[14px] bg-card px-3.5 text-base"
          : "h-[46px] min-h-[46px] gap-2 rounded-xl bg-sidebar-control-surface/60 px-3 text-sm md:h-[34px] md:min-h-0 md:gap-2 md:rounded-[9px] md:px-2.5 md:text-[12.5px]",
        isMenuLayout && "md:h-11 md:min-h-11 md:gap-2.5 md:rounded-[14px] md:px-3.5 md:text-base",
        "[&_[data-slot=input]]:h-full [&_[data-slot=input]]:min-h-0 md:[&_[data-slot=input]]:text-[13px]",
        isMenuLayout && "md:[&_[data-slot=input]]:text-base",
      )}
    >
      <SearchIcon
        className={cn(
          "size-[18px] shrink-0 self-center text-sidebar-muted-foreground",
          !isMenuLayout && "md:size-[15px]",
        )}
      />
      {/* Native search inputs clear on Escape even during IME composition. */}
      <SidebarInput
        ref={searchInputRef}
        nativeInput
        type="text"
        value={query}
        onChange={(event) => {
          const nextQuery = event.currentTarget.value;
          setQuery(nextQuery);
          setScrollActiveResult(true);
          setActiveResultIndex(0);
        }}
        onKeyDown={handleSearchKeyDown}
        autoComplete="off"
        onFocus={() => setCompactSearchOpen(true)}
        placeholder={t("Search settings")}
        aria-label={t("Search settings")}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={isSearching && hasResults}
        aria-controls={isSearching && hasResults ? "settings-search-results" : undefined}
        aria-activedescendant={
          isSearching && results[activeResultIndex]
            ? `settings-search-result-${results[activeResultIndex].id}`
            : undefined
        }
      />
      {isSearching ? (
        <span className="flex shrink-0 self-center">
          <Button
            type="button"
            size={isTouchSearch ? "icon-xl" : "icon-micro"}
            variant="ghost-muted"
            aria-label={t("Clear settings search")}
            onClick={() => {
              clearSearch();
              searchInputRef.current?.focus();
            }}
          >
            <XIcon className={isTouchSearch ? "size-4" : "size-3.5"} />
          </Button>
        </span>
      ) : !isMenuLayout ? (
        <span className="flex self-center max-md:hidden">
          <Kbd>/</Kbd>
        </span>
      ) : null}
    </div>
  );

  return (
    <nav
      {...(isMenuLayout ? {} : navArea)}
      role="navigation"
      onKeyDown={handleNavKeyDown}
      onPointerDown={(event) => {
        if (isMenuLayout) lastPointerTypeRef.current = event.pointerType;
      }}
      onBlur={(event) => {
        if (!isMenuLayout && !isSearching && !event.currentTarget.contains(event.relatedTarget)) {
          setCompactSearchOpen(false);
        }
      }}
      // Safari and macOS Firefox do not focus clicked buttons, so a blur would collapse the
      // overlay before the click lands; keep focus on the search input instead.
      onMouseDown={(event) => {
        if (!isMenuLayout && compactSearchOpen && event.target !== searchInputRef.current)
          event.preventDefault();
      }}
      onClick={(event) => {
        if (
          !isSearching &&
          event.target instanceof Element &&
          !event.target.closest("button, input")
        ) {
          setCompactSearchOpen(false);
        }
      }}
      aria-label={t("Settings sections")}
      data-settings-menu={isMenuLayout ? "" : undefined}
      className={cn(
        "flex w-[13.5rem] shrink-0 flex-col border-e border-sidebar-border bg-sidebar text-sidebar-foreground max-md:w-14",
        isMenuLayout &&
          "min-h-0 w-full max-w-full flex-1 shrink border-e-0 bg-background max-md:w-full",
        !isMenuLayout &&
          compactSearchOpen &&
          "max-md:absolute max-md:inset-y-0 max-md:start-0 max-md:z-30 max-md:w-full",
      )}
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-x-hidden">
        <SidebarContent
          ref={contentRef}
          fixedHeader={
            isMenuLayout ? (
              <div className="shrink-0 px-4 pt-0.5 pb-2.5">{searchField}</div>
            ) : (
              <div
                className={cn("shrink-0 px-[10px] pb-1.5", !compactSearchOpen && "max-md:hidden")}
              >
                <div
                  className={cn(
                    "h-[54px] items-center px-2 text-base font-semibold tracking-[-0.01em] text-sidebar-foreground",
                    compactSearchOpen ? "flex" : "md:flex",
                  )}
                >
                  {t("Settings")}
                </div>
                {searchField}
              </div>
            )
          }
        >
          <div
            data-sidebar="group"
            data-slot="sidebar-group"
            className={cn(
              "relative flex w-full min-w-0 flex-col",
              isMenuLayout ? "px-4 pb-4 pt-0" : "px-[10px] pb-[18px] pt-0",
            )}
          >
            <div className={cn("flex flex-col", isMenuLayout ? "gap-4 pt-2" : "gap-[10px] pt-3.5")}>
              {isSearching && results.length === 0 ? (
                <p
                  role="status"
                  className="px-2 py-8 text-center text-xs text-sidebar-muted-foreground"
                >
                  {t("No settings found")}
                </p>
              ) : null}
              {isSearching ? (
                <ul
                  id={hasResults ? "settings-search-results" : undefined}
                  role={hasResults ? "listbox" : undefined}
                  aria-label={hasResults ? t("Settings search results") : undefined}
                  data-sidebar="menu"
                  data-slot="sidebar-menu"
                  className={cn(
                    "flex w-full min-w-0 flex-col",
                    isMenuLayout
                      ? "gap-0 overflow-hidden rounded-2xl border border-sidebar-border bg-card"
                      : "gap-1",
                  )}
                >
                  {results.map((item, index) => (
                    <li
                      key={item.id}
                      role="presentation"
                      data-sidebar="menu-item"
                      data-slot="sidebar-menu-item"
                      className="group/menu-item relative"
                      ref={
                        scrollActiveResult && index === activeResultIndex
                          ? scrollResultIntoView
                          : undefined
                      }
                    >
                      <button
                        type="button"
                        id={`settings-search-result-${item.id}`}
                        role="option"
                        aria-selected={index === activeResultIndex}
                        tabIndex={-1}
                        data-active={index === activeResultIndex}
                        className={cn(
                          "relative flex min-h-11 w-full cursor-pointer items-start gap-2.5 overflow-hidden rounded-lg px-2.5 py-2 text-left outline-hidden transition-colors hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-[active=true]:bg-primary/10 data-[active=true]:[&>svg]:text-primary [&>svg]:size-4 [&>svg]:shrink-0",
                          isMenuLayout && "min-h-12 rounded-none px-4 py-2.5 [&>svg]:size-[18px]",
                          isMenuLayout &&
                            index > 0 &&
                            "before:pointer-events-none before:absolute before:end-0 before:start-[46px] before:top-0 before:h-px before:bg-sidebar-border before:content-['']",
                        )}
                        onMouseMove={() => {
                          setScrollActiveResult(false);
                          setActiveResultIndex(index);
                        }}
                        onPointerEnter={() => preloadSection(item.to)}
                        onClick={() => handleSearchResultClick(item, index)}
                      >
                        <SettingsSectionIcon
                          to={item.to}
                          className={cn(isMenuLayout && "size-[18px]")}
                        />
                        <span className="min-w-0 flex-1">
                          <span
                            className={cn(
                              "block truncate font-semibold text-sidebar-foreground",
                              isMenuLayout ? "text-[15px]" : "text-sm",
                            )}
                          >
                            {t(item.title)}
                          </span>
                          <span className="block truncate text-2xs text-sidebar-muted-foreground max-sm:text-xs">
                            {t(SETTINGS_SECTION_LABELS[item.to])}
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="flex flex-col gap-3">
                  {!isMenuLayout && !compactSearchOpen ? (
                    <div className="md:hidden">
                      <ul
                        data-sidebar="menu"
                        data-slot="sidebar-menu"
                        className="flex w-full min-w-0 flex-col gap-1"
                      >
                        <li
                          data-sidebar="menu-item"
                          data-slot="sidebar-menu-item"
                          className="group/menu-item relative"
                        >
                          <button
                            ref={compactSearchButtonRef}
                            type="button"
                            aria-label={t("Search settings")}
                            data-active={false}
                            data-sidebar="menu-button"
                            data-size="default"
                            data-slot="sidebar-menu-button"
                            className={cn(
                              SETTINGS_MENU_BUTTON_CLASSES,
                              "h-11 justify-center rounded-xl border border-sidebar-border bg-card px-0 py-1.5 text-sm font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                              "[&>svg]:text-(--sidebar-icon-color) hover:[&>svg]:text-sidebar-foreground",
                            )}
                            onClick={() => setCompactSearchOpen(true)}
                          >
                            <SearchIcon />
                          </button>
                        </li>
                      </ul>
                    </div>
                  ) : null}
                  {mcpIssues.length > 0 ? (
                    <div className="flex flex-col gap-1.5">
                      {mcpIssues.map(({ environmentId, label, failures }) => {
                        const count = new Set(
                          failures.map(({ definedBy, projectId, name }) =>
                            JSON.stringify([definedBy, projectId, name]),
                          ),
                        ).size;
                        const message = t("MCP servers needing attention: {count}", { count });
                        return (
                          <ul
                            key={environmentId}
                            data-sidebar="menu"
                            data-slot="sidebar-menu"
                            className="flex w-full min-w-0 flex-col gap-1"
                          >
                            <li
                              data-sidebar="menu-item"
                              data-slot="sidebar-menu-item"
                              className="group/menu-item relative"
                            >
                              <button
                                type="button"
                                aria-label={
                                  mcpIssues.length > 1 ? `${message} (${label})` : message
                                }
                                data-active={false}
                                data-sidebar="menu-button"
                                data-size="lg"
                                data-slot="sidebar-menu-button"
                                className={cn(
                                  SETTINGS_MENU_BUTTON_CLASSES,
                                  "h-auto min-h-12 border border-warning/25 bg-warning-surface px-3 py-2 text-sm font-medium text-sidebar-foreground hover:bg-warning-surface/80 hover:text-sidebar-foreground",
                                  isMenuLayout ? "rounded-2xl" : "rounded-lg",
                                  !showLabels && "max-md:justify-center max-md:px-0",
                                )}
                                onClick={() => {
                                  setCompactSearchOpen(false);
                                  void navigate({
                                    to: "/settings/tools",
                                    search: { machine: environmentId },
                                    replace: true,
                                  });
                                }}
                              >
                                <span className="flex shrink-0 items-center text-warning">
                                  <CircleAlertIcon className="size-4" />
                                </span>
                                <span
                                  className={cn("min-w-0 text-xs", !showLabels && "max-md:sr-only")}
                                >
                                  <span className="block whitespace-normal font-medium leading-tight text-sidebar-foreground">
                                    {message}
                                  </span>
                                  {mcpIssues.length > 1 ? (
                                    <span className="block truncate text-sidebar-muted-foreground">
                                      {label}
                                    </span>
                                  ) : null}
                                </span>
                              </button>
                            </li>
                          </ul>
                        );
                      })}
                    </div>
                  ) : null}
                  <div
                    aria-label={t("Settings sections")}
                    className={cn("flex flex-col", isMenuLayout ? "gap-4" : "gap-[10px]")}
                  >
                    {navGroups
                      .filter((group) => group.paths.length > 0)
                      .map((group, index) => {
                        const heading = group.heading ?? SETTINGS_SECTION_LABELS[group.paths[0]!];
                        const isFallbackHeading = group.heading === null;
                        const groupTint = SETTINGS_NAV_GROUP_TINTS[heading] ?? "";
                        return (
                          <div
                            key={group.heading ?? index}
                            className={cn(
                              "flex flex-col",
                              groupTint,
                              !isMenuLayout &&
                                "max-md:border-t max-md:border-sidebar-border max-md:pt-3 max-md:first:border-t-0 max-md:first:pt-0",
                            )}
                          >
                            <h3
                              id={`settings-section-heading-${index}`}
                              className={cn(
                                "select-none text-sidebar-muted-foreground",
                                isMenuLayout
                                  ? "px-2 pb-1.5 text-xs font-semibold leading-4 tracking-[0.02em]"
                                  : "flex h-6 items-center px-2 text-[11.5px] font-medium leading-4 tracking-[0.03em]",
                                isFallbackHeading ? "sr-only" : !showLabels && "max-md:sr-only",
                              )}
                            >
                              {t(heading)}
                            </h3>
                            <div
                              role="group"
                              aria-labelledby={`settings-section-heading-${index}`}
                              className={cn(
                                isMenuLayout &&
                                  "overflow-hidden rounded-2xl border border-sidebar-border bg-card",
                              )}
                            >
                              <ul
                                data-sidebar="menu"
                                data-slot="sidebar-menu"
                                className={cn(
                                  "flex w-full min-w-0 flex-col",
                                  isMenuLayout ? "gap-0" : "gap-0.5",
                                )}
                              >
                                {group.paths.map((to, pathIndex) => {
                                  const isActive =
                                    !isMenuLayout &&
                                    (activePath === to || activePath.startsWith(`${to}/`));
                                  const compactValue = compactSectionValue(to);
                                  return (
                                    <li
                                      key={to}
                                      data-sidebar="menu-item"
                                      data-slot="sidebar-menu-item"
                                      className="group/menu-item relative"
                                    >
                                      <button
                                        type="button"
                                        data-settings-section={to}
                                        data-active={isActive}
                                        data-sidebar="menu-button"
                                        data-size="default"
                                        data-slot="sidebar-menu-button"
                                        tabIndex={0}
                                        aria-current={isActive ? "page" : undefined}
                                        onPointerEnter={() => preloadSection(to)}
                                        onFocus={() => preloadSection(to)}
                                        onClick={() => handleSectionClick(to)}
                                        className={cn(
                                          SETTINGS_MENU_BUTTON_CLASSES,
                                          isMenuLayout
                                            ? "relative h-12 min-h-12 gap-3 rounded-none px-4 py-0 text-[15.5px] font-medium leading-5 tracking-[-0.005em] text-foreground data-[active=true]:bg-primary/10 data-[active=true]:text-foreground"
                                            : cn(
                                                "relative h-[34px] gap-2.5 rounded-lg px-2 py-0 text-[13px] font-normal leading-[18px] text-sidebar-muted-foreground data-[active=true]:bg-primary/10 data-[active=true]:font-medium data-[active=true]:text-sidebar-foreground data-[active=true]:[&>svg]:text-primary",
                                                !showLabels && "max-md:justify-center max-md:px-0",
                                              ),
                                          isMenuLayout &&
                                            pathIndex > 0 &&
                                            "before:pointer-events-none before:absolute before:end-0 before:start-[46px] before:top-0 before:h-px before:bg-sidebar-border before:content-['']",
                                        )}
                                      >
                                        <SettingsSectionIcon
                                          to={to}
                                          tinted
                                          className={cn(
                                            isMenuLayout && "size-[18px]",
                                            !isMenuLayout && "max-md:size-[18px]",
                                          )}
                                        />
                                        <span
                                          className={cn(
                                            "min-w-0 flex-1 truncate",
                                            !showLabels && "max-md:sr-only",
                                          )}
                                        >
                                          {t(SETTINGS_SECTION_LABELS[to])}
                                        </span>
                                        {compactValue !== null ? (
                                          <span
                                            aria-hidden="true"
                                            className="shrink-0 text-[13px] leading-[18px] text-sidebar-muted-foreground"
                                          >
                                            {compactValue}
                                          </span>
                                        ) : null}
                                        {isMenuLayout ? (
                                          <ChevronRightIcon
                                            aria-hidden="true"
                                            className="size-4 shrink-0 text-sidebar-muted-foreground/60 rtl:-scale-x-100"
                                          />
                                        ) : null}
                                      </button>
                                    </li>
                                  );
                                })}
                              </ul>
                            </div>
                          </div>
                        );
                      })}
                  </div>
                </div>
              )}
            </div>
          </div>
        </SidebarContent>
      </div>
    </nav>
  );
}

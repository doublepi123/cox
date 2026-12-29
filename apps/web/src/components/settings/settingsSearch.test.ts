import { describe, expect, it, vi } from "vite-plus/test";
import {
  EnvironmentId,
  makeProviderSettingsSchema,
  SourceControlProviderKind,
} from "@t3tools/contracts";
import { UNKNOWN_SOURCE_CONTROL_CLIENT } from "@t3tools/client-runtime/source-control-clients";
import * as Schema from "effect/Schema";

import {
  filterAvailableSettingsSearchItems,
  getSettingsSearchTargetScope,
  getThreadAutoSettlementSearchAvailability,
  isSettingsSearchScopeAvailable,
  movedSettingsPath,
  searchSettings,
  settingsNavGroups,
  SETTINGS_NAV_GROUPS,
  SETTINGS_SECTION_LABELS,
  SETTINGS_SEARCH_ITEMS,
  sourceControlHostSearchItems,
  sourceControlHostSettingsSearchId,
  type SettingsSearchItem,
} from "./settingsSearch";

it("ranks exact localized titles ahead of partial matches and search terms", () => {
  const items: ReadonlyArray<SettingsSearchItem> = [
    {
      id: "other",
      title: "Appearance",
      to: "/settings/general",
      searchTerms: ["language", "语言"],
    },
    { id: "interface", title: "Interface language", to: "/settings/general" },
    { id: "language", title: "Language", to: "/settings/general" },
  ];
  for (const query of ["语言", "Language"]) {
    expect(searchSettings(query, items, "zh").map(({ id }) => id)).toEqual([
      "language",
      "interface",
      "other",
    ]);
  }
});

const ITEMS: ReadonlyArray<SettingsSearchItem> = [
  {
    id: "word-wrap",
    title: "Word wrap",
    to: "/settings/general",
    searchTerms: ["long lines in code previews"],
  },
  {
    id: "local-access",
    title: "Local access",
    to: "/settings/access",
    searchTerms: ["authentication token backend"],
  },
  {
    id: "providers",
    title: "Providers",
    to: "/settings/providers",
    searchTerms: ["claude codex agents"],
  },
  {
    id: "provider-updates",
    title: "Update checks",
    to: "/settings/general",
  },
  {
    id: "automatic-updates",
    title: "Automatic updates",
    to: "/settings/general",
  },
];

describe("searchSettings", () => {
  it("matches titles, sections, and remembered setting details", () => {
    expect(searchSettings("word", ITEMS).map((item) => item.id)).toEqual(["word-wrap"]);
    expect(searchSettings("local", ITEMS).map((item) => item.id)).toEqual(["local-access"]);
    expect(searchSettings("access", ITEMS).map((item) => item.id)).toEqual(["local-access"]);
    expect(searchSettings("claude", ITEMS).map((item) => item.id)).toEqual(["providers"]);
    expect(searchSettings("long lines", ITEMS).map((item) => item.id)).toEqual(["word-wrap"]);
  });

  it("matches the translated label displayed in settings navigation", () => {
    const items: ReadonlyArray<SettingsSearchItem> = [
      { id: "commit-style", title: "Commit style", to: "/settings/source-control" },
    ];
    expect(searchSettings("源代码管理", items, "zh")).toEqual(items);
    expect(searchSettings("Source control", items, "zh")).toEqual(items);
  });

  it("finds grouped settings by translated navigation headings", () => {
    const searchItems = filterAvailableSettingsSearchItems({
      hasEnvironment: true,
      hasProviderSettingsEnvironment: true,
      hasMacProviderSettingsEnvironment: false,
      hasThreadAutoSettlement: true,
      hasSecretProvidersEnvironment: true,
    });
    for (const [language, query, heading] of [
      ["en", "Preferences", "Preferences"],
      ["zh", "偏好", "Preferences"],
      ["en", "AI & automation", "AI & automation"],
      ["zh", "AI 与自动化", "AI & automation"],
      ["en", "Projects & code", "Projects & code"],
      ["zh", "项目与代码", "Projects & code"],
      ["en", "System", "System"],
      ["zh", "系统", "System"],
    ] as const) {
      const group = SETTINGS_NAV_GROUPS.find((candidate) => candidate.heading === heading)!;
      const paths = searchSettings(query, searchItems, language).map((item) => item.to);
      for (const path of group.paths) {
        expect(paths, `${language} ${query} ${path}`).toContain(path);
      }
    }
  });

  it("finds renamed sections by their old category names", () => {
    const searchItems = filterAvailableSettingsSearchItems({
      hasEnvironment: true,
      hasProviderSettingsEnvironment: true,
      hasMacProviderSettingsEnvironment: false,
      hasThreadAutoSettlement: true,
      hasSecretProvidersEnvironment: true,
    });
    for (const [language, query, to, expectedIds] of [
      [
        "en",
        "Chat",
        "/settings/chat",
        ["tool-call-visibility", "side-thread-open-target", "legacy-plan-mode"],
      ],
      [
        "zh",
        "聊天",
        "/settings/chat",
        ["tool-call-visibility", "side-thread-open-target", "legacy-plan-mode"],
      ],
      [
        "en",
        "Threads",
        "/settings/threads",
        ["default-model", "background-compaction-beta", "response-streaming"],
      ],
      [
        "zh",
        "对话",
        "/settings/threads",
        ["default-model", "background-compaction-beta", "response-streaming"],
      ],
      ["en", "Archive", "/settings/archived", ["archive"]],
      ["zh", "归档", "/settings/archived", ["archive"]],
    ] as const) {
      const results = searchSettings(query, searchItems, language);
      for (const id of expectedIds) {
        expect(results, `${language} ${query} ${id}`).toContainEqual(
          expect.objectContaining({ id, to }),
        );
      }
    }
  });

  it("keeps title matches ahead of settings matched only by group heading", () => {
    const items: ReadonlyArray<SettingsSearchItem> = [
      { id: "plain", title: "Plain setting", to: "/settings/appearance" },
      { id: "preferences", title: "Preferences", to: "/settings/appearance" },
    ];
    for (const language of ["en", "zh"] as const) {
      expect(
        searchSettings(language === "zh" ? "偏好" : "Preferences", items, language).map(
          ({ id }) => id,
        ),
      ).toEqual(["preferences", "plain"]);
    }
  });

  it("keeps availability gates when searching by group heading", () => {
    const withoutSecrets = filterAvailableSettingsSearchItems({
      hasEnvironment: true,
      hasProviderSettingsEnvironment: true,
      hasMacProviderSettingsEnvironment: false,
      hasThreadAutoSettlement: false,
      hasSecretProvidersEnvironment: false,
    });
    expect(searchSettings("System", withoutSecrets).map((item) => item.to)).not.toContain(
      "/settings/secrets",
    );
    const withSecrets = filterAvailableSettingsSearchItems({
      hasEnvironment: true,
      hasProviderSettingsEnvironment: true,
      hasMacProviderSettingsEnvironment: false,
      hasThreadAutoSettlement: false,
      hasSecretProvidersEnvironment: true,
    });
    expect(searchSettings("System", withSecrets).map((item) => item.to)).toContain(
      "/settings/secrets",
    );
  });

  it("shows the Secrets page in nav and search only when an environment enables secret providers", () => {
    const availability = {
      localEnvironmentDisabled: false,
      hasEnvironment: true,
      hasProviderSettingsEnvironment: true,
      hasMacProviderSettingsEnvironment: false,
      hasThreadAutoSettlement: false,
    };
    for (const enabled of [false, true]) {
      const navPaths = settingsNavGroups(enabled).flatMap((group) => group.paths);
      const searchPaths = searchSettings(
        "1password",
        filterAvailableSettingsSearchItems({
          ...availability,
          hasSecretProvidersEnvironment: enabled,
        }),
      ).map((item) => item.to);
      expect(navPaths.includes("/settings/secrets")).toBe(enabled);
      expect(searchPaths.includes("/settings/secrets")).toBe(enabled);
    }
  });

  it("removes the read-only local access page from navigation and search", () => {
    expect(settingsNavGroups(false).flatMap((group) => group.paths)).not.toContain(
      "/settings/access",
    );
    expect(SETTINGS_SEARCH_ITEMS.some((item) => item.to === "/settings/access")).toBe(false);
    expect(searchSettings("local authentication")).toEqual([]);
  });

  it("always shows the Tools page and its MCP search results", () => {
    for (const hasSecretProvidersEnvironment of [false, true]) {
      const navPaths = settingsNavGroups(hasSecretProvidersEnvironment).flatMap(
        (group) => group.paths,
      );
      expect(navPaths).toContain("/settings/tools");
    }
    const searchItems = filterAvailableSettingsSearchItems({
      hasEnvironment: true,
      hasProviderSettingsEnvironment: true,
      hasMacProviderSettingsEnvironment: false,
      hasThreadAutoSettlement: false,
    });
    expect(searchSettings("mcp", searchItems).map((item) => item.to)).toEqual(
      expect.arrayContaining(["/settings/tools"]),
    );
  });

  it("orders navigation groups under the new headings and labels", () => {
    expect(SETTINGS_NAV_GROUPS.map((group) => group.heading)).toEqual([
      "Preferences",
      "AI & automation",
      "Projects & code",
      "System",
    ]);
    expect(settingsNavGroups(true).flatMap((group) => group.paths)).toEqual([
      "/settings/general",
      "/settings/appearance",
      "/settings/chat",
      "/settings/notifications",
      "/settings/keybindings",
      "/settings/providers",
      "/settings/model-services",
      "/settings/tools",
      "/settings/threads",
      "/settings/scheduled-tasks",
      "/settings/projects",
      "/settings/source-control",
      "/settings/worktrees",
      "/settings/diffs",
      "/settings/archived",
      "/settings/secrets",
      "/settings/maintenance",
      "/settings/about",
    ]);
    expect(settingsNavGroups(false).flatMap((group) => group.paths)).not.toContain(
      "/settings/secrets",
    );
    expect(SETTINGS_NAV_GROUPS.flatMap((group) => group.paths)).not.toContain("/settings/labs");
    expect(SETTINGS_SECTION_LABELS["/settings/chat"]).toBe("Input & replies");
    expect(SETTINGS_SECTION_LABELS["/settings/threads"]).toBe("Threads & defaults");
    expect(SETTINGS_SECTION_LABELS["/settings/archived"]).toBe("Archived threads");
  });

  it("points moved search items at their new sections", () => {
    const destinations = new Map(SETTINGS_SEARCH_ITEMS.map((item) => [item.id, item.to]));
    expect(destinations.get("boring-sidebar")).toBe("/settings/general");
    expect(destinations.get("boring-sidebar-multiline")).toBe("/settings/general");
    expect(destinations.get("broadcast-mode")).toBe("/settings/general");
    expect(destinations.get("tool-call-visibility")).toBe("/settings/chat");
    expect(destinations.get("side-thread-open-target")).toBe("/settings/chat");
    expect(destinations.get("legacy-plan-mode")).toBe("/settings/chat");
    expect(destinations.get("legacy-context-window-indicator")).toBe("/settings/chat");
    expect(destinations.get("background-compaction-beta")).toBe("/settings/threads");
    expect(destinations.get("workflows-beta")).toBe("/settings/scheduled-tasks");
    expect(destinations.get("workflow-skipped-runs")).toBe("/settings/scheduled-tasks");
    expect(destinations.get("computer-control")).toBe("/settings/tools");
    expect(destinations.get("thread-notifications")).toBe("/settings/notifications");
    expect(destinations.get("in-app-notifications")).toBe("/settings/notifications");
    expect(destinations.get("mobile-notifications")).toBe("/settings/notifications");
    expect(SETTINGS_SEARCH_ITEMS.find((item) => item.id === "mcp-servers")).not.toHaveProperty(
      "mcpGatewayOnly",
    );
    expect(SETTINGS_SEARCH_ITEMS.find((item) => item.id === "workflow-skipped-runs")).toMatchObject(
      {
        targetId: "workflows-beta",
      },
    );
  });

  it("shows computer control only in the Mac and Windows desktop app", () => {
    const idsFor = (coxDesktop?: { platform: string }) => {
      vi.stubGlobal("window", coxDesktop === undefined ? undefined : { coxDesktop });
      try {
        return searchSettings("computer control").map((item) => item.id);
      } finally {
        vi.unstubAllGlobals();
      }
    };
    expect(idsFor()).not.toContain("computer-control");
    expect(idsFor({ platform: "linux" })).not.toContain("computer-control");
    expect(idsFor({ platform: "darwin" })).toContain("computer-control");
    expect(idsFor({ platform: "win32" })).toContain("computer-control");
    expect(searchSettings("simlock")).toEqual([]);
  });

  it("finds Opening threads by its section title", () => {
    expect(searchSettings("opening threads", SETTINGS_SEARCH_ITEMS).map((item) => item.id)).toEqual(
      ["open-threads-at-last-user-message"],
    );
  });

  it("finds where subagents and side chats open by any of its names", () => {
    for (const query of ["side panel", "subagent", "side chat", "linked thread", "middle click"]) {
      expect(searchSettings(query).map((item) => item.id)).toContain("side-thread-open-target");
    }
  });

  it("finds the Scheduled tasks page", () => {
    expect(searchSettings("scheduled tasks")[0]).toMatchObject({
      id: "scheduled-tasks",
      to: "/settings/scheduled-tasks",
    });
  });

  it("matches normalized title substrings", () => {
    expect(searchSettings("  WORD   WRAP  ", ITEMS).map((item) => item.id)).toEqual(["word-wrap"]);
    expect(searchSettings("glass").map((item) => item.id)).toEqual(["setting-glass-opacity"]);
    expect(searchSettings("panel animations").map((item) => item.id)).toEqual(["panel-animations"]);
    expect(searchSettings("thè\u{1ab0}mes")[0]?.id).toBe("theme");
    const localeLowerCase = vi.spyOn(String.prototype, "toLocaleLowerCase").mockReturnValue("gıt");
    try {
      expect(searchSettings("GIT")[0]?.id).toBe("git-fetch-interval");
      expect(localeLowerCase).not.toHaveBeenCalled();
    } finally {
      localeLowerCase.mockRestore();
    }
    expect(searchSettings("xyzzy")).toEqual([]);
  });

  it("matches query words across fields and ranks the strongest result first", () => {
    expect(searchSettings("token backend", ITEMS).map((item) => item.id)).toEqual(["local-access"]);
  });

  it("hides settings whose controls are unavailable", () => {
    const available = filterAvailableSettingsSearchItems({
      hasEnvironment: false,
      hasProviderSettingsEnvironment: false,
      hasMacProviderSettingsEnvironment: false,

      hasThreadAutoSettlement: false,
    });

    const gatedIds = new Set<string>([
      "follow-change-request-templates",
      "git-fetch-interval",
      "network-access",
      "publish-agent-activity",
      "provider-health-check-interval",
      "source-control-writer-model",
      "review-guide-model",
      "review-guide-instructions",
      "source-control-writing-style",
      "t3-connect",
      "hold-webhooks-while-offline",
      "tailscale-https",
      "auto-settle-inactive-threads",
      "auto-settle-merged-threads",
      "days-before-auto-settle",
      "linked-environments",
    ]);
    expect(available.map((item) => item.id).filter((id) => gatedIds.has(id))).toEqual([]);
  });

  it("does not expose retired connection or device panels", () => {
    for (const query of ["linked environments", "pairing", "emulator"]) {
      expect(searchSettings(query)).toEqual([]);
    }
  });

  it("finds keybinding commands by label, command id, and default key", () => {
    expect(searchSettings("toggle sidebar")[0]?.id).toBe("keybinding-sidebar.toggle");
    expect(searchSettings("sidebar.toggle")[0]?.id).toBe("keybinding-sidebar.toggle");
    expect(searchSettings("mod+b")[0]?.id).toBe("keybinding-sidebar.toggle");
    expect(searchSettings("copy link")[0]).toMatchObject({
      id: "keybinding-thread.copyReference",
      to: "/settings/keybindings",
      keybindingCommand: "thread.copyReference",
    });
  });

  it("sends commands without a default binding to the section", () => {
    expect(searchSettings("thread.stop")[0]?.targetId).toBeUndefined();
    expect(searchSettings("composer.increaseEffort")[0]?.targetId).toBeUndefined();
    expect(searchSettings("chat.citeSelection")[0]).toMatchObject({
      id: "keybinding-chat.citeSelection",
      targetId: "keybindings",
    });
    expect(searchSettings("sidebar.toggle")[0]?.targetId).toBeUndefined();
  });

  it("finds the project page for its Pin switch", () => {
    for (const query of ["pin", "pin project", "pinned projects"]) {
      expect(
        searchSettings(query).map((item) => item.id),
        query,
      ).toContain("project-overview");
    }
  });

  it("finds a project's icon and checkouts in English and Chinese", () => {
    for (const [language, query] of [
      ["en", "project icon"],
      ["en", "checkouts"],
      ["zh", "项目图标"],
      ["zh", "检出"],
    ] as const) {
      expect(
        searchSettings(query, SETTINGS_SEARCH_ITEMS, language).map((item) => item.id),
        `${language} ${query}`,
      ).toContain("project-overview");
    }
  });

  it("finds settings by their section headings in English and Chinese", () => {
    for (const [query, id] of [
      ["text generation", "response-streaming"],
      ["text generation", "prompt-suggestions"],
      ["text generation", "text-generation-model"],
      ["text generation", "thread-title-instructions"],
      ["notifications", "notifications-only-when-needed"],
      ["updates", "provider-update-checks"],
      ["updates", "continue-threads-after-server-update"],
      ["typography", "code-font"],
      ["monospace font", "code-font"],
      ["auto-settle", "auto-settle-inactive-threads"],
      ["auto-settle", "auto-settle-merged-threads"],
      ["archive", "project-overview"],
      ["usage limits", "auto-resume-limited-threads"],
      ["launch settings", "providers"],
      ["agent access", "agent-browser-access"],
      ["recordings", "browser-recording-frame-rate"],
      ["found in your agents", "mcp-servers"],
      ["trace diagnostics", "diagnostics"],
      ["delete old browser artifacts", "storage-artifacts"],
      ["branch prefix", "worktree-branch-naming"],
    ] as const) {
      expect(
        searchSettings(query).map((item) => item.id),
        query,
      ).toContain(id);
    }
    for (const [query, id] of [
      ["文本生成", "response-streaming"],
      ["通知", "notifications-only-when-needed"],
      ["更新", "provider-update-checks"],
      ["字体排版", "code-font"],
      ["自动标为已搞定", "auto-settle-inactive-threads"],
      ["归档", "project-overview"],
    ] as const) {
      expect(
        searchSettings(query, SETTINGS_SEARCH_ITEMS, "zh").map((item) => item.id),
        `zh ${query}`,
      ).toContain(id);
    }
  });

  it("finds Display and Composer headings in English and Chinese", () => {
    for (const [language, query, id] of [
      ["en", "display", "language"],
      ["en", "display", "usage-limits-show-used"],
      ["en", "display", "time-format"],
      ["zh", "显示", "language"],
      ["zh", "显示", "usage-limits-show-used"],
      ["zh", "显示", "time-format"],
      ["en", "composer", "skills-in-slash-menu"],
      ["zh", "输入", "skills-in-slash-menu"],
    ] as const) {
      expect(
        searchSettings(query, SETTINGS_SEARCH_ITEMS, language).map((item) => item.id),
        `${language} ${query} ${id}`,
      ).toContain(id);
    }
  });

  it("finds all eight Browsing settings in English and Chinese", () => {
    const expected = [
      "browser-profiles",
      "browser-default-profile",
      "browser-default-viewport",
      "browser-default-zoom",
      "browser-default-appearance",
      "browser-link-target",
      "browser-search-engine",
      "browser-auto-show-floating-preview",
    ];
    for (const [language, query] of [
      ["en", "browsing"],
      ["zh", "浏览"],
    ] as const) {
      const ids = searchSettings(query, SETTINGS_SEARCH_ITEMS, language).map((item) => item.id);
      expect(ids, `${language} ${query}`).toEqual(expect.arrayContaining(expected));
      for (const id of expected) expect(ids, `${language} ${id}`).toContain(id);
    }
  });

  it("keeps catalog result ids unique", () => {
    expect(searchSettings("fallback model")[0]).toMatchObject({
      id: "fallback-model",
      to: "/settings/threads",
      environmentOnly: true,
    });
    const ids = SETTINGS_SEARCH_ITEMS.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("settings search targets", () => {
  it("requires an environment for the resolved telemetry export destination", () => {
    const result = searchSettings("OpenTelemetry export").find(
      (item) => item.id === "telemetry-export",
    )!;
    const target = getSettingsSearchTargetScope(result.targetId ?? result.id)!;
    expect(isSettingsSearchScopeAvailable(target.scope, "all")).toBe(false);
    expect(isSettingsSearchScopeAvailable(target.scope, "project")).toBe(false);
    expect(isSettingsSearchScopeAvailable(target.scope, "environment")).toBe(true);
  });

  it("keeps environment-wide settings out of project scopes", () => {
    const updates = getSettingsSearchTargetScope("provider-update-checks")!;
    expect(updates.scope).toBe("environment-defaults");
    expect(isSettingsSearchScopeAvailable(updates.scope, "environment")).toBe(true);
    expect(isSettingsSearchScopeAvailable(updates.scope, "all")).toBe(true);
    expect(isSettingsSearchScopeAvailable(updates.scope, "project")).toBe(false);
    expect(getSettingsSearchTargetScope("project-actions")?.scope).toBe("project-defaults");
    const streaming = getSettingsSearchTargetScope("response-streaming")!;
    expect(streaming.scope).toBe("project-defaults");
    expect(isSettingsSearchScopeAvailable(streaming.scope, "project")).toBe(true);
    for (const id of ["legacy-plan-mode", "legacy-context-window-indicator", "boring-sidebar"]) {
      expect(getSettingsSearchTargetScope(id)!.scope).toBeNull();
    }
  });
});

describe("auto-settlement search availability", () => {
  function environment(id: string, { connected = true, loaded = true } = {}) {
    return {
      environmentId: EnvironmentId.make(id),
      connection: { phase: connected ? ("connected" as const) : ("offline" as const) },
      serverConfig: loaded ? { environment: { capabilities: {} } } : null,
    };
  }

  const capable = environment("capable");
  const offline = environment("offline", { connected: false });
  const loading = environment("loading", { loaded: false });
  const environments = [capable, offline, loading];

  it("keeps results discoverable when one connected environment supports them", () => {
    const availability = getThreadAutoSettlementSearchAvailability(environments);
    expect(availability.eligibleEnvironmentIds).toEqual([capable.environmentId]);
    const items = filterAvailableSettingsSearchItems({
      hasEnvironment: true,
      hasProviderSettingsEnvironment: true,
      hasMacProviderSettingsEnvironment: false,

      hasThreadAutoSettlement: availability.eligibleEnvironmentIds.length > 0,
    });
    expect(searchSettings("auto-settle", items).map((item) => item.id)).toEqual([
      "auto-settle-inactive-threads",
      "auto-settle-merged-threads",
      "days-before-auto-settle",
      "keep-threads-with-pull-requests",
    ]);
  });

  it.each([offline, loading])(
    "does not render the target on $environmentId or silently fall back",
    (selected) => {
      expect(
        getThreadAutoSettlementSearchAvailability(environments, {
          kind: "environment",
          environmentIds: [selected.environmentId],
        }),
      ).toEqual({ eligibleEnvironmentIds: [capable.environmentId], isTargetAvailable: false });
    },
  );

  it("ignores offline and unloaded targets when all connected targets support the setting", () => {
    const selected = [capable, offline, loading];
    expect(
      getThreadAutoSettlementSearchAvailability(selected, {
        kind: "all",
        environmentIds: selected.map((entry) => entry.environmentId),
      }).isTargetAvailable,
    ).toBe(true);
  });
});

describe("source control host search items", () => {
  const definition = {
    ...UNKNOWN_SOURCE_CONTROL_CLIENT,
    kind: SourceControlProviderKind.make("example"),
    label: "Example",
    searchKeywords: ["sample"],
    settings: makeProviderSettingsSchema({ apiToken: Schema.String }),
  };

  it("lists a host by its label, its keywords, and its settings fields", () => {
    const items = sourceControlHostSearchItems([UNKNOWN_SOURCE_CONTROL_CLIENT, definition]);
    expect(items.map((item) => item.title)).toEqual(["Example credentials"]);
    expect(searchSettings("sample apitoken", items).map((item) => item.id)).toEqual([
      sourceControlHostSettingsSearchId("example"),
    ]);
  });

  it("lists a host with credentials by its accounts, token and CLI", () => {
    const items = sourceControlHostSearchItems([
      {
        ...definition,
        credentials: {
          cliName: "ex",
          cliLabel: "Example CLI",
          loginCommand: "ex login",
          tokenEnvVar: "EX_TOKEN",
          tokenAccess: "access",
          newTokenUrl: (host) => `https://${host}/tokens`,
        },
      },
    ]);
    expect(items.map((item) => item.title)).toEqual(["Example accounts and token"]);
    expect(searchSettings("ex switch accounts", items)).toHaveLength(1);
  });

  it.each([
    "Automatic worktree cleanup",
    "Delete worktrees with deleted threads",
    "Delete merged worktrees",
    "Delete inactive worktrees",
    "Delete settled worktrees",
    "Delete unchanged worktrees",
  ])("finds worktree cleanup by the displayed title %s", (title) => {
    expect(searchSettings(title).map((item) => item.id)).toContain("storage-worktrees");
  });

  it("finds the ChatGPT account row by its title", () => {
    expect(searchSettings("ChatGPT account")[0]?.id).toBe("providers");
  });

  it.each([
    ["Live Processes", "diagnostics"],
    ["Latest Failures", "diagnostics"],
    ["Most Common Failures", "diagnostics"],
    ["Slowest Spans", "diagnostics"],
    ["Top Span Names", "diagnostics"],
    ["Third-party notices", "open-source-licenses"],
  ])("finds %s by its displayed title", (title, id) => {
    expect(searchSettings(title)[0]?.id).toBe(id);
  });

  it("finds the built-in hosts by their own words", () => {
    expect(searchSettings("codeberg").map((item) => item.id)).toContain("source-control");
    expect(searchSettings("ghes").map((item) => item.id)).toContain(
      sourceControlHostSettingsSearchId("github"),
    );
  });
});

describe("movedSettingsPath", () => {
  it("sends old links to the page their row moved to", () => {
    expect(movedSettingsPath("/settings/general", "text-generation-model")).toBe(
      "/settings/threads",
    );
    expect(movedSettingsPath("/settings/source-control", "worktree-branch-naming")).toBe(
      "/settings/worktrees",
    );
    expect(movedSettingsPath("/settings/appearance", "diff-color-scheme")).toBe("/settings/diffs");
    expect(movedSettingsPath("/settings/storage", "storage-worktrees")).toBe("/settings/worktrees");
    expect(movedSettingsPath("/settings/storage", "")).toBe("/settings/maintenance");
    expect(movedSettingsPath("/settings/beta", "")).toBe("/settings/tools");
    expect(movedSettingsPath("/settings/labs", "")).toBe("/settings/tools");
    expect(movedSettingsPath("/settings/labs", "beta")).toBe("/settings/tools");
    expect(movedSettingsPath("/settings/labs", "simlock-hosts")).toBe("/settings/tools");
    expect(movedSettingsPath("/settings/labs", "mcp-gateway-beta")).toBe("/settings/tools");
    expect(movedSettingsPath("/settings/labs", "boring-sidebar")).toBe("/settings/general");
    expect(movedSettingsPath("/settings/labs", "broadcast-mode")).toBe("/settings/general");
    expect(movedSettingsPath("/settings/labs", "tool-call-visibility")).toBe("/settings/chat");
    expect(movedSettingsPath("/settings/labs", "legacy-features")).toBe("/settings/chat");
    expect(movedSettingsPath("/settings/labs", "legacy-plan-mode")).toBe("/settings/chat");
    expect(movedSettingsPath("/settings/labs", "background-compaction-beta")).toBe(
      "/settings/threads",
    );
    expect(movedSettingsPath("/settings/labs", "workflows-beta")).toBe("/settings/scheduled-tasks");
    expect(movedSettingsPath("/settings/labs", "workflow-skipped-runs")).toBe(
      "/settings/scheduled-tasks",
    );
    expect(movedSettingsPath("/settings/general", "notifications")).toBe("/settings/notifications");
    expect(movedSettingsPath("/settings/general", "thread-notifications")).toBe(
      "/settings/notifications",
    );
    expect(movedSettingsPath("/settings/general", "in-app-notifications")).toBe(
      "/settings/notifications",
    );
    expect(movedSettingsPath("/settings/general", "broadcast-mode")).toBeNull();
    expect(movedSettingsPath("/settings/general", "boring-sidebar")).toBeNull();
  });

  it("leaves current pages alone", () => {
    expect(movedSettingsPath("/settings/general", "time-format")).toBeNull();
    expect(movedSettingsPath("/settings/projects", "project-defaults")).toBeNull();
    expect(movedSettingsPath("/settings/connections", "remote-environments")).toBeNull();
    expect(movedSettingsPath("/settings/appearance", "theme")).toBeNull();
    expect(movedSettingsPath("/settings/notifications", "notifications")).toBeNull();
    expect(movedSettingsPath("/settings/chat", "tool-call-visibility")).toBeNull();
    expect(movedSettingsPath("/settings/tools", "mcp-gateway-beta")).toBeNull();
  });
});

it("finds Colors & themes and each displayed language name", () => {
  for (const [language, query] of [
    ["en", "Colors & themes"],
    ["zh", "颜色与主题"],
    ["en", "简体中文"],
    ["en", "Chinese (Simplified)"],
  ] as const) {
    const ids = searchSettings(query, undefined, language).map(({ id }) => id);
    expect(ids, `${language} ${query}`).toContain(
      query === "Colors & themes" || query === "颜色与主题" ? "theme" : "language",
    );
  }
});

it("finds controls by their section heading in both languages", () => {
  for (const query of ["Creation", "创建"]) {
    expect(searchSettings(query, undefined, "zh").map(({ id }) => id)).toEqual(
      expect.arrayContaining([
        "worktree-submodules",
        "start-from-origin",
        "storage-worktrees-location",
      ]),
    );
  }
  for (const query of ["Confirmations", "确认操作"]) {
    expect(searchSettings(query, undefined, "zh").map(({ id }) => id)).toEqual(
      expect.arrayContaining(["unpin-confirmation", "archive-confirmation", "delete-confirmation"]),
    );
  }
});

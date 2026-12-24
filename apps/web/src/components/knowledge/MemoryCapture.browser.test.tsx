import {
  ModelServiceConfig,
  ModelServiceId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProjectId,
  ServerProvider,
  type MemoryAgent,
  type MemoryCaptureState,
  type MemoryMaintenanceAction,
  type MemoryMaintenanceState,
  type UnifiedSettings,
} from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { setLanguagePreference } from "~/i18n";
import "~/index.css";

import { render } from "../../../test/render";
import { MemoryMaintenanceView, type MemoryMaintenanceViewProps } from "./MemoryMaintenance";

const primaryInstanceId = ProviderInstanceId.make("codex");
const serviceId = ModelServiceId.make("example");
const projectId = ProjectId.make("project-capture");
const decodeService = Schema.decodeSync(ModelServiceConfig);
const decodeProvider = Schema.decodeSync(ServerProvider);
const exampleService = decodeService({
  name: "Example AI",
  revision: 7,
  baseUrl: "https://example.test/v1",
  protocol: "openai-chat",
  enabled: true,
  models: [{ id: "reasoner-1", name: "Reasoner", capabilities: null }],
});
const providers: ReadonlyArray<ServerProvider> = [
  decodeProvider({
    instanceId: primaryInstanceId,
    driver: "codex",
    displayName: "Example AI",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    availability: "available",
    modelCatalogSource: "model-service",
    models: [
      {
        slug: "reasoner-1",
        name: "Reasoner",
        isCustom: false,
        isDefault: true,
        capabilities: null,
      },
    ],
  }),
];

function environmentSettings(options: { revision?: number; enabled?: boolean } = {}) {
  const settings: UnifiedSettings = {
    ...DEFAULT_UNIFIED_SETTINGS,
    providerInstances: {
      [primaryInstanceId]: {
        driver: ProviderDriverKind.make("codex"),
        displayName: "Example AI",
        enabled: options.enabled ?? true,
        modelService: { serviceId, modelIds: [] },
      },
    },
    modelServices: {
      [serviceId]: { ...exampleService, revision: options.revision ?? 7 },
    },
  };
  return settings;
}

const defaultEnvironmentSettings = environmentSettings();
const staleEnvironmentSettings = environmentSettings({ revision: 99 });
const unavailableEnvironmentSettings = environmentSettings({ enabled: false });
const primaryAgent: MemoryAgent = {
  modelSelection: { instanceId: primaryInstanceId, model: "reasoner-1" },
  serviceId,
  modelId: "reasoner-1",
  serviceRevision: 7,
};
const defaultCapture: MemoryCaptureState = {
  settings: { enabled: false, history: false, dailyLimit: 3 },
  lastRunAt: null,
  error: null,
  saved: 0,
  usedToday: 0,
  lastTitles: [],
};
const baseState: MemoryMaintenanceState = {
  revision: "maintenance-capture-1",
  settings: { schedule: "off", autoApply: false, agent: null },
  capture: defaultCapture,
  suggestions: [],
  originals: [],
  lastRunAt: null,
  error: null,
  canUndo: false,
  added: 0,
  running: false,
};

function fixture(
  stateOverrides: Partial<MemoryMaintenanceState> = {},
  propsOverrides: Partial<MemoryMaintenanceViewProps> = {},
) {
  const actions: MemoryMaintenanceAction[] = [];
  const state: MemoryMaintenanceState = { ...baseState, ...stateOverrides };
  const props: MemoryMaintenanceViewProps = {
    state,
    busy: false,
    error: null,
    environmentId: null,
    projectId,
    environmentSettings: defaultEnvironmentSettings,
    providers,
    send: async (action) => {
      actions.push(action);
      return true;
    },
    refresh: () => {},
    onClose: () => {},
    ...propsOverrides,
  };
  return { actions, props, state };
}

const button = (name: string | RegExp) =>
  page.getByRole("button", { name, exact: typeof name === "string" });

async function openCapture(label = "Automatic memory capture") {
  await page.getByText(label, { exact: true }).click();
}

async function viewport(width: number, height: number) {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, height);
  return {
    [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height),
  };
}

it("starts collapsed and off, requires a shared memory agent, and confirms finished-reply capture", async () => {
  const { actions, props, state } = fixture();
  await using screen = await render(<MemoryMaintenanceView {...props} />);
  await expect.element(page.getByText("Automatic memory capture", { exact: true })).toBeVisible();
  const disclosure = page
    .getByRole("group", { name: "Automatic memory capture" })
    .element() as HTMLDetailsElement;
  expect(disclosure.open).toBe(false);
  await expect.element(page.getByText("Off", { exact: true }).last()).toBeVisible();

  await openCapture();
  const enabled = page.getByRole("switch", { name: "Capture finished replies" });
  await enabled.click();
  await expect
    .element(page.getByText("Choose a memory agent before turning on a capture source."))
    .toBeVisible();
  expect(actions).toEqual([]);

  const agentState = {
    ...state,
    settings: { ...state.settings, agent: primaryAgent },
  };
  await screen.rerender(<MemoryMaintenanceView {...props} state={agentState} />);
  await expect
    .element(page.getByText("Uses Reasoner · Example AI, selected above.", { exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByRole("combobox", { name: "Capture model" }))
    .not.toBeInTheDocument();
  await expect
    .element(
      page.getByText(
        /Reasoner · Example AI receives regular user text and final assistant text for up to 5 target turns per request/,
      ),
    )
    .toBeVisible();
  await expect.element(page.getByText(/Capture runs as a single turn without tools/)).toBeVisible();
  await expect
    .element(
      page.getByText(
        /During maintenance, the memory agent can also search and read project source files with read-only tools/,
      ),
    )
    .toBeVisible();
  await expect
    .element(
      page.getByText(
        "Cox automatically saves only new project memories. Personal memories are excluded and no personal entries are created.",
      ),
    )
    .toBeVisible();

  await enabled.click();
  await expect.element(page.getByRole("alertdialog")).toBeVisible();
  await expect.element(page.getByText("Allow automatic memory capture?")).toBeVisible();
  await expect
    .element(page.getByText(/Weekly history is off, so older conversations are not included/))
    .toBeVisible();
  expect(actions).toEqual([]);
  await button("Cancel").click();
  expect(actions).toEqual([]);

  await enabled.click();
  await button("Allow and turn on").click();
  expect(actions).toEqual([
    {
      type: "capture",
      settings: { enabled: true, history: false, dailyLimit: 3 },
      serviceRevision: 7,
    },
  ]);
});

it("requires separate consent for weekly history without enabling new replies and discloses history privacy", async () => {
  const initialState = {
    ...baseState,
    settings: { ...baseState.settings, agent: primaryAgent },
  };
  const { actions, props, state } = fixture(initialState);
  await using screen = await render(<MemoryMaintenanceView {...props} />);
  await openCapture();
  const history = page.getByRole("switch", { name: "Review older conversations weekly" });
  await history.click();
  await expect.element(page.getByRole("alertdialog")).toBeVisible();
  await expect.element(page.getByText("Allow automatic memory capture?")).toBeVisible();
  await expect
    .element(
      page.getByText("Weekly history is on, so older conversations are also included.", {
        exact: true,
      }),
    )
    .toBeVisible();
  await expect
    .element(
      page.getByText(
        "Up to 3 completed batches per UTC day. The provider's privacy terms apply, and it may charge for failed requests too.",
        { exact: true },
      ),
    )
    .toBeVisible();
  expect(actions).toEqual([]);
  await button("Allow and turn on").click();
  expect(actions).toEqual([
    {
      type: "capture",
      settings: { enabled: false, history: true, dailyLimit: 3 },
      serviceRevision: 7,
    },
  ]);

  const historyCapture: MemoryCaptureState = {
    ...defaultCapture,
    settings: { ...defaultCapture.settings, history: true },
  };
  await screen.rerender(
    <MemoryMaintenanceView {...props} state={{ ...state, capture: historyCapture }} />,
  );
  await expect
    .element(page.getByText(/Weekly history also includes older conversations when enabled/))
    .toBeVisible();
  await expect.element(page.getByText(/Capture runs as a single turn without tools/)).toBeVisible();
});

it("pauses legacy capture without a memory agent and preserves settings, quota, and history state", async () => {
  const legacyCapture: MemoryCaptureState = {
    settings: { enabled: true, history: true, dailyLimit: 4 },
    lastRunAt: "2026-12-22T10:30:00.000Z",
    error: null,
    saved: 2,
    usedToday: 2,
    lastTitles: ["Legacy title one", "Legacy title two"],
    lastRunId: "capture-run-legacy",
  };
  const legacyState = {
    ...baseState,
    settings: { ...baseState.settings, schedule: "weekly" as const },
    capture: legacyCapture,
  };
  const { actions, props } = fixture(legacyState);
  await using _screen = await render(<MemoryMaintenanceView {...props} />);
  await expect
    .element(
      page.getByText(
        "Previously configured capture is paused until you choose a memory agent. Capture settings and quota are preserved.",
        { exact: true },
      ),
    )
    .toBeVisible();
  await openCapture();
  await expect.element(page.getByText("Paused", { exact: true })).toBeVisible();
  await expect
    .element(
      page.getByText(
        "Automatic memory capture is paused because no memory agent is selected. Capture settings and quota are preserved. Choose an agent above to resume.",
        { exact: true },
      ),
    )
    .toBeVisible();
  await expect
    .element(
      page.getByText("No memory agent selected. Choose one above before enabling capture.", {
        exact: true,
      }),
    )
    .toBeVisible();
  await expect
    .element(
      page.getByText(
        "Choose a memory agent above before enabling either source. Nothing is sent while no agent is selected.",
        { exact: true },
      ),
    )
    .toBeVisible();
  const enabled = page.getByRole("switch", { name: "Capture finished replies" });
  const history = page.getByRole("switch", { name: "Review older conversations weekly" });
  await expect.element(enabled).toBeChecked();
  await expect.element(history).toBeChecked();
  const limit = page.getByRole("spinbutton", { name: "Daily capture limit" });
  expect((limit.element() as HTMLInputElement).value).toBe("4");
  await expect
    .element(page.getByText("Completed batches today (UTC): 2 / 4", { exact: true }))
    .toBeVisible();
  await expect.element(page.getByText("Project memories saved: 2", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Legacy title one", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Legacy title two", { exact: true })).toBeVisible();
  await expect.element(page.getByText("capture-run-legacy", { exact: true })).toBeVisible();
  await limit.fill("5");
  await button("Save limit").click();
  await expect
    .element(
      page.getByText("Choose a memory agent before changing capture settings.", { exact: true }),
    )
    .toBeVisible();
  expect(actions).toEqual([]);
});

it("validates limits, snapshots revisions for consent, omits them for reductions and disabling, and blocks stale confirmation", async () => {
  const capture: MemoryCaptureState = {
    ...defaultCapture,
    settings: { enabled: true, history: false, dailyLimit: 3 },
  };
  const initialState = {
    ...baseState,
    settings: { ...baseState.settings, agent: primaryAgent },
    capture,
  };
  const { actions, props, state } = fixture(initialState);
  await using screen = await render(<MemoryMaintenanceView {...props} />);
  await openCapture();
  const limit = page.getByRole("spinbutton", { name: "Daily capture limit" });
  expect((limit.element() as HTMLInputElement).value).toBe("3");
  await limit.fill("21");
  await button("Save limit").click();
  await expect.element(page.getByText("Enter a whole number from 1 to 20.")).toBeVisible();
  expect(actions).toEqual([]);

  await limit.fill("5");
  await button("Save limit").click();
  await expect.element(page.getByRole("alertdialog")).toBeVisible();
  await expect.element(page.getByText("Change memory capture settings?")).toBeVisible();
  await expect.element(page.getByText(/Up to 5 completed batches per UTC day/)).toBeVisible();
  expect(actions).toEqual([]);
  await screen.rerender(
    <MemoryMaintenanceView {...props} environmentSettings={staleEnvironmentSettings} />,
  );
  await expect
    .element(
      page.getByText("Memory settings changed. Close this dialog and review the latest settings.", {
        exact: true,
      }),
    )
    .toBeVisible();
  await expect.element(button("Allow and save changes")).toBeDisabled();
  await button("Cancel").click();
  expect(actions).toEqual([]);

  await screen.rerender(
    <MemoryMaintenanceView {...props} environmentSettings={defaultEnvironmentSettings} />,
  );
  await limit.fill("5");
  await button("Save limit").click();
  await button("Allow and save changes").click();
  expect(actions).toEqual([
    {
      type: "capture",
      settings: { enabled: true, history: false, dailyLimit: 5 },
      serviceRevision: 7,
    },
  ]);

  const limitedCapture: MemoryCaptureState = {
    ...capture,
    settings: { ...capture.settings, dailyLimit: 5 },
  };
  await screen.rerender(
    <MemoryMaintenanceView {...props} state={{ ...state, capture: limitedCapture }} />,
  );
  await limit.fill("4");
  await button("Save limit").click();
  await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
  expect(actions[1]).toEqual({
    type: "capture",
    settings: { enabled: true, history: false, dailyLimit: 4 },
  });

  const reducedCapture: MemoryCaptureState = {
    ...limitedCapture,
    settings: { ...limitedCapture.settings, dailyLimit: 4 },
  };
  await screen.rerender(
    <MemoryMaintenanceView {...props} state={{ ...state, capture: reducedCapture }} />,
  );
  await page.getByRole("switch", { name: "Capture finished replies" }).click();
  await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
  expect(actions[2]).toEqual({
    type: "capture",
    settings: { enabled: false, history: false, dailyLimit: 4 },
  });
});

it("shows capture status, saved titles, localized errors, run IDs, and a narrow Chinese layout", async () => {
  await using _viewport = await viewport(320, 740);
  setLanguagePreference("zh");
  try {
    const capture: MemoryCaptureState = {
      settings: { enabled: true, history: true, dailyLimit: 3 },
      lastRunAt: "2026-12-22T10:30:00.000Z",
      error: "Memory capture failed: http_status (HTTP 403)",
      saved: 2,
      usedToday: 2,
      lastTitles: ["部署窗口", "回滚负责人"],
      lastRunId: "capture-run-zh",
    };
    const { props, state } = fixture({
      ...baseState,
      settings: { ...baseState.settings, agent: primaryAgent },
      capture,
    });
    await using screen = await render(<MemoryMaintenanceView {...props} />);
    await openCapture("自动提取项目记忆");
    await expect
      .element(
        page.getByText("提取失败：模型服务返回 HTTP 403。请检查服务、模型和凭据。", {
          exact: true,
        }),
      )
      .toBeVisible();
    await expect
      .element(
        page.getByText("本批次未扣减配额。Cox 会在一小时后重试，也可以先更换模型。", {
          exact: true,
        }),
      )
      .toBeVisible();
    await expect
      .element(page.getByText("今日已完成批次（UTC）：2 / 3", { exact: true }))
      .toBeVisible();
    await expect.element(page.getByText("已保存项目记忆：2", { exact: true })).toBeVisible();
    await expect.element(page.getByText(/上次提取/)).toBeVisible();
    await expect.element(page.getByText("部署窗口", { exact: true })).toBeVisible();
    await expect.element(page.getByText("回滚负责人", { exact: true })).toBeVisible();
    await expect.element(page.getByText("capture-run-zh", { exact: true })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "复制运行 ID" })).toBeVisible();
    await expect.element(page.getByText(/最多 5 个目标轮次/)).toBeVisible();
    await expect.element(page.getByText(/每个目标轮次都会附带上一轮作为上下文/)).toBeVisible();
    await expect.element(page.getByText(/每天（UTC）可完成 1–20 批提取/)).toBeVisible();
    await expect.element(page.getByText(/每 5 分钟检查一次新批次/)).toBeVisible();

    const dialog = page.getByRole("dialog", { name: /记忆维护/ }).element();
    expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
    page
      .getByRole("spinbutton", { name: "每日提取上限" })
      .element()
      .scrollIntoView({ block: "center" });
    await screen.rerender(
      <MemoryMaintenanceView
        {...props}
        state={{
          ...state,
          capture: { ...capture, error: "Memory capture interrupted." },
        }}
      />,
    );
    await expect.element(page.getByText("记忆提取已中断。", { exact: true })).toBeVisible();
    expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
  } finally {
    setLanguagePreference("en");
  }
});

it("localizes capture failures without raw upstream detail and clears the error and run ID after a retry", async () => {
  setLanguagePreference("zh");
  try {
    const failureCases: readonly (readonly [string, string])[] = [
      [
        "Memory capture failed: http_status (HTTP 403)",
        "提取失败：模型服务返回 HTTP 403。请检查服务、模型和凭据。",
      ],
      [
        "Memory capture failed: http_status",
        "提取失败：模型服务返回 HTTP 错误。请检查服务、模型和凭据。",
      ],
      [
        "Memory capture failed: incomplete_output (max_output_tokens)",
        "提取失败：模型在完成前达到了输出上限。请重试或选择输出上限更大的模型。",
      ],
      [
        "Memory capture failed: incomplete_output (content_filter)",
        "提取失败：服务提供商拦截了模型输出。请检查提供商的安全设置或选择其他模型。",
      ],
      [
        "Memory capture failed: incomplete_output",
        "提取失败：模型返回了不完整的响应。请重试或选择其他模型。",
      ],
      [
        "Memory capture failed: empty_output",
        "提取失败：模型返回了空输出。请检查所选记忆智能体后重试。",
      ],
      [
        "Memory capture failed: json_parse_error",
        "提取失败：模型返回了格式错误的 JSON。请重试或选择其他模型。",
      ],
      [
        "Memory capture failed: validation_rejected",
        "提取失败：模型输出未通过验证。请重试或选择其他模型。",
      ],
      ["Memory capture failed: timeout", "提取失败：模型请求超时。请稍后重试或选择更快的模型。"],
      [
        "Memory capture failed: source_changed",
        "提取失败：所选智能体或对话来源在提取前发生了变化。批次仍保留在队列中，请刷新后重试。",
      ],
      [
        "Memory capture failed: input_limit",
        "提取失败：输入超过大小限制。请删除不需要的项目记忆后重试。",
      ],
      [
        "Memory capture failed: response_limit",
        "提取失败：模型响应超过大小限制。请重试或选择其他模型。",
      ],
      [
        "Memory capture failed: model_unavailable",
        "提取失败：所选模型不可用。请选择已启用的模型和 Cox 绑定智能体。",
      ],
      [
        "Memory capture failed: request_failed",
        "提取失败：无法连接到模型服务。请检查服务 URL 和网络后重试。",
      ],
      [
        "Memory capture failed: upstream_error",
        "提取失败：服务提供商返回了上游错误。请稍后重试或选择其他模型。",
      ],
      [
        "Memory capture failed: agent_unavailable",
        "提取失败：所选记忆智能体不可用。请选择已启用的 Cox 绑定智能体或使用本地查重。",
      ],
      [
        "Memory capture failed: tool_denied",
        "提取失败：智能体使用了记忆提取不允许的工具。请重试。",
      ],
      ["Memory capture failed: tool_limit", "提取失败：智能体在完成前达到了工具使用上限。请重试。"],
      [
        "Memory capture failed: proposal_required",
        "提取失败：模型响应中没有可用的记忆。请重试或选择其他模型。",
      ],
      ["Memory capture failed: unknown_code", "提取失败：请检查所选记忆智能体后重试。"],
      [
        "Memory capture failed: upstream_error (raw-provider-secret)",
        "提取失败：服务提供商返回了上游错误。请稍后重试或选择其他模型。",
      ],
      ["Memory capture interrupted.", "记忆提取已中断。"],
      [
        "Project knowledge changed. Refresh before saving.",
        "记忆设置已更改。请刷新并查看最新设置后再重试。",
      ],
      [
        "Memory capture failed. Check the selected model.",
        "记忆提取失败。请检查所选记忆智能体后重试。",
      ],
      [
        "Memory capture failed. Check the selected model and try again.",
        "记忆提取失败。请检查所选记忆智能体后重试。",
      ],
      [
        "Memory analysis failed. Check the selected model and try again.",
        "记忆提取失败。请检查所选记忆智能体后重试。",
      ],
      ["upstream reflected raw-provider-secret", "记忆提取失败。请检查所选记忆智能体后重试。"],
    ];
    const baseCapture: MemoryCaptureState = {
      ...defaultCapture,
      settings: { enabled: true, history: false, dailyLimit: 3 },
    };
    const initialState = {
      ...baseState,
      settings: { ...baseState.settings, agent: primaryAgent },
      capture: { ...baseCapture, error: failureCases[0]![0], lastRunId: "capture-run-retry" },
    };
    const { props, state } = fixture(initialState);
    await using screen = await render(<MemoryMaintenanceView {...props} />);
    await openCapture("自动提取项目记忆");
    await expect.element(page.getByText("capture-run-retry", { exact: true })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "复制运行 ID" })).toBeVisible();
    for (const [wire, localized] of failureCases) {
      await screen.rerender(
        <MemoryMaintenanceView
          {...props}
          state={{
            ...state,
            capture: { ...baseCapture, error: wire, lastRunId: "capture-run-retry" },
          }}
        />,
      );
      await expect.element(page.getByText(localized, { exact: true })).toBeVisible();
    }
    expect(document.body.textContent).not.toContain("raw-provider-secret");

    const cleanedCapture: MemoryCaptureState = { ...baseCapture, error: null };
    await screen.rerender(
      <MemoryMaintenanceView {...props} state={{ ...state, capture: cleanedCapture }} />,
    );
    await expect
      .element(page.getByText("记忆提取失败。请检查所选记忆智能体后重试。", { exact: true }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByText("capture-run-retry", { exact: true }))
      .not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "复制运行 ID" })).not.toBeInTheDocument();
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  } finally {
    setLanguagePreference("en");
  }
});

it("reports stale and unavailable capture agents and blocks configuration changes", async () => {
  const capture: MemoryCaptureState = {
    ...defaultCapture,
    settings: { enabled: true, history: false, dailyLimit: 3 },
  };
  const initialState = {
    ...baseState,
    settings: { ...baseState.settings, agent: primaryAgent },
    capture,
  };
  const { actions, props } = fixture(initialState, {
    environmentSettings: staleEnvironmentSettings,
  });
  await using screen = await render(<MemoryMaintenanceView {...props} />);
  await expect
    .element(
      page.getByText(
        "The selected memory agent's service configuration changed. Reconfirm the agent before running it.",
      ),
    )
    .toBeVisible();
  await expect.element(button("Reconfirm agent")).toBeVisible();
  await openCapture();
  await expect
    .element(
      page.getByText(
        "The selected memory agent's service configuration changed. Reconfirm the agent or turn off capture sources.",
        { exact: true },
      ),
    )
    .toBeVisible();
  const limit = page.getByRole("spinbutton", { name: "Daily capture limit" });
  await limit.fill("5");
  await button("Save limit").click();
  await expect
    .element(
      page.getByText("Reconfirm the selected memory agent before changing capture settings.", {
        exact: true,
      }),
    )
    .toBeVisible();
  expect(actions).toEqual([]);

  await screen.rerender(
    <MemoryMaintenanceView {...props} environmentSettings={unavailableEnvironmentSettings} />,
  );
  await expect
    .element(
      page.getByText(
        "The selected memory agent is unavailable. Choose an enabled Cox-bound agent, use local duplicate checks, or turn off automatic capture.",
      ),
    )
    .toBeVisible();
  await expect
    .element(
      page.getByText(
        "No eligible Cox-bound agents are available. Bind an enabled provider instance to a model service, or use local duplicate checks only.",
        { exact: true },
      ),
    )
    .toBeVisible();
  await expect
    .element(
      page.getByText(
        "The selected memory agent is unavailable. Choose another agent or turn off capture sources.",
        { exact: true },
      ),
    )
    .toBeVisible();
  await page.getByRole("switch", { name: "Review older conversations weekly" }).click();
  await expect
    .element(
      page.getByText("Choose an available memory agent before changing capture settings.", {
        exact: true,
      }),
    )
    .toBeVisible();
  expect(actions).toEqual([]);
});

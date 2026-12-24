import type {
  MemoryCaptureSettings,
  MemoryCaptureState,
  MemoryMaintenanceAction,
  MemoryMaintenanceState,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { setLanguagePreference } from "~/i18n";
import "~/index.css";

import { render } from "../../../test/render";
import { MemoryMaintenanceView, type MemoryMaintenanceViewProps } from "./MemoryMaintenance";

const primaryModel = { serviceId: "example", modelId: "reasoner-1" };
const secondaryModel = { serviceId: "other", modelId: "reasoner-2" };
const models = [
  { ...primaryModel, label: "Reasoner · Example AI", serviceRevision: 7 },
  { ...secondaryModel, label: "Second Reasoner · Other AI", serviceRevision: 8 },
];
const defaultSettings: MemoryCaptureSettings = {
  enabled: false,
  history: false,
  model: null,
  dailyLimit: 3,
};
const defaultCapture: MemoryCaptureState = {
  settings: defaultSettings,
  lastRunAt: null,
  error: null,
  saved: 0,
  usedToday: 0,
  lastTitles: [],
};
const baseState: MemoryMaintenanceState = {
  revision: "maintenance-capture-1",
  settings: { schedule: "off", autoApply: false, model: null },
  capture: defaultCapture,
  suggestions: [],
  originals: [],
  lastRunAt: null,
  error: null,
  canUndo: false,
  added: 0,
  running: false,
};

function fixture(capture: MemoryCaptureState = defaultCapture) {
  const actions: MemoryMaintenanceAction[] = [];
  const state = { ...baseState, capture };
  const props: MemoryMaintenanceViewProps = {
    state,
    busy: false,
    error: null,
    models,
    send: async (action) => {
      actions.push(action);
      return true;
    },
    refresh: () => {},
    onClose: () => {},
  };
  return { actions, props, state };
}

const button = (name: string | RegExp) =>
  page.getByRole("button", { name, exact: typeof name === "string" });

async function openCapture() {
  await page.getByText("Automatic memory capture", { exact: true }).click();
  await expect
    .element(page.getByRole("switch", { name: "Capture finished replies" }))
    .toBeVisible();
}

async function viewport(width: number, height: number) {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, height);
  return {
    [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height),
  };
}

it("starts collapsed and off, requires a model, and confirms finished-reply capture", async () => {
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
    .element(page.getByText("Choose a capture model before turning on a source."))
    .toBeVisible();
  expect(actions).toEqual([]);

  await page.getByRole("combobox", { name: "Capture model" }).click();
  await page.getByRole("option", { name: models[0]!.label, exact: true }).click();
  expect(actions).toEqual([
    {
      type: "capture",
      settings: { ...defaultSettings, model: primaryModel },
      serviceRevision: 7,
    },
  ]);

  const selectedCapture: MemoryCaptureState = {
    ...defaultCapture,
    settings: { ...defaultSettings, model: primaryModel },
  };
  await screen.rerender(
    <MemoryMaintenanceView {...props} state={{ ...state, capture: selectedCapture }} />,
  );
  await expect
    .element(
      page.getByText(
        /Reasoner · Example AI receives regular user text and final assistant text for up to 5 target turns per request/,
      ),
    )
    .toBeVisible();
  await expect
    .element(page.getByText(/Each target includes the previous turn for context/))
    .toBeVisible();
  await expect.element(page.getByText(/Check for new batches every 5 minutes/)).toBeVisible();
  await expect
    .element(page.getByText(/Set a limit of 1–20 completed batches per project per UTC day/))
    .toBeVisible();

  await enabled.click();
  await expect.element(page.getByRole("alertdialog")).toBeVisible();
  await expect.element(page.getByText("Allow automatic memory capture?")).toBeVisible();
  await expect
    .element(page.getByText(/Weekly history is off, so older conversations are not included/))
    .toBeVisible();
  expect(actions).toHaveLength(1);
  await button("Cancel").click();
  expect(actions).toHaveLength(1);

  await enabled.click();
  await button("Allow and turn on").click();
  expect(actions).toEqual([
    {
      type: "capture",
      settings: { ...defaultSettings, model: primaryModel },
      serviceRevision: 7,
    },
    {
      type: "capture",
      settings: { ...defaultSettings, enabled: true, model: primaryModel },
      serviceRevision: 7,
    },
  ]);
});

it("requires separate consent for weekly history without enabling new replies", async () => {
  const capture = {
    ...defaultCapture,
    settings: { ...defaultSettings, model: primaryModel },
  };
  const { actions, props } = fixture(capture);
  await using _screen = await render(<MemoryMaintenanceView {...props} />);
  await openCapture();
  await page.getByRole("switch", { name: "Review older conversations weekly" }).click();
  await expect.element(page.getByRole("alertdialog")).toBeVisible();
  await expect
    .element(page.getByText("Weekly history is on, so older conversations are also included."))
    .toBeVisible();
  expect(actions).toEqual([]);
  await button("Allow and turn on").click();
  expect(actions).toEqual([
    {
      type: "capture",
      settings: {
        enabled: false,
        history: true,
        model: primaryModel,
        dailyLimit: 3,
      },
      serviceRevision: 7,
    },
  ]);
});

it("snapshots revisions for consent, omits them for reductions and disabling, and validates limits", async () => {
  const capture = {
    ...defaultCapture,
    settings: { ...defaultSettings, enabled: true, model: primaryModel },
  };
  const { actions, props, state } = fixture(capture);
  await using screen = await render(<MemoryMaintenanceView {...props} />);
  await openCapture();

  await page.getByRole("combobox", { name: "Capture model" }).click();
  await page.getByRole("option", { name: models[1]!.label, exact: true }).click();
  await expect.element(page.getByText("Change memory capture settings?")).toBeVisible();
  expect(actions).toEqual([]);
  await screen.rerender(
    <MemoryMaintenanceView
      {...props}
      models={models.map((model) => ({ ...model, serviceRevision: 99 }))}
    />,
  );
  await button("Allow and save changes").click();
  expect(actions).toEqual([
    {
      type: "capture",
      settings: { ...capture.settings, model: secondaryModel },
      serviceRevision: 8,
    },
  ]);

  const modelCapture = {
    ...capture,
    settings: { ...capture.settings, model: secondaryModel },
  };
  await screen.rerender(
    <MemoryMaintenanceView {...props} state={{ ...state, capture: modelCapture }} />,
  );
  const limit = page.getByRole("spinbutton", { name: "Daily capture limit" });
  expect((limit.element() as HTMLInputElement).value).toBe("3");
  await limit.fill("21");
  await button("Save limit").click();
  await expect.element(page.getByText("Enter a whole number from 1 to 20.")).toBeVisible();
  expect(actions).toHaveLength(1);

  await limit.fill("5");
  await button("Save limit").click();
  await expect.element(page.getByRole("alertdialog")).toBeVisible();
  await expect.element(page.getByText(/Up to 5 completed batches per UTC day/)).toBeVisible();
  expect(actions).toHaveLength(1);
  await button("Allow and save changes").click();
  expect(actions).toHaveLength(2);
  expect(actions[1]).toEqual({
    type: "capture",
    settings: { ...modelCapture.settings, dailyLimit: 5 },
    serviceRevision: 8,
  });

  const limitedCapture = {
    ...modelCapture,
    settings: { ...modelCapture.settings, dailyLimit: 5 },
  };
  await screen.rerender(
    <MemoryMaintenanceView {...props} state={{ ...state, capture: limitedCapture }} />,
  );
  await limit.fill("4");
  await button("Save limit").click();
  await button("Allow and save changes").click();
  expect(actions).toHaveLength(3);
  expect(actions[2]).toEqual({
    type: "capture",
    settings: { ...limitedCapture.settings, dailyLimit: 4 },
  });

  const reducedCapture = {
    ...limitedCapture,
    settings: { ...limitedCapture.settings, dailyLimit: 4 },
  };
  await screen.rerender(
    <MemoryMaintenanceView {...props} state={{ ...state, capture: reducedCapture }} />,
  );
  await page.getByRole("switch", { name: "Capture finished replies" }).click();
  expect(actions).toHaveLength(4);
  expect(actions[3]).toEqual({
    type: "capture",
    settings: { ...reducedCapture.settings, enabled: false },
  });
});

it("shows capture status, saved titles, localized errors, and a narrow Chinese layout", async () => {
  await using _viewport = await viewport(320, 740);
  setLanguagePreference("zh");
  try {
    const capture: MemoryCaptureState = {
      settings: {
        enabled: true,
        history: true,
        model: primaryModel,
        dailyLimit: 3,
      },
      lastRunAt: "2026-12-22T10:30:00.000Z",
      error: "Memory capture failed: http_status (HTTP 403)",
      saved: 2,
      usedToday: 2,
      lastTitles: ["部署窗口", "回滚负责人"],
    };
    const { props, state } = fixture(capture);
    await using screen = await render(<MemoryMaintenanceView {...props} />);
    await page.getByText("自动提取项目记忆", { exact: true }).click();
    await expect
      .element(page.getByText("提取失败：模型服务返回 HTTP 403。请检查服务、模型和凭据。"))
      .toBeVisible();
    await expect
      .element(
        page.getByText("本批次未扣减配额。Cox 会在一小时后重试，也可以先更换模型。", {
          exact: true,
        }),
      )
      .toBeVisible();
    await expect.element(page.getByText("今日已完成批次（UTC）：2 / 3")).toBeVisible();
    await expect.element(page.getByText("已保存项目记忆：2")).toBeVisible();
    await expect.element(page.getByText(/上次提取/)).toBeVisible();
    await expect.element(page.getByText("部署窗口", { exact: true })).toBeVisible();
    await expect.element(page.getByText("回滚负责人", { exact: true })).toBeVisible();
    await expect.element(page.getByText(/最多 5 个目标轮次/)).toBeVisible();
    await expect.element(page.getByText(/每个目标轮次都会附带上一轮作为上下文/)).toBeVisible();
    await expect.element(page.getByText(/每天（UTC）可完成 1–20 批提取/)).toBeVisible();
    await expect.element(page.getByText(/每 5 分钟检查一次新批次/)).toBeVisible();

    const dialog = page.getByRole("dialog", { name: /记忆维护/ }).element();
    expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
    await page
      .getByRole("combobox", { name: "提取模型" })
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
    await expect.element(page.getByText("记忆提取已中断。")).toBeVisible();
    expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
  } finally {
    setLanguagePreference("en");
  }
});

it("localizes capture failures without raw upstream detail and clears the error after a retry", async () => {
  setLanguagePreference("zh");
  try {
    const failureCases: readonly (readonly [string, string])[] = [
      [
        "Memory capture failed: http_status (HTTP 403)",
        "提取失败：模型服务返回 HTTP 403。请检查服务、模型和凭据。",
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
      ["Memory capture failed: empty_output", "提取失败：模型返回了空输出。请检查所选模型后重试。"],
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
        "提取失败：所选服务或对话来源在提取前发生了变化。批次仍保留在队列中，请重试。",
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
        "提取失败：所选模型不可用。请选择已启用的服务和可用模型。",
      ],
      [
        "Memory capture failed: request_failed",
        "提取失败：无法连接到模型服务。请检查服务 URL 和网络后重试。",
      ],
      [
        "Memory capture failed: upstream_error",
        "提取失败：服务提供商返回了上游错误。请稍后重试或选择其他模型。",
      ],
      ["Memory capture failed. Check the selected model.", "记忆提取失败。请检查所选模型后重试。"],
      ["Memory capture interrupted.", "记忆提取已中断。"],
      ["upstream reflected raw-provider-secret", "记忆提取失败。请检查所选模型后重试。"],
    ];
    const baseCapture: MemoryCaptureState = {
      ...defaultCapture,
      settings: { ...defaultSettings, enabled: true, model: primaryModel },
    };
    const { props, state } = fixture({ ...baseCapture, error: failureCases[0]![0] });
    await using screen = await render(<MemoryMaintenanceView {...props} />);
    await page.getByText("自动提取项目记忆", { exact: true }).click();
    for (const [wire, localized] of failureCases) {
      await screen.rerender(
        <MemoryMaintenanceView
          {...props}
          state={{ ...state, capture: { ...baseCapture, error: wire } }}
        />,
      );
      await expect.element(page.getByText(localized, { exact: true })).toBeVisible();
    }
    expect(document.body.textContent).not.toContain("raw-provider-secret");

    await screen.rerender(
      <MemoryMaintenanceView
        {...props}
        state={{
          ...state,
          capture: {
            ...baseCapture,
            error: "Memory capture failed: upstream_error (raw-provider-secret)",
          },
        }}
      />,
    );
    await expect
      .element(
        page.getByText("提取失败：服务提供商返回了上游错误。请稍后重试或选择其他模型。", {
          exact: true,
        }),
      )
      .toBeVisible();
    expect(document.body.textContent).not.toContain("raw-provider-secret");

    await screen.rerender(
      <MemoryMaintenanceView
        {...props}
        state={{ ...state, capture: { ...baseCapture, error: null } }}
      />,
    );
    await expect
      .element(
        page.getByText("提取失败：服务提供商返回了上游错误。请稍后重试或选择其他模型。", {
          exact: true,
        }),
      )
      .not.toBeInTheDocument();
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  } finally {
    setLanguagePreference("en");
  }
});

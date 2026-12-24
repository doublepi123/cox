import { RegistryContext } from "@effect/atom-react";
import {
  EnvironmentId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ServerProvider,
  ThreadId,
  type OrchestrationV2Run,
  type OrchestrationV2Subagent,
  type OrchestrationV2WorkflowGraph,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

const state = vi.hoisted(() => ({
  subagents: [] as ReadonlyArray<OrchestrationV2Subagent>,
  runs: [] as ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal">>,
  providers: undefined as ReadonlyArray<ServerProvider> | undefined,
}));

vi.mock(import("../../state/entities"), () => ({
  useQuietThreadProjection: (() => ({
    projection: { subagents: state.subagents, runs: state.runs },
  })) as never,
}));
vi.mock(import("../../state/environments"), () => ({
  useEnvironmentProviders: (() =>
    new Map([[environmentId, state.providers ?? [omoProvider]]])) as never,
}));

import { act, render } from "../../../test/render";
import { setLanguagePreference } from "../../i18n";
import { LANGUAGE_STORAGE_KEY, parseLanguagePreference } from "../../i18n/language";
import { appAtomRegistry } from "../../rpc/atomRegistry";
vi.mock(import("./OmoSubagentConsole"), () => ({
  OmoSubagentConsole: ({ subagentId }) => (
    <div data-testid="workflow-subagent-console">{subagentId}</div>
  ),
}));

import { OmoDagPanel as OmoDagPanelView } from "./OmoDagPanel";
import { ThreadActionTurnContext, type ThreadActionTurn } from "./useThreadActionTurn";

const environmentId = EnvironmentId.make("environment");
const threadId = ThreadId.make("parent");
const providerInstanceId = ProviderInstanceId.make("omo-native");
const ompProviderInstanceId = ProviderInstanceId.make("omp");
const ompDriver = ProviderDriverKind.make("omp");
const lunaSlug = "cox/cox-ms-b48d2c000c6f9eeadb1d336603fcde9bc3bc55214850cf8c";
const solSlug = "cox/cox-ms-48dfba02b993a68da066093e5a8c3bc99cc0e4a8234efe20";
const omoProvider = Schema.decodeSync(ServerProvider)({
  instanceId: providerInstanceId,
  driver: "omo",
  displayName: "Native OMO",
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-11-01T00:00:00.000Z",
  models: [
    { slug: lunaSlug, name: "GPT-6 Luna", isCustom: false, capabilities: null },
    { slug: solSlug, name: "GPT-6.1 Sol", isCustom: false, capabilities: null },
  ],
});

const ompProvider = Schema.decodeSync(ServerProvider)({
  instanceId: ompProviderInstanceId,
  driver: "omp",
  displayName: "Oh My Pi",
  enabled: true,
  installed: true,
  version: "19.8.6",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-11-01T00:00:00.000Z",
  models: [
    { slug: lunaSlug, name: "GPT-6 Luna", isCustom: false, capabilities: null },
    { slug: solSlug, name: "GPT-6.1 Sol", isCustom: false, capabilities: null },
  ],
});

const longLabel =
  "Build an extraordinarily long dependency node label_without-natural-breaks-<script>raw</script>";
const longPrompt =
  "Preserve this provider-owned prompt exactly.\n/path/to/source.ts:42\n<raw-output>do not translate</raw-output>";
const longOmpObjective =
  "Improve the LightPolish right sidebar task details so the Task label and parsed workpool objective are immediately readable in the narrow 260px graph column: keep the compact title and state visible, clamp the objective to four lines, reset disclosure and scroll state between nodes and retries, preserve the folded raw prompt on demand, and record apps/web/src/components/chat/OmoDagPanel.tsx plus apps/web/src/components/chat/OmoDagPanel.browser.test.tsx without horizontal overflow or duplicate placeholders.";
const bareOmpWorkpoolPrompt = [
  '<workpool pool="LightPolish" batch="LightPolish-1-b1">',
  "You are a worker in pool `LightPolish`. Complete every item below in order.",
  "After EACH item, call `yield` once as `{ key, data }` or `{ key, error }`:",
  "- `key`: the item's 1-based number.",
  "- `data`: its self-contained outcome/evidence value.",
  "",
  "Keep raw text like <raw-output>do not translate</raw-output> literal.",
  "## Item 1",
  "",
  longOmpObjective,
  "</workpool>",
].join("\n");
const malformedOmpWorkpoolPrompt = [
  '<workpool pool="LightPolish" batch="LightPolish-1-b2">',
  "You are a worker in pool `LightPolish`. Complete every item below in order.",
  "This wrapper never closes and has no item heading.",
  "<script>window.__lightPolishInjected = true</script>",
].join("\n");

function graph(
  overrides: Partial<OrchestrationV2WorkflowGraph> = {},
): OrchestrationV2WorkflowGraph {
  return {
    schemaVersion: 1,
    runId: "run-1",
    parentSessionId: "native-parent",
    generation: 3,
    lastSeq: 18,
    name: "Mass ULW implementation",
    status: "running",
    createdAt: 100,
    updatedAt: 500,
    nodes: [
      {
        id: "research",
        label: "Research",
        prompt: "Inspect the existing projection",
        state: "completed",
        attempt: 1,
        taskId: "task-research",
        model: "graph/research-model",
        childThreadId: ThreadId.make("child-research"),
      },
      {
        id: "design",
        label: "Design",
        prompt: "Design the graph",
        state: "paused",
        attempt: 2,
        model: solSlug,
        progress: "Paused at design review",
      },
      {
        id: "build",
        label: "Build",
        prompt: "Implement the graph",
        state: "running",
        attempt: 1,
        taskId: "task-build",
        model: solSlug,
      },
      {
        id: "pending",
        label: longLabel,
        prompt: longPrompt,
        state: "pending",
        attempt: 0,
      },
      {
        id: "failed",
        label: "Audit",
        prompt: "Audit the result",
        state: "failed",
        attempt: 4,
        lastError: { code: "native_failed", message: "Raw native error\n/path/to/file.ts:9" },
      },
    ],
    edges: [
      { from: "research", to: "design" },
      { from: "research", to: "build" },
      { from: "design", to: "pending" },
      { from: "build", to: "pending" },
      { from: "design", to: "failed" },
    ],
    waves: [
      { index: 0, nodeIds: ["research"] },
      { index: 1, nodeIds: ["design", "build"] },
      { index: 2, nodeIds: ["pending", "failed"] },
    ],
    criticalPath: ["research", "build", "pending"],
    ...overrides,
  };
}

function coordinator(
  value: OrchestrationV2WorkflowGraph,
  overrides: Partial<OrchestrationV2Subagent> = {},
): OrchestrationV2Subagent {
  return {
    id: NodeId.make("coordinator"),
    threadId,
    runId: null,
    parentNodeId: NodeId.make("parent-node"),
    origin: "provider_native",
    createdBy: "user",
    driver: ProviderDriverKind.make("omo"),
    providerInstanceId,
    providerThreadId: null,
    childThreadId: null,
    nativeTaskRef: null,
    prompt: "Coordinator prompt must not become a graph node",
    title: "Coordinator title must not become a graph node",
    model: null,
    status: "running",
    workflow: { name: value.name, phases: [], agents: [], graph: value },
    result: null,
    startedAt: DateTime.makeUnsafe("2026-11-01T00:00:00Z"),
    completedAt: null,
    updatedAt: DateTime.makeUnsafe("2026-11-01T00:02:00Z"),
    ...overrides,
  };
}

function nativeTask(
  taskId: string,
  overrides: Partial<OrchestrationV2Subagent> = {},
): OrchestrationV2Subagent {
  return coordinator(graph(), {
    id: NodeId.make(`native-${taskId}`),
    title: `Native ${taskId}`,
    prompt: "Native task projection",
    nativeTaskRef: { driver: ProviderDriverKind.make("omo"), nativeId: taskId, strength: "strong" },
    workflow: undefined,
    ...overrides,
  });
}

function ompGraph(
  overrides: Partial<OrchestrationV2WorkflowGraph> = {},
): OrchestrationV2WorkflowGraph {
  return graph({
    runId: "omp-batch-2",
    name: "review",
    nodes: [
      {
        id: "inspect",
        label: "Inspect OMP client graph",
        prompt: "Inspect the OMP batch graph",
        state: "completed",
        attempt: 1,
        taskId: "agent-inspect",
        model: lunaSlug,
      },
      {
        id: "build",
        label: "Wire OMP graph",
        prompt: "Link OMP graph nodes to native agents",
        state: "running",
        attempt: 2,
        taskId: "agent-build",
        model: solSlug,
      },
      {
        id: "verify",
        label: "Verify OMP graph",
        prompt: "Verify OMP native batch output",
        state: "failed",
        attempt: 3,
        taskId: "agent-verify",
        model: solSlug,
      },
      {
        id: "history",
        label: "Retry historical worker",
        prompt: "Retry with an old worker id",
        state: "running",
        attempt: 2,
        taskId: "agent-old",
      },
    ],
    edges: [
      { from: "inspect", to: "build" },
      { from: "inspect", to: "verify" },
      { from: "build", to: "verify" },
    ],
    waves: [
      { index: 0, nodeIds: ["inspect"] },
      { index: 1, nodeIds: ["build", "history"] },
      { index: 2, nodeIds: ["verify"] },
    ],
    ...overrides,
  });
}

function ompCoordinator(
  value: OrchestrationV2WorkflowGraph,
  overrides: Partial<OrchestrationV2Subagent> = {},
): OrchestrationV2Subagent {
  return coordinator(value, {
    id: NodeId.make("omp-coordinator"),
    driver: ompDriver,
    providerInstanceId: ompProviderInstanceId,
    ...overrides,
  });
}

function ompTask(
  taskId: string,
  overrides: Partial<OrchestrationV2Subagent> = {},
): OrchestrationV2Subagent {
  return ompCoordinator(ompGraph(), {
    id: NodeId.make(`omp-native-${taskId}`),
    title: `OMP ${taskId}`,
    prompt: "OMP native task projection",
    nativeTaskRef: { driver: ompDriver, nativeId: taskId, strength: "strong" },
    workflow: undefined,
    ...overrides,
  });
}

function polishGraph(attempt: number): OrchestrationV2WorkflowGraph {
  return ompGraph({
    runId: "LightPolish",
    name: "LightPolish",
    nodes: [
      {
        id: "worker",
        label: "Polish task details",
        prompt: bareOmpWorkpoolPrompt,
        state: "running",
        attempt,
        taskId: "polish-worker",
        model: solSlug,
        progress: "Clamping task details",
      },
      {
        id: "malformed",
        label: "Malformed wrapper",
        prompt: malformedOmpWorkpoolPrompt,
        state: "failed",
        attempt: 2,
        taskId: "polish-malformed",
        lastError: {
          code: "worker_failed",
          message: "Raw <script>alert('worker')</script> failure",
        },
      },
    ],
    edges: [],
    waves: [
      { index: 0, nodeIds: ["worker"] },
      { index: 1, nodeIds: ["malformed"] },
    ],
    criticalPath: ["worker"],
  });
}

const writeAmplificationObjective =
  "Quantitative modeling of write amplification vs read depth in LSM-tree storage engines";

function writeAmplificationGraph({
  retryState = "completed",
  extraFailure = false,
  status = "failed",
}: {
  readonly retryState?: OrchestrationV2WorkflowGraph["nodes"][number]["state"];
  readonly extraFailure?: boolean;
  readonly status?: OrchestrationV2WorkflowGraph["status"];
} = {}): OrchestrationV2WorkflowGraph {
  const nodes: Array<OrchestrationV2WorkflowGraph["nodes"][number]> = [
    {
      id: "lens-1",
      label: "LENS 1: Inventory write-amplification mechanisms",
      prompt: "Inventory write-amplification mechanisms",
      state: "completed",
      attempt: 1,
      taskId: "lens-1-worker",
      model: lunaSlug,
      startedAt: 1_100,
      completedAt: 2_000,
      progress: "Mechanisms catalogued",
    },
    {
      id: "lens-2",
      label: `LENS 2: ${writeAmplificationObjective}`,
      prompt: writeAmplificationObjective,
      state: "failed",
      attempt: 1,
      taskId: "lens-2-worker",
      model: solSlug,
      startedAt: 1_200,
      completedAt: 3_000,
      progress: "LENS 2 attempt stopped",
      lastError: {
        code: "assistant_error",
        message: `assistant_error: ${writeAmplificationObjective} failed`,
      },
    },
    {
      id: "lens-3",
      label: "LENS 3: Compare compaction-strategy tradeoffs",
      prompt: "Compare compaction-strategy tradeoffs",
      state: "completed",
      attempt: 1,
      taskId: "lens-3-worker",
      model: lunaSlug,
      startedAt: 1_300,
      completedAt: 2_500,
      progress: "Compaction tradeoffs compared",
    },
  ];
  if (extraFailure) {
    nodes.push({
      id: "lens-4",
      label: "LENS 4: Validate benchmark harness",
      prompt: "Validate benchmark harness",
      state: "failed",
      attempt: 1,
      taskId: "lens-4-worker",
      model: solSlug,
      startedAt: 1_400,
      completedAt: 2_800,
      progress: "Harness failed",
      lastError: {
        code: "worker_failed",
        message: "Benchmark harness exited with status 2",
      },
    });
  }
  nodes.push({
    id: "lens-2-retry",
    label: `LENS 2 (Retry): ${writeAmplificationObjective}`,
    prompt: writeAmplificationObjective,
    state: retryState,
    attempt: 2,
    taskId: "lens-2-worker",
    model: lunaSlug,
    startedAt: 4_000,
    ...(retryState === "completed" ? { completedAt: 5_000 } : {}),
  });
  return ompGraph({
    runId: "write-amplification",
    name: "Write amplification review",
    status,
    createdAt: 1_000,
    updatedAt: 6_000,
    nodes,
    edges: [{ from: "lens-1", to: "lens-3" }],
    waves: [
      {
        index: 0,
        nodeIds: ["lens-1", "lens-2", "lens-3", ...(extraFailure ? ["lens-4"] : [])],
      },
      { index: 1, nodeIds: ["lens-2-retry"] },
    ],
    criticalPath: ["lens-1", "lens-3"],
  });
}

function writeAmplificationSubagents(
  value: OrchestrationV2WorkflowGraph,
  {
    retryStatus = "completed",
    extraFailure = false,
  }: {
    readonly retryStatus?: OrchestrationV2Subagent["status"];
    readonly extraFailure?: boolean;
  } = {},
): ReadonlyArray<OrchestrationV2Subagent> {
  return [
    ompCoordinator(value),
    ompTask("lens-1-worker", {
      status: "completed",
      result: "Write-amplification mechanisms catalogued",
      model: lunaSlug,
    }),
    ompTask("lens-2-worker", {
      status: "failed",
      result: "assistant_error: LENS 2 attempt failed",
      model: solSlug,
    }),
    ompTask("lens-2-worker", {
      id: NodeId.make("omp-native-lens-2-worker-current"),
      status: retryStatus,
      ...(retryStatus === "completed" ? { result: "Quantitative model delivered" } : {}),
      model: lunaSlug,
      progress:
        retryStatus === "completed"
          ? "Quantified write amplification tradeoffs"
          : "Re-running quantitative model",
      updatedAt: DateTime.makeUnsafe("2026-11-01T00:05:00Z"),
    }),
    ompTask("lens-3-worker", {
      status: "completed",
      result: "Compaction strategies compared",
      model: lunaSlug,
    }),
    ...(extraFailure
      ? [
          ompTask("lens-4-worker", {
            status: "failed",
            result: "Benchmark harness exited with status 2",
            model: solSlug,
          }),
        ]
      : []),
  ];
}

function poolGraph({
  runId,
  name = runId,
  states,
  labels,
  createdAt = 1_000,
  updatedAt = createdAt + states.length * 1_000,
  status = states.every((state) => state === "completed") ? "completed" : "running",
  parentSessionId = "native-parent",
  upstream = {},
}: {
  readonly runId: string;
  readonly name?: string;
  readonly states: ReadonlyArray<OrchestrationV2WorkflowGraph["nodes"][number]["state"]>;
  readonly labels?: ReadonlyArray<string>;
  readonly createdAt?: number;
  readonly updatedAt?: number;
  readonly status?: OrchestrationV2WorkflowGraph["status"];
  readonly parentSessionId?: string;
  readonly upstream?: Readonly<Record<number, { runId: string; nodeId: string }>>;
}): OrchestrationV2WorkflowGraph {
  return graph({
    runId,
    name,
    status,
    createdAt,
    updatedAt,
    parentSessionId,
    nodes: states.map((state, index) => ({
      id: `node-${index + 1}`,
      label: labels?.[index] ?? `${name} task ${index + 1}`,
      prompt: `Perform ${labels?.[index] ?? `${name} task ${index + 1}`}`,
      state,
      attempt: 1,
      ...(upstream[index] === undefined ? {} : { upstreamTask: upstream[index] }),
    })),
    edges: states.slice(1).map((_, index) => ({
      from: `node-${index + 1}`,
      to: `node-${index + 2}`,
    })),
    waves: states.map((_, index) => ({ index, nodeIds: [`node-${index + 1}`] })),
    criticalPath: states.map((_, index) => `node-${index + 1}`),
  });
}

function poolCoordinator(
  id: string,
  value: OrchestrationV2WorkflowGraph,
  options: {
    readonly title?: string;
    readonly turnId?: RunId | null;
    readonly omp?: boolean;
  } = {},
): OrchestrationV2Subagent {
  const makeCoordinator = options.omp === true ? ompCoordinator : coordinator;
  return makeCoordinator(value, {
    id: NodeId.make(id),
    runId: options.turnId ?? null,
    title: options.title ?? `Coordinator ${id}`,
    prompt:
      options.omp === true
        ? (options.title ?? value.name)
        : "Coordinator prompt must not become a graph node",
    workflow: { name: options.title ?? value.name, phases: [], agents: [], graph: value },
  });
}

const panelTurn: ThreadActionTurn = {
  start: async () => false,
  busy: false,
  canStart: true,
  error: null,
  fullAccess: false,
};

function OmoDagPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <ThreadActionTurnContext.Provider value={panelTurn}>
        <OmoDagPanelView {...props} />
      </ThreadActionTurnContext.Provider>
    </RegistryContext.Provider>
  );
}

function languageScope() {
  const preference = parseLanguagePreference(localStorage.getItem(LANGUAGE_STORAGE_KEY));
  setLanguagePreference("en");
  return {
    [Symbol.dispose]() {
      state.subagents = [];
      state.runs = [];
      state.providers = undefined;
      setLanguagePreference(preference);
    },
  };
}

async function viewportScope(width: number, height = 900) {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, height);
  return {
    [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height),
  };
}

async function emitPointer(
  element: HTMLElement,
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
  point: { readonly id: number; readonly x: number; readonly y: number },
) {
  await act(() => {
    element.dispatchEvent(
      new PointerEvent(type, {
        pointerId: point.id,
        pointerType: "touch",
        isPrimary: point.id === 1,
        clientX: point.x,
        clientY: point.y,
        button: 0,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
}

function themeScope(theme: "light" | "dark") {
  const dark = document.documentElement.classList.contains("dark");
  const colorScheme = document.documentElement.style.colorScheme;
  document.documentElement.classList.toggle("dark", theme === "dark");
  document.documentElement.style.colorScheme = theme;
  return {
    [Symbol.dispose]() {
      document.documentElement.classList.toggle("dark", dark);
      document.documentElement.style.colorScheme = colorScheme;
    },
  };
}

it("renders real dependencies, waves, run metadata and links only for available children", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(1280);
  state.subagents = [
    coordinator(graph({ truncated: true })),
    nativeTask("task-research", {
      model: "graph/research-model",
      childThreadId: ThreadId.make("child-research"),
    }),
    nativeTask("task-build", {
      model: lunaSlug,
      progress: "Resolved native progress",
      childThreadId: ThreadId.make("child-build"),
    }),
  ];
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );

  await expect.element(screen.getByRole("heading", { name: "Dependency graph" })).toBeVisible();
  await expect
    .element(screen.getByRole("combobox", { name: "Dependency run" }))
    .toHaveValue("coordinator:run-1");
  expect(screen.container.textContent).toContain("Mass ULW implementation");
  expect(screen.container.textContent).toContain("Generation 3");
  expect(screen.container.textContent).toContain(
    "This graph is truncated. Some nodes may be omitted.",
  );
  expect(screen.container.querySelectorAll("[data-omo-dag-node]")).toHaveLength(5);
  expect(screen.container.querySelectorAll("[data-omo-dag-edge]")).toHaveLength(5);
  expect(screen.container.querySelectorAll("[data-omo-dag-node] a")).toHaveLength(0);
  expect(screen.container.textContent).not.toContain("Coordinator title must not become");
  expect(screen.container.textContent).toContain("Wave 1");
  expect(screen.container.textContent).toContain("Wave 3");
  const bounds = (id: string) => {
    const card = screen.container.querySelector(`[data-omo-dag-node="${id}"]`);
    if (!card) throw new Error(`Missing graph node ${id}`);
    return card.getBoundingClientRect();
  };
  const design = bounds("design");
  const build = bounds("build");
  expect(design.left).toBe(build.left);
  expect(design.bottom).toBeLessThan(build.top);
  expect(bounds("research").right).toBeLessThan(design.left);
  expect(build.right).toBeLessThan(bounds("pending").left);
  expect(
    screen.container.querySelector('[data-omo-dag-node="research"]')?.getAttribute("data-state"),
  ).toBe("completed");
  expect(
    screen.container.querySelector('[data-omo-dag-node="design"]')?.getAttribute("data-state"),
  ).toBe("paused");
  expect(
    screen.container.querySelector('[data-omo-dag-node="failed"]')?.getAttribute("data-state"),
  ).toBe("failed");
  await expect
    .element(screen.getByRole("link", { name: "Open graph node Research" }))
    .toHaveAttribute("href", "/environment/child-research");
  await expect
    .element(screen.getByRole("link", { name: "Open graph node Build" }))
    .toHaveAttribute("href", "/environment/child-build");
  await expect
    .element(screen.getByRole("button", { name: `Select graph node ${longLabel}` }))
    .toHaveAttribute("aria-pressed", "false");
  expect(screen.container.querySelectorAll("a")).toHaveLength(2);
  await expect
    .element(
      screen.getByRole("link", { name: "Open graph node Build" }).getByText("GPT-6 Luna", {
        exact: true,
      }),
    )
    .toBeVisible();
  expect(screen.container.querySelector("[data-omo-dag-details]")?.textContent).toContain(
    "GPT-6 Luna",
  );
  expect(screen.container.textContent).toContain("Resolved native progress");
  expect(screen.container.textContent).toContain("graph/research-model");

  await screen.getByRole("button", { name: "Select graph node Audit" }).click();
  expect(screen.container.querySelector("[data-omo-dag-details]")?.textContent).toContain(
    "Raw native error\n/path/to/file.ts:9",
  );
  expect(screen.container.querySelector("raw-output")).toBeNull();
  expect(screen.container.querySelector("script")).toBeNull();

  await act(() => setLanguagePreference("zh"));
  await expect.element(screen.getByRole("heading", { name: "依赖图" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "列表视图" })).toBeVisible();
  expect(screen.container.textContent).toContain("GPT-6 Luna");
  expect(screen.container.textContent).toContain("Raw native error\n/path/to/file.ts:9");
  await screen.getByRole("link", { name: "打开图节点：Research" }).click();
  expect(screen.router?.state.location.pathname).toBe("/environment/child-research");
});

it("supports zoom, reset, fit, keyboard pan and wheel scrolling without graph mutations", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(1280);
  state.subagents = [coordinator(graph())];
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );
  const viewport = screen.getByRole("region", { name: "Interactive dependency graph" });
  await expect.element(viewport).toBeVisible();
  const scale = () => Number(viewport.element().getAttribute("data-scale"));
  const panX = () => Number(viewport.element().getAttribute("data-pan-x"));
  const panY = () => Number(viewport.element().getAttribute("data-pan-y"));
  const initialScale = scale();

  await screen.getByRole("button", { name: "Zoom graph in" }).click();
  expect(scale()).toBeGreaterThan(initialScale);
  await screen.getByRole("button", { name: "Reset graph view" }).click();
  expect(scale()).toBe(1);
  await screen.getByRole("button", { name: "Zoom graph out" }).click();
  expect(scale()).toBeLessThan(1);
  await screen.getByRole("button", { name: "Fit graph" }).click();
  expect(scale()).toBeLessThanOrEqual(1);

  await act(() => viewport.element().focus());
  const initialX = panX();
  await userEvent.keyboard("{ArrowRight}");
  expect(panX()).toBeLessThan(initialX);
  await userEvent.keyboard("{ArrowLeft}");
  expect(panX()).toBe(initialX);
  const initialY = panY();
  const wheel = new WheelEvent("wheel", { deltaY: 48, bubbles: true, cancelable: true });
  await act(() => {
    viewport.element().dispatchEvent(wheel);
  });
  expect(wheel.defaultPrevented).toBe(true);
  expect(panY()).toBe(initialY - 48);
  await userEvent.keyboard("0");
  expect(scale()).toBe(1);
  expect(screen.container.querySelectorAll("[data-omo-dag-edge]")).toHaveLength(5);
  expect(screen.container.querySelectorAll("input, textarea, [contenteditable=true]")).toHaveLength(
    0,
  );
});

it("keeps the selected run stable across projection refreshes and run ordering changes", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(1280);
  const older = graph({
    runId: "older",
    name: "Older run",
    status: "completed",
    updatedAt: 100,
  });
  const newer = graph({ runId: "newer", name: "Newer run", updatedAt: 500 });
  state.subagents = [
    coordinator(older, { id: NodeId.make("first") }),
    coordinator(newer, { id: NodeId.make("second") }),
  ];
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );
  const picker = screen.getByRole("combobox", { name: "Dependency run" });
  await picker.selectOptions("first:older");
  await expect.element(picker).toHaveValue("first:older");
  expect(screen.container.textContent).toContain("Older run");

  state.subagents = [
    coordinator(older, { id: NodeId.make("first") }),
    coordinator(
      { ...newer, generation: 4, lastSeq: 19, updatedAt: 900 },
      { id: NodeId.make("second") },
    ),
  ];
  await screen.rerender(<OmoDagPanel environmentId={environmentId} threadId={threadId} />);
  await expect.element(picker).toHaveValue("first:older");
  expect(screen.container.textContent).toContain("Older run");
  expect(screen.container.querySelectorAll("[data-omo-dag-node]")).toHaveLength(5);
});

it.each([
  { width: 320, theme: "light" },
  { width: 360, theme: "dark" },
  { width: 390, theme: "light" },
  { width: 1280, theme: "dark" },
] as const)(
  "keeps graph, list and raw details usable at $width px in $theme mode",
  async ({ width, theme }) => {
    using _language = languageScope();
    await using _viewport = await viewportScope(width);
    using _theme = themeScope(theme);
    state.subagents = [coordinator(graph())];
    const container = document.createElement("div");
    container.style.width = `${Math.min(width - 8, 420)}px`;
    container.style.maxWidth = "100%";
    container.style.margin = "0 auto";
    await using screen = await render(
      <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
      { container },
    );
    const panel = screen.container.querySelector("[data-omo-dag-panel]")!;
    const rectangle = panel.getBoundingClientRect();
    expect(rectangle.left).toBeGreaterThanOrEqual(0);
    expect(rectangle.right).toBeLessThanOrEqual(width);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
    const initialView = width < 640 ? "List view" : "Graph view";
    await expect
      .element(screen.getByRole("button", { name: initialView }))
      .toHaveAttribute("aria-pressed", "true");

    await screen.getByRole("button", { name: "List view" }).click();
    await expect
      .element(screen.getByRole("button", { name: "List view" }))
      .toHaveAttribute("aria-pressed", "true");
    await expect
      .element(screen.getByText(`Depends on Design, Build`, { exact: true }))
      .toBeVisible();
    await screen.getByRole("button", { name: `Select graph node ${longLabel}` }).click();
    await expect.element(screen.getByText(longPrompt, { exact: true })).toBeVisible();
    expect(screen.container.querySelector("[data-omo-dag-details]")?.textContent).toContain(
      longLabel,
    );
    expect(screen.container.querySelector("raw-output")).toBeNull();
    expect(screen.container.querySelector("script")).toBeNull();
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
    await screen.getByRole("button", { name: "Graph view" }).click();
    await expect
      .element(screen.getByRole("region", { name: "Interactive dependency graph" }))
      .toBeVisible();
  },
);

it("expands the current run into a larger graph dialog", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(1280);
  state.subagents = [coordinator(graph())];
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );
  const sideViewport = screen.getByRole("region", { name: "Interactive dependency graph" });
  await expect.element(sideViewport).toBeVisible();

  await screen.getByRole("button", { name: "Expand graph" }).click();
  const dialog = page.getByRole("dialog", { name: "Mass ULW implementation" });
  await expect.element(dialog).toBeVisible();
  const expandedViewport = dialog.getByRole("region", { name: "Interactive dependency graph" });
  await expect.element(expandedViewport).toBeVisible();
  const side = sideViewport.element().getBoundingClientRect();
  await expect
    .poll(() => expandedViewport.element().getBoundingClientRect().width)
    .toBeGreaterThan(side.width);
  await expect
    .poll(() => expandedViewport.element().getBoundingClientRect().height)
    .toBeGreaterThan(side.height);
  expect(dialog.element().querySelectorAll("[data-omo-dag-node]")).toHaveLength(5);
  expect(dialog.element().textContent).toContain("1/5");
});

it("shares node selection between the expanded dialog and the side panel", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(1280);
  state.subagents = [coordinator(graph())];
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );
  await screen.getByRole("button", { name: "Expand graph" }).click();
  const dialog = page.getByRole("dialog", { name: "Mass ULW implementation" });
  await expect.element(dialog).toBeVisible();

  await dialog.getByRole("button", { name: "Select graph node Audit" }).click();
  await expect
    .element(dialog.getByRole("button", { name: "Select graph node Audit" }))
    .toHaveAttribute("aria-pressed", "true");
  expect(dialog.element().querySelector("[data-omo-dag-details]")?.textContent).toContain(
    "Raw native error\n/path/to/file.ts:9",
  );

  await dialog.getByRole("button", { name: "Close" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Select graph node Audit" }))
    .toHaveAttribute("aria-pressed", "true");
  expect(screen.container.querySelector("[data-omo-dag-details]")?.textContent).toContain(
    "Raw native error\n/path/to/file.ts:9",
  );
});

it("closes the expanded graph with Escape and returns focus to the expand button", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(1280);
  state.subagents = [coordinator(graph())];
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );
  const expand = screen.getByRole("button", { name: "Expand graph" });
  await expand.click();
  const dialog = page.getByRole("dialog", { name: "Mass ULW implementation" });
  await expect.element(dialog).toBeVisible();
  const viewport = dialog.getByRole("region", { name: "Interactive dependency graph" });
  await act(() => viewport.element().focus());
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(dialog).toBeVisible();

  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(expand).toHaveFocus();
});

it("opens the expanded graph on double-click of empty side canvas only", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(1280);
  state.subagents = [coordinator(graph())];
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );
  const viewport = screen.getByRole("region", { name: "Interactive dependency graph" });
  await expect.element(viewport).toBeVisible();
  const dialog = page.getByRole("dialog", { name: "Mass ULW implementation" });

  await userEvent.dblClick(screen.getByRole("button", { name: "Select graph node Audit" }));
  expect(document.querySelector("[data-omo-dag-expanded]")).toBeNull();

  await userEvent.dblClick(viewport, { position: { x: 4, y: 4 } });
  await expect.element(dialog).toBeVisible();
});

it("defaults a 390px phone to waves and opens a full-screen graph with one tap", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(390, 844);
  state.subagents = [coordinator(graph())];
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );
  await expect
    .element(screen.getByRole("button", { name: "List view" }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByText("Depends on Design, Build", { exact: true })).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Select graph node Design" }).element().textContent,
  ).toContain("GPT-6.1 Sol");
  const graphToggle = screen.getByRole("button", { name: "Graph view" });
  expect(graphToggle.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(44);

  await graphToggle.click();

  const dialog = page.getByRole("dialog", { name: "Mass ULW implementation" });
  await expect.element(dialog).toBeVisible();
  await expect
    .element(dialog.getByRole("region", { name: "Interactive dependency graph" }))
    .toBeVisible();
  await expect.poll(() => dialog.element().getBoundingClientRect().width).toBe(390);
  await expect.poll(() => dialog.element().getBoundingClientRect().height).toBe(844);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
});

it("pans and clamps touch pinch zoom without invalid transforms or captured pointers", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(390, 844);
  state.subagents = [coordinator(graph())];
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );
  await screen.getByRole("button", { name: "Graph view" }).click();
  const dialog = page.getByRole("dialog", { name: "Mass ULW implementation" });
  const viewport = dialog.getByRole("region", { name: "Interactive dependency graph" });
  await expect.element(viewport).toBeVisible();
  const viewportElement = viewport.element();
  if (!(viewportElement instanceof HTMLElement)) throw new Error("Missing HTML graph viewport");
  const element = viewportElement;
  const captured = new Set<number>();
  const spies = [
    vi.spyOn(element, "setPointerCapture").mockImplementation((pointerId) => {
      captured.add(pointerId);
    }),
    vi
      .spyOn(element, "hasPointerCapture")
      .mockImplementation((pointerId) => captured.has(pointerId)),
    vi.spyOn(element, "releasePointerCapture").mockImplementation((pointerId) => {
      captured.delete(pointerId);
    }),
  ];
  using _captures = {
    [Symbol.dispose]() {
      for (const spy of spies) spy.mockRestore();
    },
  };
  const scale = () => Number(element.getAttribute("data-scale"));
  const panX = () => Number(element.getAttribute("data-pan-x"));
  const panY = () => Number(element.getAttribute("data-pan-y"));

  const initialX = panX();
  const initialY = panY();
  await emitPointer(element, "pointerdown", { id: 1, x: 100, y: 100 });
  await emitPointer(element, "pointermove", { id: 1, x: 140, y: 130 });
  await emitPointer(element, "pointerup", { id: 1, x: 140, y: 130 });
  expect(panX()).toBe(initialX + 40);
  expect(panY()).toBe(initialY + 30);
  expect(captured.size).toBe(0);

  await emitPointer(element, "pointerdown", { id: 1, x: 100, y: 100 });
  await emitPointer(element, "pointerdown", { id: 2, x: 200, y: 100 });
  expect(captured).toEqual(new Set([1, 2]));
  await emitPointer(element, "pointermove", { id: 2, x: 600, y: 100 });
  expect(scale()).toBe(2);
  await emitPointer(element, "pointermove", { id: 2, x: 1000, y: 100 });
  expect(scale()).toBe(2);
  await emitPointer(element, "pointermove", { id: 2, x: 105, y: 100 });
  expect(scale()).toBe(0.35);
  await emitPointer(element, "pointermove", { id: 2, x: 100, y: 100 });
  expect(scale()).toBe(0.35);
  expect(Number.isFinite(panX())).toBe(true);
  expect(Number.isFinite(panY())).toBe(true);
  await emitPointer(element, "pointermove", { id: 2, x: 200, y: 100 });
  await emitPointer(element, "pointermove", { id: 2, x: 1000, y: 100 });
  expect(scale()).toBe(2);

  await emitPointer(element, "pointercancel", { id: 2, x: 1000, y: 100 });
  expect(captured).toEqual(new Set([1]));
  const cancelledX = panX();
  const cancelledY = panY();
  await emitPointer(element, "pointermove", { id: 2, x: 1200, y: 200 });
  expect(panX()).toBe(cancelledX);
  expect(panY()).toBe(cancelledY);
  await emitPointer(element, "pointercancel", { id: 1, x: 100, y: 100 });
  expect(captured.size).toBe(0);
  await emitPointer(element, "pointermove", { id: 1, x: 300, y: 300 });
  expect(panX()).toBe(cancelledX);
  expect(panY()).toBe(cancelledY);

  const graphSurface = element.querySelector<HTMLElement>(".origin-top-left");
  expect(graphSurface?.style.transform).not.toMatch(/NaN|Infinity/);
  expect(Number.isFinite(scale())).toBe(true);
});

it("shows OMP batch dependencies, retries and opens only the current native worker", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(1280);
  state.providers = [ompProvider];
  const omp = ompGraph();
  state.subagents = [
    ompCoordinator(omp),
    ompTask("agent-inspect", { status: "completed", model: lunaSlug }),
    ompTask("agent-build", {
      status: "failed",
      result: "Historical build failure",
      model: lunaSlug,
      progress: "Old attempt progress",
    }),
    ompTask("agent-build", {
      id: NodeId.make("omp-native-agent-build-current"),
      status: "running",
      model: solSlug,
      progress: "Linking OMP nodes",
    }),
    ompTask("agent-verify", {
      status: "failed",
      result: "Verify native failure from OMP worker",
      model: solSlug,
    }),
    ompTask("agent-old", { status: "failed", result: "Old worker failure", model: lunaSlug }),
  ];
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );

  await expect.element(screen.getByRole("heading", { name: "Dependency graph" })).toBeVisible();
  await expect
    .element(screen.getByRole("combobox", { name: "Dependency run" }))
    .toHaveValue("omp-coordinator:omp-batch-2");
  expect(screen.container.textContent).toContain("review");
  expect(screen.container.textContent).toContain("Oh My Pi");
  expect(screen.container.textContent).not.toContain("OMO");
  expect(screen.container.querySelectorAll("[data-omo-dag-node]")).toHaveLength(4);
  expect(screen.container.querySelectorAll("[data-omo-dag-edge]")).toHaveLength(3);
  expect(screen.container.textContent).toContain("Wave 1");
  expect(screen.container.textContent).toContain("Wave 3");
  expect(screen.container.querySelector('[data-omo-dag-node="build"]')?.textContent).toContain(
    "Attempt 2",
  );

  await screen.getByRole("button", { name: "Select graph node Wire OMP graph" }).click();
  const details = screen.container.querySelector("[data-omo-dag-details]");
  expect(details?.textContent).toContain("Inspect OMP client graph");
  expect(details?.textContent).toContain("GPT-6.1 Sol");
  expect(screen.container.textContent).toContain("Linking OMP nodes");
  expect(details?.textContent).not.toContain("Old attempt progress");
  await screen.getByRole("button", { name: "Open workflow subagent" }).click();
  await expect
    .element(screen.getByTestId("workflow-subagent-console"))
    .toHaveTextContent("omp-native-agent-build-current");

  await screen.getByRole("button", { name: "Select graph node Verify OMP graph" }).click();
  const verifyDetails = screen.container.querySelector("[data-omo-dag-details]");
  expect(verifyDetails?.textContent).toContain("Verify native failure from OMP worker");
  const attemptLabel = Array.from(verifyDetails?.querySelectorAll("dt") ?? []).find(
    (label) => label.textContent === "Attempt",
  );
  expect(attemptLabel?.nextElementSibling?.textContent).toBe("3");

  await screen.getByRole("button", { name: "Select graph node Retry historical worker" }).click();
  expect(screen.getByRole("button", { name: "Open workflow subagent" }).query()).toBeNull();
  expect(screen.container.querySelector("[data-omo-dag-details]")?.textContent).not.toContain(
    "GPT-6 Luna",
  );
});

it("renders OMP waves on a compact phone without labelling it OMO", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(390, 844);
  state.providers = [];
  state.subagents = [ompCoordinator(ompGraph()), ompTask("agent-build")];
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );
  await expect
    .element(screen.getByRole("button", { name: "List view" }))
    .toHaveAttribute("aria-pressed", "true");
  await expect
    .element(
      screen.getByText("Depends on Inspect OMP client graph, Wire OMP graph", { exact: true }),
    )
    .toBeVisible();
  expect(screen.container.textContent).toContain("Oh My Pi");
  expect(screen.container.textContent).not.toContain("OMO");
  expect(screen.container.textContent).toContain("Wave 2");
  await screen.getByRole("button", { name: "Graph view" }).click();
  const dialog = page.getByRole("dialog", { name: "review" });
  await expect.element(dialog).toBeVisible();
  await expect
    .element(dialog.getByRole("region", { name: "Interactive dependency graph" }))
    .toBeVisible();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
});

it("returns no panel for graph-less workflows", async () => {
  using _language = languageScope();
  const source = coordinator(graph());
  state.subagents = [{ ...source, workflow: { phases: [], agents: [] } }];
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );
  expect(screen.container.querySelector("[data-omo-dag-panel]")).toBeNull();
});

it("opens the latest native subagent for a workflow node and never links an unassigned node", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(1280);
  const initial = graph();
  state.subagents = [coordinator(initial), nativeTask("task-build")];
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );
  await screen.getByRole("button", { name: "Select graph node Build" }).click();
  await screen.getByRole("button", { name: "Open workflow subagent" }).click();
  await expect
    .element(screen.getByTestId("workflow-subagent-console"))
    .toHaveTextContent("native-task-build");

  const retry = {
    ...initial,
    lastSeq: initial.lastSeq + 1,
    nodes: initial.nodes.map((node) =>
      node.id === "build" ? { ...node, taskId: "task-build-retry", attempt: 2 } : node,
    ),
  };
  state.subagents = [coordinator(retry), nativeTask("task-build"), nativeTask("task-build-retry")];
  await screen.rerender(<OmoDagPanel environmentId={environmentId} threadId={threadId} />);
  expect(screen.getByTestId("workflow-subagent-console").query()).toBeNull();
  await screen.getByRole("button", { name: "Open workflow subagent" }).click();
  await expect
    .element(screen.getByTestId("workflow-subagent-console"))
    .toHaveTextContent("native-task-build-retry");

  await screen.getByRole("button", { name: `Select graph node ${longLabel}` }).click();
  expect(screen.getByRole("button", { name: "Open workflow subagent" }).query()).toBeNull();
});

it("summarizes 5+3+2 completed pools in true newest-first order with only the newest expanded", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(1280);
  const newest = poolGraph({
    runId: "release-pool",
    name: "Release checklist",
    states: ["completed", "completed"],
    createdAt: 1_000,
    updatedAt: 5_000,
  });
  const middle = poolGraph({
    runId: "review-pool",
    name: "Review checklist",
    states: ["completed", "completed", "completed"],
    createdAt: 1_000,
    updatedAt: 4_000,
  });
  const oldest = poolGraph({
    runId: "build-pool",
    name: "Build checklist",
    states: Array.from({ length: 5 }, () => "completed" as const),
    createdAt: 1_000,
    updatedAt: 3_000,
  });
  state.subagents = [
    poolCoordinator("oldest", oldest),
    poolCoordinator("newest", newest),
    poolCoordinator("middle", middle),
  ];
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );

  await expect.element(screen.getByRole("heading", { name: "Session tasks" })).toBeVisible();
  await expect.element(screen.getByRole("combobox", { name: "Dependency run" })).toHaveValue("all");
  const progress = screen.getByRole("progressbar", { name: "Session progress" });
  await expect.element(progress).toHaveAttribute("aria-valuenow", "10");
  await expect.element(progress).toHaveAttribute("aria-valuemax", "10");
  const groups = Array.from(screen.container.querySelectorAll("[data-omo-dag-run]"));
  expect(groups.map((group) => group.getAttribute("data-omo-dag-run"))).toEqual([
    "newest:release-pool",
    "middle:review-pool",
    "oldest:build-pool",
  ]);
  expect(groups[0]?.querySelectorAll("[data-omo-dag-node]")).toHaveLength(2);
  expect(groups[1]?.querySelectorAll("[data-omo-dag-node]")).toHaveLength(0);
  expect(groups[2]?.querySelectorAll("[data-omo-dag-node]")).toHaveLength(0);
  expect(groups[0]?.textContent).toContain("2/2");
  expect(groups[0]?.textContent).toContain("4s");
  expect(groups[0]?.querySelector("time")?.getAttribute("datetime")).toBe(
    new Date(5_000).toISOString(),
  );

  await screen.getByRole("button", { name: "List view" }).click();
  expect(groups[0]?.querySelectorAll("[data-omo-dag-list-node]")).toHaveLength(2);
  await screen.getByRole("button", { name: /^Completed/ }).click();
  expect(screen.container.querySelectorAll("[data-omo-dag-list-node]")).toHaveLength(10);
  await screen.getByRole("button", { name: /^Running/ }).click();
  await expect.element(screen.getByText("No matching task pools")).toBeVisible();
  expect(screen.container.querySelectorAll("[data-omo-dag-run]")).toHaveLength(0);
  await screen.getByRole("button", { name: "Show all statuses" }).click();
  expect(screen.container.querySelectorAll("[data-omo-dag-run]")).toHaveLength(3);
});

it("counts only completed nodes as progress in a mixed 7 completed, 2 running and 1 failed session", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(1280);
  const completed = poolGraph({
    runId: "seven-complete",
    name: "Finished research",
    states: Array.from({ length: 7 }, () => "completed" as const),
    updatedAt: 4_000,
  });
  const mixed = poolGraph({
    runId: "mixed-active",
    name: "Implementation and audit",
    states: ["running", "running", "failed"],
    labels: ["Implement client", "Implement server", "Audit integration"],
    status: "failed",
    updatedAt: 5_000,
  });
  state.subagents = [poolCoordinator("completed", completed), poolCoordinator("mixed", mixed)];
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );

  const progress = screen.getByRole("progressbar", { name: "Session progress" });
  await expect.element(progress).toHaveAttribute("aria-valuenow", "7");
  await expect.element(progress).toHaveAttribute("aria-valuemax", "10");
  expect(screen.container.querySelector("[data-omo-dag-overview]")?.textContent).toContain(
    "7/ 10Completed",
  );
  await expect
    .element(screen.getByRole("button", { name: "Completed 7" }))
    .toHaveAttribute("aria-pressed", "false");
  await expect.element(screen.getByRole("button", { name: "Running 2" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Failed 1" })).toBeVisible();
  const mixedGroup = screen.container.querySelector('[data-omo-dag-run="mixed:mixed-active"]');
  const completedGroup = screen.container.querySelector(
    '[data-omo-dag-run="completed:seven-complete"]',
  );
  expect(mixedGroup?.textContent).toContain("0/3");
  expect(mixedGroup?.querySelectorAll("[data-omo-dag-node]")).toHaveLength(3);
  expect(completedGroup?.querySelectorAll("[data-omo-dag-node]")).toHaveLength(0);

  await screen.getByRole("button", { name: "Failed 1" }).click();
  expect(screen.container.querySelectorAll("[data-omo-dag-run]")).toHaveLength(1);
  expect(screen.container.querySelectorAll("[data-omo-dag-node]")).toHaveLength(3);
  expect(screen.container.querySelectorAll("[data-omo-dag-edge]")).toHaveLength(2);
  expect(
    screen.container
      .querySelector('[data-omo-dag-node="node-1"]')
      ?.className.includes("opacity-35"),
  ).toBe(true);
  expect(
    screen.container
      .querySelector('[data-omo-dag-node="node-3"]')
      ?.className.includes("opacity-35"),
  ).toBe(false);

  await screen.getByRole("button", { name: "List view" }).click();
  expect(screen.container.querySelectorAll("[data-omo-dag-list-node]")).toHaveLength(1);
  await screen.getByRole("button", { name: "Completed 7" }).click();
  expect(screen.container.querySelectorAll("[data-omo-dag-list-node]")).toHaveLength(7);
  await screen.getByRole("button", { name: "Running 2" }).click();
  expect(screen.container.querySelectorAll("[data-omo-dag-list-node]")).toHaveLength(2);
});

it("retains manual expansion, filter and node selection through refreshes and 1-to-2 pool growth", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(1280);
  const initial = graph();
  const historical = poolGraph({
    runId: "historical",
    name: "Historical review",
    states: ["completed"],
    updatedAt: 900,
  });
  state.subagents = [coordinator(initial)];
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );
  await screen.getByRole("button", { name: "Select graph node Audit" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Select graph node Audit" }))
    .toHaveAttribute("aria-pressed", "true");

  state.subagents = [coordinator(initial), poolCoordinator("historical", historical)];
  await screen.rerender(<OmoDagPanel environmentId={environmentId} threadId={threadId} />);
  await expect.element(screen.getByRole("heading", { name: "Session tasks" })).toBeVisible();
  await expect.element(screen.getByRole("combobox", { name: "Dependency run" })).toHaveValue("all");
  await expect
    .element(screen.getByRole("button", { name: "Select graph node Audit" }))
    .toHaveAttribute("aria-pressed", "true");
  expect(
    Array.from(screen.container.querySelectorAll("[data-omo-dag-run]")).map((group) =>
      group.getAttribute("data-omo-dag-run"),
    ),
  ).toEqual(["historical:historical", "coordinator:run-1"]);

  await screen.getByRole("button", { name: "Collapse task pool Mass ULW implementation" }).click();
  await screen.getByRole("button", { name: "Failed 1" }).click();
  expect(screen.container.querySelectorAll("[data-omo-dag-node]")).toHaveLength(0);
  const refreshed = graph({ generation: 4, lastSeq: 19, updatedAt: 7_000 });
  state.subagents = [poolCoordinator("historical", historical), coordinator(refreshed)];
  await screen.rerender(<OmoDagPanel environmentId={environmentId} threadId={threadId} />);
  await expect
    .element(screen.getByRole("button", { name: "Failed 1" }))
    .toHaveAttribute("aria-pressed", "true");
  await expect
    .element(screen.getByRole("button", { name: "Expand task pool Mass ULW implementation" }))
    .toHaveAttribute("aria-expanded", "false");
  expect(screen.container.querySelectorAll("[data-omo-dag-node]")).toHaveLength(0);

  await screen.getByRole("button", { name: "Expand task pool Mass ULW implementation" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Select graph node Audit" }))
    .toHaveAttribute("aria-pressed", "true");
  expect(screen.container.querySelector("[data-omo-dag-details]")?.textContent).toContain(
    "Raw native error",
  );
  await screen.getByRole("button", { name: /^All/ }).click();
  expect(
    Array.from(screen.container.querySelectorAll("[data-omo-dag-run]")).map((group) =>
      group.getAttribute("data-omo-dag-run"),
    ),
  ).toEqual(["coordinator:run-1", "historical:historical"]);

  await screen.getByRole("button", { name: "Failed 1" }).click();
  await screen.rerender(
    <OmoDagPanel environmentId={environmentId} threadId={ThreadId.make("another-thread")} />,
  );
  await expect
    .element(screen.getByRole("button", { name: /^All/ }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByRole("combobox", { name: "Dependency run" })).toHaveValue("all");
});

it("scopes to the latest turn id, shows an empty current turn, and never infers turns from graph ids", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(390, 844);
  const oldTurn = RunId.make("turn-old");
  const currentTurn = RunId.make("turn-current");
  state.runs = [
    { id: oldTurn, ordinal: 1 },
    { id: currentTurn, ordinal: 2 },
  ];
  state.subagents = [
    poolCoordinator(
      "old",
      poolGraph({ runId: "native-old", name: "Old native pool", states: ["completed"] }),
      { turnId: oldTurn },
    ),
    poolCoordinator(
      "current",
      poolGraph({ runId: "native-current", name: "Current native pool", states: ["running"] }),
      { turnId: currentTurn },
    ),
  ];
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Whole session" }))
    .toHaveAttribute("aria-pressed", "true");
  expect(screen.container.querySelectorAll("[data-omo-dag-run]")).toHaveLength(2);

  await screen.getByRole("button", { name: "Current turn" }).click();
  expect(screen.container.querySelectorAll("[data-omo-dag-run]")).toHaveLength(1);
  expect(screen.container.querySelector("[data-omo-dag-run]")?.textContent).toContain(
    "Current native pool",
  );
  state.runs = [...state.runs, { id: RunId.make("turn-without-pools"), ordinal: 3 }];
  await screen.rerender(<OmoDagPanel environmentId={environmentId} threadId={threadId} />);
  await expect.element(screen.getByText("No tasks in this turn")).toBeVisible();
  expect(screen.container.querySelectorAll("[data-omo-dag-run]")).toHaveLength(0);
  await screen.getByRole("button", { name: "Show whole session" }).click();
  expect(screen.container.querySelectorAll("[data-omo-dag-run]")).toHaveLength(2);
});

it("returns from focused runs and enlarged graphs to the intact overview", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(1280);
  state.subagents = [
    poolCoordinator(
      "alpha",
      poolGraph({
        runId: "alpha-native",
        name: "Alpha delivery",
        states: ["running", "pending"],
      }),
    ),
    poolCoordinator(
      "beta",
      poolGraph({ runId: "beta-native", name: "Beta history", states: ["completed"] }),
    ),
  ];
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );

  await screen.getByRole("button", { name: "Open task pool Alpha delivery" }).click();
  await expect.element(screen.getByRole("heading", { name: "Dependency graph" })).toBeVisible();
  await expect
    .element(screen.getByRole("combobox", { name: "Dependency run" }))
    .toHaveValue("alpha:alpha-native");
  expect(screen.container.querySelectorAll("[data-omo-dag-node]")).toHaveLength(2);
  await screen.getByRole("button", { name: "All tasks" }).click();
  await expect.element(screen.getByRole("heading", { name: "Session tasks" })).toBeVisible();

  await screen.getByRole("button", { name: "Expand graph" }).click();
  const dialog = page.getByRole("dialog", { name: "Alpha delivery" });
  await expect.element(dialog).toBeVisible();
  expect(dialog.element().querySelectorAll("[data-omo-dag-node]")).toHaveLength(2);
  const dialogIds = Array.from(document.querySelectorAll("[id]"), (element) => element.id);
  expect(new Set(dialogIds).size).toBe(dialogIds.length);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(screen.getByRole("heading", { name: "Session tasks" })).toBeVisible();
  await expect.element(screen.getByRole("combobox", { name: "Dependency run" })).toHaveValue("all");
});

it("filters waiting, cancelled and skipped nodes without hiding their real topology", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(1280);
  state.subagents = [
    poolCoordinator(
      "states",
      poolGraph({
        runId: "all-states",
        name: "State coverage",
        states: [
          "pending",
          "blocked",
          "scheduled",
          "paused",
          "running",
          "completed",
          "failed",
          "cancelled",
          "skipped",
        ],
        status: "failed",
      }),
    ),
    poolCoordinator("done", poolGraph({ runId: "done", name: "Done", states: ["completed"] })),
  ];
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );
  await expect.element(screen.getByRole("button", { name: "Waiting 4" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Cancelled 1" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Skipped 1" })).toBeVisible();
  await screen.getByRole("button", { name: "List view" }).click();

  await screen.getByRole("button", { name: "Waiting 4" }).click();
  expect(screen.container.querySelectorAll("[data-omo-dag-list-node]")).toHaveLength(4);
  await screen.getByRole("button", { name: "Select graph node State coverage task 1" }).click();
  expect(screen.container.querySelector("[data-omo-dag-details]")).not.toBeNull();
  await screen.getByRole("button", { name: "Cancelled 1" }).click();
  expect(screen.container.querySelector("[data-omo-dag-details]")).toBeNull();
  expect(screen.container.querySelectorAll("[data-omo-dag-list-node]")).toHaveLength(1);
  expect(screen.container.querySelector("[data-omo-dag-list-node]")?.textContent).toContain(
    "Cancelled",
  );
  await screen.getByRole("button", { name: "Skipped 1" }).click();
  expect(screen.container.querySelectorAll("[data-omo-dag-list-node]")).toHaveLength(1);
  expect(screen.container.querySelector("[data-omo-dag-list-node]")?.textContent).toContain(
    "Skipped",
  );
});

it("keeps native subagent actions available in grouped and focused modes", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(1280);
  state.subagents = [
    coordinator(graph()),
    nativeTask("task-build"),
    poolCoordinator(
      "history",
      poolGraph({ runId: "history", name: "History", states: ["completed"] }),
    ),
  ];
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );
  await screen.getByRole("button", { name: "Select graph node Build" }).click();
  await screen.getByRole("button", { name: "Open workflow subagent" }).click();
  await expect
    .element(screen.getByTestId("workflow-subagent-console"))
    .toHaveTextContent("native-task-build");

  await screen.getByRole("button", { name: "Open task pool Mass ULW implementation" }).click();
  await expect.element(screen.getByRole("heading", { name: "Dependency graph" })).toBeVisible();
  expect(screen.getByTestId("workflow-subagent-console").query()).toBeNull();
  await screen.getByRole("button", { name: "Open workflow subagent" }).click();
  await expect
    .element(screen.getByTestId("workflow-subagent-console"))
    .toHaveTextContent("native-task-build");
});

it("renders only explicit, uniquely resolved upstream task links and opens the source node", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(1280);
  const source = poolGraph({
    runId: "source-native",
    name: "Contract research",
    states: ["completed"],
    labels: ["Inspect contract"],
    updatedAt: 1_000,
  });
  const linked = poolGraph({
    runId: "linked-native",
    name: "Client implementation",
    states: ["completed"],
    labels: ["Implement client"],
    updatedAt: 5_000,
    upstream: { 0: { runId: "source-native", nodeId: "node-1" } },
  });
  const missing = poolGraph({
    runId: "missing-native",
    name: "Missing source",
    states: ["completed"],
    updatedAt: 4_000,
    upstream: { 0: { runId: "not-present", nodeId: "node-1" } },
  });
  const differentSession = poolGraph({
    runId: "different-native",
    name: "Different native session",
    states: ["completed"],
    updatedAt: 3_000,
    parentSessionId: "another-parent",
    upstream: { 0: { runId: "source-native", nodeId: "node-1" } },
  });
  const ambiguousSourceGraph = poolGraph({
    runId: "ambiguous-native",
    name: "Ambiguous source",
    states: ["completed", "completed"],
  });
  const ambiguousSource = {
    ...ambiguousSourceGraph,
    nodes: ambiguousSourceGraph.nodes.map((node, index) => ({
      ...node,
      id: "node-1",
      label: `Duplicate source ${index + 1}`,
    })),
  };
  const ambiguousDependent = poolGraph({
    runId: "ambiguous-dependent",
    name: "Ambiguous dependent",
    states: ["completed"],
    upstream: { 0: { runId: "ambiguous-native", nodeId: "node-1" } },
  });
  state.subagents = [
    poolCoordinator("source", source),
    poolCoordinator("linked", linked),
    poolCoordinator("missing", missing),
    poolCoordinator("different", differentSession),
    poolCoordinator("ambiguous-source", ambiguousSource),
    poolCoordinator("ambiguous-dependent", ambiguousDependent),
  ];
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Open upstream task Inspect contract" }))
    .toBeVisible();
  expect(screen.container.querySelectorAll("[data-omo-dag-upstream]")).toHaveLength(1);
  expect(screen.container.querySelectorAll("[data-omo-dag-edge]")).toHaveLength(0);

  await screen.getByRole("button", { name: "Open upstream task Inspect contract" }).click();
  await expect.element(screen.getByRole("heading", { name: "Dependency graph" })).toBeVisible();
  await expect
    .element(screen.getByRole("combobox", { name: "Dependency run" }))
    .toHaveValue("source:source-native");
  await expect
    .element(screen.getByRole("button", { name: "Select graph node Inspect contract" }))
    .toHaveAttribute("aria-pressed", "true");
  expect(screen.container.querySelector("[data-omo-dag-details]")?.textContent).toContain(
    "Inspect contract",
  );
});

it("mixes OMO and OMP pools and gives identifier-only OMP pools a useful node-based title", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(1280);
  state.providers = [omoProvider, ompProvider];
  state.subagents = [
    poolCoordinator(
      "omp-pool",
      poolGraph({
        runId: "omp-batch-9",
        states: ["running", "pending"],
        labels: ["Inspect OMP repository", "Wire OMP tasks"],
      }),
      { omp: true, title: "omp-batch-9" },
    ),
    poolCoordinator(
      "omo-pool",
      poolGraph({
        runId: "omo-native-1",
        name: "Human readable OMO plan",
        states: ["completed"],
      }),
      { title: "Human readable OMO plan" },
    ),
  ];
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Open task pool Inspect OMP repository +1" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Open task pool Human readable OMO plan" }))
    .toBeVisible();
  const ompGroup = screen.container.querySelector('[data-omo-dag-run="omp-pool:omp-batch-9"]');
  expect(ompGroup?.textContent).toContain("omp-batch-9");
  expect(ompGroup?.textContent).toContain("Oh My Pi");
  expect(screen.container.textContent).toContain("Native OMO");
  expect(ompGroup?.querySelectorAll("[data-omo-dag-edge]")).toHaveLength(1);
});

it("renders a compact OMP pool graph at 276px without overflow or wheel capture", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(1280, 900);
  state.providers = [ompProvider];
  const longPathLabel =
    "Target apps/web/src/components/chat/themePalette.ts, apps/web/src/components/chat/themePalette.test.ts, apps/web/src/components/themePalette.ts";
  state.subagents = [
    poolCoordinator(
      "finish",
      poolGraph({
        runId: "LightFinish",
        name: "LightFinish",
        states: ["completed", "completed", "running"],
        labels: [longPathLabel, "Inspect light theme tokens", "Polish input shadow"],
        updatedAt: 5_000,
      }),
      { omp: true, title: "LightFinish" },
    ),
    poolCoordinator(
      "polish",
      poolGraph({
        runId: "LightPolish",
        name: "LightPolish",
        states: ["completed"],
        updatedAt: 4_000,
      }),
      { omp: true, title: "LightPolish" },
    ),
  ];
  const container = document.createElement("div");
  container.style.width = "276px";
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
    { container },
  );

  await expect.element(screen.getByRole("heading", { name: "Session tasks" })).toBeVisible();
  const poolButton = screen.getByRole("button", { name: "Open task pool LightFinish" });
  await expect.element(poolButton).toBeVisible();
  const titleMatches = Array.from(poolButton.element().querySelectorAll("*")).filter(
    (element) => element.textContent?.trim() === "LightFinish",
  );
  expect(titleMatches.length).toBeGreaterThan(0);
  expect(titleMatches.some((element) => parseFloat(getComputedStyle(element).fontSize) >= 12)).toBe(
    true,
  );

  const panel = screen.container.querySelector<HTMLElement>("[data-omo-dag-panel]")!;
  expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth + 1);
  expect(panel.getBoundingClientRect().right).toBeLessThanOrEqual(276 + 1);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(1280);

  const filterGroup = screen.getByRole("group", { name: "Filter tasks by status" }).element();
  expect(filterGroup.scrollWidth).toBeLessThanOrEqual(filterGroup.clientWidth + 1);
  const filterBounds = filterGroup.getBoundingClientRect();
  const chips = Array.from(filterGroup.querySelectorAll<HTMLElement>("button"));
  expect(chips).toHaveLength(7);
  for (const chip of chips) {
    const bounds = chip.getBoundingClientRect();
    expect(bounds.width).toBeGreaterThan(0);
    expect(bounds.left).toBeGreaterThanOrEqual(filterBounds.left - 1);
    expect(bounds.right).toBeLessThanOrEqual(filterBounds.right + 1);
  }

  const group = screen.container.querySelector<HTMLElement>(
    '[data-omo-dag-run="finish:LightFinish"]',
  )!;
  expect(group.textContent).toContain("Oh My Pi");
  await expect.poll(() => group.querySelector("[data-omo-dag-compact]") !== null).toBe(true);
  const region = group.querySelector<HTMLElement>(
    '[role="region"][aria-label="Interactive dependency graph"]',
  )!;
  await expect.poll(() => region.getBoundingClientRect().height).toBeGreaterThan(0);
  expect(region.hasAttribute("data-omo-dag-viewport")).toBe(true);
  const regionBounds = region.getBoundingClientRect();
  expect(regionBounds.width).toBeGreaterThan(180);
  expect(regionBounds.height).toBeLessThanOrEqual(280);
  expect(regionBounds.right).toBeLessThanOrEqual(276 + 1);

  const nodes = Array.from(group.querySelectorAll<HTMLElement>("[data-omo-dag-node]"));
  expect(nodes.map((element) => element.getAttribute("data-omo-dag-node"))).toEqual([
    "node-1",
    "node-2",
    "node-3",
  ]);
  for (const node of nodes) {
    const bounds = node.getBoundingClientRect();
    expect(bounds.width).toBeGreaterThanOrEqual(160);
    expect(bounds.height).toBeGreaterThanOrEqual(32);
    expect(bounds.height).toBeLessThanOrEqual(52);
    expect(bounds.left).toBeGreaterThanOrEqual(regionBounds.left - 1);
    expect(bounds.right).toBeLessThanOrEqual(regionBounds.right + 1);
  }
  const nodeTop = Math.min(...nodes.map((node) => node.getBoundingClientRect().top));
  const nodeBottom = Math.max(...nodes.map((node) => node.getBoundingClientRect().bottom));
  expect(regionBounds.height).toBeLessThanOrEqual(nodeBottom - nodeTop + 100);

  const edges = Array.from(group.querySelectorAll("[data-omo-dag-edge]"));
  expect(edges).toHaveLength(2);
  for (const edge of edges) {
    expect(edge).toBeInstanceOf(SVGElement);
  }

  const wheel = new WheelEvent("wheel", {
    deltaX: 12,
    deltaY: 80,
    bubbles: true,
    cancelable: true,
  });
  await act(() => {
    region.dispatchEvent(wheel);
  });
  expect(wheel.defaultPrevented).toBe(false);

  await screen
    .getByRole("button", { name: "Select graph node Inspect light theme tokens" })
    .click();
  await expect
    .element(screen.getByRole("button", { name: "Select graph node Inspect light theme tokens" }))
    .toHaveAttribute("aria-pressed", "true");
  expect(screen.container.querySelector("[data-omo-dag-details]")?.textContent).toContain(
    "Inspect light theme tokens",
  );

  await screen.getByRole("button", { name: "Expand graph" }).click();
  const dialog = page.getByRole("dialog", { name: "LightFinish" });
  await expect.element(dialog).toBeVisible();
  expect(dialog.element().querySelector("[data-omo-dag-compact]")).toBeNull();
  await expect
    .element(dialog.getByRole("region", { name: "Interactive dependency graph" }))
    .toBeVisible();
  await expect.element(dialog.getByRole("button", { name: "Zoom graph in" })).toBeVisible();
  expect(dialog.element().querySelectorAll("[data-omo-dag-node]")).toHaveLength(3);
  expect(dialog.element().querySelectorAll("[data-omo-dag-edge]")).toHaveLength(2);
  await expect
    .element(dialog.getByRole("button", { name: "Select graph node Inspect light theme tokens" }))
    .toHaveAttribute("aria-pressed", "true");
});

it("keeps nodes visible when wheel-panning a wide interactive graph to extremes", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(1280, 900);
  state.subagents = [coordinator(graph())];
  const container = document.createElement("div");
  container.style.width = "720px";
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
    { container },
  );

  const region = screen.getByRole("region", { name: "Interactive dependency graph" });
  await expect.element(region).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Zoom graph in" })).toBeVisible();
  expect(screen.container.querySelector("[data-omo-dag-compact]")).toBeNull();
  const viewport = region.element();
  expect(viewport.querySelectorAll("[data-omo-dag-node]")).toHaveLength(5);
  const hasVisibleNode = () => {
    const bounds = viewport.getBoundingClientRect();
    return Array.from(viewport.querySelectorAll<HTMLElement>("[data-omo-dag-node]")).some(
      (node) => {
        const rect = node.getBoundingClientRect();
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          rect.right > bounds.left &&
          rect.left < bounds.right &&
          rect.bottom > bounds.top &&
          rect.top < bounds.bottom
        );
      },
    );
  };
  expect(hasVisibleNode()).toBe(true);

  for (const delta of [200_000, -400_000]) {
    const wheel = new WheelEvent("wheel", {
      deltaX: delta,
      deltaY: delta,
      bubbles: true,
      cancelable: true,
    });
    await act(() => {
      viewport.dispatchEvent(wheel);
    });
    expect(wheel.defaultPrevented).toBe(true);
    expect(Number.isFinite(Number(viewport.getAttribute("data-pan-x")))).toBe(true);
    expect(Number.isFinite(Number(viewport.getAttribute("data-pan-y")))).toBe(true);
    expect(hasVisibleNode()).toBe(true);
  }
});

it("shows bare OMP workpool tasks at 260px and resets disclosure between nodes and retries", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(1280);
  state.providers = [ompProvider];
  state.subagents = [ompCoordinator(polishGraph(1))];
  const container = document.createElement("div");
  container.style.width = "260px";
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
    { container },
  );
  await expect.element(screen.getByRole("heading", { name: "Dependency graph" })).toBeVisible();
  const details = () => screen.container.querySelector<HTMLElement>("[data-omo-dag-details]");
  await expect.element(screen.getByText("Task", { exact: true })).toBeVisible();
  const objective = screen.getByText(longOmpObjective, { exact: true });
  await expect.element(objective).toBeVisible();
  const detailsElement = details()!;
  const detailsRect = detailsElement.getBoundingClientRect();
  const objectiveRect = objective.element().getBoundingClientRect();
  expect(detailsRect.width).toBeGreaterThan(0);
  expect(detailsRect.width).toBeLessThanOrEqual(260);
  expect(objectiveRect.width).toBeGreaterThan(0);
  expect(objectiveRect.width).toBeLessThanOrEqual(detailsRect.width + 1);
  expect(objectiveRect.right).toBeLessThanOrEqual(detailsRect.right + 1);
  expect(detailsElement.scrollWidth).toBeLessThanOrEqual(detailsElement.clientWidth + 1);
  expect(screen.container.scrollWidth).toBeLessThanOrEqual(260 + 1);
  expect(detailsElement.textContent).toContain("Running");
  expect(detailsElement.textContent).toContain("GPT-6.1 Sol");
  expect(detailsElement.textContent).toContain("Clamping task details");
  expect(detailsElement.textContent).toContain("Critical path");
  expect(detailsElement.textContent).not.toContain("No dependencies");
  const attemptLabel = Array.from(detailsElement.querySelectorAll("dt")).find(
    (label) => label.textContent === "Attempt",
  );
  expect(attemptLabel?.nextElementSibling?.textContent).toBe("1");

  const showMore = screen.getByRole("button", { name: "Show more" });
  await expect.element(showMore).toBeVisible();
  await showMore.click();
  await expect.element(screen.getByRole("button", { name: "Show less" })).toBeVisible();
  await expect.element(screen.getByText(/Keep raw text like/)).not.toBeVisible();
  await screen.getByText("Show full prompt", { exact: true }).click();
  await expect.element(screen.getByText(/Keep raw text like/)).toBeVisible();
  expect(detailsElement.querySelector("raw-output")).toBeNull();
  expect(detailsElement.querySelector("script")).toBeNull();
  await screen.getByText("Show full prompt", { exact: true }).click();
  await expect.element(screen.getByText(/Keep raw text like/)).not.toBeVisible();

  state.subagents = [ompCoordinator(polishGraph(2))];
  await screen.rerender(<OmoDagPanel environmentId={environmentId} threadId={threadId} />);
  await expect.element(screen.getByText(longOmpObjective, { exact: true })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Show more" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Show less" }).query()).toBeNull();
  await expect.element(screen.getByText(/Keep raw text like/)).not.toBeVisible();
  const retriedAttempt = Array.from(details()!.querySelectorAll("dt")).find(
    (label) => label.textContent === "Attempt",
  );
  expect(retriedAttempt?.nextElementSibling?.textContent).toBe("2");

  await screen.getByRole("button", { name: "Show more" }).click();
  await screen.getByRole("button", { name: "Select graph node Malformed wrapper" }).click();
  const malformedDetails = details()!;
  expect(malformedDetails.textContent).toContain("Malformed wrapper");
  expect(malformedDetails.textContent).toContain("Failed");
  expect(malformedDetails.textContent).toContain("Error (worker_failed)");
  expect(malformedDetails.textContent).toContain("Raw <script>alert('worker')</script> failure");
  expect(malformedDetails.textContent).not.toContain("Model not reported");
  expect(malformedDetails.textContent).not.toContain("Not reported");
  expect(screen.getByRole("button", { name: "Show more" }).query()).toBeNull();
  await expect.element(screen.getByText(/This wrapper never closes/)).not.toBeVisible();
  await screen.getByText("Show full prompt", { exact: true }).click();
  await expect.element(screen.getByText(/This wrapper never closes/)).toBeVisible();
  expect(malformedDetails.querySelector("script")).toBeNull();
  expect(malformedDetails.textContent).toContain(
    "<script>window.__lightPolishInjected = true</script>",
  );

  await screen.getByRole("button", { name: "Select graph node Polish task details" }).click();
  await expect.element(screen.getByRole("button", { name: "Show more" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Show less" }).query()).toBeNull();
  await expect.element(screen.getByText(/Keep raw text like/)).not.toBeVisible();
});

it("resets expanded graph task disclosure and scroll between nodes and retries", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(1280, 480);
  state.providers = [ompProvider];
  state.subagents = [ompCoordinator(polishGraph(1))];
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );
  await screen.getByRole("button", { name: "Expand graph" }).click();
  const dialog = page.getByRole("dialog", { name: "LightPolish" });
  await expect.element(dialog).toBeVisible();
  const expandedDetails = () =>
    dialog.element().querySelector<HTMLElement>("[data-omo-dag-details]");
  await expect
    .element(dialog.getByRole("button", { name: "Select graph node Polish task details" }))
    .toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("button", { name: "Show more" }).click();
  await expect.element(dialog.getByRole("button", { name: "Show less" })).toBeVisible();
  await dialog.getByText("Show full prompt", { exact: true }).click();
  await expect.element(dialog.getByText(/Keep raw text like/)).toBeVisible();
  await expect
    .poll(() => {
      const details = expandedDetails();
      return details !== null && details.scrollHeight > details.clientHeight + 80;
    })
    .toBe(true);
  expandedDetails()!.scrollTop = 40;
  expect(expandedDetails()!.scrollTop).toBeGreaterThan(0);

  await dialog.getByRole("button", { name: "Select graph node Malformed wrapper" }).click();
  await expect
    .element(dialog.getByRole("button", { name: "Select graph node Malformed wrapper" }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => expandedDetails()?.scrollTop ?? -1).toBe(0);
  expect(dialog.getByRole("button", { name: "Show less" }).query()).toBeNull();
  await expect.element(dialog.getByText(/This wrapper never closes/)).not.toBeVisible();

  await dialog.getByRole("button", { name: "Select graph node Polish task details" }).click();
  await expect.element(dialog.getByRole("button", { name: "Show more" })).toBeVisible();
  expect(dialog.getByRole("button", { name: "Show less" }).query()).toBeNull();
  await expect.element(dialog.getByText(/Keep raw text like/)).not.toBeVisible();
  await dialog.getByRole("button", { name: "Show more" }).click();
  await expect.element(dialog.getByRole("button", { name: "Show less" })).toBeVisible();

  state.subagents = [ompCoordinator(polishGraph(3))];
  await screen.rerender(<OmoDagPanel environmentId={environmentId} threadId={threadId} />);
  await expect.element(dialog.getByRole("button", { name: "Show more" })).toBeVisible();
  expect(dialog.getByRole("button", { name: "Show less" }).query()).toBeNull();
  await expect.element(dialog.getByText(/Keep raw text like/)).not.toBeVisible();
});

it.each([
  {
    width: 390,
    height: 844,
    theme: "dark",
  },
  {
    width: 1280,
    height: 1_000,
    theme: "light",
  },
] as const)(
  "keeps the Chinese session overview usable at $width px in $theme mode",
  async ({ width, height, theme }) => {
    using _language = languageScope();
    await using _viewport = await viewportScope(width, height);
    using _theme = themeScope(theme);
    await act(() => setLanguagePreference("zh"));
    state.subagents = [
      poolCoordinator(
        "active",
        poolGraph({
          runId: "native-active",
          name: "实现用户认证",
          states: ["completed", "running", "pending"],
          labels: ["整理现有登录流程", "实现令牌刷新", "补充边界测试"],
          createdAt: Date.UTC(2026, 10, 1, 8, 0, 0),
          updatedAt: Date.UTC(2026, 10, 1, 8, 12, 0),
        }),
        { title: "实现用户认证" },
      ),
      poolCoordinator(
        "failed",
        poolGraph({
          runId: "native-failed",
          name: "修复支付回调",
          states: ["completed", "failed"],
          labels: ["复现回调问题", "验证签名"],
          status: "failed",
          createdAt: Date.UTC(2026, 10, 1, 7, 0, 0),
          updatedAt: Date.UTC(2026, 10, 1, 7, 8, 0),
        }),
        { title: "修复支付回调" },
      ),
      poolCoordinator(
        "complete",
        poolGraph({
          runId: "native-complete",
          name: "校验支付流程",
          states: ["completed", "completed", "completed"],
          labels: ["检查订单创建", "核对退款流程", "确认日志"],
          createdAt: Date.UTC(2026, 10, 1, 6, 0, 0),
          updatedAt: Date.UTC(2026, 10, 1, 6, 20, 0),
        }),
        { title: "校验支付流程" },
      ),
    ];
    const container = document.createElement("div");
    container.style.width = `${Math.min(width - 16, 640)}px`;
    container.style.maxWidth = "100%";
    container.style.margin = "0 auto";
    await using screen = await render(
      <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
      { container },
    );
    await expect.element(screen.getByRole("heading", { name: "任务总览" })).toBeVisible();
    await expect.element(screen.getByRole("combobox", { name: "依赖运行" })).toHaveValue("all");
    await expect
      .element(screen.getByRole("button", { name: "整个会话" }))
      .toHaveAttribute("aria-pressed", "true");
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
    const ids = Array.from(screen.container.querySelectorAll("[id]"), (element) => element.id);
    expect(new Set(ids).size).toBe(ids.length);
  },
);

it("navigates cross-pool upstream and downstream node links across graph, list and expanded views", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(1280);
  const source = poolGraph({
    runId: "source-pool",
    name: "Contract research",
    states: ["completed"],
    labels: ["Inspect contract"],
    updatedAt: 1_000,
  });
  const dependent = poolGraph({
    runId: "dependent-pool",
    name: "Client delivery",
    states: ["running", "completed"],
    labels: ["Implement client", "Verify client"],
    updatedAt: 5_000,
    upstream: { 0: { runId: "source-pool", nodeId: "node-1" } },
  });
  state.subagents = [poolCoordinator("source", source), poolCoordinator("dependent", dependent)];
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );

  await expect.element(screen.getByRole("heading", { name: "Session tasks" })).toBeVisible();
  await screen.getByRole("button", { name: "Select graph node Implement client" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Open upstream node Inspect contract" }))
    .toBeVisible();
  await screen.getByRole("button", { name: "Open upstream node Inspect contract" }).click();
  await expect.element(screen.getByRole("heading", { name: "Dependency graph" })).toBeVisible();
  await expect
    .element(screen.getByRole("combobox", { name: "Dependency run" }))
    .toHaveValue("source:source-pool");
  await expect
    .element(screen.getByRole("button", { name: "Select graph node Inspect contract" }))
    .toHaveAttribute("aria-pressed", "true");
  const sourceDetails = screen.container.querySelector("[data-omo-dag-details]");
  expect(sourceDetails?.textContent).toContain("Inspect contract");
  const downstreamLink = screen.getByRole("button", {
    name: "Open downstream node Implement client",
  });
  await expect.element(downstreamLink).toBeVisible();
  expect(sourceDetails?.contains(downstreamLink.element())).toBe(true);

  await screen.getByRole("button", { name: "List view" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Open downstream node Implement client" }))
    .toBeVisible();
  await screen.getByRole("button", { name: "Open downstream node Implement client" }).click();
  await expect
    .element(screen.getByRole("combobox", { name: "Dependency run" }))
    .toHaveValue("dependent:dependent-pool");
  await expect
    .element(screen.getByRole("button", { name: "Select graph node Implement client" }))
    .toHaveAttribute("aria-pressed", "true");

  await screen.getByRole("button", { name: "Graph view" }).click();
  await screen.getByRole("button", { name: "Expand graph" }).click();
  const dependentDialog = page.getByRole("dialog", { name: "Client delivery" });
  await expect.element(dependentDialog).toBeVisible();
  await dependentDialog
    .getByRole("button", { name: "Open upstream node Inspect contract" })
    .click();
  const sourceDialog = page.getByRole("dialog", { name: "Contract research" });
  await expect.element(sourceDialog).toBeVisible();
  await expect
    .element(sourceDialog.getByRole("button", { name: "Select graph node Inspect contract" }))
    .toHaveAttribute("aria-pressed", "true");
  await sourceDialog.getByRole("button", { name: "Open downstream node Implement client" }).click();
  const returnedDialog = page.getByRole("dialog", { name: "Client delivery" });
  await expect.element(returnedDialog).toBeVisible();
  await expect
    .element(returnedDialog.getByRole("button", { name: "Select graph node Implement client" }))
    .toHaveAttribute("aria-pressed", "true");
  await returnedDialog.getByRole("button", { name: "Close" }).click();
  await expect.element(returnedDialog).not.toBeInTheDocument();
  await expect.element(screen.getByRole("heading", { name: "Dependency graph" })).toBeVisible();
  await expect
    .element(screen.getByRole("combobox", { name: "Dependency run" }))
    .toHaveValue("dependent:dependent-pool");
});

it("keeps cross-pool node navigation accurate across status filters and turn scope", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(1280);
  const oldTurn = RunId.make("turn-old");
  const currentTurn = RunId.make("turn-current");
  state.runs = [
    { id: oldTurn, ordinal: 1 },
    { id: currentTurn, ordinal: 2 },
  ];
  const historicalSource = poolGraph({
    runId: "historical-source",
    name: "Historical source",
    states: ["completed"],
    labels: ["Old contract"],
    updatedAt: 1_000,
  });
  const currentDependent = poolGraph({
    runId: "current-dependent",
    name: "Current dependent",
    states: ["running"],
    labels: ["New implementation"],
    updatedAt: 5_000,
    upstream: { 0: { runId: "historical-source", nodeId: "node-1" } },
  });
  state.subagents = [
    poolCoordinator("historical", historicalSource, { turnId: oldTurn }),
    poolCoordinator("current", currentDependent, { turnId: currentTurn }),
  ];
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );

  await expect.element(screen.getByRole("heading", { name: "Session tasks" })).toBeVisible();
  await expect.element(screen.getByRole("combobox", { name: "Turn history" })).toHaveValue("all");
  await screen.getByRole("button", { name: /^Completed/ }).click();
  expect(screen.container.querySelectorAll("[data-omo-dag-run]")).toHaveLength(1);
  await screen.getByRole("button", { name: "Select graph node Old contract" }).click();
  await screen.getByRole("button", { name: "Open downstream node New implementation" }).click();
  await expect
    .element(screen.getByRole("combobox", { name: "Dependency run" }))
    .toHaveValue("current:current-dependent");
  await expect
    .element(screen.getByRole("button", { name: "Select graph node New implementation" }))
    .toHaveAttribute("aria-pressed", "true");

  await screen.getByRole("button", { name: "All tasks" }).click();
  await expect.element(screen.getByRole("heading", { name: "Session tasks" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /^All/ }))
    .toHaveAttribute("aria-pressed", "true");
  expect(screen.container.querySelectorAll("[data-omo-dag-run]")).toHaveLength(2);

  await screen.getByRole("button", { name: "Current turn" }).click();
  expect(screen.container.querySelectorAll("[data-omo-dag-run]")).toHaveLength(1);
  await expect
    .element(screen.getByRole("button", { name: "Open upstream node Old contract" }))
    .toBeVisible();
  await screen.getByRole("button", { name: "Open upstream node Old contract" }).click();
  await expect
    .element(screen.getByRole("combobox", { name: "Dependency run" }))
    .toHaveValue("historical:historical-source");
  await expect
    .element(screen.getByRole("button", { name: "Select graph node Old contract" }))
    .toHaveAttribute("aria-pressed", "true");

  await screen.getByRole("button", { name: "All tasks" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Whole session" }))
    .toHaveAttribute("aria-pressed", "true");
  expect(screen.container.querySelectorAll("[data-omo-dag-run]")).toHaveLength(2);
});

it("queues failed tasks with error and attempt, jumps to the node, and filters historical turns", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(1280);
  const oldTurn = RunId.make("turn-old");
  const currentTurn = RunId.make("turn-current");
  state.runs = [
    { id: oldTurn, ordinal: 1 },
    { id: currentTurn, ordinal: 2 },
  ];
  const oldGraph = poolGraph({
    runId: "old-failed",
    name: "Old verification",
    states: ["failed"],
    labels: ["Verify old batch"],
    updatedAt: 1_000,
    status: "failed",
  });
  const oldFailed = {
    ...oldGraph,
    nodes: oldGraph.nodes.map((node) => ({
      ...node,
      attempt: 2,
      lastError: { code: "worker_failed", message: "Old attempt failed" },
    })),
  };
  const currentGraph = poolGraph({
    runId: "current-failed",
    name: "Verification delivery",
    states: ["failed", "completed"],
    labels: ["Verify current batch", "Publish report"],
    updatedAt: 5_000,
    status: "failed",
  });
  const currentFailed = {
    ...currentGraph,
    nodes: currentGraph.nodes.map((node, index) =>
      index === 0
        ? {
            ...node,
            attempt: 3,
            lastError: { code: "native_failed", message: "Raw current failure\n/path.ts:7" },
          }
        : node,
    ),
  };
  state.subagents = [
    poolCoordinator("historical", oldFailed, { turnId: oldTurn }),
    poolCoordinator("current", currentFailed, { turnId: currentTurn }),
  ];
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );

  const queue = screen.container.querySelector("[data-omo-dag-failure-queue]");
  expect(queue?.querySelectorAll("[data-omo-dag-failure]")).toHaveLength(2);
  expect(queue?.textContent).toContain("Raw current failure");
  expect(queue?.textContent).toContain("Attempt 3");
  await screen.getByRole("button", { name: "Open failed task Verify current batch" }).click();
  await expect
    .element(screen.getByRole("combobox", { name: "Dependency run" }))
    .toHaveValue("current:current-failed");
  await expect
    .element(screen.getByRole("button", { name: "Select graph node Verify current batch" }))
    .toHaveAttribute("aria-pressed", "true");
  const details = screen.container.querySelector("[data-omo-dag-details]");
  expect(details?.textContent).toContain("Raw current failure");
  expect(screen.getByRole("button", { name: "Open workflow subagent" }).query()).toBeNull();
  const taskActions = details?.querySelector("[data-omo-dag-task-actions]");
  expect(taskActions?.getAttribute("data-state")).toBe("failed");
  expect(taskActions?.textContent).toContain("Node: Verify current batch (node-1)");
  await expect.element(screen.getByRole("button", { name: "Retry failed task" })).toBeVisible();

  await screen.getByRole("button", { name: "All tasks" }).click();
  const turnFilter = screen.getByRole("combobox", { name: "Turn history" });
  await turnFilter.selectOptions(oldTurn);
  expect(
    Array.from(screen.container.querySelectorAll("[data-omo-dag-run]"), (group) =>
      group.getAttribute("data-omo-dag-run"),
    ),
  ).toEqual(["historical:old-failed"]);
  expect(
    screen.container.querySelectorAll("[data-omo-dag-failure-queue] [data-omo-dag-failure]"),
  ).toHaveLength(1);
  await expect
    .element(screen.getByRole("button", { name: "Open failed task Verify old batch" }))
    .toBeVisible();

  await turnFilter.selectOptions(currentTurn);
  expect(
    Array.from(screen.container.querySelectorAll("[data-omo-dag-run]"), (group) =>
      group.getAttribute("data-omo-dag-run"),
    ),
  ).toEqual(["current:current-failed"]);
  await expect
    .element(screen.getByRole("button", { name: "Open failed task Verify current batch" }))
    .toBeVisible();

  await turnFilter.selectOptions("all");
  expect(screen.container.querySelectorAll("[data-omo-dag-run]")).toHaveLength(2);
});

it("coalesces a later successful OMP Lens 2 retry without a stale failure alert", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(1280);
  state.providers = [ompProvider];
  const lensGraph = writeAmplificationGraph();
  state.subagents = writeAmplificationSubagents(lensGraph);
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );

  await expect.element(screen.getByRole("heading", { name: "Dependency graph" })).toBeVisible();
  expect(screen.container.querySelector("[data-omo-dag-failure-queue]")).toBeNull();
  const nodes = Array.from(screen.container.querySelectorAll("[data-omo-dag-node]"));
  expect(nodes).toHaveLength(3);
  expect(nodes.map((node) => node.getAttribute("data-omo-dag-node")).toSorted()).toEqual([
    "lens-1",
    "lens-2-retry",
    "lens-3",
  ]);
  expect(screen.container.querySelectorAll("[data-omo-dag-edge]")).toHaveLength(1);
  expect(nodes.map((node) => node.getAttribute("data-state"))).toEqual([
    "completed",
    "completed",
    "completed",
  ]);
  const retryNode = screen.container.querySelector('[data-omo-dag-node="lens-2-retry"]');
  expect(retryNode?.textContent).toContain(`LENS 2: ${writeAmplificationObjective}`);
  expect(retryNode?.textContent).not.toContain("(Retry)");
  expect(screen.container.querySelector('[data-omo-dag-node="lens-2"]')).toBeNull();
  expect(screen.container.textContent).not.toContain("assistant_error");
  expect(screen.container.textContent).not.toContain("Failed");
  await expect.element(screen.getByLabelText("3 of 3 graph nodes completed")).toBeVisible();

  await screen
    .getByRole("button", { name: `Select graph node LENS 2: ${writeAmplificationObjective}` })
    .click();
  const details = screen.container.querySelector("[data-omo-dag-details]");
  expect(details?.textContent).toContain("Completed");
  expect(details?.textContent).toContain("Quantified write amplification tradeoffs");
  expect(details?.textContent).not.toContain("assistant_error");
  await screen.getByRole("button", { name: "Open workflow subagent" }).click();
  await expect
    .element(screen.getByTestId("workflow-subagent-console"))
    .toHaveTextContent("omp-native-lens-2-worker-current");
});

it("keeps an unrelated OMP failure when the successful Lens 2 retry is coalesced", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(1280);
  state.providers = [ompProvider];
  const lensGraph = writeAmplificationGraph({ extraFailure: true });
  state.subagents = writeAmplificationSubagents(lensGraph, { extraFailure: true });
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );

  await expect.element(screen.getByRole("heading", { name: "Dependency graph" })).toBeVisible();
  const queue = screen.container.querySelector("[data-omo-dag-failure-queue]");
  expect(queue).not.toBeNull();
  expect(queue?.querySelectorAll("[data-omo-dag-failure]")).toHaveLength(1);
  expect(queue?.textContent).toContain("LENS 4: Validate benchmark harness");
  expect(queue?.textContent).toContain("worker_failed");
  expect(queue?.textContent).toContain("Benchmark harness exited with status 2");
  expect(queue?.textContent).not.toContain("LENS 2");
  expect(queue?.textContent).not.toContain("assistant_error");
  expect(screen.container.textContent).not.toContain("assistant_error");
  expect(screen.container.querySelectorAll("[data-omo-dag-node]")).toHaveLength(4);
  expect(screen.container.querySelector('[data-omo-dag-node="lens-2"]')).toBeNull();
  expect(
    screen.container
      .querySelector('[data-omo-dag-node="lens-2-retry"]')
      ?.getAttribute("data-state"),
  ).toBe("completed");
  expect(
    screen.container.querySelector('[data-omo-dag-node="lens-4"]')?.getAttribute("data-state"),
  ).toBe("failed");
  await expect.element(screen.getByLabelText("3 of 4 graph nodes completed")).toBeVisible();

  await screen
    .getByRole("button", { name: "Open failed task LENS 4: Validate benchmark harness" })
    .click();
  expect(screen.container.querySelector("[data-omo-dag-details]")?.textContent).toContain(
    "Benchmark harness exited with status 2",
  );
});

it("keeps the failed Lens 2 alert while its retry has not succeeded", async () => {
  using _language = languageScope();
  await using _viewport = await viewportScope(1280);
  state.providers = [ompProvider];
  const lensGraph = writeAmplificationGraph({ retryState: "running", status: "running" });
  state.subagents = writeAmplificationSubagents(lensGraph, { retryStatus: "running" });
  await using screen = await render(
    <OmoDagPanel environmentId={environmentId} threadId={threadId} />,
  );

  await expect.element(screen.getByRole("heading", { name: "Dependency graph" })).toBeVisible();
  const queue = screen.container.querySelector("[data-omo-dag-failure-queue]");
  expect(queue).not.toBeNull();
  expect(queue?.querySelectorAll("[data-omo-dag-failure]")).toHaveLength(1);
  expect(queue?.textContent).toContain(`LENS 2: ${writeAmplificationObjective}`);
  expect(queue?.textContent).toContain("assistant_error");
  expect(screen.container.querySelectorAll("[data-omo-dag-node]")).toHaveLength(4);
  expect(
    screen.container.querySelector('[data-omo-dag-node="lens-2"]')?.getAttribute("data-state"),
  ).toBe("failed");
  const retryNode = screen.container.querySelector('[data-omo-dag-node="lens-2-retry"]');
  expect(retryNode?.getAttribute("data-state")).toBe("running");
  expect(retryNode?.textContent).toContain(`LENS 2 (Retry): ${writeAmplificationObjective}`);
  await expect.element(screen.getByLabelText("2 of 4 graph nodes completed")).toBeVisible();
  await expect
    .element(
      screen.getByRole("button", {
        name: `Open failed task LENS 2: ${writeAmplificationObjective}`,
      }),
    )
    .toBeVisible();
});

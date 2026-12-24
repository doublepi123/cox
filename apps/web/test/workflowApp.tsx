import { createMemoryHistory } from "@tanstack/react-router";
import {
  WS_METHODS,
  WorkflowRequestError,
  type AuthEnvironmentScope,
  type OrchestrationProjectShell,
  type WorkflowDefinitionChangeResult,
  type WorkflowDefinitionFiles,
  type WorkflowRunDetail,
  type WorkflowRunsSnapshot,
  type WorkflowStudioInput,
  type WorkflowStudioResult,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import type { AppRouter } from "~/router";
import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  PROJECT_ID,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "./fakeEnvironment";
import { render, type Screen } from "./render";

export { answerRpc, ENVIRONMENT_ID, PROJECT_ID, threadWithHistory };
export type { FakeThread };

// Root-relative and literal: the factory's importOriginal resolves its id against this
// helper's module URL (`/test/workflowApp.tsx`), where relative paths do not resolve.
vi.mock("/../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("./fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// Load after this module's vi.mock registration; static imports would evaluate the app
// (and its driver dependency) before the mock is registered.
const [
  { AppRoot },
  { __resetClientSettingsPersistenceForTests, __setClientSettingsForTests },
  { getRouter },
  { appAtomRegistry },
] = await Promise.all([
  import("~/AppRoot"),
  import("~/hooks/useSettings"),
  import("~/router"),
  import("~/rpc/atomRegistry"),
  import("~/routes/_chat"),
  import("~/components/workflows/WorkflowsPage"),
  import("~/components/workflows/WorkflowLibrary"),
  import("~/components/workflows/WorkflowInsights"),
]);

export interface OpenWorkflowAppOptions {
  readonly studio?: (
    input: WorkflowStudioInput,
  ) => WorkflowStudioResult | Promise<WorkflowStudioResult>;
  readonly snapshot?: WorkflowRunsSnapshot;
  readonly settings?: Record<string, unknown>;
  readonly permissions?: ReadonlyArray<AuthEnvironmentScope>;
  readonly projects?: ReadonlyArray<
    Pick<OrchestrationProjectShell, "id" | "title" | "workspaceRoot">
  >;
  readonly providers?: readonly unknown[];
  readonly threads?: readonly FakeThread[];
  readonly route?: string;
  readonly width?: number;
  readonly height?: number;
  readonly definitions?: WorkflowDefinitionFiles;
  readonly detail?: (runId: string) => WorkflowRunDetail | Promise<WorkflowRunDetail>;
  readonly onAction?: (method: string, input: unknown) => void | Promise<void>;
}

export interface WorkflowApp extends AsyncDisposable {
  readonly router: AppRouter;
  readonly screen: Screen;
}

const DEFAULT_SNAPSHOT: WorkflowRunsSnapshot = { workflows: [], runs: [], questions: [] };

const DEFAULT_DEFINITIONS: WorkflowDefinitionFiles = {
  revision: 0,
  directory: "/workflows",
  single: false,
  problem: null,
  problems: [],
  files: [],
};

const isWorkflowRequestError = Schema.is(WorkflowRequestError);

const asWorkflowRequestError = (error: unknown): WorkflowRequestError => {
  if (isWorkflowRequestError(error)) return error;
  const message =
    error instanceof Error && error.message.trim() !== ""
      ? error.message
      : typeof error === "string" && error.trim() !== ""
        ? error
        : "The workflow request failed.";
  return new WorkflowRequestError({ message });
};

const request = <A,>(run: () => A | Promise<A>): Effect.Effect<A, WorkflowRequestError> =>
  Effect.tryPromise({
    try: async () => await run(),
    catch: asWorkflowRequestError,
  });

export async function openWorkflowApp(options: OpenWorkflowAppOptions = {}): Promise<WorkflowApp> {
  appAtomRegistry.reset();
  __resetClientSettingsPersistenceForTests();

  const {
    studio = () => ({}),
    snapshot = DEFAULT_SNAPSHOT,
    settings,
    permissions,
    projects,
    providers,
    threads = [],
    route = "/workflows",
    width = 1400,
    height = 900,
    definitions,
    detail,
    onAction,
  } = options;

  const stack = new AsyncDisposableStack();
  stack.use(
    installFakeEnvironment(threads, {
      ...(permissions === undefined ? {} : { permissions }),
      ...(projects === undefined ? {} : { projects, replaceProjects: true }),
      ...(providers === undefined ? {} : { providers }),
      settings: { workflowsEnabled: true, ...settings },
    }),
  );

  stack.use(answerRpc(WS_METHODS.workflowsSubscribe, () => Stream.make(snapshot)));
  stack.use(
    answerRpc(WS_METHODS.workflowsGet, (input: { readonly runId: string }) =>
      request(() => {
        if (detail !== undefined) return detail(input.runId);
        const run = snapshot.runs.find((candidate) => candidate.runId === input.runId);
        if (run === undefined) {
          throw new WorkflowRequestError({
            message: `Workflow run ${input.runId} was not found.`,
          });
        }
        return { run, steps: [], references: [] };
      }),
    ),
  );
  stack.use(
    answerRpc(WS_METHODS.workflowsGetDefinition, () =>
      Effect.succeed(definitions ?? DEFAULT_DEFINITIONS),
    ),
  );
  stack.use(
    answerRpc(WS_METHODS.workflowsStudio, (input: WorkflowStudioInput) =>
      request(() => studio(input)),
    ),
  );

  const recordAction = (method: string) => (input: unknown) =>
    request(async () => {
      await onAction?.(method, input);
    });
  for (const method of [
    WS_METHODS.workflowsAnswer,
    WS_METHODS.workflowsResume,
    WS_METHODS.workflowsCancel,
  ]) {
    stack.use(answerRpc(method, recordAction(method)));
  }

  const changeDefinition = (method: string) => (input: unknown) =>
    request(async (): Promise<WorkflowDefinitionChangeResult> => {
      await onAction?.(method, input);
      return { changed: true, problems: [] };
    });
  stack.use(
    answerRpc(
      WS_METHODS.workflowsSaveDefinition,
      changeDefinition(WS_METHODS.workflowsSaveDefinition),
    ),
  );
  stack.use(
    answerRpc(
      WS_METHODS.workflowsDeleteDefinition,
      changeDefinition(WS_METHODS.workflowsDeleteDefinition),
    ),
  );

  stack.defer(() => {
    appAtomRegistry.reset();
    __resetClientSettingsPersistenceForTests();
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(width, height);
  const router = getRouter(createMemoryHistory({ initialEntries: [route] }));
  await router.load();
  const screen = stack.use(await render(<AppRoot router={router} />, { router: false }));

  return {
    router,
    screen,
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

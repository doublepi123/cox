import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { WorkflowsPage } from "./WorkflowsPage";

const connected = EnvironmentId.make("connected");
const away = EnvironmentId.make("away");

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useConnectedEnvironmentIds: () => [connected],
  usePrimaryEnvironmentId: () => connected,
  useEnvironments: (() => ({
    environments: [
      { environmentId: connected, label: "Connected" },
      { environmentId: away, label: "Team development environment ".repeat(8).trim() },
    ],
  })) as typeof import("../../state/environments").useEnvironments,
}));
vi.mock("./useWorkflowEnvironmentIds", () => ({ useWorkflowEnvironmentIds: () => [connected] }));

it("keeps the Workflows breadcrumb visible next to a long environment name", async () => {
  const root = createRootRoute({ component: Outlet });
  const chat = createRoute({ getParentRoute: () => root, id: "_chat", component: Outlet });
  const workflows = createRoute({
    getParentRoute: () => chat,
    path: "workflows",
    validateSearch: () => ({ env: away }),
    component: WorkflowsPage,
  });
  const router = createRouter({
    routeTree: root.addChildren([chat.addChildren([workflows])]),
    history: createMemoryHistory({ initialEntries: ["/workflows?env=away"] }),
  });
  const container = document.createElement("div");
  container.style.width = "640px";
  await using screen = await render(<RouterProvider router={router} />, {
    container,
    router: false,
  });
  const breadcrumb = screen.getByRole("navigation", { name: "Workflows breadcrumb" });
  const environment = screen.getByRole("combobox", { name: "Environment" });
  await expect.element(environment).toBeVisible();
  const breadcrumbWidth = breadcrumb.element().getBoundingClientRect().width;
  expect(breadcrumbWidth).toBeGreaterThan(100);
  expect(environment.element().getBoundingClientRect().width).toBeLessThanOrEqual(288);
});

import type { AnyRouter } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { startMainAppLocationTracking, useCloseAppModal } from "./mainAppLocation";

const THREAD_PATH = "/environment-one/thread-one";

function ReturnControls() {
  const closeAppModal = useCloseAppModal();
  return (
    <button type="button" onClick={() => void closeAppModal()}>
      Close modal
    </button>
  );
}

async function settled(router: AnyRouter, navigation: Promise<void>) {
  await navigation;
  await vi.waitFor(() =>
    expect(router.state.resolvedLocation?.href).toBe(router.state.location.href),
  );
}

describe("main app return location", () => {
  it("closes Settings to the page before it after Back from the Settings project importer", async () => {
    await using screen = await render(<ReturnControls />, { router: THREAD_PATH });
    const router = screen.router!;
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };

    await settled(router, router.navigate({ href: "/settings/projects" }));
    await settled(router, router.navigate({ href: "/welcome#projects:environment-one" }));
    await settled(router, router.navigate({ to: "/settings/projects", replace: true }));
    await userEvent.click(screen.getByRole("button", { name: "Close modal" }));
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(THREAD_PATH));
  });

  it("closes Settings to the page before it after history back from the Settings project importer", async () => {
    await using screen = await render(<ReturnControls />, { router: THREAD_PATH });
    const router = screen.router!;
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };

    await settled(router, router.navigate({ href: "/settings/projects" }));
    await settled(router, router.navigate({ href: "/welcome#projects:environment-one" }));
    router.history.back();
    await vi.waitFor(() =>
      expect(router.state.resolvedLocation?.pathname).toBe("/settings/projects"),
    );
    await userEvent.click(screen.getByRole("button", { name: "Close modal" }));
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(THREAD_PATH));
  });

  it("closes Settings after Back from a project importer that has no page before it", async () => {
    await using screen = await render(<ReturnControls />, {
      router: "/welcome#projects:environment-one",
    });
    const router = screen.router!;
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };

    await settled(router, router.navigate({ to: "/settings/projects", replace: true }));
    await userEvent.click(screen.getByRole("button", { name: "Close modal" }));
    await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
  });

  it("closes Settings opened over the Settings project importer back to the importer", async () => {
    const importerHref = "/welcome#projects:environment-one";
    await using screen = await render(<ReturnControls />, { router: THREAD_PATH });
    const router = screen.router!;
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };

    await settled(router, router.navigate({ href: "/settings/projects" }));
    await settled(router, router.navigate({ href: importerHref }));
    await settled(router, router.navigate({ href: "/settings/providers" }));
    await userEvent.click(screen.getByRole("button", { name: "Close modal" }));
    await vi.waitFor(() => expect(router.state.location.href).toBe(importerHref));
  });
});

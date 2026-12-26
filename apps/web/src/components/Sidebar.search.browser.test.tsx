import type * as Context from "effect/Context";
import type { FakeDriver } from "../../test/fakeEnvironment";
import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import * as primaryAuth from "~/environments/primary/auth";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

import { first, openSearchApp } from "../../test/sidebarSearchApp";
import { useSearchQueryHistoryStore } from "../searchQueryHistoryStore";

vi.mock("~/environments/primary/auth", { spy: true });
vi.mock("~/components/ThreadRouteView", () => ({ ThreadRouteView: () => null }));

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const storageKey = "t3code:thread-search-history:v1";

it("keeps the search query and results after opening a result", async () => {
  const { app, router, search, results } = await openSearchApp();
  await using _app = app;
  await userEvent.fill(search, "search-");
  await expect.element(results.getByRole("option")).toHaveLength(2);

  await results.getByRole("option", { name: new RegExp(first.title) }).click();
  await vi.waitFor(() => {
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${first.id}`);
  });
  await expect.element(search).toHaveValue("search-");
  await expect.element(results.getByRole("option")).toHaveLength(2);
  const second = threadWithHistory("search-second", 1);
  await userEvent.fill(search, "search-second");
  await expect.element(results.getByRole("option")).toHaveLength(1);
  await results.getByRole("option", { name: new RegExp(second.title) }).click();
  await vi.waitFor(() => {
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${second.id}`);
  });
  expect(useSearchQueryHistoryStore.getState().queries[0]).toBe("search-second");
});

it("reopens and clears recent searches", async () => {
  const { app, search, results, recent, clearSearch, clearHistory } = await openSearchApp([
    "search-",
  ]);
  await using _app = app;
  await expect.element(recent).not.toBeInTheDocument();
  await search.click();
  const saved = recent.getByRole("option", { name: "search-", exact: true });
  await expect.element(saved).toBeVisible();
  await userEvent.fill(search, "no matching thread");
  await userEvent.keyboard("{Escape}");
  await expect.element(search).toHaveValue("");
  await expect.element(recent.getByRole("option", { name: "no matching thread" })).toBeVisible();
  await saved.click();
  await expect.element(search).toHaveValue("search-");
  await expect.element(search).toHaveFocus();
  await expect.element(results.getByRole("option")).toHaveLength(2);
  await clearSearch.click();
  await expect.element(saved).toHaveLength(1);
  await userEvent.keyboard("{ArrowDown}{Enter}");
  await expect.element(search).toHaveValue("search-");
  await userEvent.keyboard("{Escape}{Escape}");
  await expect.element(recent).not.toBeInTheDocument();
  await search.click();
  await clearHistory.click();
  await expect.element(search).toHaveFocus();
  await expect.element(search).toHaveValue("");
  await expect.element(recent).not.toBeInTheDocument();
});

it("shares recent searches across tabs and keeps them for the session when storage is full", async () => {
  const { app, router, search, results, recent, clearHistory } = await openSearchApp();
  await using _app = app;
  localStorage.setItem(
    storageKey,
    JSON.stringify({ state: { queries: ["other tab"] }, version: 0 }),
  );
  await userEvent.fill(search, "current tab");
  await userEvent.keyboard("{Escape}");
  await expect.element(recent.getByRole("option", { name: "other tab" })).toBeVisible();
  localStorage.removeItem(storageKey);
  window.dispatchEvent(new StorageEvent("storage", { key: storageKey, storageArea: localStorage }));
  await expect.element(recent).not.toBeInTheDocument();

  const setItem = Storage.prototype.setItem;
  using _quota = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key,
    value,
  ) {
    if (key === storageKey) throw new DOMException("Storage is full", "QuotaExceededError");
    setItem.call(this, key, value);
  });
  await userEvent.fill(search, "search-");
  await results.getByRole("option", { name: new RegExp(first.title) }).click();
  await vi.waitFor(() => {
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${first.id}`);
  });
  await userEvent.fill(search, "session only");
  await userEvent.keyboard("{Escape}");
  await expect.element(search).toHaveValue("");
  await expect.element(recent.getByRole("option", { name: "search-" })).toBeVisible();
  await expect.element(recent.getByRole("option", { name: "session only" })).toBeVisible();
  await clearHistory.click();
  await expect.element(recent).not.toBeInTheDocument();
});

it("does not scroll the results when the pointer lands on a partly hidden row", async () => {
  const threads = Array.from({ length: 24 }, (_, index) => threadWithHistory(`search-${index}`, 0));
  using _environment = installFakeEnvironment(threads);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  using _auth = vi
    .spyOn(primaryAuth, "resolveInitialServerAuthGateState")
    .mockResolvedValue({ status: "authenticated" });
  await page.viewport(1400, 480);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threads[0]!.id}`] }),
  );
  await router.load();
  // AppRoot owns the application router.
  await using screen = await render(<AppRoot router={router} />, { router: false });
  const search = screen.getByRole("combobox", { name: "Search threads" });
  await userEvent.fill(search, "search-");

  const resultsLocator = screen.getByRole("listbox", { name: "Thread search results" });
  await expect.element(resultsLocator.getByRole("option")).toHaveLength(24);
  const results = resultsLocator.element();
  const viewport = results.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
  const rows = Array.from(results.querySelectorAll<HTMLElement>('[role="option"]'));
  const middleRow = rows[5]!.getBoundingClientRect();
  const viewportBottom = viewport.getBoundingClientRect().bottom;
  await page.viewport(
    1400,
    Math.floor(window.innerHeight + middleRow.top + middleRow.height / 2 - viewportBottom),
  );
  expect(viewport.scrollTop).toBe(0);
  const viewportRect = viewport.getBoundingClientRect();
  const clippedIndex = rows.findIndex((row) => {
    const rect = row.getBoundingClientRect();
    return rect.top < viewportRect.bottom - 4 && rect.bottom > viewportRect.bottom;
  });
  expect(clippedIndex).toBeGreaterThan(0);
  expect(clippedIndex).toBeLessThan(rows.length - 1);

  const clippedRow = rows[clippedIndex]!;
  const clippedRect = clippedRow.getBoundingClientRect();
  await userEvent.hover(page.elementLocator(viewport), {
    position: {
      x: Math.floor(clippedRect.left - viewportRect.left + 24),
      y: Math.floor((clippedRect.top + viewportRect.bottom) / 2 - viewportRect.top),
    },
  });
  expect(clippedRow.getAttribute("aria-selected")).toBe("true");
  expect(viewport.scrollTop).toBe(0);

  await userEvent.hover(search);
  await userEvent.keyboard("{ArrowDown}");
  expect(rows[clippedIndex + 1]!.getAttribute("aria-selected")).toBe("true");
  expect(viewport.scrollTop).toBeGreaterThan(0);
});

it("shows a focus ring only on a result highlighted from the keyboard", async () => {
  const { app, search, results } = await openSearchApp();
  await using _app = app;
  await userEvent.fill(search, "search-");
  await expect.element(results.getByRole("option")).toHaveLength(2);
  const options = () =>
    Array.from(results.element().querySelectorAll<HTMLElement>('[role="option"]'));
  const hasRing = (row: HTMLElement) => row.classList.contains("ring-2");

  expect(options().some(hasRing)).toBe(false);
  await userEvent.keyboard("{ArrowDown}");
  const highlighted = options().find((row) => row.getAttribute("aria-selected") === "true")!;
  expect(hasRing(highlighted)).toBe(true);

  const other = options().find((row) => row !== highlighted)!;
  await userEvent.hover(other);
  expect(other.getAttribute("aria-selected")).toBe("true");
  expect(options().some(hasRing)).toBe(false);

  await userEvent.fill(search, "search-f");
  await expect.element(results.getByRole("option")).toHaveLength(1);
  expect(options().some(hasRing)).toBe(false);
});

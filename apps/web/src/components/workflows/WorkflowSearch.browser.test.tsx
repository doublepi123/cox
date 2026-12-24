import {
  AuthOrchestrationReadScope,
  AuthTerminalReadScope,
  type WorkflowRun,
  type WorkflowStudioInput,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { fakeTimers } from "../../../test/render";
import { ENVIRONMENT_ID, openWorkflowApp } from "../../../test/workflowApp";

const startedAt = "2026-12-24T09:57:00.000Z";

const run = (runId: string, title: string, overrides: Partial<WorkflowRun> = {}): WorkflowRun => ({
  runId,
  workflow: "release",
  version: 1,
  title,
  status: "completed",
  detail: null,
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  startedAt,
  updatedAt: startedAt,
  endedAt: startedAt,
  ...overrides,
});

async function openLibrary() {
  const button = page.getByRole("button", { name: "Workflow library", exact: true });
  await expect.element(button).toBeVisible();
  await userEvent.click(button);
  await expect.element(page.getByRole("dialog", { name: "Workflow library" })).toBeVisible();
}

async function openSearch() {
  await openLibrary();
  await userEvent.click(page.getByRole("button", { name: "Search workflow runs" }));
  const input = page.getByRole("searchbox", { name: "Search all workflow runs" });
  await expect.element(input).toBeVisible();
  return input;
}

describe("WorkflowSearch", () => {
  it("searches only on explicit submit, shows all results with status and age, and opens a run", async () => {
    using _timers = fakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-24T12:00:00.000Z"));
    const searches: Array<WorkflowStudioInput> = [];
    const runs = Array.from({ length: 25 }, (_, index) =>
      run(`run-${index}`, `Deploy ${index}`, { status: index === 1 ? "paused" : "completed" }),
    );
    await using app = await openWorkflowApp({
      studio: (input) => {
        if (input.action !== "search") return {};
        searches.push(input);
        return { runs };
      },
      snapshot: { workflows: [], runs: [runs[0]!], questions: [] },
    });
    const input = await openSearch();
    expect(searches).toEqual([]);

    await userEvent.fill(input, "  deploy  ");
    expect(searches).toEqual([]);
    await userEvent.click(page.getByRole("button", { name: "Search", exact: true }));
    await expect.poll(() => searches.length).toBe(1);
    expect(searches[0]).toEqual({ action: "search", query: "deploy" });

    const results = page.getByRole("list", { name: "Search results" });
    await expect.element(results).toBeVisible();
    expect(results.getByRole("button").elements()).toHaveLength(25);

    const first = page.getByRole("button", { name: /^Deploy 0/ });
    await expect.element(first).toMatchTextContent(/release/);
    await expect.element(first).toMatchTextContent(/Completed/);
    await expect.element(first).toMatchTextContent(/2h ago/);
    const second = page.getByRole("button", { name: /^Deploy 1\b/ });
    await expect.element(second).toMatchTextContent(/Paused/);
    const last = page.getByRole("button", { name: /^Deploy 24/ });
    await expect.element(last).toBeVisible();
    await expect.element(last).toMatchTextContent(/Completed/);
    await expect.element(last).toMatchTextContent(/2h ago/);
    expect(searches).toHaveLength(1);

    await userEvent.click(first);
    await expect
      .poll(() => app.router.state.location.search)
      .toMatchObject({
        env: ENVIRONMENT_ID,
        run: "run-0",
      });
    await expect
      .element(page.getByRole("dialog", { name: "Workflow library" }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("searchbox", { name: "Search all workflow runs" }))
      .not.toBeInTheDocument();
  });

  it("keeps an empty query local and submits with Enter", async () => {
    const searches: Array<WorkflowStudioInput> = [];
    await using app = await openWorkflowApp({
      studio: (input) => {
        if (input.action !== "search") return {};
        searches.push(input);
        return { runs: [] };
      },
    });
    const input = await openSearch();
    await expect
      .element(page.getByText(/Search run titles, results, steps, logs and agent messages/))
      .toBeVisible();
    const submit = page.getByRole("button", { name: "Search", exact: true });
    await expect.element(submit).toBeDisabled();
    await userEvent.fill(input, "   ");
    await expect.element(submit).toBeDisabled();
    expect(searches).toEqual([]);

    await userEvent.fill(input, "missing");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => searches.length).toBe(1);
    expect(searches[0]).toEqual({ action: "search", query: "missing" });
    await expect
      .element(page.getByText("No runs matched that search.", { exact: true }))
      .toBeVisible();
    expect(app.router.state.location.search.run).toBeUndefined();
  });

  it("shows search failures and retries the same query", async () => {
    const searches: Array<WorkflowStudioInput> = [];
    const found = run("run-found", "Deploy after retry", { status: "running" });
    let searchError: Error | null = new Error("Search index is unavailable.");
    let runs: ReadonlyArray<WorkflowRun> = [];
    await using app = await openWorkflowApp({
      studio: (input) => {
        if (input.action !== "search") return {};
        searches.push(input);
        if (searchError !== null) throw searchError;
        return { runs: [...runs] };
      },
      snapshot: { workflows: [], runs: [found], questions: [] },
    });
    const input = await openSearch();
    await userEvent.fill(input, "boom");
    await userEvent.click(page.getByRole("button", { name: "Search", exact: true }));
    await expect
      .element(page.getByText("Could not search workflow runs", { exact: true }))
      .toBeVisible();
    await expect
      .element(page.getByText("Search index is unavailable.", { exact: true }))
      .toBeVisible();
    expect(page.getByRole("list", { name: "Search results" }).query()).toBeNull();

    searchError = null;
    runs = [found];
    await userEvent.click(page.getByRole("button", { name: "Try again" }));
    await expect.poll(() => searches.length).toBe(2);
    expect(searches[1]).toEqual({ action: "search", query: "boom" });
    const result = page.getByRole("button", { name: /Deploy after retry/ });
    await expect.element(result).toMatchTextContent(/Running/);
    await userEvent.click(result);
    await expect
      .poll(() => app.router.state.location.search)
      .toMatchObject({
        env: ENVIRONMENT_ID,
        run: "run-found",
      });
  });

  it("is unavailable without permission and makes no search requests", async () => {
    const calls: Array<WorkflowStudioInput> = [];
    await using app = await openWorkflowApp({
      permissions: [AuthOrchestrationReadScope, AuthTerminalReadScope],
      studio: (input) => {
        calls.push(input);
        return input.action === "search" ? { runs: [] } : {};
      },
    });
    await openLibrary();

    await expect
      .element(page.getByText("Workflow library is read-only here", { exact: true }))
      .toBeVisible();
    expect(page.getByRole("button", { name: "Search workflow runs" }).query()).toBeNull();
    expect(page.getByRole("searchbox", { name: "Search all workflow runs" }).query()).toBeNull();
    expect(calls).toEqual([]);
    void app;
  });

  it("works in a narrow phone viewport", async () => {
    const phone = run("run-phone", "Phone search result", { status: "waiting" });
    await using app = await openWorkflowApp({
      studio: (input) => (input.action === "search" ? { runs: [phone] } : {}),
      snapshot: { workflows: [], runs: [phone], questions: [] },
      width: 360,
      height: 720,
    });
    const input = await openSearch();
    await userEvent.fill(input, "phone");
    await userEvent.keyboard("{Enter}");
    const result = page.getByRole("button", { name: /Phone search result/ });
    await expect.element(result).toBeVisible();
    await expect.element(result).toMatchTextContent(/Waiting/);
    await userEvent.click(result);
    await expect
      .poll(() => app.router.state.location.search)
      .toMatchObject({
        env: ENVIRONMENT_ID,
        run: "run-phone",
      });
    await expect
      .element(page.getByRole("dialog", { name: "Workflow library" }))
      .not.toBeInTheDocument();
    void app;
  });
});

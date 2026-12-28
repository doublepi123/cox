import { describe, expect, it, vi } from "vite-plus/test";
import { recoverDesktopArmRunner } from "./release-runner-fallback.ts";

const sha = "1234567890abcdef1234567890abcdef12345678";
const tag = "desktop-v0.2.64";
const run = {
  id: 100,
  run_attempt: 1,
  event: "push",
  conclusion: "failure",
  head_repository: { full_name: "doublepi123/cox" },
  head_branch: tag,
  head_sha: sha,
};
const plan = {
  CLIENT_REF: tag,
  CLIENT_COMMIT: sha,
  CLIENT_VERSION: "0.2.64",
  RELEASE_TAG: tag,
  PUBLISH: "true",
  CLIENT_RELEASE: "true",
  FLAVORS: '["bundled","client-only"]',
  COX_VERSION: "0.2.126",
  COX_INTEGRITY: "sha512-fixture",
};
const primary = {
  id: 101,
  name: "build (macos-26)",
  status: "completed",
  conclusion: "cancelled",
  runner_name: "",
  runner_id: null,
  labels: ["macos-26"],
  steps: [],
};
const capacity = [
  { message: "The job was not acquired by Runner of type hosted even after multiple attempts" },
];
function fixture(
  options: {
    job?: Record<string, unknown>;
    other?: string;
    annotations?: unknown[];
    commit?: string;
    release?: unknown;
    retries?: unknown[];
  } = {},
) {
  const get = vi.fn(async (path: string): Promise<unknown> => {
    if (path.includes("/jobs?"))
      return {
        jobs: [
          { ...primary, ...options.job },
          { name: "resolve", conclusion: "success" },
          { name: "build (macos-15-intel)", conclusion: options.other ?? "success" },
          { name: "build (windows-2025)", conclusion: "success" },
        ],
      };
    if (path.includes("/annotations?")) return options.annotations ?? capacity;
    if (path.startsWith("commits/")) return { sha: options.commit ?? sha };
    if (path.startsWith("releases/tags/")) return options.release ?? null;
    if (path.startsWith("actions/workflows/")) return { workflow_runs: options.retries ?? [] };
    throw new Error("Unexpected route " + path);
  });
  return { get, dispatch: vi.fn(async () => undefined) };
}

describe("desktop ARM runner recovery", () => {
  it("dispatches the exact original tag/backend once after confirmed unallocated runner", async () => {
    const api = fixture();
    expect(await recoverDesktopArmRunner(run, plan, api)).toContain("Dispatched");
    expect(api.dispatch).toHaveBeenCalledExactlyOnceWith(tag, {
      use_macos_26: "false",
      client_ref: tag,
      cox_version: "0.2.126",
      client_only: "true",
      publish: "true",
      expected_client_commit: sha,
      expected_cox_integrity: "sha512-fixture",
    });
  });

  it.each([
    { conclusion: "failure" },
    { runner_name: "assigned-runner" },
    { runner_id: 2 },
    { steps: [{ name: "Run tests" }] },
    { labels: ["macos-15"] },
  ])("never retries executed or non-capacity jobs (%j)", async (job) => {
    const api = fixture({ job });
    await recoverDesktopArmRunner(run, plan, api);
    expect(api.dispatch).not.toHaveBeenCalled();
  });

  it.each([
    { annotations: [{ message: "a different cancellation" }] },
    { other: "failure" },
    { commit: "abcdef" },
    { release: { draft: true } },
    { retries: [{ head_sha: sha }] },
  ])("fails closed for different failures or publication races (%j)", async (options) => {
    const api = fixture(options);
    await recoverDesktopArmRunner(run, plan, api);
    expect(api.dispatch).not.toHaveBeenCalled();
  });

  it.each([
    { ...run, event: "workflow_dispatch" },
    { ...run, conclusion: "cancelled" },
    { ...run, head_repository: { full_name: "fork/cox" } },
  ])("does not recover manual cancel, fork, or fallback recursion", async (event) => {
    const api = fixture();
    await recoverDesktopArmRunner(event, plan, api);
    expect(api.get).not.toHaveBeenCalled();
    expect(api.dispatch).not.toHaveBeenCalled();
  });

  it("refuses an altered source plan", async () => {
    const api = fixture();
    await recoverDesktopArmRunner(run, { ...plan, CLIENT_COMMIT: "wrong" }, api);
    expect(api.dispatch).not.toHaveBeenCalled();
  });
});

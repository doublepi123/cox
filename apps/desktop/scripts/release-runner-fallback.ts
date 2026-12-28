import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

type Json = Record<string, unknown>;
type Api = {
  get(path: string): Promise<unknown>;
  dispatch(ref: string, inputs: Record<string, string>): Promise<void>;
};
const object = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
const array = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const stableVersion = /^\d+\.\d+\.\d+$/;
const capacityMessage =
  "The job was not acquired by Runner of type hosted even after multiple attempts";

export async function recoverDesktopArmRunner(run: Json, plan: Json, api: Api): Promise<string> {
  const tag = typeof run.head_branch === "string" ? run.head_branch : "";
  const version = tag.slice("desktop-v".length);
  const sha = run.head_sha;
  if (
    run.event !== "push" ||
    run.conclusion !== "failure" ||
    object(run.head_repository).full_name !== "doublepi123/cox" ||
    !tag.startsWith("desktop-v") ||
    !stableVersion.test(version) ||
    typeof sha !== "string" ||
    !/^[a-f0-9]{40}$/.test(sha) ||
    !Number.isSafeInteger(run.id) ||
    !Number.isSafeInteger(run.run_attempt)
  )
    return "Not a failed formal desktop tag run.";

  const backend = plan.COX_VERSION;
  if (
    plan.CLIENT_REF !== tag ||
    plan.CLIENT_COMMIT !== sha ||
    plan.CLIENT_VERSION !== version ||
    plan.RELEASE_TAG !== tag ||
    plan.PUBLISH !== "true" ||
    plan.CLIENT_RELEASE !== "true" ||
    plan.FLAVORS !== '["bundled","client-only"]' ||
    typeof backend !== "string" ||
    !stableVersion.test(backend) ||
    typeof plan.COX_INTEGRITY !== "string" ||
    !plan.COX_INTEGRITY
  )
    return "Release plan identity mismatch; refusing recovery.";

  const jobs = array(
    object(await api.get(`actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`))
      .jobs,
  ).map(object);
  const primary = jobs.filter((job) => job.name === "build (macos-26)");
  if (primary.length !== 1) return "No unique macOS 26 ARM job.";
  const job = primary[0]!;
  if (
    job.status !== "completed" ||
    job.conclusion !== "cancelled" ||
    job.runner_name ||
    job.runner_id ||
    !Array.isArray(job.steps) ||
    job.steps.length !== 0 ||
    !array(job.labels).includes("macos-26") ||
    !Number.isSafeInteger(job.id)
  )
    return "ARM job ran or failed for another reason; refusing recovery.";
  for (const name of ["resolve", "build (macos-15-intel)", "build (windows-2025)"]) {
    const matches = jobs.filter((candidate) => candidate.name === name);
    if (matches.length !== 1 || matches[0]?.conclusion !== "success")
      return "A different required job did not pass; refusing recovery.";
  }
  const annotations = array(await api.get(`check-runs/${job.id}/annotations?per_page=100`));
  if (!annotations.some((entry) => object(entry).message === capacityMessage))
    return "No confirmed hosted-runner capacity failure.";

  if (object(await api.get("commits/" + encodeURIComponent("refs/tags/" + tag))).sha !== sha)
    return "Remote tag identity changed; refusing recovery.";
  if ((await api.get("releases/tags/" + encodeURIComponent(tag))) !== null)
    return "A release already exists; refusing duplicate publication.";
  const retries = array(
    object(
      await api.get(
        `actions/workflows/desktop-release.yml/runs?event=workflow_dispatch&head_sha=${sha}&per_page=100`,
      ),
    ).workflow_runs,
  ).map(object);
  if (retries.some((candidate) => candidate.head_sha === sha))
    return "A manual recovery for this exact source already exists.";

  await api.dispatch(tag, {
    use_macos_26: "false",
    client_ref: tag,
    cox_version: backend,
    client_only: "true",
    publish: "true",
    expected_client_commit: sha,
    expected_cox_integrity: plan.COX_INTEGRITY,
  });
  return "Dispatched the verified same-tag macOS 15 native fallback.";
}

async function main() {
  const token = process.env.GH_TOKEN;
  if (!token || !process.env.GITHUB_EVENT_PATH || !process.argv[2])
    throw new Error("Runner recovery requires the authenticated workflow event and release plan.");
  const run = object(
    object(JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, "utf8"))).workflow_run,
  );
  const plan = object(JSON.parse(await readFile(process.argv[2], "utf8")));
  const base = "https://api.github.com/repos/doublepi123/cox/";
  const headers = {
    Authorization: "Bearer " + token,
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json",
  };
  const { get, dispatch } = {
    async get(path: string) {
      const response = await fetch(base + path, { headers, signal: AbortSignal.timeout(30_000) });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error("Runner recovery lookup failed: HTTP " + response.status);
      return response.json() as Promise<unknown>;
    },
    async dispatch(ref: string, inputs: Record<string, string>) {
      const response = await fetch(base + "actions/workflows/desktop-release.yml/dispatches", {
        method: "POST",
        headers,
        body: JSON.stringify({ ref, inputs }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) throw new Error("Runner recovery dispatch failed: HTTP " + response.status);
    },
  };
  console.log(await recoverDesktopArmRunner(run, plan, { get, dispatch }));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();

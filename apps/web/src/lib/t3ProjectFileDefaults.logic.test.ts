import { EnvironmentId, type ProjectReadFileResult } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

const projectFile = vi.hoisted(async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  let reads = 0;
  const value = Atom.make<AsyncResult.AsyncResult<ProjectReadFileResult, never>>(
    AsyncResult.initial(),
  );
  const refreshableQuery = Atom.make((get) => {
    reads += 1;
    return get(value);
  });
  return {
    query: Atom.make<AsyncResult.AsyncResult<ProjectReadFileResult, never>>(AsyncResult.initial()),
    value,
    refreshableQuery,
    reads: () => reads,
    resetReads: () => {
      reads = 0;
    },
  };
});

vi.mock("~/state/projects", async () => {
  const { Atom } = await import("effect/reactivity");
  const { query, refreshableQuery } = await projectFile;
  const optimistic = Atom.make<{ data: ProjectReadFileResult } | null>(null);
  return {
    projectEnvironment: {
      readFile: (input: { readonly input: { readonly cwd: string } }) =>
        input.input.cwd === "/repo-retry" ? refreshableQuery : query,
      optimisticFile: () => optimistic,
    },
  };
});

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { peekT3ProjectFile, readT3ProjectFile } from "./t3ProjectFileDefaults";

const environmentId = EnvironmentId.make("environment-1");

function t3Json(contents: string): ProjectReadFileResult {
  return { relativePath: "t3.json", contents, byteLength: contents.length, truncated: false };
}

describe("peekT3ProjectFile", () => {
  it.each([
    [
      "after a read",
      AsyncResult.success(t3Json('{"defaultThreadEnvMode":"local"}')),
      { defaultThreadEnvMode: "local" },
    ],
    [
      "while a refresh is in flight",
      AsyncResult.waiting(AsyncResult.success(t3Json('{"defaultThreadEnvMode":"local"}'))),
      undefined,
    ],
  ])("returns the cached file %s", async (_, result, expected) => {
    appAtomRegistry.set((await projectFile).query, result);
    expect(peekT3ProjectFile(environmentId, "/repo")).toEqual(expected);
  });
});

describe("readT3ProjectFile", () => {
  const cached = t3Json('{"defaultThreadEnvMode":"worktree"}');

  it.each([
    [
      "takes a refresh that finds no file",
      AsyncResult.success({ ...cached, contents: "", exists: false }),
      null,
    ],
    [
      "keeps the last file when a refresh fails",
      AsyncResult.failure<ProjectReadFileResult, never>(Cause.die("read failed"), {
        previousSuccess: Option.some(AsyncResult.success(cached)),
      }),
      { defaultThreadEnvMode: "worktree" },
    ],
  ])("%s", async (_, settled, expected) => {
    const { query } = await projectFile;
    appAtomRegistry.set(query, AsyncResult.waiting(AsyncResult.success(cached)));
    const read = readT3ProjectFile(environmentId, "/repo");
    appAtomRegistry.set(query, settled);
    await expect(read).resolves.toEqual(expected);
  });

  it("keeps the last file when the refresh wait expires", async () => {
    const controller = new AbortController();
    using timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
    appAtomRegistry.set(
      (await projectFile).query,
      AsyncResult.waiting(AsyncResult.success(cached)),
    );
    const read = readT3ProjectFile(environmentId, "/repo");
    expect(timeout).toHaveBeenCalledWith(5_000);
    controller.abort();
    await expect(read).resolves.toEqual({ defaultThreadEnvMode: "worktree" });
  });
});

describe("readT3ProjectFile cached failure", () => {
  it("refreshes a settled failed read instead of returning the stale failure", async () => {
    const pf = await projectFile;
    pf.resetReads();
    appAtomRegistry.set(
      pf.value,
      AsyncResult.failure<ProjectReadFileResult, never>(Cause.die("read failed")),
    );
    await expect(readT3ProjectFile(environmentId, "/repo-retry")).resolves.toBeNull();
    expect(pf.reads()).toBeGreaterThanOrEqual(2);
  });
});

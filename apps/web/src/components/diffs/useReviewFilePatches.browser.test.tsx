import { RegistryContext } from "@effect/atom-react";
import type { ReviewDiffPreviewSource } from "@t3tools/contracts";
import { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import * as Option from "effect/Option";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";

type PatchAtom = Atom.Writable<AsyncResult.AsyncResult<ReviewDiffPreviewSource, Error>>;
const state = vi.hoisted(() => ({
  patches: new Map<string, PatchAtom>(),
  cached: new Map<string, ReviewDiffPreviewSource>(),
  requests: [] as string[],
  lookups: 0,
}));
vi.mock("~/state/entities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/entities")>()),
  useEnvironmentSupportsReviewFileGroups: () => false,
}));
vi.mock("~/state/review", () => ({
  reviewEnvironment: {
    diffFilePatch: (target: {
      input: { cacheKey: string; request: { file: { path: string } } };
    }) => {
      state.lookups++;
      const key = JSON.stringify([target.input.cacheKey, target.input.request.file.path]);
      state.requests.push(key);
      let atom = state.patches.get(key);
      if (!atom) {
        const cached = state.cached.get(target.input.request.file.path);
        atom = Atom.make<AsyncResult.AsyncResult<ReviewDiffPreviewSource, Error>>(
          cached ? AsyncResult.success(cached) : AsyncResult.initial(),
        );
        state.patches.set(key, atom);
      }
      return atom;
    },
  },
}));

import { useReviewFilePatches } from "./useReviewFilePatches";

function source(paths: string[], hash: string): ReviewDiffPreviewSource {
  return {
    id: "working-tree",
    kind: "working-tree",
    title: "Uncommitted",
    baseRef: "HEAD",
    headRef: null,
    diff: "",
    diffHash: hash,
    truncated: false,
    patchesDeferred: true,
    files: paths.map((path) => ({ path, previousPath: null, additions: 1, deletions: 1 })),
  };
}

function Probe({
  source,
  restore,
  theme = "dark",
  onFiles,
}: {
  source: ReviewDiffPreviewSource | null;
  restore?: boolean;
  theme?: "light" | "dark";
  onFiles?: (files: ReadonlyArray<{ readonly hunks: ReadonlyArray<unknown> }>) => void;
}) {
  const files = useReviewFilePatches({
    environmentId: EnvironmentId.make("environment"),
    cwd: "/project",
    source,
    baseRef: source?.baseRef ?? null,
    ignoreWhitespace: false,
    theme,
    previewInput: { cwd: "/project", metadataOnly: true },
    preview: null,
    startsFolded: true,
  });
  if (restore) {
    // Like a post-render scroll restore whose position is beyond the patches loaded so far.
    return (
      <output
        ref={(node) => {
          if (node && files.remainingFileCount > 0) files.loadNextFiles("restore");
        }}
      >
        Pending files: {files.remainingFileCount}
      </output>
    );
  }
  onFiles?.(files.renderableFiles);
  return (
    <>
      <button onClick={() => files.requestFile("f.txt")}>Open f</button>
      <button onClick={() => files.loadNextFiles()}>Load next</button>
      <output>Pending files: {files.remainingFileCount}</output>
      {files.renderableFiles.map((file) => (
        <div key={`${file.name}:${file.type}`}>
          <span>
            {file.name}:{file.hunks.length ? "loaded" : "pending"}
          </span>
          <span>{file.type}</span>
        </div>
      ))}
    </>
  );
}

it("retains automatic and explicitly opened files through metadata insertion, refresh failure and retry", async () => {
  state.patches.clear();
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  const tracked = source(["b.txt", "c.txt", "d.txt", "e.txt", "f.txt"], "tracked");
  const view = (source: ReviewDiffPreviewSource) => (
    <RegistryContext.Provider value={registry}>
      <Probe source={source} />
    </RegistryContext.Provider>
  );
  await using screen = await render(view(tracked));
  await userEvent.click(screen.getByRole("button", { name: "Open f" }));
  const atom = [...state.patches].find(([key]) => JSON.parse(key)[1] === "f.txt")![1];
  const loaded = AsyncResult.success({
    ...tracked,
    diff: "diff --git a/f.txt b/f.txt\n--- a/f.txt\n+++ b/f.txt\n@@ -1 +1 @@\n-old\n+new\n",
    files: tracked.files!.filter((f) => f.path === "f.txt"),
  });
  act(() => registry.set(atom, loaded));
  await expect.element(screen.getByText("f.txt:loaded")).toBeVisible();
  const automatic = [...state.patches].find(([key]) => JSON.parse(key)[1] === "e.txt")![1];
  act(() =>
    registry.set(
      automatic,
      AsyncResult.success({
        ...loaded.value,
        diff: loaded.value.diff.replaceAll("f.txt", "e.txt"),
        files: tracked.files!.filter((file) => file.path === "e.txt"),
      }),
    ),
  );
  await expect.element(screen.getByText("e.txt:loaded")).toBeVisible();
  await screen.rerender(
    view(source(["a-new.txt", ...tracked.files!.map((f) => f.path)], "complete")),
  );
  await expect.element(screen.getByText("e.txt:loaded")).toBeVisible();
  await expect.element(screen.getByText("f.txt:loaded")).toBeVisible();
  act(() =>
    registry.set(
      atom,
      AsyncResult.fail(new Error("refresh failed"), { previousSuccess: Option.some(loaded) }),
    ),
  );
  await expect.element(screen.getByText("f.txt:loaded")).toBeVisible();
  act(() => registry.set(atom, loaded));
  await expect.element(screen.getByText("f.txt:loaded")).toBeVisible();
});

it("preserves deletion and addition patches for a file replaced by a symlink", async () => {
  state.patches.clear();
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  const metadata = source(["entry"], "type-change");
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <Probe source={metadata} />
    </RegistryContext.Provider>,
  );
  const atom = [...state.patches.values()][0]!;
  act(() =>
    registry.set(
      atom,
      AsyncResult.success({
        ...metadata,
        diff: "diff --git a/entry b/entry\ndeleted file mode 100644\n--- a/entry\n+++ /dev/null\n@@ -1 +0,0 @@\n-before\ndiff --git a/entry b/entry\nnew file mode 120000\n--- /dev/null\n+++ b/entry\n@@ -0,0 +1 @@\n+target\n\\ No newline at end of file\n",
      }),
    ),
  );
  await expect.element(screen.getByText("deleted", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("new", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Pending files: 0")).toBeVisible();
});

it("resets requested paths when the comparison or selection changes", async () => {
  state.patches.clear();
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  const metadata = {
    ...source(["a.txt", "b.txt", "c.txt", "d.txt", "e.txt", "f.txt"], "initial"),
    baseRef: "reset-base",
  };
  const view = (source: ReviewDiffPreviewSource | null) => (
    <RegistryContext.Provider value={registry}>
      <Probe source={source} />
    </RegistryContext.Provider>
  );
  await using screen = await render(view(metadata));
  await userEvent.click(screen.getByRole("button", { name: "Open f" }));
  expect(state.patches.size).toBe(5);
  await screen.rerender(view({ ...metadata, baseRef: "other" }));
  const otherPaths = [...state.patches.keys()]
    .map((key) => JSON.parse(key) as [string, string])
    .filter(([scope]) => (JSON.parse(scope) as unknown[]).includes("other"))
    .map(([, path]) => path);
  expect(otherPaths).toEqual(["a.txt", "b.txt", "c.txt", "d.txt"]);
  await screen.rerender(view(null));
  await expect.element(screen.getByText("Pending files: 0")).toBeVisible();
  state.requests.length = 0;
  await screen.rerender(view(metadata));
  expect([...new Set(state.requests.map((key) => JSON.parse(key)[1]))]).toEqual([
    "a.txt",
    "b.txt",
    "c.txt",
    "d.txt",
  ]);
  await expect.element(screen.getByText("f.txt:pending")).toBeVisible();
  await expect.element(screen.getByText("f.txt:loaded")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Open f" }));
  const fAtom = [...state.patches].find(([key]) => JSON.parse(key)[1] === "f.txt")![1];
  await act(() =>
    registry.set(
      fAtom,
      AsyncResult.success({
        ...metadata,
        files: metadata.files!.filter((file) => file.path === "f.txt"),
        diff: "diff --git a/f.txt b/f.txt\n--- a/f.txt\n+++ b/f.txt\n@@ -1 +1 @@\n-old\n+new\n",
      }),
    ),
  );
  await expect.element(screen.getByText("f.txt:loaded")).toBeVisible();
});

it("restores a deep cached diff without exhausting React's update depth or loading the cold tail", async () => {
  state.patches.clear();
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  const paths = Array.from({ length: 320 }, (_, index) => index + ".txt");
  for (const path of paths.slice(0, 304)) state.cached.set(path, source([path], path));
  try {
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <Probe source={source(paths, "large")} restore />
      </RegistryContext.Provider>,
      { router: false },
    );
    await expect.element(screen.getByText("Pending files: 16")).toBeVisible();
    expect(state.patches.size).toBe(308);
  } finally {
    state.cached.clear();
  }
});

it("loads a long diff batch by batch with one patch lookup and one placeholder per file", async () => {
  state.patches.clear();
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  const paths = Array.from({ length: 40 }, (_, index) => `long-${39 - index}.txt`);
  const large = source(paths, "large");
  const placeholders = new Set<object>();
  const view = (theme: "light" | "dark") => (
    <RegistryContext.Provider value={registry}>
      <Probe
        source={large}
        theme={theme}
        onFiles={(files) => {
          for (const file of files) if (!file.hunks.length) placeholders.add(file);
        }}
      />
    </RegistryContext.Provider>
  );
  state.lookups = 0;
  await using screen = await render(view("dark"));
  for (let remaining = paths.length; remaining > 0; remaining -= 4) {
    for (const [key, atom] of state.patches) {
      if (registry.get(atom)._tag !== "Initial") continue;
      const path = JSON.parse(key)[1] as string;
      const diff = `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+new\n`;
      await act(() =>
        registry.set(
          atom,
          AsyncResult.success({ ...source([path], path), diff, patchesDeferred: false }),
        ),
      );
    }
    await expect.element(screen.getByText(`Pending files: ${remaining - 4}`)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Load next" }));
  }
  await screen.rerender(view("light"));
  await expect
    .poll(() =>
      [...screen.container.querySelectorAll("div > span:first-child")].map(
        (node) => node.textContent,
      ),
    )
    .toEqual(paths.toReversed().map((path) => `${path}:loaded`));
  expect(state.lookups, "diffFilePatch lookups").toBe(paths.length);
  expect(placeholders.size, "pending placeholder objects").toBe(paths.length);
});

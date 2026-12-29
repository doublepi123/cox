import { expect, it } from "vite-plus/test";

it("drops a stale child path when a directory is replaced by a file", async () => {
  // The package exports map hides its internal path store; load the patched build directly.
  const module = (await import(
    new URL("../../node_modules/@pierre/trees/dist/path-store/src/store.js", import.meta.url).href
  )) as {
    PathStore: new (input: { paths: ReadonlyArray<string> }) => {
      add(path: string): void;
      remove(path: string, options?: { recursive?: boolean }): void;
      list(path: string): ReadonlyArray<string>;
    };
  };
  const store = new module.PathStore({ paths: ["dir/name", "other/name"] });
  store.remove("dir/", { recursive: true });
  store.add("dir");
  expect(store.list("dir/name")).toEqual([]);
  expect(store.list("other/name")).toEqual(["other/name"]);
});

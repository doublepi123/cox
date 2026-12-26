import { mkdtempDisposable, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { createFileCopier } from "./copy-file.ts";

const origin = "http://127.0.0.1:3773";
const asset = `${origin}/api/assets/token.sig/my%20file.txt`;

it("copies a signed asset as a native file and replaces it only after success", async () => {
  await using root = await mkdtempDisposable(join(tmpdir(), "cox-copy-"));
  const write = vi.fn(async (_uri: string) => {});
  const copy = createFileCopier(root.path, write);
  const fetchAsset = vi.fn(async () => new Response("hello"));
  expect(await copy(asset, origin, fetchAsset, () => true)).toBe(true);
  expect(fetchAsset).toHaveBeenCalledWith(asset, expect.objectContaining({ redirect: "error" }));
  const file = new URL(write.mock.calls[0]![0]);
  expect(file.pathname).toMatch(/\/my%20file.txt$/);
  expect(await readFile(file, "utf8")).toBe("hello");
  expect(await copy(asset, origin, fetchAsset, () => false)).toBe(false);
  expect(await readFile(file, "utf8")).toBe("hello");
  expect(write).toHaveBeenCalledOnce();
  expect(await copy(asset, origin, fetchAsset, () => true)).toBe(true);
  await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readdir(root.path)).toHaveLength(1);
});

it("refuses other origins, non-assets and expired sign-in pages", async () => {
  await using root = await mkdtempDisposable(join(tmpdir(), "cox-copy-"));
  const write = vi.fn(async () => {});
  const copy = createFileCopier(root.path, write);
  const fetchAsset = vi.fn(
    async () => new Response("login", { headers: { "content-type": "text/html" } }),
  );
  for (const url of [
    asset.replace(origin, "https://remote.example"),
    `${origin}/api/auth`,
    "file:///tmp/x",
    asset,
  ])
    expect(await copy(url, origin, fetchAsset, () => true)).toBe(false);
  expect(fetchAsset).toHaveBeenCalledOnce();
  expect(write).not.toHaveBeenCalled();
  expect(await readdir(root.path)).toEqual([]);
});

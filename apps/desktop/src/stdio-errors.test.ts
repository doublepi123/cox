import { mkdtempDisposable, open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { handleConsoleError } from "./stdio-errors.ts";

it("tolerates a detached launch terminal but reports disk errors on redirected files", async () => {
  await using root = await mkdtempDisposable(join(tmpdir(), "cox-console-"));
  const log = await open(join(root.path, "output.log"), "wx");
  const fd = log.fd;
  const io = Object.assign(new Error("output unavailable"), { code: "EIO" });
  try {
    expect(() => handleConsoleError(io, fd)).toThrow(io);
  } finally {
    await log.close();
  }
  expect(() => handleConsoleError(io, fd)).not.toThrow();
  expect(() => handleConsoleError(Object.assign(new Error(), { code: "EPIPE" }), fd)).not.toThrow();
  expect(() => handleConsoleError(new Error("other failure"), fd)).toThrow("other failure");
});

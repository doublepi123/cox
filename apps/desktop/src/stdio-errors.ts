import { fstatSync } from "node:fs";

export function handleConsoleError(error: NodeJS.ErrnoException, fd: number): void {
  if (error.code === "EPIPE") return;
  if (error.code === "EIO") {
    try {
      if (!fstatSync(fd).isFile()) return;
    } catch (cause) {
      if (cause instanceof Error && "code" in cause && cause.code === "EBADF") return;
    }
  }
  throw error;
}

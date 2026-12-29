// @effect-diagnostics nodeBuiltinImport:off -- Runs before the CLI's Effect runtime loads.
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { enableRuntimeCompileCache } from "../../../scripts/lib/compile-cache.ts";

export function enableCliCompileCache(): void {
  try {
    if (process.env.APPIMAGE) return;
    const xdgCacheHome = process.env.XDG_CACHE_HOME;
    const cacheRoot =
      // The XDG spec ignores relative paths.
      xdgCacheHome && NodePath.isAbsolute(xdgCacheHome)
        ? xdgCacheHome
        : // oxlint-disable-next-line t3code/no-global-process-runtime -- Runs before the CLI's Effect runtime loads.
          process.platform === "linux"
          ? NodePath.join(NodeOS.homedir(), ".cache")
          : NodeOS.tmpdir();
    enableRuntimeCompileCache(NodePath.join(cacheRoot, "cox", "compile-cache"));
  } catch {}
}

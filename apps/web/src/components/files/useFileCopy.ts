import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthFilesystemReadScope, type EnvironmentId } from "@t3tools/contracts";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { translateCurrent } from "~/i18n";
import { assetEnvironment } from "~/state/assets";
import { readPreparedConnection, useEnvironmentScope } from "~/state/session";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { toastManager } from "../ui/toast";

export function useFileUrl(environmentId: EnvironmentId | null) {
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const createUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  if (!canRead || environmentId === null) return null;
  return async (cwd: string, path: string) => {
    const base = readPreparedConnection(environmentId)?.httpBaseUrl;
    if (!base) throw new Error(translateCurrent("Reconnect to the environment and try again."));
    const result = await createUrl({
      environmentId,
      input: { resource: { _tag: "draft-workspace-file", cwd, path, disposition: "attachment" } },
    });
    if (isAtomCommandInterrupted(result)) return null;
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    const url = resolveAssetUrl(base, result.value.relativeUrl);
    if (!url) throw new Error(translateCurrent("The file could not be loaded. Try again."));
    return url;
  };
}

let latestCopy = 0;

export async function copyFileToClipboard(resolve: () => Promise<string | null>) {
  const copy = ++latestCopy;
  const copyFile = window.coxDesktop?.copyFile;
  if (!copyFile) return;
  let progress: string | undefined;
  const timer = setTimeout(() => {
    if (copy === latestCopy)
      progress = toastManager.add({ type: "loading", title: translateCurrent("Copying file…") });
  }, 300);
  try {
    const url = await resolve();
    if (url === null || copy !== latestCopy) return;
    if (!(await copyFile(url))) throw new Error();
    if (copy === latestCopy)
      toastManager.add({ type: "success", title: translateCurrent("File copied") });
  } catch {
    if (copy === latestCopy)
      toastManager.add({ type: "error", title: translateCurrent("Could not copy file") });
  } finally {
    clearTimeout(timer);
    if (progress !== undefined) toastManager.close(progress);
  }
}

export function useFileCopy(environmentId: EnvironmentId | null) {
  const fileUrl = useFileUrl(environmentId);
  if (!fileUrl || typeof window === "undefined" || !window.coxDesktop?.copyFile) return null;
  return (cwd: string, path: string | Promise<string>) =>
    copyFileToClipboard(async () => fileUrl(cwd, await path));
}

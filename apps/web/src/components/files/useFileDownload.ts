import type { EnvironmentId } from "@t3tools/contracts";
import { useTranslation } from "~/i18n";

import { useIsClientHostEnvironment } from "~/state/clientHostEnvironment";
import { useFileUrl } from "./useFileCopy";

import { downloadMedia } from "../media/mediaContent";
import { toastManager } from "../ui/toast";

export function useFileDownload(environmentId: EnvironmentId | null) {
  const { t } = useTranslation();
  const isLocal = useIsClientHostEnvironment(environmentId);
  const fileUrl = useFileUrl(environmentId);
  if (!fileUrl) return null;
  return (cwd: string, filePath: string | Promise<string> | readonly string[]) => {
    const files = [filePath].flat();
    const count = files.length;
    const failed: string[] = [];
    let progressToast: string | undefined;
    const showProgress = () => {
      progressToast = toastManager.add({
        type: "loading",
        title: count > 1 ? t("Downloading {count} files…", { count }) : t("Downloading file…"),
      });
    };
    // A file on this computer is usually done before a toast could be read.
    const timer = isLocal ? setTimeout(showProgress, 300) : undefined;
    if (!isLocal) showProgress();
    const save = async (path: string, name: string) => {
      const url = await fileUrl(cwd, path);
      if (url) await downloadMedia(url, name);
    };
    return (async () => {
      let error: unknown;
      for (const [index, file] of files.entries()) {
        // Browsers drop downloads that start back to back.
        if (index > 0) {
          await new Promise<void>((resolve) => setTimeout(resolve, 100));
        }
        const path = await file;
        const name = path.split(/[\\/]/).at(-1) || path;
        await save(path, name).catch((cause: unknown) => {
          if (failed.length === 0) error = cause;
          failed.push(name);
        });
      }
      if (failed.length > 0) throw error;
      if (progressToast !== undefined) toastManager.close(progressToast);
    })()
      .finally(() => clearTimeout(timer))
      .catch((cause: unknown) =>
        toastManager.add({
          id: progressToast,
          type: "error",
          title:
            count > 1
              ? t("Could not download {name}", {
                  name: failed.slice(0, 3).join(", ") + (failed.length > 3 ? "…" : ""),
                })
              : t("Could not download file"),
          description: cause instanceof Error ? cause.message : t("Please try again."),
        }),
      );
  };
}

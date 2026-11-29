import type { EnvironmentId } from "@t3tools/contracts";
import { readLocalApi } from "~/localApi";
import { resolveReachableExternalServerUrl } from "./browserTargetResolver";

export async function openInSystemBrowser(
  environmentId: EnvironmentId | null,
  url: string,
): Promise<void> {
  const api = readLocalApi();
  if (!api) throw new Error("Link opening is unavailable.");
  await api.shell.openExternal(
    environmentId === null ? url : resolveReachableExternalServerUrl(environmentId, url),
  );
}

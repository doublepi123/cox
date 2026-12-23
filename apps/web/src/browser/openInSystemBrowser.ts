import type { EnvironmentId } from "@t3tools/contracts";
import { isWildcardHost } from "@t3tools/shared/hostClassification";
import { isLoopbackHost } from "@t3tools/shared/preview";
import { readLocalApi } from "~/localApi";
import { translateCurrent } from "~/i18n";
import { resolveReachableExternalServerUrl } from "./browserTargetResolver";

function loopbackPort(url: string): number | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!isLoopbackHost(parsed.hostname) && !isWildcardHost(parsed.hostname)) return null;
    return Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
  } catch {
    return null;
  }
}

export async function openInSystemBrowser(
  environmentId: EnvironmentId | null,
  url: string,
): Promise<void> {
  const api = readLocalApi();
  if (!api) throw new Error(translateCurrent("Link opening is unavailable."));
  if (environmentId === null) {
    await api.shell.openExternal(url);
    return;
  }
  const port = loopbackPort(url);
  try {
    await api.shell.openExternal(resolveReachableExternalServerUrl(environmentId, url));
  } catch (error) {
    if (port === null) throw error;
    throw new Error(
      translateCurrent(
        "localhost:{port} runs on another machine, and port forwarding isn't available for it right now.",
        { port },
      ),
      { cause: error },
    );
  }
}

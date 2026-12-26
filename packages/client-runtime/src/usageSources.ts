import { UsageLimitSourceId } from "@t3tools/contracts";
import type { ServerSettings, UsageLimitSourceConfig } from "@t3tools/contracts/settings";
import { parseUrl } from "@t3tools/shared/url";

import type { SecretForUrl } from "./secretRequest.ts";

type UsageSources = ServerSettings["usageLimitSources"];
export type UsageSourceKind = UsageLimitSourceConfig["kind"];

/** Translates a message for the caller's language; a typed message may name values as `{name}`. */
type Resolve = (source: string, values?: Readonly<Record<string, string | number>>) => string;

const fallbackResolve: Resolve = (source, values) =>
  values === undefined
    ? source
    : source.replace(/\{(\w+)\}/g, (token, name: string) =>
        Object.hasOwn(values, name) ? String(values[name]) : token,
      );

export const usageSourceKindLabel = (
  kind: UsageSourceKind,
  resolve: Resolve = fallbackResolve,
): string => (kind === "http" ? resolve("HTTP quota source") : resolve("CLIProxyAPI hub"));

/** The name given to a source, or the host it is read from. */
export const usageSourceName = ({
  label,
  url,
}: Pick<UsageLimitSourceConfig, "label" | "url">): string =>
  label?.trim() || parseUrl(url)?.host || url;

/** The ID to save a source under: that of the same one, or one no other source uses. */
export function usageSourceId(
  url: string,
  sources: UsageSources,
  kind: UsageSourceKind = "cliproxy",
): UsageLimitSourceId {
  const saved = Object.entries(sources).find(
    ([, source]) => source.kind === kind && source.url === url,
  );
  if (saved) return UsageLimitSourceId.make(saved[0]);
  const slug = (parseUrl(url)?.host ?? url)
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  // Settings merge by ID, so adding a different hub must not replace an existing entry.
  const base = `${kind}-${slug || "source"}`;
  let id = base;
  for (let suffix = 2; id in sources; suffix += 1) {
    id = `${base}-${suffix}`;
  }
  return UsageLimitSourceId.make(id);
}

/** Why a source can't be saved with this address, or null when it can. */
export function usageSourceUrlProblem(
  url: string,
  resolve: Resolve = fallbackResolve,
): string | null {
  if (url === "") return resolve("Enter the address.");
  const endpoint = parseUrl(url);
  return endpoint !== null &&
    /^https?:$/.test(endpoint.protocol) &&
    !endpoint.username &&
    !endpoint.password
    ? null
    : resolve("Enter an http:// or https:// URL without a user name or password.");
}

/** The source already read from this address, which can't be saved twice. */
export const usageSourceWithUrl = (
  sources: UsageSources,
  { kind, url }: Pick<UsageLimitSourceConfig, "kind" | "url">,
  /** The one being edited. */
  except?: UsageLimitSourceId | undefined,
): UsageLimitSourceConfig | undefined =>
  Object.entries(sources).find(
    ([id, source]) => id !== except && source.kind === kind && source.url === url,
  )?.[1];

export const usageSourceUrlTaken = (
  source: Pick<UsageLimitSourceConfig, "label" | "url">,
  resolve: Resolve = fallbackResolve,
): string => resolve("{name} already uses this URL.", { name: usageSourceName(source) });

/** Why a source can't be saved with this key, or null when it can. */
export function usageSourceKeyProblem(
  kind: UsageSourceKind,
  key: SecretForUrl,
  resolve: Resolve = fallbackResolve,
): string | null {
  if (key.refused) {
    return resolve(
      "This secret was saved for the old URL. Pick another one, or remove this source and add it again.",
    );
  }
  if (kind === "http" || key.value !== "") return null;
  return key.leftBehind ? usageSourceKeyNote(kind, resolve) : resolve("Enter the management key.");
}

/** Said while a new address leaves the saved key behind and none is entered. */
export const usageSourceKeyNote = (
  kind: UsageSourceKind,
  resolve: Resolve = fallbackResolve,
): string =>
  kind === "http"
    ? resolve("The saved token isn't sent to a new URL. Enter it again if the new URL needs it.")
    : resolve("The saved key isn't sent to a new URL. Enter it again.");

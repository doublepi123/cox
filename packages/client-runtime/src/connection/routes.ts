import type { ConnectionCatalogEntry, ConnectionRoute } from "./catalog.ts";
import { isLocalLoopbackHost, normalizeHostname } from "@t3tools/shared/hostClassification";
import type { PreparedConnection, ConnectionTarget } from "./model.ts";

export type ConnectionRouteKind = "loopback";
export function connectionRouteId(_target: ConnectionTarget): string {
  return "primary";
}
export function connectionRoutes(entry: ConnectionCatalogEntry): ReadonlyArray<ConnectionRoute> {
  return [{ target: entry.target, profile: entry.profile }];
}
export function routeHttpBaseUrl(route: ConnectionRoute): string {
  return route.target.httpBaseUrl;
}
export function connectionRouteKind(_route: ConnectionRoute): ConnectionRouteKind {
  return "loopback";
}
export function connectionRouteLabel(_route: ConnectionRoute): string {
  return "Local server";
}
export function connectionRouteAddress(route: ConnectionRoute): string {
  return route.target.httpBaseUrl;
}

export function isDirectUploadConnection(
  connection: Pick<PreparedConnection, "target" | "httpBaseUrl"> | null,
  tailscalePeer = false,
): boolean {
  if (connection?.target._tag !== "PrimaryConnectionTarget") return false;
  try {
    const url = new URL(connection.httpBaseUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    const host = normalizeHostname(url.hostname);
    return (
      isLocalLoopbackHost(host) ||
      host.endsWith(".ts.net") ||
      /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(host) ||
      host.startsWith("fd7a:115c:a1e0:") ||
      tailscalePeer
    );
  } catch {
    return false;
  }
}

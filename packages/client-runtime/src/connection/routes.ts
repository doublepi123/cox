import type { ConnectionCatalogEntry, ConnectionRoute } from "./catalog.ts";
import { isPrivateNetworkHost, normalizeHostname } from "@t3tools/shared/hostClassification";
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
    return isPrivateNetworkHost(host) || tailscalePeer;
  } catch {
    return false;
  }
}

/** The kind of route that holds uploads to the usual size cap; null when direct or not connected. */
export type IndirectUploadRoute = "other";

export function indirectUploadRoute(
  connection: Pick<PreparedConnection, "target" | "httpBaseUrl"> | null,
  tailscalePeer = false,
): IndirectUploadRoute | null {
  if (connection === null || isDirectUploadConnection(connection, tailscalePeer)) return null;
  return "other";
}

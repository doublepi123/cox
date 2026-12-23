import { isCloudflareAccessUrl } from "./remote.ts";

export const gatewayVerificationFailure =
  "Cloudflare verification failed to load. Check your network or firewall, then try again.";
export const gatewayPageFailure =
  "Cloudflare Access sign-in page failed to load. Check your network or firewall, then try again.";

export interface GatewayPermissionDetails {
  readonly isMainFrame?: boolean;
  readonly requestingUrl?: string;
  readonly embeddingOrigin?: string;
}

export type GatewayFailureFrame = "main" | "verification";

function isHttpsPort443(url: URL): boolean {
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    (url.port === "" || url.port === "443")
  );
}

export function isSecureGatewayUrl(input: string): boolean {
  const url = URL.parse(input);
  return Boolean(url && url.protocol === "https:" && !url.username && !url.password);
}

export function gatewayCompletionCandidate(
  input: string,
  httpResponseCode: number,
  serverOrigin: string,
): boolean {
  if (!Number.isInteger(httpResponseCode) || httpResponseCode < 200 || httpResponseCode >= 300)
    return false;
  const page = URL.parse(input);
  if (!page || !isSecureGatewayUrl(input)) return false;
  if (page.origin !== serverOrigin) return false;
  return !page.pathname.toLowerCase().startsWith("/cdn-cgi/");
}

export function isTrustedGatewayPopupUrl(input: string): boolean {
  const url = URL.parse(input);
  if (!url || !isHttpsPort443(url)) return false;
  const host = url.hostname.toLowerCase();
  const path = url.pathname;
  if (host === "challenges.cloudflare.com")
    return (
      path === "/cdn-cgi/challenge-platform" || path.startsWith("/cdn-cgi/challenge-platform/")
    );
  return (
    host.endsWith(".cloudflareaccess.com") &&
    (path === "/cdn-cgi/access" || path.startsWith("/cdn-cgi/access/"))
  );
}

export function isTrustedGatewayPopupNavigation(input: string, serverOrigin: string): boolean {
  if (isTrustedGatewayPopupUrl(input)) return true;
  if (!isSecureGatewayUrl(input)) return false;
  const url = URL.parse(input);
  return url !== null && url.origin === serverOrigin;
}

export function isGatewayStorageAccess(
  permission: string,
  details: GatewayPermissionDetails,
  serverOrigin: string,
  requestingOrigin?: string,
): boolean {
  if (permission !== "storage-access") return false;
  if (details.isMainFrame !== false) return false;
  const requesting = URL.parse(details.requestingUrl ?? requestingOrigin ?? "");
  if (
    !requesting ||
    !isHttpsPort443(requesting) ||
    requesting.hostname.toLowerCase() !== "challenges.cloudflare.com"
  )
    return false;
  if (!details.embeddingOrigin) return false;
  const embedding = URL.parse(details.embeddingOrigin);
  if (!embedding || !isSecureGatewayUrl(embedding.href)) return false;
  return (
    embedding.origin === serverOrigin ||
    (isHttpsPort443(embedding) && isCloudflareAccessUrl(embedding.href))
  );
}

export function classifyGatewayLoadFailure(
  input: string,
  isMainFrame: boolean,
  errorCode: number,
): GatewayFailureFrame | undefined {
  if (errorCode === -3) return undefined;
  if (isMainFrame) return "main";
  const url = URL.parse(input);
  if (!url || !isHttpsPort443(url)) return undefined;
  return url.hostname.toLowerCase() === "challenges.cloudflare.com" ? "verification" : undefined;
}

export function gatewayFailureLogLine(frame: GatewayFailureFrame, errorCode: number): string {
  const code = Number.isInteger(errorCode) ? String(errorCode) : "unknown";
  return frame === "main"
    ? `Cloudflare Access sign-in page failed to load (error ${code})`
    : `Cloudflare verification frame failed to load (error ${code})`;
}

export function gatewayNavigationErrorCode(error: unknown): string {
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string" &&
    /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code)
  )
    return error.code;
  return "ERR_FAILED";
}

export function isGatewayLoadFailureMessage(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message === gatewayVerificationFailure || message === gatewayPageFailure;
}

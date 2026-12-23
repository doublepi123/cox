import { describe, expect, it } from "vite-plus/test";
import {
  classifyGatewayLoadFailure,
  gatewayCompletionCandidate,
  gatewayFailureLogLine,
  gatewayNavigationErrorCode,
  isGatewayLoadFailureMessage,
  isGatewayStorageAccess,
  isSecureGatewayUrl,
  isTrustedGatewayPopupNavigation,
  isTrustedGatewayPopupUrl,
  gatewayPageFailure,
  gatewayVerificationFailure,
} from "./gateway-sign-in.ts";

const origin = "https://cox.example.com";

describe("Cloudflare Access gateway navigation policy", () => {
  it("accepts only HTTPS URLs without credentials", () => {
    expect(isSecureGatewayUrl("https://team.cloudflareaccess.com/cdn-cgi/access/login")).toBe(true);
    expect(isSecureGatewayUrl("https://cox.example.com:8443/")).toBe(true);
    expect(isSecureGatewayUrl("http://team.cloudflareaccess.com/")).toBe(false);
    expect(isSecureGatewayUrl("https://user:pass@cox.example.com/")).toBe(false);
    expect(isSecureGatewayUrl("not a url")).toBe(false);
  });

  it.each([
    ["https://cox.example.com/", 200, true],
    ["https://cox.example.com/thread", 200, true],
    ["https://cox.example.com/", 403, false],
    ["https://cox.example.com/", 302, false],
    ["https://cox.example.com/", -1, false],
    ["https://cox.example.com/cdn-cgi/access/authorized", 200, false],
    ["https://cox.example.com/CDN-CGI/challenge-platform/x", 200, false],
    ["https://team.cloudflareaccess.com/cdn-cgi/access/login", 200, false],
    ["https://other.example.com/", 200, false],
    ["http://cox.example.com/", 200, false],
  ])("classifies completion candidate %s with HTTP %s as %s", (url, status, expected) => {
    expect(gatewayCompletionCandidate(url, status, origin)).toBe(expected);
  });

  it("trusts only exact Cloudflare push paths on the default HTTPS port", () => {
    expect(
      isTrustedGatewayPopupUrl(
        "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/x",
      ),
    ).toBe(true);
    expect(
      isTrustedGatewayPopupUrl("https://team.cloudflareaccess.com/cdn-cgi/access/login/cox"),
    ).toBe(true);
    expect(
      isTrustedGatewayPopupUrl(
        "https://challenges.cloudflare.com:8443/cdn-cgi/challenge-platform/x",
      ),
    ).toBe(false);
    expect(isTrustedGatewayPopupUrl("https://challenges.cloudflare.com/other")).toBe(false);
    expect(
      isTrustedGatewayPopupUrl("http://challenges.cloudflare.com/cdn-cgi/challenge-platform/x"),
    ).toBe(false);
    expect(isTrustedGatewayPopupUrl("https://team.cloudflareaccess.com/other")).toBe(false);
    expect(
      isTrustedGatewayPopupUrl("https://team.cloudflareaccess.com.evil.test/cdn-cgi/access/"),
    ).toBe(false);
    expect(isTrustedGatewayPopupUrl("https://user@team.cloudflareaccess.com/cdn-cgi/access/")).toBe(
      false,
    );
  });

  it("limits auxiliary popup navigation to trusted Cloudflare paths or the server origin", () => {
    expect(
      isTrustedGatewayPopupNavigation(
        "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/x",
        origin,
      ),
    ).toBe(true);
    expect(isTrustedGatewayPopupNavigation(origin + "/thread", origin)).toBe(true);
    expect(isTrustedGatewayPopupNavigation("https://evil.example/", origin)).toBe(false);
    expect(isTrustedGatewayPopupNavigation("https://team.cloudflareaccess.com/other", origin)).toBe(
      false,
    );
    expect(isTrustedGatewayPopupNavigation("http://cox.example.com/thread", origin)).toBe(false);
  });

  it("allows storage access only for challenges.cloudflare.com on 443 embedded by trusted Access or the server", () => {
    const requesting = "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/x";
    const trustedDetails = {
      isMainFrame: false,
      requestingUrl: requesting,
      embeddingOrigin: "https://team.cloudflareaccess.com",
    };
    expect(isGatewayStorageAccess("storage-access", trustedDetails, origin)).toBe(true);
    expect(
      isGatewayStorageAccess(
        "storage-access",
        { ...trustedDetails, embeddingOrigin: origin },
        origin,
      ),
    ).toBe(true);
    expect(
      isGatewayStorageAccess(
        "storage-access",
        { ...trustedDetails, embeddingOrigin: "https://cox.example.com:8443" },
        "https://cox.example.com:8443",
      ),
    ).toBe(true);
    expect(
      isGatewayStorageAccess(
        "storage-access",
        { isMainFrame: false, requestingUrl: requesting },
        origin,
      ),
    ).toBe(false);
    expect(
      isGatewayStorageAccess(
        "storage-access",
        { ...trustedDetails, embeddingOrigin: "https://evil.example" },
        origin,
      ),
    ).toBe(false);
    expect(
      isGatewayStorageAccess("storage-access", { ...trustedDetails, isMainFrame: true }, origin),
    ).toBe(false);
    expect(
      isGatewayStorageAccess(
        "storage-access",
        { ...trustedDetails, requestingUrl: "https://challenges.cloudflare.com:444/x" },
        origin,
      ),
    ).toBe(false);
    expect(
      isGatewayStorageAccess(
        "storage-access",
        { ...trustedDetails, requestingUrl: "https://other.example/x" },
        origin,
      ),
    ).toBe(false);
    expect(
      isGatewayStorageAccess(
        "storage-access",
        { ...trustedDetails, requestingUrl: "http://challenges.cloudflare.com/x" },
        origin,
      ),
    ).toBe(false);
    expect(
      isGatewayStorageAccess(
        "storage-access",
        { ...trustedDetails, embeddingOrigin: "https://team.cloudflareaccess.com:8443" },
        origin,
      ),
    ).toBe(false);
    expect(
      isGatewayStorageAccess(
        "storage-access",
        {
          isMainFrame: false,
          requestingUrl: requesting,
        },
        origin,
        requesting,
      ),
    ).toBe(false);
    expect(isGatewayStorageAccess("camera", trustedDetails, origin)).toBe(false);
  });

  it("classifies only main-frame and challenges.cloudflare.com load failures", () => {
    expect(classifyGatewayLoadFailure(origin + "/", true, -105)).toBe("main");
    expect(classifyGatewayLoadFailure(origin + "/", true, -3)).toBeUndefined();
    expect(
      classifyGatewayLoadFailure(
        "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/x",
        false,
        -105,
      ),
    ).toBe("verification");
    expect(
      classifyGatewayLoadFailure(
        "https://challenges.cloudflare.com:8443/cdn-cgi/challenge-platform/x",
        false,
        -105,
      ),
    ).toBeUndefined();
    expect(classifyGatewayLoadFailure("https://ads.example/frame", false, -105)).toBeUndefined();
    expect(
      classifyGatewayLoadFailure("http://challenges.cloudflare.com/x", false, -105),
    ).toBeUndefined();
  });

  it("formats sanitized diagnostics without URLs or captcha data", () => {
    expect(gatewayFailureLogLine("verification", -105)).toBe(
      "Cloudflare verification frame failed to load (error -105)",
    );
    expect(gatewayFailureLogLine("main", -105)).toBe(
      "Cloudflare Access sign-in page failed to load (error -105)",
    );
    expect(
      gatewayNavigationErrorCode(
        Object.assign(new Error("failed"), { code: "ERR_NAME_NOT_RESOLVED" }),
      ),
    ).toBe("ERR_NAME_NOT_RESOLVED");
    expect(gatewayNavigationErrorCode(new Error("https://cox.example.com/secret?token=abc"))).toBe(
      "ERR_FAILED",
    );
    expect(gatewayNavigationErrorCode(Object.assign(new Error("x"), { code: "bad code!" }))).toBe(
      "ERR_FAILED",
    );
    expect(isGatewayLoadFailureMessage(new Error(gatewayPageFailure))).toBe(true);
    expect(isGatewayLoadFailureMessage(new Error(gatewayVerificationFailure))).toBe(true);
    expect(isGatewayLoadFailureMessage(new Error("closed"))).toBe(false);
  });
});

import { UsageLimitSourceId } from "@t3tools/contracts";
import {
  DEFAULT_SERVER_SETTINGS,
  type ServerSettings,
  type UsageLimitSourceConfig,
} from "@t3tools/contracts/settings";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { describe, expect, it } from "vite-plus/test";

import { secretForUrl } from "./secretRequest.ts";
import {
  usageSourceId,
  usageSourceKeyNote,
  usageSourceKeyProblem,
  usageSourceUrlProblem,
  usageSourceUrlTaken,
  usageSourceWithUrl,
} from "./usageSources.ts";

describe("adding usage limit sources", () => {
  it.each([["http://proxy.test:8318/hub-a", "http://proxy.test:8318/hub-b"]])(
    "retains saved configurations for %s and %s",
    (firstUrl, secondUrl) => {
      let settings: ServerSettings = DEFAULT_SERVER_SETTINGS;
      const sources = [
        [firstUrl, "First hub", "first-key"],
        [secondUrl, "Second hub", "second-key"],
        [`${secondUrl}/extra`, "Third hub", "third-key"],
      ] as const;
      for (const [url, label, managementKey] of sources) {
        const id = usageSourceId(url, settings.usageLimitSources);
        settings = applyServerSettingsPatch(settings, {
          usageLimitSources: {
            [id]: { kind: "cliproxy", url, label, managementKey, enabled: true },
          },
        });
      }
      expect(Object.values(settings.usageLimitSources)).toEqual(
        sources.map(([url, label, managementKey]) => ({
          kind: "cliproxy",
          url,
          label,
          managementKey,
          enabled: true,
        })),
      );
    },
  );

  it("reuses the id of the same hub and never one another source has", () => {
    const saved = UsageLimitSourceId.make("cliproxy-hub.test");
    const sources: ServerSettings["usageLimitSources"] = {
      [saved]: {
        kind: "cliproxy",
        url: "https://hub.test",
        managementKey: "",
        enabled: true,
      },
    };
    expect(usageSourceId("https://hub.test", sources)).toBe("cliproxy-hub.test");
    expect(usageSourceId("https://hub.test/api", sources)).toBe("cliproxy-hub.test-2");
    expect(usageSourceId("https://hub.test", sources, "http")).toBe("http-hub.test");
  });

  it("rejects addresses a source of the same kind already uses", () => {
    const quota = {
      kind: "http",
      url: "https://quota.test/report.json",
      label: "Work quota",
      managementKey: "",
      enabled: true,
    } satisfies UsageLimitSourceConfig;
    const sources: ServerSettings["usageLimitSources"] = {
      [UsageLimitSourceId.make("http-quota")]: quota,
    };
    expect(usageSourceWithUrl(sources, { kind: "cliproxy", url: quota.url })).toBeUndefined();
    expect(usageSourceWithUrl(sources, { kind: "http", url: quota.url })).toMatchObject({
      label: "Work quota",
    });
    expect(
      usageSourceWithUrl(
        sources,
        { kind: "http", url: quota.url },
        UsageLimitSourceId.make("http-quota"),
      ),
    ).toBeUndefined();
    expect(usageSourceUrlTaken(quota, (source, values) => `${source}: ${values?.name}`)).toBe(
      "{name} already uses this URL.: Work quota",
    );
  });

  it("accepts only plain http and https addresses", () => {
    expect(usageSourceUrlProblem("")).toBe("Enter the address.");
    expect(usageSourceUrlProblem("ftp://quota.test/report.json")).not.toBeNull();
    expect(usageSourceUrlProblem("https://user:pass@quota.test/report.json")).not.toBeNull();
    expect(usageSourceUrlProblem("https://quota.test/report.json")).toBeNull();
  });
});

describe("editing a usage limit source", () => {
  const url = "https://hub.test";

  it("keeps the saved key when the address stays, and asks for it again once it moves", () => {
    const saved = { url, secret: "marker" };
    const kept = secretForUrl(saved, url, "");
    expect(kept).toMatchObject({ value: "marker", stored: true, leftBehind: false });
    expect(usageSourceKeyProblem("cliproxy", kept)).toBeNull();

    const moved = secretForUrl(saved, "https://other.test", "");
    expect(moved).toMatchObject({ value: "", stored: false, leftBehind: true });
    expect(usageSourceKeyProblem("cliproxy", moved)).toBe(usageSourceKeyNote("cliproxy"));
    // An HTTP token is optional, so moving on without one only says so below the field.
    expect(usageSourceKeyProblem("http", moved)).toBeNull();
    expect(usageSourceKeyNote("http")).not.toBe(usageSourceKeyNote("cliproxy"));
  });

  it("requires a key of a hub that has none stored", () => {
    expect(usageSourceKeyProblem("cliproxy", secretForUrl(null, url, ""))).toBe(
      "Enter the management key.",
    );
    expect(usageSourceKeyProblem("http", secretForUrl(null, url, ""))).toBeNull();
    expect(usageSourceKeyProblem("cliproxy", secretForUrl(null, url, "entered"))).toBeNull();
  });
});

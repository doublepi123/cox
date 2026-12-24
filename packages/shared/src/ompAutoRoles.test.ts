import { describe, expect, it } from "vite-plus/test";
import { resolveOmpAutoRoles, type OmpAutoRoleCatalogModel } from "./ompAutoRoles.ts";

const catalog = (
  models: ReadonlyArray<OmpAutoRoleCatalogModel>,
): ReadonlyArray<OmpAutoRoleCatalogModel> => models;

describe("resolveOmpAutoRoles", () => {
  it("picks concrete smol, slow and judge models and skips role references", () => {
    expect(
      resolveOmpAutoRoles(
        catalog([
          {
            slug: "cox/fast",
            provider: "cox",
            modelId: "claude-haiku-4-5",
            serviceId: "primary",
            serviceName: "Primary",
          },
          {
            slug: "cox/slow",
            provider: "cox",
            modelId: "claude-fable-5-2",
            serviceId: "primary",
            serviceName: "Primary",
          },
          {
            slug: "cox/judge",
            provider: "cox",
            modelId: "jev-1.14.0",
            serviceId: "primary",
            serviceName: "Primary",
          },
        ]),
      ),
    ).toEqual({
      smol: { selector: "cox/fast", serviceName: "Primary" },
      slow: { selector: "cox/slow", serviceName: "Primary" },
      judge: { selector: "cox/judge", serviceName: "Primary" },
    });
    expect(
      resolveOmpAutoRoles(
        catalog([
          {
            slug: "cox/fast",
            provider: "cox",
            modelId: "claude-haiku-4-5",
          },
        ]),
      ),
    ).toEqual({ smol: { selector: "cox/fast" } });
  });

  it("prefers the selected service and binding order for duplicate upstream ids", () => {
    const models = catalog([
      {
        slug: "cox/primary-fast",
        provider: "cox",
        modelId: "claude-haiku-4-5",
        serviceId: "primary",
        serviceName: "Primary",
      },
      {
        slug: "cox/secondary-fast",
        provider: "cox",
        modelId: "claude-haiku-4-5",
        serviceId: "secondary",
        serviceName: "Secondary",
      },
      {
        slug: "cox/primary-slow",
        provider: "cox",
        modelId: "claude-fable-5-2",
        serviceId: "primary",
        serviceName: "Primary",
      },
      {
        slug: "cox/secondary-slow",
        provider: "cox",
        modelId: "claude-fable-5-2",
        serviceId: "secondary",
        serviceName: "Secondary",
      },
    ]);
    expect(resolveOmpAutoRoles(models, { preferredServiceId: "secondary" })).toEqual({
      smol: { selector: "cox/secondary-fast", serviceName: "Secondary" },
      slow: { selector: "cox/secondary-slow", serviceName: "Secondary" },
    });
    expect(resolveOmpAutoRoles(models, { preferredServiceId: "other" })).toEqual({
      smol: { selector: "cox/primary-fast", serviceName: "Primary" },
      slow: { selector: "cox/primary-slow", serviceName: "Primary" },
    });
  });

  it("matches the 19.8.12 claude-opus-5-6 entries before older opus slow models", () => {
    const models = catalog([
      {
        slug: "cox/opus-5-5",
        provider: "cox",
        modelId: "claude-opus-5-5",
        serviceId: "primary",
        serviceName: "Primary",
      },
      {
        slug: "cox/opus-5-6",
        provider: "cox",
        modelId: "claude-opus-5.6",
        serviceId: "primary",
        serviceName: "Primary",
      },
    ]);
    expect(resolveOmpAutoRoles(models)).toEqual({
      slow: { selector: "cox/opus-5-6", serviceName: "Primary" },
    });
  });

  it("skips user-set roles and returns no picks when automatic roles are disabled", () => {
    const models = catalog([
      {
        slug: "cox/fast",
        provider: "cox",
        modelId: "claude-haiku-4-5",
        serviceId: "primary",
        serviceName: "Primary",
      },
      {
        slug: "cox/slow",
        provider: "cox",
        modelId: "claude-fable-5-2",
        serviceId: "primary",
        serviceName: "Primary",
      },
    ]);
    expect(resolveOmpAutoRoles(models, { roleModels: { smol: "cox/custom" } })).toEqual({
      slow: { selector: "cox/slow", serviceName: "Primary" },
    });
    expect(resolveOmpAutoRoles(models, { autoRoleModels: false })).toEqual({});
  });
});

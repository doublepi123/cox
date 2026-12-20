import {
  recommendOmpRoleModel,
  type OmpCatalogModel,
  type OmpRoleRecommendation,
} from "./ompRoles.ts";

export const OMP_AUTO_ROLE_ROLES = ["smol", "slow", "judge"] as const;

export interface OmpAutoRoleCatalogModel extends OmpCatalogModel {
  readonly serviceId?: string | undefined;
  readonly serviceName?: string | undefined;
}

export interface OmpAutoRoleOptions {
  readonly preferredServiceId?: string | undefined;
  readonly roleModels?: Readonly<Record<string, string | undefined>> | undefined;
  readonly autoRoleModels?: boolean | undefined;
}

export interface OmpAutoRolePick {
  readonly selector: string;
  readonly serviceName?: string | undefined;
}

function catalogIdentity(model: OmpAutoRoleCatalogModel): string {
  const slash = model.slug.indexOf("/");
  const slugProvider = slash > 0 ? model.slug.slice(0, slash) : undefined;
  const slugModelId = slash > 0 ? model.slug.slice(slash + 1) : model.slug;
  const provider = (model.provider ?? slugProvider)?.trim().toLowerCase() ?? "";
  const modelId = (model.modelId ?? slugModelId).trim().toLowerCase();
  return `${provider}\u0000${modelId}`;
}

function concreteRecommendation(
  recommendation: OmpRoleRecommendation | undefined,
): OmpRoleRecommendation | undefined {
  if (recommendation === undefined) return undefined;
  if (recommendation.selector.trim().startsWith("@")) return undefined;
  if (recommendation.matchedPattern.trim().startsWith("@")) return undefined;
  return recommendation;
}

export function resolveOmpAutoRoles(
  catalog: ReadonlyArray<OmpAutoRoleCatalogModel>,
  options: OmpAutoRoleOptions = {},
): Readonly<Record<string, OmpAutoRolePick>> {
  if (options.autoRoleModels === false) return {};
  const ordered = catalog
    .map((model, index) => ({ model, index }))
    .sort((left, right) => {
      const leftPreferred =
        options.preferredServiceId !== undefined &&
        left.model.serviceId === options.preferredServiceId;
      const rightPreferred =
        options.preferredServiceId !== undefined &&
        right.model.serviceId === options.preferredServiceId;
      if (leftPreferred !== rightPreferred) return leftPreferred ? -1 : 1;
      return left.index - right.index;
    });
  const seen = new Set<string>();
  const deduped: OmpAutoRoleCatalogModel[] = [];
  for (const { model } of ordered) {
    const identity = catalogIdentity(model);
    if (seen.has(identity)) continue;
    seen.add(identity);
    deduped.push(model);
  }
  const resolved: Record<string, OmpAutoRolePick> = {};
  for (const role of OMP_AUTO_ROLE_ROLES) {
    const configured = options.roleModels?.[role];
    if (typeof configured === "string" && configured.trim().length > 0) continue;
    const recommendation = concreteRecommendation(recommendOmpRoleModel(role, deduped));
    if (recommendation === undefined) continue;
    const source = deduped.find((model) => model.slug === recommendation.selector);
    resolved[role] = {
      selector: recommendation.selector,
      ...(source?.serviceName ? { serviceName: source.serviceName } : {}),
    };
  }
  return resolved;
}

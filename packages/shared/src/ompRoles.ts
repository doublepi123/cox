export type OmpOfficialRole = "smol" | "slow" | "advisor" | "image" | "web" | "judge";

export type OmpRoleChainAlias = "advisor" | "tiny" | "memory" | "widget";

export const OMP_OFFICIAL_ROLE_CHAINS: Readonly<Record<OmpOfficialRole, ReadonlyArray<string>>> = {
  smol: [
    "stencil/deepseek/deepseek-v4.1-flash",
    "claude-haiku-5-5",
    "claude-haiku-5.5",
    "haiku-5-5",
    "haiku-5.5",
    "gemini-3.8-flash",
    "gemini-3-8-flash",
    "gemini-3.7-flash",
    "gemini-3-7-flash",
    "gemini-3.6-flash",
    "gemini-3-6-flash",
    "gemini-3.5-flash",
    "gemini-3-5-flash",
    "openai-codex/gpt-5.3-codex-spark",
    "openai-codex/gpt-6-luna",
    "gpt-6-luna",
    "gpt-5.3-codex-spark",
    "5.3-spark",
    "spark",
    "zai/glm-5.3-flash",
    "glm-5.3-flash",
    "gemini-3.5-flash-lite",
    "gemini-3-5-flash-lite",
    "flash-lite",
    "cerebras/gpt-oss-120b",
    "gpt-oss-120b",
    "oss-120b",
    "cerebras/zai-glm-4.7",
    "cerebras/zai-glm-4.6",
    "claude-haiku-4-5",
    "claude-haiku-4.5",
    "haiku-4-5",
    "haiku-4.5",
    "haiku",
    "openai-codex/gpt-5.6-luna",
    "gpt-5.6-luna",
    "-mini",
    "google-ai-ultra/gemini-3.5-flash-lite",
  ],
  slow: [
    "stencil/openai/gpt-6.3-astra",
    "openai-codex/gpt-6.3-astra",
    "openai-codex/gpt-6.2-sol",
    "gpt-6.2-sol",
    "anthropic/claude-opus-5-6",
    "claude-opus-5-6",
    "claude-opus-5.6",
    "opus-5-6",
    "opus-5.6",
    "anthropic/claude-fable-5-2",
    "claude-fable-5-2",
    "claude-fable-5.2",
    "fable-5.2",
    "fable-5-2",
    "anthropic/claude-fable-5-1",
    "claude-fable-5-1",
    "claude-fable-5.1",
    "fable-5.1",
    "fable-5-1",
    "anthropic/claude-fable-5",
    "claude-fable-5",
    "fable-5",
    "kimi-code/k3.1-pro",
    "kimi-k3.1-pro",
    "moonshotai/kimi-k3.1-pro",
    "kimi-code/k3",
    "kimi-k3",
    "moonshotai/kimi-k3",
    "k3",
    "zai/glm-5.4",
    "glm-5.4",
    "zai/glm-5.3",
    "glm-5.3",
    "anthropic/claude-opus-5-5",
    "claude-opus-5-5",
    "opus-5-5",
    "anthropic/claude-opus-5",
    "claude-opus-5",
    "opus-5",
    "gpt-5.6-sol",
    "gpt-5.5",
    "claude-opus-4-8",
    "claude-opus-4.8",
    "opus-4-8",
    "opus-4.8",
  ],
  advisor: [
    "stencil/openai/gpt-6.3-astra",
    "openai-codex/gpt-6.3-astra",
    "openai-codex/gpt-6.2-sol",
    "gpt-6.2-sol",
    "anthropic/claude-fable-5-2",
    "claude-fable-5-2",
    "claude-fable-5.2",
    "fable-5.2",
    "fable-5-2",
  ],
  image: [
    "openai/gpt-image-2",
    "openai-codex/gpt-image-2",
    "xai/grok-imagine-image",
    "xai-oauth/grok-imagine-image",
    "openrouter/google/gemini-nano-banana-3",
    "google/gemini-nano-banana-3",
    "deepinfra/black-forest-labs/FLUX-2-pro",
    "antigravity-cli/gemini-nano-banana-3",
    "stencil/xai/grok-imagine-image-2.0",
  ],
  web: [
    "web/parallel",
    "web/hosted",
    "web/exa",
    "web/firecrawl",
    "web/searxng",
    "web/startpage",
    "web/duckduckgo",
    "web/ecosia",
    "web/google",
    "web/mojeek",
    "web/public",
  ],
  judge: [
    "stencil/jev-1.16.0",
    "typesafe/jev-1.14.0",
    "opencode-go/jev-1.13-free",
    "opencode-zen/jev-1.13-free",
    "openrouter/typesafe/jev-1.16",
    "opencode-zen/jev-1.14",
    "@tiny",
    "@smol",
    "@default",
  ],
};

export const OMP_ROLE_CHAIN_ALIASES: Readonly<Record<OmpRoleChainAlias, "slow" | "smol">> = {
  advisor: "slow",
  tiny: "smol",
  memory: "smol",
  widget: "smol",
};

export interface OmpCatalogModel {
  readonly slug: string;
  readonly provider?: string;
  readonly modelId?: string;
  readonly kind?: "chat" | "image" | "search";
}

export interface OmpRoleRecommendation {
  readonly role: string;
  readonly selector: string;
  readonly matchedPattern: string;
  readonly via?: string;
}

const OMP_PROVIDER_PRIORITY: ReadonlyArray<string> = [
  "openai-codex",
  "anthropic",
  "openai",
  "google",
  "google-vertex",
  "kimi-code-global",
  "kimi-code",
  "moonshot",
  "qwen-portal",
  "alibaba-token-plan",
  "zai",
  "xai-oauth",
  "xai",
  "mistral",
  "coralbricks-subscription",
  "deepseek",
  "groq",
  "fireworks",
  "cerebras",
  "baseten",
  "deepinfra",
  "openrouter",
  "aimlapi",
  "together",
  "alibaba-coding-plan",
  "umans",
  "opencode-zen",
  "gitlab-duo",
  "opencode-go",
  "kilo",
  "vercel-ai-gateway",
  "cloudflare-ai-gateway",
  "nanogpt",
  "github-copilot",
];

const OMP_PROVIDER_PRIORITY_RANK: ReadonlyMap<string, number> = new Map(
  OMP_PROVIDER_PRIORITY.map((provider, index) => [provider, index]),
);

interface OmpChainInfo {
  readonly canonical: OmpOfficialRole;
  readonly chain: ReadonlyArray<string>;
  readonly aliasVia?: "slow" | "smol";
}

interface OmpNormalizedModel {
  readonly source: OmpCatalogModel;
  readonly provider: string | undefined;
  readonly bound: boolean;
  readonly modelId: string;
  readonly modelIdLower: string;
  readonly spellingKey: string;
  readonly kind: "chat" | "image" | "search";
  readonly order: number;
}

interface OmpMatchResult {
  readonly selector: string;
  readonly matchedPattern: string;
  readonly via?: string;
}

function isOfficialRole(role: string): role is OmpOfficialRole {
  return Object.hasOwn(OMP_OFFICIAL_ROLE_CHAINS, role);
}

function isChainAlias(role: string): role is OmpRoleChainAlias {
  return Object.hasOwn(OMP_ROLE_CHAIN_ALIASES, role);
}

function ompChainInfo(role: string): OmpChainInfo | undefined {
  const name = role.trim();
  if (isChainAlias(name)) {
    const target = OMP_ROLE_CHAIN_ALIASES[name];
    const own = isOfficialRole(name) ? OMP_OFFICIAL_ROLE_CHAINS[name] : undefined;
    const followed = OMP_OFFICIAL_ROLE_CHAINS[target];
    return {
      canonical: isOfficialRole(name) ? name : target,
      chain: own === undefined ? followed : [...new Set([...own, ...followed])],
      aliasVia: target,
    };
  }
  if (isOfficialRole(name)) {
    return { canonical: name, chain: OMP_OFFICIAL_ROLE_CHAINS[name] };
  }
  return undefined;
}

function roleAcceptsKind(role: OmpOfficialRole, kind: "chat" | "image" | "search"): boolean {
  if (role === "image") return kind === "image";
  if (role === "web") return kind === "search";
  return kind === "chat";
}

function revisionSpellingKey(id: string): string {
  return id.toLowerCase().replace(/(?<=\d)\.(?=\d)/g, "-");
}

function normalizeCatalog(
  catalog: ReadonlyArray<OmpCatalogModel>,
): ReadonlyArray<OmpNormalizedModel> {
  return catalog.map((model, order) => {
    const slashIndex = model.slug.indexOf("/");
    const slugProvider = slashIndex > 0 ? model.slug.slice(0, slashIndex) : undefined;
    const slugModelId = slashIndex > 0 ? model.slug.slice(slashIndex + 1) : model.slug;
    const provider = (model.provider ?? slugProvider)?.trim().toLowerCase();
    const modelId = (model.modelId ?? slugModelId).trim();
    return {
      source: model,
      provider: provider || undefined,
      bound: provider === "cox",
      modelId,
      modelIdLower: modelId.toLowerCase(),
      spellingKey: revisionSpellingKey(modelId),
      kind: model.kind ?? "chat",
      order,
    };
  });
}

function pickPreferredModel(
  candidates: ReadonlyArray<OmpNormalizedModel>,
): OmpNormalizedModel | undefined {
  if (candidates.length <= 1) return candidates[0];
  return [...candidates].sort((a, b) => {
    const aRank =
      (a.provider === undefined ? undefined : OMP_PROVIDER_PRIORITY_RANK.get(a.provider)) ??
      Number.POSITIVE_INFINITY;
    const bRank =
      (b.provider === undefined ? undefined : OMP_PROVIDER_PRIORITY_RANK.get(b.provider)) ??
      Number.POSITIVE_INFINITY;
    if (aRank !== bRank) return aRank - bRank;
    return a.order - b.order;
  })[0];
}

function isAliasId(id: string): boolean {
  if (id.endsWith("-latest")) return true;
  return !/-\d{8}$/.test(id);
}

function matchProviderModelIds(
  models: ReadonlyArray<OmpNormalizedModel>,
  ids: ReadonlyArray<string>,
): OmpNormalizedModel | null | undefined {
  for (const id of ids) {
    const exactCase = models.filter((model) => model.modelId === id);
    if (exactCase.length > 0) return exactCase.length === 1 ? exactCase[0] : undefined;
    const lower = id.toLowerCase();
    const exactLower = models.filter((model) => model.modelIdLower === lower);
    if (exactLower.length > 0) return exactLower.length === 1 ? exactLower[0] : undefined;
    const spelling = revisionSpellingKey(id);
    const spelled = models.filter((model) => model.spellingKey === spelling);
    if (spelled.length > 0) return spelled.length === 1 ? spelled[0] : undefined;
  }
  return null;
}

function matchExactProviderPattern(
  pattern: string,
  models: ReadonlyArray<OmpNormalizedModel>,
): OmpNormalizedModel | undefined {
  const slashIndex = pattern.indexOf("/");
  const patternProvider = pattern.slice(0, slashIndex).trim().toLowerCase();
  const patternModelId = pattern.slice(slashIndex + 1).trim();
  if (!patternProvider || !patternModelId) return undefined;
  const providerModels = models.filter(
    (model) => model.bound || model.provider === undefined || model.provider === patternProvider,
  );
  const fullMatch = matchProviderModelIds(providerModels, [patternModelId]);
  if (fullMatch !== null) return fullMatch;
  const boundModels = models.filter((model) => model.bound);
  const finalSegment = patternModelId.slice(patternModelId.lastIndexOf("/") + 1);
  if (finalSegment === patternModelId) return undefined;
  const segmentMatch = matchProviderModelIds(boundModels, [finalSegment]);
  return segmentMatch ?? undefined;
}

function matchExactBarePattern(
  pattern: string,
  models: ReadonlyArray<OmpNormalizedModel>,
): OmpNormalizedModel | undefined {
  const lower = pattern.toLowerCase();
  const exact = models.filter((model) => model.modelIdLower === lower);
  return pickPreferredModel(exact);
}

function matchPartialPattern(
  pattern: string,
  models: ReadonlyArray<OmpNormalizedModel>,
): OmpNormalizedModel | undefined {
  const lower = pattern.toLowerCase();
  if (!lower) return undefined;
  const matches = models.filter((model) => model.modelIdLower.includes(lower));
  if (matches.length === 0) return undefined;
  const aliases = matches.filter((model) => isAliasId(model.modelId));
  if (aliases.length > 0) return pickPreferredModel(aliases);
  let newestId: string | undefined;
  for (const model of matches) {
    if (newestId === undefined || model.modelId.localeCompare(newestId) > 0) {
      newestId = model.modelId;
    }
  }
  const newest = matches.filter((model) => model.modelId === newestId);
  return pickPreferredModel(newest);
}

function matchChainPattern(
  pattern: string,
  models: ReadonlyArray<OmpNormalizedModel>,
): OmpNormalizedModel | undefined {
  if (pattern.includes("/")) return matchExactProviderPattern(pattern, models);
  return matchExactBarePattern(pattern, models) ?? matchPartialPattern(pattern, models);
}

function withVia(result: OmpMatchResult, via: string | undefined): OmpMatchResult {
  return via ? { ...result, via } : result;
}

function resolveRoleChain(
  canonical: OmpOfficialRole,
  chain: ReadonlyArray<string>,
  models: ReadonlyArray<OmpNormalizedModel>,
  visited: ReadonlySet<OmpOfficialRole>,
  aliasVia?: string,
): OmpMatchResult | undefined {
  if (visited.has(canonical)) return undefined;
  const nextVisited = new Set(visited);
  nextVisited.add(canonical);
  for (const pattern of chain) {
    if (pattern.startsWith("@") && pattern.length > 1) {
      const reference = pattern.slice(1);
      if (reference === "default") {
        return { selector: "@default", matchedPattern: "@default", via: "default" };
      }
      const info = ompChainInfo(reference);
      if (!info) continue;
      const inner = resolveRoleChain(info.canonical, info.chain, models, nextVisited);
      if (inner) return { selector: pattern, matchedPattern: pattern, via: info.canonical };
      continue;
    }
    const model = matchChainPattern(pattern, models);
    if (model) {
      return withVia({ selector: model.source.slug, matchedPattern: pattern }, aliasVia);
    }
  }
  return undefined;
}

export function ompOfficialRoleChain(role: string): ReadonlyArray<string> | undefined {
  return ompChainInfo(role)?.chain;
}

export function recommendOmpRoleModel(
  role: string,
  catalog: ReadonlyArray<OmpCatalogModel>,
): OmpRoleRecommendation | undefined {
  const info = ompChainInfo(role);
  if (!info) return undefined;
  const models = normalizeCatalog(catalog).filter((model) =>
    roleAcceptsKind(info.canonical, model.kind),
  );
  const result = resolveRoleChain(info.canonical, info.chain, models, new Set(), info.aliasVia);
  if (!result) return undefined;
  return { role: role.trim(), ...result };
}

export function recommendOmpRoleModels(
  catalog: ReadonlyArray<OmpCatalogModel>,
): Readonly<Record<string, OmpRoleRecommendation>> {
  const roles: ReadonlyArray<string> = [
    "smol",
    "slow",
    "image",
    "web",
    "judge",
    "advisor",
    "tiny",
    "memory",
    "widget",
  ];
  const result: Record<string, OmpRoleRecommendation> = {};
  for (const role of roles) {
    const recommendation = recommendOmpRoleModel(role, catalog);
    if (recommendation) result[role] = recommendation;
  }
  return result;
}

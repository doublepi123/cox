// Names and candidate order follow the public OmO Native model matching guide.
// Cox resolves them itself so that the active instance and its binding remain authoritative.
export const OMO_MODEL_PROFILE_LABELS = {
  manual: "Manual",
  "daily-normal": "Daily · Normal",
  "daily-heavy": "Daily · Heavy",
  "geeky-normal": "Obsessive · Normal",
  "geeky-heavy": "Obsessive · Heavy",
} as const;

export const OMO_MODEL_PROFILE_IDS = [
  "manual",
  "daily-normal",
  "daily-heavy",
  "geeky-normal",
  "geeky-heavy",
] as const;

export type OmoModelProfile = (typeof OMO_MODEL_PROFILE_IDS)[number];
export type OmoProfileThinking = "medium" | "high" | "xhigh" | "max";
type Candidate = readonly [id: string, thinking: OmoProfileThinking, providers: readonly string[]];

const claude = [
  "anthropic-subscription",
  "anthropic",
  "anthropic-api",
  "github-copilot",
  "opencode",
];
const kimi = ["kimi-coding", "kimi-for-coding", "moonshotai", "opencode-go"];
const gpt = ["chatgpt-subscription", "openai", "github-copilot", "opencode"];
const astra = ["chatgpt-subscription", "openai", "opencode"];
const sol = ["chatgpt-subscription", "openai"];

export const OMO_MODEL_PROFILE_CANDIDATES: Record<
  Exclude<OmoModelProfile, "manual">,
  readonly Candidate[]
> = {
  "daily-normal": [
    ["claude-opus-5-6", "medium", claude],
    ["claude-fable-5-2", "medium", claude],
    ["kimi-k3.1-pro", "max", kimi],
  ],
  "daily-heavy": [
    ["claude-opus-5-6", "xhigh", claude],
    ["claude-fable-5-2", "high", claude],
    ["claude-fable-5-1", "xhigh", claude],
  ],
  "geeky-normal": [
    ["gpt-6.3-astra", "medium", astra],
    ["gpt-6.2-astra", "medium", astra],
    ["gpt-6.2-sol-fast", "medium", sol],
    ["gpt-6.2-sol", "medium", sol],
    ["gpt-6.1-sol-fast", "medium", sol],
    ["gpt-6.1-sol", "medium", gpt],
    ["gpt-5.6-sol", "medium", gpt],
  ],
  "geeky-heavy": [
    ["gpt-6.3-astra", "high", astra],
    ["gpt-6.2-astra", "high", astra],
  ],
};

export interface OmoProfileInventoryModel {
  readonly provider: string;
  readonly id: string;
  readonly reasoning?: boolean;
  readonly thinkingLevelMap?: Readonly<Record<string, unknown>>;
}

// Called within the isolated native session extension as well as from Cox tests.
export function resolveOmoModelProfile<M extends OmoProfileInventoryModel>(
  candidates: readonly Candidate[],
  inventory: readonly M[],
  allowedManagedSlugs: ReadonlySet<string> | undefined,
  upstreamIdBySlug: Readonly<Record<string, string>> = {},
): { model: M; thinking: OmoProfileThinking } | undefined {
  for (const [id, thinking, providers] of candidates) {
    for (const provider of allowedManagedSlugs === undefined ? providers : ["cox"]) {
      for (const model of inventory) {
        if (model.provider !== provider || model.reasoning !== true) continue;
        const slug = model.provider + "/" + model.id;
        if (allowedManagedSlugs !== undefined && !allowedManagedSlugs.has(slug)) continue;
        const upstreamId =
          allowedManagedSlugs !== undefined && Object.hasOwn(upstreamIdBySlug, slug)
            ? upstreamIdBySlug[slug]
            : model.id;
        if (upstreamId !== id) continue;
        const mapped = model.thinkingLevelMap?.[thinking];
        if (
          mapped === null ||
          ((thinking === "xhigh" || thinking === "max") && mapped === undefined)
        ) {
          continue;
        }
        return { model, thinking };
      }
    }
  }
  return undefined;
}

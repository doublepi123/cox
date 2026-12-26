import {
  SecretReference,
  isSecretReference,
  isSingleLineSecret,
  secretRequestPageUrl,
  type OrchestrationV2TurnItem,
  type SecretProviderId,
  type SecretRequestAnswerInput,
  type ServerConfig,
  type ServerSettings,
  type SettingsSecretValue,
} from "@t3tools/contracts";
import { builtInSecretProviderDefinitions } from "@t3tools/secret-provider-definitions/registry";
import { textDirection, type TextDirection } from "@t3tools/shared/textDirection";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export type SecretRequestItem = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "secret_request" }
>;

/** Whether a setting on this environment can name a secret provider reference instead of a value. */
export const supportsSecretReferences = (
  config: Pick<ServerConfig, "featureFlags" | "secretReferences"> | null | undefined,
): boolean => config?.featureFlags?.secretProviders === true && config.secretReferences === true;

export const secretRequestPrivacyLabel = (item: Pick<SecretRequestItem, "delivery">) =>
  item.delivery === "file" ? "Agent access for 24h" : "Hidden from agent";

/** A `file` request lets the agent's commands read the value, so its card must not promise more. */
export const secretRequestPrivacyNote = (item: Pick<SecretRequestItem, "delivery" | "fields">) =>
  item.delivery === "provider"
    ? "Sent privately to the requesting extension and kept out of chat"
    : item.delivery !== "file"
      ? "Stored securely, never shown to the agent"
      : item.fields === undefined
        ? "Kept out of chat, in a private file this agent's commands can read for 24 hours"
        : "Kept out of chat, in private files this agent's commands can read for 24 hours";
const SECRET_REQUEST_DEFAULT_PLACEHOLDER = "Paste the secret";

export interface SecretRequestInput {
  /** Key in the card's values: the field name, or "" for a request without fields. */
  readonly key: string;
  readonly label: string;
  /** Read from the agent's own words: "(optional)" would count towards the interface language. */
  readonly labelDirection: TextDirection | undefined;
  readonly placeholder: string;
  /** Masked, with a toggle to show it. */
  readonly secret: boolean;
  /** May be left empty. */
  readonly optional: boolean;
}

export function secretRequestInputs(
  item: Pick<SecretRequestItem, "label" | "placeholder" | "fields">,
): ReadonlyArray<SecretRequestInput> {
  if (item.fields === undefined) {
    return [
      {
        key: "",
        label: item.label,
        labelDirection: textDirection(item.label),
        placeholder: item.placeholder ?? SECRET_REQUEST_DEFAULT_PLACEHOLDER,
        secret: true,
        optional: false,
      },
    ];
  }
  return item.fields.map((field) => {
    const optional = field.optional === true;
    return {
      key: field.name,
      label: optional ? `${field.label} (optional)` : field.label,
      labelDirection: textDirection(field.label),
      placeholder: field.placeholder ?? "",
      secret: field.secret !== false,
      optional,
    };
  });
}

const REASON_LINK =
  /`(https?:\/\/[^`\s]+)`|<(https?:\/\/[^>\s]+)>|\]\((https?:\/\/(?:[^()\s]|\([^()\s]*\))+)\)|(https?:\/\/(?:[^\s<>"'`[\]]|\[[^\s<>"'`[\]]*\])+)/giu;
function trimPunctuation(link: string): string {
  let end = link.length;
  let extraClosers = 0;
  for (const char of link) {
    if (char === "(") extraClosers -= 1;
    if (char === ")") extraClosers += 1;
  }
  while (end > 0 && ".,;:!?)".includes(link[end - 1]!)) {
    if (link[end - 1] === ")") {
      if (extraClosers <= 0) break;
      extraClosers -= 1;
    }
    end -= 1;
  }
  return link.slice(0, end);
}

function trimEmphasis(link: string, before: string) {
  const run = /(\*{1,3}|_{1,3})$/u.exec(link)?.[1];
  if (run === undefined) return link;
  const escaped = run.replaceAll("*", "\\*");
  const opener = [...before.matchAll(new RegExp(`(?:^|[\\s(*_])${escaped}(?=\\S|$)`, "gu"))].at(-1);
  if (opener === undefined) return link;
  const closed = new RegExp(`\\S${escaped}(?:[\\s.,;:!?)]|$)`, "u").test(
    before.slice(opener.index + opener[0].length),
  );
  return closed ? link : trimPunctuation(link.slice(0, -run.length));
}

function reasonLinks(reason: string) {
  return Array.from(reason.matchAll(REASON_LINK), (match) => {
    const [, ticked, angled, target, bare] = match;
    const start = match.index;
    let link = ticked ?? angled ?? target ?? "";
    if (bare !== undefined) {
      const before = reason.slice(0, start);
      link = trimPunctuation(bare);
      for (
        let next = trimEmphasis(link, before);
        next !== link;
        next = trimEmphasis(link, before)
      ) {
        link = next;
      }
    }
    const end = start + (bare === undefined ? match[0].length : link.length);
    return { start, end, href: secretRequestPageUrl(link)?.href ?? link, target };
  });
}

function requestLink(url: string | undefined, links: ReturnType<typeof reasonLinks>) {
  const first = links[0]?.href;
  const raw = url ?? (links.every((link) => link.href === first) ? first : undefined);
  const page = raw === undefined ? null : secretRequestPageUrl(raw);
  return page === null ? null : { href: page.href, host: page.host };
}

export function secretRequestLink(item: Pick<SecretRequestItem, "url" | "reason">) {
  return requestLink(item.url, item.url === undefined ? reasonLinks(item.reason) : []);
}

/** Match normalized destinations, but split at the original spelling in the reason. */
export function secretRequestReasonParts(item: Pick<SecretRequestItem, "url" | "reason">) {
  const reason = item.reason.trim();
  const links = reasonLinks(reason);
  const link = requestLink(item.url, links);
  if (link === null) return { before: reason, link, after: "" };
  const span = links.find(({ href, end }) => href === link.href && !reason.startsWith("](", end));
  if (span === undefined) return { before: reason === "" ? "" : reason + " ", link, after: "" };
  const after = reason.slice(span.end);
  const before = reason.slice(0, span.start);
  if (span.target !== undefined) {
    const open = before.lastIndexOf("[");
    if (open !== -1) {
      const label = before.slice(open + 1);
      const prefix = before.slice(0, open);
      return label &&
        label.toLowerCase() !== link.host &&
        secretRequestPageUrl(label)?.href !== link.href
        ? { before: prefix + label + " (", link, after: ")" + after }
        : { before: prefix, link, after };
    }
  }
  return { before, link, after };
}

export type SecretRequestDisplay =
  | { readonly kind: "pending" }
  | { readonly kind: "pending-elsewhere"; readonly label: string }
  | {
      readonly kind: "answered";
      readonly outcome: "saved" | "declined" | "ended";
      readonly label: string;
    };

const SAVED_DISPLAY = {
  kind: "answered",
  outcome: "saved",
  label: "Saved securely and kept private",
} as const satisfies SecretRequestDisplay;
const DECLINED_DISPLAY: SecretRequestDisplay = {
  kind: "answered",
  outcome: "declined",
  label: "Declined",
};
const ENDED_DISPLAY: SecretRequestDisplay = {
  kind: "answered",
  outcome: "ended",
  label: "Request ended",
};
const PENDING_DISPLAY: SecretRequestDisplay = { kind: "pending" };
const PENDING_ELSEWHERE_DISPLAY: SecretRequestDisplay = {
  kind: "pending-elsewhere",
  label: "Waiting for an answer in the original thread",
};

/**
 * `visibility` is the projected row's: a request inherited from another
 * thread (a fork) can only be answered where it was asked.
 */
export function secretRequestDisplay(
  item: Pick<SecretRequestItem, "secretStatus" | "delivery">,
  visibility: "local" | "inherited" | "synthetic",
): SecretRequestDisplay {
  switch (item.secretStatus) {
    case "pending":
      return visibility === "local" ? PENDING_DISPLAY : PENDING_ELSEWHERE_DISPLAY;
    case "saved":
      return item.delivery === "provider"
        ? { ...SAVED_DISPLAY, label: "Sent privately" }
        : SAVED_DISPLAY;
    case "declined":
      return DECLINED_DISPLAY;
    case "cancelled":
      return ENDED_DISPLAY;
  }
}

export interface SecretRequestSource {
  readonly id: SecretProviderId;
  readonly label: string;
  readonly isReference: (reference: string) => boolean;
  readonly referencePlaceholder: string;
  readonly invalidReferenceMessage: string;
}

const decodeConfigByKind = new Map(
  builtInSecretProviderDefinitions.definitions.map((definition) => [
    definition.kind,
    Schema.decodeUnknownOption(definition.configSchema),
  ]),
);

export function configuredSecretSources(
  providers: ServerSettings["secretProviders"],
): ReadonlyArray<SecretRequestSource> {
  return (Object.keys(providers) as Array<SecretProviderId>).flatMap((id) => {
    const provider = providers[id];
    const definition =
      provider === undefined ? undefined : builtInSecretProviderDefinitions.find(provider.kind);
    if (
      provider === undefined ||
      definition === undefined ||
      decodeConfigByKind.get(definition.kind)?.(provider.config)._tag !== "Some"
    ) {
      return [];
    }
    return [
      {
        id,
        label: provider.label,
        isReference: definition.isReference,
        referencePlaceholder: definition.referencePlaceholder,
        invalidReferenceMessage: definition.invalidReferenceMessage,
      },
    ];
  });
}

const decodeSecretReference = Schema.decodeUnknownOption(SecretReference);

export function secretRequestReference(
  source: SecretRequestSource,
  text: string,
): SecretReference | undefined {
  const decoded = decodeSecretReference({ provider: source.id, reference: text.trim() });
  return Option.isSome(decoded) && source.isReference(decoded.value.reference)
    ? decoded.value
    : undefined;
}

const keyPatterns: ReadonlyArray<readonly [string, RegExp]> = [
  ["OPENROUTER_API_KEY", /^sk-or-v1-[0-9a-f]{64}$/],
  ["ANTHROPIC_API_KEY", /^sk-ant-(?:api03|admin01)-[\w-]{93}AA$/],
  ["CLAUDE_CODE_OAUTH_TOKEN", /^sk-ant-oat01-[\w-]{80,120}$/],
  ["OPENAI_API_KEY", /^sk-(?:proj|svcacct|admin)-[\w-]{56,200}$/],
  ["OPENAI_API_KEY", /^sk-[a-zA-Z0-9]{48}$/],
  ["GITHUB_TOKEN", /^(?:gh[pousr]_[a-zA-Z0-9]{36}|github_pat_\w{22}_\w{59})$/],
  ["GOOGLE_API_KEY", /^AIza[\w-]{35}$/],
  ["GROQ_API_KEY", /^gsk_\w{52}$/],
  ["XAI_API_KEY", /^xai-\w{80}$/],
  ["HF_TOKEN", /^hf_[A-Za-z]{34}$/],
  ["PERPLEXITY_API_KEY", /^pplx-\w{48}$/],
  ["REPLICATE_API_TOKEN", /^r8_\w{37}$/],
  ["STRIPE_SECRET_KEY", /^(?:sk|rk)_(?:live|test)_\w{24,247}$/],
  ["NPM_TOKEN", /^npm_\w{36}$/],
  ["LINEAR_API_KEY", /^lin_api_\w{40}$/],
  ["SENDGRID_API_KEY", /^SG\.[\w-]{22}\.[\w-]{43}$/],
  ["SLACK_TOKEN", /^xox[bp]-\d{6,}-\d{6,}(?:-\d{6,})?-\w{24,64}$/],
];

function keyName(token: string) {
  return keyPatterns.find(([, pattern]) => pattern.test(token))?.[0];
}

export function validSecretName(name: string) {
  return /^[A-Za-z_]\w{0,63}$/.test(name) && !keyName(name);
}

export function detectPastedSecret(text: string) {
  const trimmed = text.trim();
  const assignment =
    /^(?:export\s+)?([A-Za-z_]\w{0,63})\s*=\s*(["']?)([^\s"'#]+)\2(?:\s*#.*)?$/.exec(trimmed);
  const value = assignment?.[3] ?? trimmed;
  const name = keyName(value);
  if (!name) return null;
  const label = assignment?.[1];
  return { value, name: label && validSecretName(label) ? label : name };
}

export function detectPastedSecrets(text: string) {
  if (text.length < 30) return null;
  const secrets: Array<{ name: string; value: string }> = [];
  const remaining = text.replace(/([^\r\n]+)(\r\n?|\n|$)/g, (whole, line: string) => {
    const single = detectPastedSecret(line);
    if (single) {
      secrets.push(single);
      return "";
    }
    return String(whole).replace(/SG\.[\w-]{22}\.[\w-]{43}|[\w-]{30,}/g, (token) => {
      const name = keyName(token);
      if (!name) return token;
      secrets.push({ name, value: token });
      return "";
    });
  });
  return secrets.length ? { secrets, text: remaining.trim() ? remaining : "" } : null;
}

interface SavedSecret {
  readonly url: string;
  readonly secret: SettingsSecretValue;
}

/** What a form sends for an entry's secret, which is bound to the entry's address. */
export interface SecretForUrl {
  readonly value: SettingsSecretValue;
  /** A stored value is kept unless another is entered. */
  readonly stored: boolean;
  /** A secret is saved for another address, so it isn't sent to this one. */
  readonly leftBehind: boolean;
  /** `entered` is the saved reference, which the server would clear. */
  readonly refused: boolean;
}

/**
 * The secret to send when an entry is saved with `url`, given what was entered in its form. The
 * server sends a saved secret only to the address it was saved for and clears it when that
 * changes, so the form asks again instead of losing it silently.
 */
export function secretForUrl(
  saved: SavedSecret | null,
  url: string,
  entered: SettingsSecretValue,
): SecretForUrl {
  const moved = saved !== null && saved.url !== url;
  // A stored value arrives as a marker, and sending the marker back keeps it.
  const kept = saved !== null && !moved && typeof saved.secret === "string" ? saved.secret : "";
  return {
    value: entered === "" ? kept : entered,
    stored: kept !== "",
    leftBehind: moved && saved.secret !== "",
    refused:
      moved &&
      isSecretReference(entered) &&
      isSecretReference(saved.secret) &&
      entered.provider === saved.secret.provider &&
      entered.reference === saved.secret.reference,
  };
}

/**
 * `secretForUrl` for a form that saves to several environments. It can't show the reference each
 * one has, so entering nothing keeps that too.
 */
export const secretForUrlOrSaved = (
  saved: SavedSecret | null,
  url: string,
  entered: SettingsSecretValue,
): SecretForUrl =>
  secretForUrl(saved, url, entered === "" && saved?.url === url ? saved.secret : entered);

/** A card value by input key. Own keys only: a field may be named `constructor`. */
export const secretRequestValue = (values: Readonly<Record<string, string>>, key: string) =>
  Object.hasOwn(values, key) ? (values[key] ?? "") : "";

export type SecretRequestReply =
  /** Keyed by `SecretRequestInput.key`. */
  | { readonly type: "save"; readonly values: Readonly<Record<string, string>> }
  /** Single-value cards only: the server reads it through `source`. */
  | { readonly type: "reference"; readonly source: SecretRequestSource; readonly reference: string }
  | { readonly type: "decline" };

/** Null until every required input (and at least one) has a value, or while a reference is not `source`'s syntax. */
export function secretRequestAnswerInput(
  item: Pick<
    SecretRequestItem,
    "id" | "threadId" | "label" | "placeholder" | "fields" | "delivery"
  >,
  answer: SecretRequestReply,
): SecretRequestAnswerInput | null {
  const base = { threadId: item.threadId, turnItemId: item.id };
  if (answer.type === "decline") return { ...base, answer: { type: "decline" } };
  if (item.delivery === "provider") {
    if (answer.type !== "save") return null;
    const secret = secretRequestValue(answer.values, "");
    return isSingleLineSecret(secret) ? { ...base, answer: { type: "submit", secret } } : null;
  }
  if (answer.type === "reference") {
    const reference =
      item.fields === undefined
        ? secretRequestReference(answer.source, answer.reference)
        : undefined;
    return reference === undefined ? null : { ...base, answer: { type: "reference", reference } };
  }
  const entries: Array<readonly [string, string]> = [];
  for (const input of secretRequestInputs(item)) {
    const value = secretRequestValue(answer.values, input.key).trim();
    if (value.length > 0) entries.push([input.key, value]);
    else if (!input.optional) return null;
  }
  if (entries.length === 0) return null;
  if (item.fields === undefined) {
    return { ...base, answer: { type: "save", secret: entries[0]?.[1] ?? "" } };
  }

  return { ...base, answer: { type: "save", values: Object.fromEntries(entries) } };
}

const USER_FACING_FAILURE_TAGS = new Set(["SecretRequestError", "EnvironmentAuthorizationError"]);

/**
 * Only known server errors pass their message through: anything else (transport or encoding
 * failures) gets the generic copy, so the typed value can never surface in the UI.
 */
export function secretRequestFailureMessage(failure: unknown): string {
  if (
    typeof failure === "object" &&
    failure !== null &&
    "_tag" in failure &&
    typeof failure._tag === "string" &&
    USER_FACING_FAILURE_TAGS.has(failure._tag) &&
    "message" in failure &&
    typeof failure.message === "string" &&
    failure.message.trim().length > 0
  ) {
    return failure.message;
  }
  return "Could not answer the request. Try again.";
}

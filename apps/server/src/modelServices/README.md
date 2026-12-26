# Model services

## Multi-protocol gateway routing

Protocol availability is determined by the intersection of the service's enabled
protocols and the model's explicit protocol list (when present). Model family
only sets the preference order over that allowed intersection: GPT model IDs
prefer OpenAI Responses then OpenAI Chat, Kimi model IDs prefer OpenAI Chat,
Gemini model IDs prefer Anthropic Messages then Gemini, and other model IDs
prefer Anthropic Messages. Matching is case-insensitive and uses the final
slash-delimited segment (`gpt`, `gpt-*`, `openai/gpt-*`, `kimi`, `kimi-*`);
display names do not affect routing.

Catalog filtering, native agent configuration (per-model API/base URL in Pi,
OMO and OMO Memory, per-model SDK in OpenCode), connectivity tests and gateway
request execution resolve through the same family-ordered rule. When a
multi-protocol service discovers models whose upstream metadata only lists a
subset such as OpenAI Chat, discovery supplements the model family's primary
protocol when enabled on the service (`openai-responses` for GPT, `openai-chat`
for Kimi, `anthropic-messages` for other models). If an upstream channel rejects
the primary protocol before any output is selected (`404` other than
`model_not_found`, `405`, `501`, or explicit `unsupported_protocol`), the
gateway falls back boundedly through the remaining allowed protocols within the
same model and service without treating `401`, `403`, `429`, quota or context
overflow errors as protocol failures. Empty protocol intersections and explicit
empty protocol lists return 422 without contacting upstream, unbound models
return 403, and cross-protocol token counting remains unsupported (501).

## Model service reasoning replay compatibility

Model services preserve encrypted reasoning replay by default. A repair after an
explicit `invalid_encrypted_content` error applies only to that logical request;
it does not silently change the service's configuration or rewrite saved history.

For an upstream known to reject historical reasoning ciphertext, use **Settings →
Model services → Encrypted reasoning replay → Omit for incompatible services** and
save the service. The setting persists across new requests and server restarts.
It does not require changing the retry limits or sending a model test request.

Each model's editor also provides **Model encrypted reasoning replay**. It can
inherit the service setting, preserve replay, or omit replay for just that model.
Refreshing the catalog preserves these local overrides; upstream model metadata
cannot enable or disable replay on the user's behalf.

The settings contract uses an optional `encryptedReasoningReplay` field with
`"preserve"` or `"omit"` on both the service and individual model entries:

```json
{
  "encryptedReasoningReplay": "omit",
  "models": [
    { "id": "inherited-model", "capabilities": null },
    {
      "id": "compatible-model",
      "capabilities": null,
      "encryptedReasoningReplay": "preserve"
    }
  ]
}
```

Omission is applied after protocol conversion, immediately before sending OpenAI
Responses requests. It covers native Responses clients such as Codex and Pi, and
Anthropic Messages clients such as Claude Code converted to Responses. Other
upstream protocols are unchanged. Only reasoning items' `encrypted_content` is
removed; nonempty summary/content, visible messages and tool call/result pairs
are retained. Otherwise-empty reasoning items are omitted. Stored signatures and
conversation history are not modified.

In preserve mode, the gateway can repair a pre-output encrypted-content rejection
once and make one repaired attempt. If that attempt fails, recovery stops even
when non-transient retries are enabled. Known encrypted errors cannot be replayed
unchanged by the generic retry policy. Stateful requests, upstream-tool replay
permissions, cancellation, time/attempt budgets and the no-replay-after-output
boundary still apply. Old in-flight hedges are cancelled before the repaired
attempt, and that repaired attempt is not hedged.

Error normalization accepts structured errors, JSON-encoded error wrappers, and
the observed `code: invalid_encrypted_content; message: ...` wrapper with its
specific decryption/verification failure. Numeric `-4003` alone, generic invalid
requests and unrelated quoted text are not encrypted-content evidence.

Diagnostics log the compatibility action, attempt number, normalized error code
and validated upstream request ID without recording credentials, request bodies,
raw ciphertext or original upstream messages. `response_headers` describes an
HTTP attempt; `response_ready` means the logical request has usable output. It
does not prove completion of the stream or of the user's provider turn.

## Streaming integrity

Chat streams use a strict `[DONE]` policy. A choice's `finish_reason` closes its
items, but neither that reason nor TCP EOF substitutes for `[DONE]`. LF and CRLF
event boundaries, markers split across network chunks, UTF-8 splits and late
usage-only events are supported. EOF with a nonempty, undispatched SSE tail is
an incomplete frame, including a `[DONE]` line without its terminating blank
line. The parser never promotes arbitrary trailing bytes to a valid event.

Responses conversion preserves normal text and parallel tool calls. After a
real `[DONE]` and finished choices, reasoning-only and empty outputs can also
complete. `length`/`max_tokens` and `content_filter` produce
`response.incomplete`, not `response.completed`; this also holds for a response
with mixed choice finish reasons. Incomplete tool arguments are never repaired
to a fabricated successful call. A protocol-declared incomplete response is
forwarded as an incomplete result rather than retried as an upstream rejection.

The SSE parser has a 16 Mi-character per-event/tail bound. Bridge completion
items and accumulated Chat tool identities/arguments each have a 16 MiB bound,
with at most 128 choices and 4096 output items/tool calls. Finalization checks
the upstream terminator, parser tail, converter terminal and converted protocol
terminal separately. A post-selection failure emits a protocol error event; it
does not generate a success terminal or restart inference. Cancellation,
revocation, client disconnect and the existing pre-output recovery budgets keep
their existing safety boundaries. Reasoning effort mapping is unchanged.

`stream_terminal` diagnostics accompany each streaming attempt independently of
the recovery `response_ready` event. Metadata includes upstream EOF, frame and
byte counts, tail length, allowlisted finish reasons, terminator observation,
bridge frames offered, bridge acceptance/terminal/finalization flags,
converted and downstream terminal observations, error stage and consumer exit.
Counters describe bytes offered through the response body and local stream
consumption only: `delivery: network_receipt_unconfirmed` explicitly does not
claim that the client received bytes. A downstream failure outside the body
consumer cannot be proven from this layer's metadata alone. Diagnostics exclude
request/response content, tool identities and arguments, raw upstream errors,
credentials and encrypted reasoning. Upstream request IDs are validated and
kept distinct from Cox's logical request ID.

These checks and synthetic regressions address known boundary failures. They do
not establish whether any historical upstream omitted `[DONE]`, sent an
unterminated SSE frame, or failed elsewhere; historical raw SSE was not captured.

## Responses history converted to Chat

The Responses-to-Chat adapter never replays `[reasoning unavailable]` as actual
reasoning. Empty or opaque-only reasoning items have no textual representation
in Chat. Their generated placeholder field and placeholder-only assistant
message are omitted. Item boundaries used to align tool calls are retained
during conversion; visible messages, call IDs, parameters and results are not
rewritten. Visible `summary_text` is retained; when no visible summary exists,
supported visible reasoning `content` is used instead. Real longer text that
mentions the placeholder is not removed. The original request and persisted
conversation history remain unchanged.

This normalization applies only when Responses history is converted to Chat.
Native Responses replay and its encrypted-reasoning policy are unchanged, as
are other protocol conversions and reasoning-effort mapping. It does not mean
all upstreams accept replay of genuine visible reasoning, or that every session
with a nonempty `reasoning_content` is invalid. No upstream-specific model-name
rule or automatic protocol/model switch is introduced.

Protocol completion and generated output are separate observations. A complete
Chat stream with only normal `stop` choices, explicit zero output/completion
tokens, no positive reasoning-token count and no text, reasoning, refusal,
tool call or other output is diagnosed as `cox_model_service_zero_token_stop`.
The gateway sends an explicit error instead of a silent successful converted
completion. Nonstream responses use the same narrow rule and suppress gateway
retries. Streaming checks run after response selection, never restart inference,
and do not replace `[DONE]` or relax EOF validation. Missing/ambiguous usage,
positive generation, reasoning-only, refusal, tools, length and content-filter
results are not classified as this zero-token stop.

Request compatibility logs contain omission counts only. Response diagnostics
contain output character/tool-fragment counts and reported output/reasoning
tokens, never the corresponding text, tool IDs/arguments, encrypted content or
credentials. A zero-token result can have a valid upstream protocol terminal
while the gateway emits an error; `stream_terminal` records both independently.
Local synthetic tests do not prove the supplied historical task or every live
upstream has recovered. No original task or diagnostic tool is replayed.

## Enterprise model service plugins

Enterprise model services can delegate discovery, request preparation, login and
quota snapshots to trusted local plugins installed by a server administrator.
Cox does not download plugins, accept commands over the web, or sandbox them.

### Install, bind and remove

Plugins live under `<ServerConfig.baseDir>/desktop/plugins/<id>/manifest.json`:

- `<id>` matches `/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/` and equals the manifest
  `id` and directory name.
- The plugin root, `<id>` directory and `manifest.json` cannot be symlinks;
  `manifest.json` is a regular JSON file of at most 1 MiB.
- `command` is an absolute file path or a non-symlink file inside the `<id>`
  directory that does not escape it. It runs in that directory with literal
  `args`, no shell, and only `permissions.allowedEnv` variables.

Set `driver.kind` to `plugin:<id>`, for example `plugin:acme-sso`. The manifest
uses the bare installed id (`acme-sso`):

```json
{
  "name": "Acme enterprise",
  "driver": {
    "kind": "plugin:acme-sso",
    "config": { "tenant": "acme" },
    "secrets": {}
  }
}
```

With `driver`, `baseUrl` and both protocol selectors may be omitted (all
protocols, with per-model metadata honored); supplying both `protocol` and
`protocols` is always invalid. Without `driver`, `baseUrl` and exactly one
protocol selector are required. Settings shows the service type selector only
when an installed driver can prepare requests. If a saved driver goes missing,
its configuration is retained.

To unbind, clear `driver`, restore the static fields or remove
the service. To uninstall, delete the plugin directory; bound settings remain
and a service bound to a missing, disabled or unhealthy plugin fails closed.
Running sessions close on later use or shutdown.

### Manifest, permissions and config schema

```json
{
  "id": "acme-sso",
  "name": "Acme Enterprise SSO",
  "command": "/usr/bin/node",
  "args": ["plugin.mjs"],
  "permissions": {
    "allowedHosts": ["models.acme.example"],
    "allowedEnv": ["ACME_SSO_TOKEN_FILE"]
  },
  "capabilities": ["models.discover", "request.prepare"],
  "configSchema": {
    "type": "object",
    "required": ["tenant"],
    "properties": {
      "tenant": { "type": "string", "title": "Tenant", "order": 1 },
      "route": {
        "type": "string",
        "enum": ["production", "preview"],
        "default": "production",
        "order": 2
      }
    }
  }
}
```

Use an absolute Node path (`command -v node`) for `command`; `PATH` is not
inherited unless listed in `permissions.allowedEnv`.

`allowedHosts` contains exact URL hosts, including any non-default port, without
scheme, path or wildcard; matching is case-insensitive. Plugin URLs must use
HTTPS, or loopback HTTP for `localhost`, `127.0.0.0/8` or `[::1]`, and cannot
contain credentials. This covers prepared routes and discovered model `baseUrl` values.

`capabilities` lists permitted method names, excluding implicit
`plugin.initialize`; duplicates are invalid. A driver plugin must declare
`request.prepare`, and must declare `models.discover` to provide the catalog.
Other methods are optional; absent capabilities fail calls.

`configSchema` is optional. Properties have type `string`, `boolean`, `integer`,
`number` or `array`; `required` names only declared properties and is enforced.
`enum` supplies string choices for strings or array members. `default` matches
the field type and enum. Optional
hints are `title`, `description`, `placeholder`, `visibleWhen`, `order` and
`default`, validated for shape but not injected into `driver.config`.
`secret: true` fields belong in `driver.secrets`; all others belong in
`driver.config`. Unknown fields, wrong placement and wrong types are rejected.
Secrets may be literal strings or secret references resolved by the host before
`plugin.initialize`; plaintext secrets are passed to the trusted plugin. Without
a schema, `driver.config` and resolved `driver.secrets` pass through as-is.

Use `section` to group fields under a collapsible heading. Array fields store
unique nonempty strings, not comma-separated text. `multi-select` is the
default widget; `ordered-list` stores checked items in priority order.

```json
{
  "type": "object",
  "properties": {
    "exclude": {
      "type": "array",
      "widget": "multi-select",
      "optionsSource": "dynamic",
      "section": "Routing"
    },
    "priority": {
      "type": "array",
      "widget": "ordered-list",
      "enum": ["east", "west"],
      "default": ["west", "east"],
      "section": "Routing"
    }
  }
}
```

For live choices, declare `config.options` in the manifest and initialization
response. Instead of `enum`, set `optionsSource: "dynamic"` on a non-secret
string or array. Required dynamic fields need a default so the service can
be saved before the first lookup. Opening the editor or refreshing a field
queries the enabled, saved service. The plugin receives `{ "field": "exclude" }`
and returns an array, e.g. `[{"value":"team","label":"Team","description":"Shared","badge":"Pro","disabled":false}]`.
Values must be unique. Only `value` and `label` are required. Refreshing does
not erase saved selections that are no longer offered.

Recovery defaults to sequential retries for upstream tools and retries for
upstream non-transient errors before output starts. Previously saved `false`
values still apply. The 429 policy remains independent. Retries can repeat
upstream work; adjust these switches under Recovery limits and timing.

Plugin listing returns valid manifests without `command`/`args`; invalid
manifests are omitted, and no RPC accepts a command or executable path.

### Minimal Node SSO plugin

Install the manifest above as
`<baseDir>/desktop/plugins/acme-sso/manifest.json`, set `ACME_SSO_TOKEN_FILE` in
the server environment, and save this as `plugin.mjs` in the same directory.
Replace `/usr/bin/node` with the host's Node path. External SSO tooling writes
and refreshes a snapshot such as
`{"token":"...","expiresAt":"2026-12-26T00:00:00.000Z"}`.

```js
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

let config;
const protocolPaths = {
  "openai-responses": "openai/v1",
  "openai-chat": "openai/v1",
  "anthropic-messages": "anthropic",
  gemini: "gemini",
};
const models = [
  { id: "acme-reasoner", name: "Acme Reasoner", protocols: ["openai-responses"], available: true },
  { id: "acme-sonnet", name: "Acme Sonnet", protocols: ["anthropic-messages"], available: true },
];

function readToken() {
  const file = process.env.ACME_SSO_TOKEN_FILE;
  if (!file) throw new Error("ACME_SSO_TOKEN_FILE is not set.");
  const source = JSON.parse(readFileSync(file, "utf8"));
  const expiresAt = Date.parse(source.expiresAt);
  if (
    typeof source.token !== "string" ||
    !source.token ||
    !Number.isFinite(expiresAt) ||
    expiresAt <= Date.now()
  )
    throw new Error("The SSO token is missing or expired.");
  return { token: source.token, expiresAt: new Date(expiresAt).toISOString() };
}

function handle({ method, params = {} }) {
  if (method === "plugin.initialize") {
    if (typeof params.config?.tenant !== "string" || !params.config.tenant)
      throw new Error("The Acme tenant is required.");
    config = {
      tenant: params.config.tenant,
      route: params.config.route === "preview" ? "preview" : "production",
    };
    return { capabilities: ["models.discover", "request.prepare"], healthy: true };
  }
  if (!config) throw new Error("The plugin is not initialized.");
  if (method === "models.discover") return { models };
  if (method === "request.prepare") {
    const protocolPath = protocolPaths[params.protocol];
    if (!protocolPath) throw new Error("Unsupported protocol.");
    const { token, expiresAt } = readToken();
    return {
      baseUrl: `https://models.acme.example/${config.route}/${config.tenant}/${protocolPath}`,
      headers: { Authorization: `Bearer ${token}` },
      overrideAuthHeaders: true,
      expiresAt,
      cacheScope: "service",
    };
  }
  throw new Error("Unsupported method.");
}

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON." } });
    return;
  }
  try {
    send({ jsonrpc: "2.0", id: request.id, result: handle(request) });
  } catch {
    send({
      jsonrpc: "2.0",
      id: request.id,
      error: { code: -32000, message: "Plugin request failed." },
    });
  }
});
```

The example rereads the token file on every `request.prepare`, so external SSO
tooling owns login and refresh. `models.discover` supplies per-model protocol
metadata, honored when the service omits protocol selectors.

### Wire protocol and methods

Requests and replies are newline-delimited JSON-RPC 2.0 objects over stdin and
stdout. Requests have a numeric `id`, method and `params`; replies echo the `id`
with `result` or `{ "code": integer, "message": string }`. Stdout is protocol
output only; stderr is drained and never surfaced. A call times out after 10
seconds and timeout, malformed output, an oversized stdout line or process exit
stops the session. A JSON-RPC error fails only that call with a generic message.
Output lines are limited to 1 MiB.

| Method               | Params                                                            | Result                                                                  |
| -------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `plugin.initialize`  | `{ hostVersion, serviceId, config, secrets }`                     | `{ capabilities: string[], healthy: boolean }`                          |
| `request.prepare`    | `{ modelId, protocol, attempt, previousError?: { status: 401 } }` | `{ baseUrl?, headers?, overrideAuthHeaders?, expiresAt?, cacheScope? }` |
| `models.discover`    | `{}`                                                              | `{ models: ModelServiceModel[] }`                                       |
| `config.options`     | `{ field: string }`                                               | `ModelServicePluginOption[]`                                            |
| `auth.status`        | `{}`                                                              | `ModelServicePluginAuth`                                                |
| `auth.loginBegin`    | `{}`                                                              | `ModelServicePluginAuth`                                                |
| `auth.loginComplete` | `{ code?: string }`                                               | `ModelServicePluginAuth`                                                |
| `usage.snapshot`     | `{}`                                                              | `HttpQuotaResponse`                                                     |

`plugin.initialize` is implicit and runs once when a service session starts. Its
returned `capabilities` must be a manifest subset, include `request.prepare` and
every served method, and have `healthy: true`.

For a driver service, catalog discovery calls `models.discover`; it does not
call `request.prepare`. Model ids must be unique, any model `baseUrl` must pass
the allowlist, and omitted `baseUrl` falls back to the configured model or
service URL. Static services discover through the HTTP model-list request.

For driver services, `request.prepare` handles model requests. Its `baseUrl`
overrides a discovered model `baseUrl`, which overrides the service `baseUrl`,
and must pass the allowlist. Returned headers are validated and merged over
static protocol and service headers; `overrideAuthHeaders: true` first strips
`Authorization`, `x-api-key` and `x-goog-api-key`. Invalid header names/values
and framing/hop-by-hop headers are rejected.

Routes are cached in memory only when `expiresAt` is a valid future ISO
timestamp, with `cacheScope` defaulting to `model`: `model` per model and
effective configuration, `service` across models for the same protocol and
effective configuration, and `request` not cached for later requests. Missing or
expired `expiresAt` routes are not cached. Cached routes refresh early by
`min(30 seconds, 10% of TTL)` and are dropped when service configuration,
manifest or secrets change or login invalidates them.

After an upstream `401`, the gateway sends `previousError: { "status": 401 }`
and performs one forced route refresh and replay for the logical request.
Concurrent hedges share the single replay allowance; a second `401` is returned
without another refresh. The previous route object is not sent to the plugin,
and routing never prompts it interactively.

### Management, login and quota

Plugin management is RPC only, through
`WS_METHODS.modelServicePlugin` (`"modelService.plugin"`, exposed as
`serverEnvironment.modelServicePlugin`) for callers with the
`providers:manage` scope. Input is `list`, `config.options` (with `serviceId`
and `field`, returning `{ options: ModelServicePluginOption[] }`) or a login action; `list` returns
`{ "plugins": ModelServicePluginInfo[] }` without `command`/`args`.

Login actions accept `serviceId`; `auth.loginComplete` also accepts optional
`code`:

```json
{ "action": "auth.loginBegin", "serviceId": "acme-enterprise" }
```

```json
{
  "auth": {
    "status": "unauthenticated",
    "verificationUrl": "https://sso.example.com/device",
    "userCode": "ABCD-EFGH",
    "message": "Open the URL and enter the code."
  }
}
```

`auth.status`, `auth.loginBegin` and `auth.loginComplete` work only for an
enabled `driver` service with the matching capability. They return
`ModelServicePluginAuth` with `status`
`authenticated`, `expired`, `pending` or `unauthenticated`, plus optional `expiresAt`,
`verificationUrl`, `userCode`, `requiresCode` and `message`. Only an unfinished
`auth.loginBegin` opens verification. For device authorization, show the
`userCode` on the verification site and accept `auth.loginComplete` with `{}`.
Set `requiresCode: true` to ask the user for a separate authorization code
and receive it as `{ code }`. `verificationUrl` must be HTTPS
without credentials. The plugin owns the login exchange; `auth.loginBegin` and
`auth.loginComplete` invalidate cached prepared routes.

`usage.snapshot` is optional. Cox returns `null` when it is not declared, or
when the service is disabled or not a driver service, without starting a
session. Otherwise it returns an `HttpQuotaResponse`:

```json
{
  "version": 1,
  "accounts": [
    {
      "id": "acme-main",
      "label": "Acme enterprise",
      "windows": [
        {
          "id": "session",
          "kind": "session",
          "label": "Session",
          "badge": "Priority",
          "status": "Active",
          "detail": "375 requests left · 60 QPM",
          "usedPercent": 37.5,
          "resetsAt": "2026-12-25T18:00:00.000Z"
        }
      ]
    }
  ]
}
```

`version` must be `1`. Accounts require nonempty `id`, `label` and `windows`,
with optional `providerInstanceId`. Windows require nonempty `id` and `label`,
`kind` in `session`, `weekly`, `monthly` or `other`, `usedPercent` from `0` to
`100`, and optional ISO `resetsAt`. Invalid results are rejected.

Keep the window `label` short. Cox draws the bar from `usedPercent` and
formats the reset time. Optional nonempty plain-text fields `badge` (tier or
priority), `status` (current state) and `detail` (such as remaining requests
or QPM) appear separately. They do not override the percentage or its warning color.

For plugin accounts without `providerInstanceId`, thread details show the
windows for every provider instance bound to that model service. Set
`providerInstanceId` to limit an account to one instance. Cox derives the
service identity from the plugin configuration, not from the account label.

### Static API authentication

Services using the retired `authCommand` setting load disabled. Configure a
plugin driver for dynamic credentials or supply a static API key before
re-enabling the service.

`authHeaderMode` controls token placement: `default` uses Bearer `Authorization`
for OpenAI Responses/Chat, `x-api-key` for Anthropic Messages and
`x-goog-api-key` for Gemini; `bearer` always uses Bearer `Authorization`;
`x-api-key` always uses `x-api-key`. The static `apiKey` takes precedence over
a custom header of the same name.

### Trust boundary

Plugins are trusted code running as the server user. Validation constrains
manifests, launch arguments, environment, allowlisted URLs and headers, but the
plugin process is not an OS sandbox and retains the server's file and network
access. Resolved secrets and dynamic tokens are passed to trusted plugins in
memory and should not be logged or persisted. Raw plugin stderr and JSON-RPC
error messages are not surfaced to clients.

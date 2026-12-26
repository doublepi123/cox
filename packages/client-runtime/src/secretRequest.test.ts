import {
  SecretProviderId,
  SecretProviderKind,
  SecretRequestError,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  secretRequestAnswerInput,
  detectPastedSecrets,
  validSecretName,
  secretRequestDisplay,
  secretRequestFailureMessage,
  secretRequestLink,
  secretRequestPrivacyNote,
  secretRequestReasonParts,
  configuredSecretSources,
  supportsSecretReferences,
  secretForUrl,
  secretForUrlOrSaved,
} from "./secretRequest.ts";

it("extracts recognized credentials before draft insertion without copying keys into labels", () => {
  const token = `ghp_${"AAab12".repeat(6)}`;
  const second = `sk-or-v1-${"abc123de".repeat(8)}`;
  expect(detectPastedSecrets(`before\r\nexport MY_TOKEN="${token}"\r\n${second}\r\nafter`)).toEqual(
    {
      text: "before\r\nafter",
      secrets: [
        { name: "MY_TOKEN", value: token },
        { name: "OPENROUTER_API_KEY", value: second },
      ],
    },
  );
  expect(detectPastedSecrets(`token: ${token} and ${second}`)?.text).toBe("token:  and ");
  expect(validSecretName(token)).toBe(false);
  expect(detectPastedSecrets("github_token=placeholder\njust regular text")).toBeNull();
});

describe("supportsSecretReferences", () => {
  it("needs both the secret providers flag and secret references", () => {
    expect(supportsSecretReferences(null)).toBe(false);
    expect(supportsSecretReferences({ featureFlags: {}, secretReferences: true } as never)).toBe(
      false,
    );
    expect(
      supportsSecretReferences({
        featureFlags: { secretProviders: true },
        secretReferences: false,
      } as never),
    ).toBe(false);
    expect(
      supportsSecretReferences({
        featureFlags: { secretProviders: true },
        secretReferences: true,
      } as never),
    ).toBe(true);
  });
});

describe("secretRequestDisplay", () => {
  it("never offers the form for a request inherited from another thread", () => {
    expect(secretRequestDisplay({ secretStatus: "pending" }, "inherited")).toEqual({
      kind: "pending-elsewhere",
      label: "Waiting for an answer in the original thread",
    });
    expect(secretRequestDisplay({ secretStatus: "saved" }, "inherited")).toMatchObject({
      outcome: "saved",
    });
  });
});

describe("secretRequestAnswerInput", () => {
  const single = { id: "item", threadId: "thread", label: "Token" } as const;
  const login = {
    ...single,
    delivery: "file",
    fields: [
      { name: "email", label: "Email", secret: false },
      { name: "password", label: "Password" },
      { name: "host", label: "Host", optional: true },
    ],
  } as const;
  const ids = { threadId: "thread", turnItemId: "item" };

  it("answers a single request with its trimmed secret", () => {
    expect(
      secretRequestAnswerInput(single as never, { type: "save", values: { "": " t " } }),
    ).toEqual({ ...ids, answer: { type: "save", secret: "t" } });
    expect(secretRequestAnswerInput(single as never, { type: "save", values: { "": " " } })).toBe(
      null,
    );
  });

  it("answers a fields request once every required field has a value, keyed by name", () => {
    expect(
      secretRequestAnswerInput(login as never, {
        type: "save",
        values: { email: "a@acme.dev ", password: "pw" },
      }),
    ).toEqual({
      ...ids,
      answer: { type: "save", values: { email: "a@acme.dev", password: "pw" } },
    });
    expect(
      secretRequestAnswerInput(login as never, { type: "save", values: { email: "a@acme.dev" } }),
    ).toBe(null);
    expect(
      secretRequestAnswerInput(login as never, {
        type: "save",
        values: { email: "a", password: "pw", host: "h:1" },
      })?.answer,
    ).toEqual({ type: "save", values: { email: "a", password: "pw", host: "h:1" } });
    // An unset field named like an Object.prototype member is empty, not that member.
    const named = { ...single, fields: [{ name: "constructor", label: "Key" }] } as const;
    expect(secretRequestAnswerInput(named as never, { type: "save", values: {} })).toBe(null);
  });
});

describe("secretRequestPrivacyNote", () => {
  it("does not promise to hide a value that the agent's commands can read", () => {
    expect(secretRequestPrivacyNote({})).toBe("Stored securely, never shown to the agent");
    expect(secretRequestPrivacyNote({ delivery: "file" })).not.toContain("never shown");
  });
});

describe("secretRequestLink", () => {
  it.each([
    [
      "Open this link and sign in: https://a.dev/x?s=1. Then paste the code.",
      "https://a.dev/x?s=1",
    ],
    ["Open https://[2001:db8::1]:8443/setup to continue.", "https://[2001:db8::1]:8443/setup"],
    [
      "Visit https://example.org/setup?scope[]=repo to continue.",
      "https://example.org/setup?scope[]=repo",
    ],
    [
      "Open [https://a.dev/x?scope[]=repo](https://a.dev/x?scope[]=repo) and sign in.",
      "https://a.dev/x?scope[]=repo",
    ],
    ["Sign in [here](https://a.dev/login?state=abc(def)).", "https://a.dev/login?state=abc(def)"],
    ["Open **https://a.dev/x?s=1** and sign in.", "https://a.dev/x?s=1"],
    ["**Sign in at https://a.dev/device**", "https://a.dev/device"],
    ["Open https://a.dev or https://b.dev.", undefined],
    ["Open https://a.dev (also written https://a.dev/).", "https://a.dev/"],
    ["Paste the code the CLI printed.", undefined],
  ])("finds the one link in a reason: %s", (reason, href) => {
    expect(secretRequestLink({ reason })?.href).toBe(href);
  });

  it("prefers the agent's url over a link in the reason", () => {
    expect(
      secretRequestLink({ url: "https://auth.acme.dev/a", reason: "See https://docs.acme.dev" })
        ?.host,
    ).toBe("auth.acme.dev");
  });
});

describe("secretRequestFailureMessage", () => {
  it("passes through server errors but hides anything that could echo the payload", () => {
    expect(
      secretRequestFailureMessage(new SecretRequestError({ reason: "already_answered" })),
    ).toBe("This secret request was already answered.");
    expect(secretRequestFailureMessage(new Error('Expected string, got "whsec_1"'))).toBe(
      "Could not answer the request. Try again.",
    );
    expect(secretRequestFailureMessage(undefined)).toBe("Could not answer the request. Try again.");
  });
});

describe("configuredSecretSources", () => {
  const onePassword = SecretProviderId.make("1password");
  const providers = {
    [onePassword]: {
      kind: SecretProviderKind.make("one_password"),
      label: "1Password",
      config: { account: "my" },
    },
    [SecretProviderId.make("later")]: {
      kind: SecretProviderKind.make("from_a_newer_build"),
      label: "Later",
      config: {},
    },
  };

  it("offers configured providers this build can read", () => {
    expect(configuredSecretSources(providers)).toMatchObject([
      { id: onePassword, label: "1Password" },
    ]);
    expect(configuredSecretSources({})).toEqual([]);
  });

  it("answers with a reference only in the provider's syntax", () => {
    const [source] = configuredSecretSources(providers);
    if (source === undefined) throw new Error("expected a source");
    const item = {
      id: TurnItemId.make("item-1"),
      threadId: ThreadId.make("thread-1"),
      label: "Deploy token",
    };
    expect(
      secretRequestAnswerInput(item, {
        type: "reference",
        source,
        reference: " op://vault/item/field ",
      })?.answer,
    ).toEqual({
      type: "reference",
      reference: { provider: onePassword, reference: "op://vault/item/field" },
    });
    expect(
      secretRequestAnswerInput(item, { type: "reference", source, reference: "vault/item" }),
    ).toBeNull();
    // A reference answers one value, never a card with fields.
    const fields = [{ name: "password", label: "Password" }];
    expect(
      secretRequestAnswerInput(
        { ...item, fields },
        { type: "reference", source, reference: "op://vault/item/field" },
      ),
    ).toBeNull();
  });
});

describe("saving an entry with a secret", () => {
  const url = "https://hub.test";
  const moved = "https://other.test";
  const reference = { provider: SecretProviderId.make("work"), reference: "op://Work/Hub/key" };
  const typed = "typed-fixture";
  const marker = "marker-fixture";
  it.each([
    {
      secret: marker,
      to: url,
      entered: "",
      value: marker,
      stored: true,
      leftBehind: false,
      refused: false,
    },
    {
      secret: marker,
      to: moved,
      entered: "",
      value: "",
      stored: false,
      leftBehind: true,
      refused: false,
    },
    {
      secret: marker,
      to: moved,
      entered: typed,
      value: typed,
      stored: false,
      leftBehind: true,
      refused: false,
    },
    {
      secret: reference,
      to: url,
      entered: reference,
      value: reference,
      stored: false,
      leftBehind: false,
      refused: false,
    },
    {
      secret: reference,
      to: moved,
      entered: reference,
      value: reference,
      stored: false,
      leftBehind: true,
      refused: true,
    },
  ])(
    "keeps a saved secret only for its own address: %#",
    ({ secret, to, entered, ...expected }) => {
      expect(secretForUrl({ url, secret }, to, entered)).toEqual(expected);
    },
  );

  it("keeps a reference that a form for several environments can't show", () => {
    const saved = { url, secret: reference };
    expect(secretForUrlOrSaved(saved, url, "").value).toEqual(reference);
    expect(secretForUrlOrSaved(saved, moved, "")).toMatchObject({ value: "", leftBehind: true });
  });
});

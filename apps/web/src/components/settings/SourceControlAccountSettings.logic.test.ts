import { describe, expect, it } from "vite-plus/test";
import { SourceControlProviderKind } from "@t3tools/contracts";

import {
  accountOverrides,
  accountRuleCandidates,
  groupHostAccounts,
  emptyHostAccountGroup,
  newOverrideAccount,
  nextAccountRules,
  nextHostAccountChoices,
  withSavedRuleHosts,
} from "./SourceControlAccountSettings.logic";

it("preserves GitHub spelling for candidates and normalized saved rules", () => {
  const provider = SourceControlProviderKind.make("github");
  const identity = {
    canonicalKey: "github.com/exampleorg/apigateway",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "https://github.com/ExampleOrg/ApiGateway.git",
    },
    provider,
    owner: "ExampleOrg",
    name: "ApiGateway",
  } as const;
  const identities = [identity, { ...identity, owner: "exampleorg" }];
  expect(accountRuleCandidates(provider, "github.com", identities, undefined)).toEqual({
    owners: ["ExampleOrg"],
    repositories: ["ExampleOrg/ApiGateway"],
  });
  const choice = { enabled: true, owners: { exampleorg: "work" } };
  expect(accountRuleCandidates(provider, "github.com", identities, choice).owners).toEqual([]);
  expect(accountOverrides(choice, provider, "github.com", identities)).toEqual([
    { kind: "owner", name: "ExampleOrg", account: "work" },
  ]);
});

describe("groupHostAccounts", () => {
  it("groups logins by host, keeping broken and environment logins out of the picker", () => {
    expect(
      groupHostAccounts([
        { host: "github.com", account: "personal", active: true, authenticated: true },
        { host: "github.com", account: "work", active: false, authenticated: true },
        { host: "github.com", account: "old", active: false, authenticated: false, error: "bad" },
        {
          host: "github.com",
          account: "bot",
          active: false,
          authenticated: true,
          environmentVariable: "GH_TOKEN",
        },
        { host: "ghe.acme.test", account: "jm", active: false, authenticated: true },
      ]),
    ).toEqual([
      {
        host: "github.com",
        activeAccount: "personal",
        selectable: ["personal", "work"],
        broken: [
          { host: "github.com", account: "old", active: false, authenticated: false, error: "bad" },
        ],
        environmentVariable: "GH_TOKEN",
      },
      {
        host: "ghe.acme.test",
        activeAccount: "jm",
        selectable: ["jm"],
        broken: [],
        environmentVariable: null,
      },
    ]);
  });
});

describe("nextHostAccountChoices", () => {
  it("pins an account, keeps other hosts, and drops a host back on the CLI defaults", () => {
    const other = { "ghe.acme.test": { enabled: false } };
    const pinned = nextHostAccountChoices(other, "github.com", { account: "work" });
    expect(pinned).toEqual({ ...other, "github.com": { enabled: true, account: "work" } });

    const disabled = nextHostAccountChoices(pinned, "github.com", { enabled: false });
    expect(disabled["github.com"]).toEqual({ enabled: false, account: "work" });

    expect(
      nextHostAccountChoices(disabled, "github.com", { enabled: true, account: null }),
    ).toEqual(other);
  });
});

describe("account rules", () => {
  it("keeps owner and repository rules through a host change, and drops the host once all go", () => {
    const owners = nextAccountRules(undefined, "Acme", "work");
    const repositories = nextAccountRules(undefined, "Acme/Handbook", "docs");
    const ruled = nextHostAccountChoices(
      nextHostAccountChoices({}, "github.com", { owners }),
      "github.com",
      { repositories },
    );
    const pinned = nextHostAccountChoices(ruled, "github.com", { account: "personal" });
    expect(pinned).toEqual({
      "github.com": {
        enabled: true,
        account: "personal",
        owners: { acme: "work" },
        repositories: { "acme/handbook": "docs" },
      },
    });

    const cleared = nextHostAccountChoices(pinned, "github.com", {
      account: null,
      owners: nextAccountRules(owners, "acme", null),
      repositories: nextAccountRules(repositories, "acme/handbook", null),
    });
    expect(cleared).toEqual({});
  });

  it("starts a new override on a login other than the one it reads as now", () => {
    const group = {
      ...emptyHostAccountGroup("github.com"),
      activeAccount: "personal",
      selectable: ["personal", "work"],
    };
    const choice = { enabled: true, owners: { acme: "work" } };
    expect(newOverrideAccount(group, choice, "owner", "other")).toBe("work");
    expect(newOverrideAccount(group, choice, "repository", "acme/web")).toBe("personal");
  });
});

describe("withSavedRuleHosts", () => {
  it("keeps a host gh no longer lists while it has rules, so they can be cleared", () => {
    const discovered = [{ ...emptyHostAccountGroup("github.com"), selectable: ["personal"] }];
    expect(
      withSavedRuleHosts(discovered, {
        "github.com": { enabled: true, owners: { acme: "work" } },
        "ghe.acme.test": { enabled: true, repositories: { "acme/web": "work" } },
        "ghe.other.test": { enabled: true, account: "pinned" },
      }).map((group) => group.host),
    ).toEqual(["github.com", "ghe.acme.test"]);
  });
});

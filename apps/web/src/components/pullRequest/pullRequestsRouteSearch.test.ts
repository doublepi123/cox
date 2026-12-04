import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";

import { Route as PullRequestsRoute } from "../../routes/_chat.pull-requests";

function matchedSearch(url: string) {
  const root = createRootRoute();
  const chat = createRoute({ getParentRoute: () => root, id: "_chat" });
  const pullRequests = createRoute({
    getParentRoute: () => chat,
    path: "pull-requests",
    validateSearch: PullRequestsRoute.options.validateSearch,
  });
  const router = createRouter({
    routeTree: root.addChildren([chat.addChildren([pullRequests])]),
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  // useSearch reads matched-route search, which can differ from URL search.
  return router.matchRoutes(router.latestLocation).at(-1)?.search as
    | Record<string, unknown>
    | undefined;
}

describe("pull requests route search", () => {
  it.each(["repository", "host", "selectedHost"])("drops a non-string %s", (key) => {
    expect(matchedSearch(`/pull-requests?${key}=123`)?.[key]).toBeUndefined();
    expect(matchedSearch(`/pull-requests?${key}=null`)?.[key]).toBeUndefined();
  });

  it("drops invalid filter, sort, number, selectedUrl, and id params instead of leaking raw search values", () => {
    const matched = matchedSearch(
      "/pull-requests?draft=bogus&review=bogus&checks=bogus&sort=bogus&number=abc&selectedUrl=123&host=%20&projectId=123&environmentId=true&selectedProjectId=%20&selectedEnvironmentId=456",
    );
    expect(matched).toMatchObject({
      involvement: "all",
      state: "open",
      draft: undefined,
      review: undefined,
      checks: undefined,
      sort: undefined,
      number: undefined,
      selectedUrl: undefined,
      host: undefined,
      projectId: undefined,
      environmentId: undefined,
      selectedProjectId: undefined,
      selectedEnvironmentId: undefined,
    });
  });

  it("keeps valid filters, ids, and the case of repository names", () => {
    expect(
      matchedSearch(
        "/pull-requests?draft=only&review=approved&checks=passing&sort=newest&number=42&repository=Owner%2FRepo&projectId=proj-1&environmentId=env-1&selectedProjectId=proj-2&selectedEnvironmentId=env-2",
      ),
    ).toMatchObject({
      draft: "only",
      review: "approved",
      checks: "passing",
      sort: "newest",
      number: 42,
      repository: "Owner/Repo",
      projectId: "proj-1",
      environmentId: "env-1",
      selectedProjectId: "proj-2",
      selectedEnvironmentId: "env-2",
    });
  });

  it("cuts a long author and label before an emoji the limit would split", () => {
    const author = "a".repeat(199);
    const label = "b".repeat(199);
    expect(
      matchedSearch(
        `/pull-requests?${new URLSearchParams({ author: `${author}😀`, labels: `${label}🐛` })}`,
      ),
    ).toMatchObject({ author, labels: [label] });
  });
  it("drops a q the URL parser turned into a number", () => {
    expect(matchedSearch("/pull-requests?q=4089")?.q).toBeUndefined();
    expect(matchedSearch("/pull-requests?q=true")?.q).toBeUndefined();
  });

  it.each(["author", "labels"])("drops a numeric %s from the matched route", (key) => {
    expect(matchedSearch(`/pull-requests?${key}=4089`)?.[key]).toBeUndefined();
  });

  it("keeps a q that is text, including quoted digits", () => {
    expect(matchedSearch("/pull-requests?q=fix")?.q).toBe("fix");
    expect(matchedSearch("/pull-requests?q=%224089%22")?.q).toBe("4089");
  });

  it("cuts a long search before an emoji the limit would split", () => {
    const kept = "a".repeat(199);
    const query = new URLSearchParams({ q: `${kept}😀 rest` });
    expect(matchedSearch(`/pull-requests?${query}`)?.q).toBe(kept);
  });
});

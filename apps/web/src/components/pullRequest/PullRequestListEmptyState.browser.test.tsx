import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { PullRequestListEmptyState } from "./PullRequestListEmptyState";

it.each([
  { searching: false, length: 47, emoji: "🚀" },
  { searching: true, length: 47, emoji: "🚀" },
  { searching: false, length: 46, emoji: "🇺🇸" },
  { searching: true, length: 46, emoji: "👨‍👩‍👧" },
])(
  "keeps $emoji whole in a truncated pull request query (searching: $searching)",
  async ({ searching, length, emoji }) => {
    const prefix = "a".repeat(length);
    await using screen = await render(
      <PullRequestListEmptyState
        query={prefix + emoji + "tail"}
        filtered={false}
        searching={searching}
        hasProjects
        canLoadMore={false}
        loadingMore={false}
        refreshing={false}
        onClearQuery={() => {}}
        onLoadMore={() => {}}
        onRefresh={() => {}}
      />,
    );
    expect(screen.container.textContent).toContain(`“${prefix}…”`);
  },
);

it("shows no space before the ellipsis of a truncated pull request query", async () => {
  const prefix = "a".repeat(46);
  await using screen = await render(
    <PullRequestListEmptyState
      query={prefix + " 🚀and the rest of the search"}
      filtered
      searching={false}
      hasProjects
      canLoadMore={false}
      loadingMore={false}
      refreshing={false}
      onClearQuery={() => {}}
      onLoadMore={() => {}}
      onRefresh={() => {}}
    />,
  );
  expect(screen.container.textContent).toContain(`“${prefix}…”`);
  expect(screen.container.textContent).not.toContain(`“${prefix} …”`);
});

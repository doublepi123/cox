import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ThreadId, type ProjectSearchEntriesResult } from "@t3tools/contracts";
import { AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const primaryEnvironmentId = EnvironmentId.make("primary");
const activeThreadRef = {
  environmentId: primaryEnvironmentId,
  threadId: ThreadId.make("thread-1"),
} as const;
const searches = vi.hoisted(() => ({
  results: new Map<string, unknown>(),
  requested: [] as string[],
}));

vi.mock(import("../../hooks/useActiveProjectTarget"), () => ({
  useActiveProjectTarget: () => ({
    environmentId: primaryEnvironmentId,
    cwd: "/repo",
    projectName: "demo-app",
    threadRef: activeThreadRef,
  }),
}));
vi.mock(import("../../state/filesystem"), async (original) => ({
  ...(await original()),
  useFilesystemReadAccess: () => ({ canReadFiles: true, isPending: false, error: null }),
}));
vi.mock(import("../../state/queries"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useProjectPathSearch: ((target: { query: string }) => {
      searches.requested.push(target.query);
      return (
        searches.results.get(target.query) ??
        searches.results.get(target.query.slice(0, -1)) ??
        searches.results.get("")
      );
    }) as unknown as typeof actual.useProjectPathSearch,
  };
});

import { render } from "../../../test/render";
import { useRightPanelStore } from "../../rightPanelStore";
import { ProjectFaviconPickerDialog } from "../settings/ProjectFaviconPickerDialog";
import { ProjectFilePicker } from "./ProjectFilePicker";
import { useProjectFilePickerQuery } from "./projectFilesQueryState";

function fileResults(...paths: ReadonlyArray<string>): ProjectSearchEntriesResult {
  return {
    entries: paths.map((path) => ({ path, kind: "file" as const })),
    truncated: false,
  };
}

function searchResult(
  entries: ProjectSearchEntriesResult["entries"],
  searchedQuery: string,
  isPending: boolean,
) {
  return {
    entries,
    error: null,
    isPending,
    searchedQuery,
    searchedTarget: { environmentId: primaryEnvironmentId, cwd: "/repo" },
  };
}

function Picker({ query }: { query: string }) {
  const { entries, matchedQuery } = useProjectFilePickerQuery(
    primaryEnvironmentId,
    "/repo",
    query,
    20,
  );
  const paths = entries.length === 0 ? "none" : entries.map((entry) => entry.path).join(",");
  return <span>{`${matchedQuery}:${paths}`}</span>;
}

function resetSearches() {
  searches.results.clear();
  searches.requested.length = 0;
  return AtomRegistry.make();
}

describe("project file picker search", () => {
  it("keeps prior rows visible while the refined search is pending", async () => {
    const registry = resetSearches();
    const previousEntries = fileResults("src/app.ts", "src/appView.tsx").entries;
    searches.results.set("app", searchResult(previousEntries, "app", false));
    searches.results.set("appv", searchResult(previousEntries, "app", true));
    searches.results.set(
      "appview",
      searchResult(fileResults("src/appView.tsx").entries, "appview", false),
    );
    const ui = (query: string) => (
      <RegistryContext.Provider value={registry}>
        <Picker query={query} />
      </RegistryContext.Provider>
    );
    await using screen = await render(ui("app"), { router: false });
    await expect.element(screen.getByText("app:src/app.ts,src/appView.tsx")).toBeInTheDocument();

    await screen.rerender(ui("appv"));
    await expect.element(screen.getByText("app:src/app.ts,src/appView.tsx")).toBeInTheDocument();

    await screen.rerender(ui("appview"));
    await expect.element(screen.getByText("appview:src/appView.tsx")).toBeInTheDocument();
  });

  it("ignores stale Enter/click while a narrower search loads and opens the highlighted result once it arrives", async () => {
    const registry = resetSearches();
    const allEntries = fileResults("src/alpha.ts", "src/beta.ts", "src/gamma.ts").entries;
    searches.results.set("", searchResult(allEntries, "", false));
    searches.results.set("d", searchResult(allEntries, "", true));
    searches.results.set(
      "delta",
      searchResult(fileResults("src/delta.ts").entries, "delta", false),
    );
    const setOpen = vi.fn();
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <ProjectFilePicker setOpen={setOpen} />
      </RegistryContext.Provider>,
      { router: false },
    );
    using openFile = vi
      .spyOn(useRightPanelStore.getState(), "openFile")
      .mockImplementation(() => {});

    await expect
      .element(screen.getByRole("option", { name: /alpha\.ts/ }))
      .toHaveAttribute("data-active", "true");
    const search = screen.getByPlaceholder("Search files…");
    await userEvent.type(search, "d");
    await expect.poll(() => searches.requested).toContain("d");
    await expect
      .element(screen.getByRole("option", { name: /alpha\.ts/ }))
      .toHaveAttribute("data-active", "true");

    await userEvent.type(search, "e");
    await vi.waitFor(() => expect(searches.requested).toContain("de"));

    await userEvent.keyboard("{Enter}");
    await screen.getByRole("option", { name: /alpha\.ts/ }).click();
    expect(openFile).not.toHaveBeenCalled();
    expect(setOpen).not.toHaveBeenCalled();

    await userEvent.type(search, "lta");
    await userEvent.keyboard("{ArrowDown}");
    await expect
      .element(screen.getByRole("option", { name: /delta\.ts/ }))
      .toHaveAttribute("data-active", "true");

    await userEvent.keyboard("{Enter}");
    expect(openFile).toHaveBeenCalledExactlyOnceWith(activeThreadRef, "src/delta.ts");
    expect(setOpen).toHaveBeenCalledWith(false);
  });

  it("selects a favicon result on Enter after the query changes the rows", async () => {
    const registry = resetSearches();
    const setOpen = vi.fn();
    const onSelect = vi.fn();
    searches.results.set(
      "",
      searchResult(fileResults("public/avatar.png", "public/banner.png").entries, "", false),
    );
    searches.results.set(
      "logo",
      searchResult(fileResults("public/logo.png").entries, "logo", false),
    );

    await using _screen = await render(
      <RegistryContext.Provider value={registry}>
        <ProjectFaviconPickerDialog
          cwd="/repo"
          environmentId={primaryEnvironmentId}
          onOpenChange={setOpen}
          onSelect={onSelect}
          open
          projectName="demo-app"
        />
      </RegistryContext.Provider>,
      { router: false },
    );

    const search = page.getByPlaceholder("Search image files…");
    await expect.element(search).toBeVisible();
    await userEvent.type(search, "logo");
    await expect.element(page.getByRole("option", { name: /logo/ })).toBeVisible();
    await userEvent.keyboard("{Enter}");
    expect(onSelect).toHaveBeenCalledWith("public/logo.png");
    expect(setOpen).toHaveBeenCalledWith(false);
  });
});

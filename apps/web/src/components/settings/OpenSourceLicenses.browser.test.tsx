import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render, stubGlobal } from "../../../test/render";
import { setLanguagePreference, translateCurrent } from "../../i18n";
import { AppRouteModal } from "../AppRouteModal";
import { OpenSourceLicensesPanel } from "./OpenSourceLicenses";

const entries = [
  {
    bundles: ["server"],
    kind: "package",
    license: "MIT",
    name: "server-package",
    noticeText: "MIT License",
    sourceUrl: null,
    version: "1.0.0",
  },
  {
    bundles: ["web"],
    kind: "package",
    license: "MIT",
    name: "web-package",
    noticeText: "MIT License",
    sourceUrl: null,
    version: "1.0.0",
  },
];

it("Esc in the license search closes it without closing Settings", async () => {
  const realFetch = globalThis.fetch.bind(globalThis);
  using _fetch = stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    (input instanceof Request ? input.url : String(input)).endsWith("/third-party-licenses.json")
      ? Promise.resolve(Response.json({ schemaVersion: 1, entries }))
      : realFetch(input, init),
  );
  await using _screen = await render(
    <AppRouteModal label="Settings">
      <OpenSourceLicensesPanel />
    </AppRouteModal>,
    { router: "/settings/open-source-licenses" },
  );
  const settings = page.getByRole("dialog", { name: "Settings" });
  const search = page.getByRole("searchbox", { name: "Search open-source licenses" });
  const openSearch = async () => {
    const button = page.getByRole("button", { name: "Search open-source licenses" });
    await expect.element(button).toBeVisible();
    (button.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(search).toHaveFocus();
  };
  await openSearch();
  await search.fill("react");

  await userEvent.keyboard("{Escape}");

  await expect.element(settings).toHaveAttribute("data-open");
  await expect.element(search).not.toBeInTheDocument();
  await expect.element(settings).toHaveFocus();

  await openSearch();
  await expect.element(search).toHaveValue("");
  await userEvent.keyboard("{Escape}");

  await expect.element(settings).toHaveAttribute("data-open");
  await expect.element(search).not.toBeInTheDocument();
  await expect.element(settings).toHaveFocus();

  await userEvent.keyboard("{Escape}");

  await expect.element(settings).not.toBeInTheDocument();
});

it("finds a license by the translated bundle label shown in its row", async () => {
  const realFetch = globalThis.fetch.bind(globalThis);
  using _fetch = stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    (input instanceof Request ? input.url : String(input)).endsWith("/third-party-licenses.json")
      ? Promise.resolve(Response.json({ schemaVersion: 1, entries }))
      : realFetch(input, init),
  );
  setLanguagePreference("zh");
  try {
    await using screen = await render(<OpenSourceLicensesPanel />, {
      router: "/settings/open-source-licenses",
    });
    await expect.element(screen.getByText("server-package")).toBeVisible();
    await expect.element(screen.getByText("web-package")).toBeVisible();
    await screen
      .getByRole("button", { name: translateCurrent("Search open-source licenses") })
      .click();
    await screen
      .getByRole("searchbox", { name: translateCurrent("Search open-source licenses") })
      .fill("服务器");
    await expect.element(screen.getByText("server-package")).toBeVisible();
    await expect.element(screen.getByText("web-package")).not.toBeInTheDocument();
    await expect.element(screen.getByText("MIT · 服务器")).toBeVisible();
  } finally {
    setLanguagePreference("system");
  }
});

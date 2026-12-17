import { wcagContrast } from "culori";
import { describe, expect, it } from "vite-plus/test";

import { ProviderDriverKind } from "@t3tools/contracts";

import "~/index.css";
import { render } from "../../../test/render";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

function setTheme(theme: "light" | "dark"): Disposable {
  const originallyDark = document.documentElement.classList.contains("dark");
  document.documentElement.classList.toggle("dark", theme === "dark");
  return {
    [Symbol.dispose]() {
      document.documentElement.classList.toggle("dark", originallyDark);
    },
  };
}

describe("ProviderInstanceIcon OMO logo", () => {
  it.each(["light", "dark"] as const)(
    "renders a local, high-contrast official vector at every icon size in %s mode",
    async (theme) => {
      using _theme = setTheme(theme);
      const sizes = [
        { name: "default", pixels: 20 },
        { name: "compact", pixels: 14, size: "compact" as const },
        { name: "small", pixels: 16, iconClassName: "size-4" },
        { name: "medium", pixels: 24, iconClassName: "size-6" },
        { name: "large-settings", pixels: 48, iconClassName: "size-12" },
      ];
      await using screen = await render(
        <div className="bg-background text-foreground">
          {sizes.map(({ name, iconClassName, size }) => (
            <div key={name} data-testid={name}>
              <ProviderInstanceIcon
                driverKind={ProviderDriverKind.make("omo")}
                displayName="OMO Native"
                size={size ?? "default"}
                iconClassName={iconClassName ?? ""}
              />
            </div>
          ))}
        </div>,
        { router: false },
      );

      for (const { name, pixels } of sizes) {
        const host = screen.getByTestId(name).element();
        const svg = host.querySelector<SVGSVGElement>('svg[data-provider-icon="omo"]')!;
        expect(svg).not.toBeNull();
        expect(svg.getAttribute("aria-hidden")).toBe("true");
        const bounds = svg.getBoundingClientRect();
        expect(bounds.width).toBe(pixels);
        expect(bounds.height).toBe(pixels);
        expect(host.querySelector("img, image, use")).toBeNull();
        expect(host.querySelector(".text-3xs")).toBeNull();
        expect(svg.querySelectorAll("path")).toHaveLength(2);

        const background = svg.querySelector("path")!;
        const mark = svg.querySelector<SVGPathElement>("g path")!;
        const fill = getComputedStyle(mark).fill;
        expect(fill).toBe(getComputedStyle(svg).color);
        expect(wcagContrast(fill, getComputedStyle(background).fill)).toBeGreaterThan(7);

        const markBounds = mark.getBBox();
        const transform = mark.getScreenCTM()!;
        for (const x of [markBounds.x, markBounds.x + markBounds.width]) {
          for (const y of [markBounds.y, markBounds.y + markBounds.height]) {
            const corner = new DOMPoint(x, y).matrixTransform(transform);
            expect(corner.x).toBeGreaterThanOrEqual(bounds.left);
            expect(corner.x).toBeLessThanOrEqual(bounds.right);
            expect(corner.y).toBeGreaterThanOrEqual(bounds.top);
            expect(corner.y).toBeLessThanOrEqual(bounds.bottom);
          }
        }
      }
    },
  );

  it("follows a theme change and keeps instance accents and badges without a monogram fallback", async () => {
    using _theme = setTheme("light");
    const icon = (
      <div className="bg-background text-foreground">
        <ProviderInstanceIcon
          driverKind={ProviderDriverKind.make("omo")}
          displayName="Work agent"
          accentColor="#2563eb"
          showBadge
          size="compact"
          iconClassName="size-6 text-foreground/80"
        />
      </div>
    );
    await using screen = await render(icon, { router: false });
    const svg = screen.container.querySelector<SVGSVGElement>('svg[data-provider-icon="omo"]')!;
    const mark = svg.querySelector("g path")!;
    const background = svg.querySelector("path")!;
    const lightFill = getComputedStyle(mark).fill;
    expect(svg.getBoundingClientRect().width).toBe(24);
    expect(
      screen.container.querySelector("[data-provider-accent-color]")?.getAttribute("style"),
    ).toContain("--provider-accent: #2563eb");
    await expect.element(screen.getByText("WA", { exact: true })).toBeVisible();

    document.documentElement.classList.add("dark");
    expect(getComputedStyle(mark).fill).not.toBe(lightFill);
    expect(getComputedStyle(mark).fill).toBe(getComputedStyle(svg).color);
    expect(
      wcagContrast(getComputedStyle(mark).fill, getComputedStyle(background).fill),
    ).toBeGreaterThan(7);

    await screen.rerender(
      <ProviderInstanceIcon
        driverKind={ProviderDriverKind.make("omo")}
        displayName="OMO Native"
        showBadge
        badgeContent="none"
        iconClassName="size-4"
      />,
    );
    expect(screen.container.querySelector('svg[data-provider-icon="omo"]')).not.toBeNull();
    expect(screen.container.textContent).not.toContain("ON");
    expect(screen.container.querySelector(".text-3xs")).toBeNull();
  });
});

it("centers a provider's fallback initials within its usage icon", async () => {
  await using screen = await render(
    <ProviderInstanceIcon
      driverKind={ProviderDriverKind.make("custom")}
      displayName="Example Agent"
      iconClassName="size-5"
    />,
  );
  const initials = screen.getByText("EA", { exact: true }).element();
  const range = document.createRange();
  range.selectNodeContents(initials);
  const icon = initials.getBoundingClientRect();
  const glyph = range.getBoundingClientRect();
  expect(icon.width).toBeGreaterThan(glyph.width);
  expect(Math.abs(icon.x + icon.width / 2 - glyph.x - glyph.width / 2)).toBeLessThan(1);
  expect(Math.abs(icon.y + icon.height / 2 - glyph.y - glyph.height / 2)).toBeLessThan(2);
});

it.each([
  { name: "default", size: "default" as const, fontSize: 10 },
  { name: "compact", size: "compact" as const, fontSize: 9 },
])("keeps $name account initials at a readable size", async ({ size, fontSize }) => {
  await using screen = await render(
    <ProviderInstanceIcon
      driverKind={ProviderDriverKind.make("codex")}
      displayName="Work Account"
      accentColor="#2563eb"
      showBadge
      size={size}
      iconClassName="size-4"
    />,
    { router: false },
  );
  const tab = screen.getByText("WA", { exact: true }).element();
  expect(Number.parseFloat(getComputedStyle(tab).fontSize)).toBe(fontSize);
});

it("sets a compact account tab beside the logo instead of over it", async () => {
  await using screen = await render(
    <span className="inline-flex">
      <ProviderInstanceIcon
        driverKind={ProviderDriverKind.make("codex")}
        displayName="Work Account"
        accentColor="#2563eb"
        showBadge
        size="compact"
        className="h-4"
        iconClassName="size-4"
      />
    </span>,
    { router: false },
  );
  const tab = screen.getByText("WA", { exact: true }).element();
  const host = tab.parentElement!;
  const logo = host.querySelector("svg")!.getBoundingClientRect();
  const tabBounds = tab.getBoundingClientRect();
  expect(logo.right - tabBounds.left).toBeLessThanOrEqual(4.5);
  expect(host.getBoundingClientRect().right).toBeGreaterThanOrEqual(tabBounds.right - 0.5);
});

it("gives an account tab without an accent a lighter chip in light mode than in dark mode", async () => {
  const chip = async (theme: "light" | "dark") => {
    using _theme = setTheme(theme);
    await using screen = await render(
      <div className="bg-background text-foreground">
        <ProviderInstanceIcon
          driverKind={ProviderDriverKind.make("codex")}
          displayName="Work Account"
          showBadge
          size="compact"
          iconClassName="size-4"
        />
      </div>,
      { router: false },
    );
    const tab = screen.getByText("WA", { exact: true }).element();
    return {
      tab: getComputedStyle(tab).backgroundColor,
      surface: getComputedStyle(tab.closest(".bg-background")!).backgroundColor,
    };
  };
  const light = await chip("light");
  const dark = await chip("dark");
  expect(wcagContrast(light.tab, light.surface)).toBeLessThan(1.3);
  expect(wcagContrast(dark.tab, dark.surface)).toBeGreaterThan(1.3);
});

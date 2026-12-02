import { ProviderDriverKind } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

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

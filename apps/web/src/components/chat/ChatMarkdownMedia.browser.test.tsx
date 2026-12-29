import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { markdownTree } from "~/markdown/wordsHast";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import {
  ChatMarkdownAssetImage,
  ChatMarkdownImageFallback,
  markdownImageCopy,
} from "./ChatMarkdownMedia";

import { toastManager } from "../ui/toast";

// Every evaluation of the URL query is one mint: the first read, then one per refresh.
const assetQuery = vi.hoisted(() => ({ mints: 0 }));
vi.mock(import("~/state/assets"), async (original) => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const createUrl = Atom.family((_key: string) =>
    Atom.make(() => {
      assetQuery.mints += 1;
      return AsyncResult.success({
        relativeUrl:
          "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
        expiresAt: Number.MAX_SAFE_INTEGER,
      });
    }).pipe(Atom.keepAlive),
  );
  const actual = await original();
  return {
    ...actual,
    assetEnvironment: {
      ...actual.assetEnvironment,
      createUrl: (target: { readonly input: unknown }) => createUrl(JSON.stringify(target.input)),
    },
  };
});
vi.mock(import("~/state/session"), async (original) => {
  const { Option } = await import("effect");
  const { PrimaryConnectionTarget } = await import("@t3tools/client-runtime/connection");
  const { EnvironmentId } = await import("@t3tools/contracts");
  const target = new PrimaryConnectionTarget({
    environmentId: EnvironmentId.make("environment-1"),
    label: "Local",
    httpBaseUrl: "http://localhost:1",
    wsBaseUrl: "ws://localhost:1",
  });
  const prepared: PreparedConnection = {
    environmentId: target.environmentId,
    label: target.label,
    httpBaseUrl: target.httpBaseUrl,
    socketUrl: target.wsBaseUrl,
    httpAuthorization: null,
    target,
  };
  return {
    ...(await original()),
    usePreparedConnection: () => Option.some(prepared),
    readPreparedConnection: () => prepared,
  };
});
vi.mock(import("~/state/filesystem"), async (original) => ({
  ...(await original()),
  useFilesystemReadAccess: () => ({ canReadFiles: true, isPending: false, error: null }),
}));

describe("ChatMarkdownAssetImage", () => {
  it("does not re-mint an unchanged workspace image's URL on remount", async () => {
    assetQuery.mints = 0;
    const image = (
      <ChatMarkdownAssetImage
        environmentId={EnvironmentId.make("environment-1")}
        resource={{
          _tag: "workspace-file",
          threadId: ThreadId.make("thread-1"),
          path: "docs/diagram.png",
        }}
        alt="diagram"
        workspaceMutationId="mutation-1"
      />
    );

    {
      await using screen = await render(image);
      await expect.element(screen.getByRole("img", { name: "diagram" })).toBeInTheDocument();
    }
    // The first mount at a known revision re-mints the cached URL once.
    expect(assetQuery.mints).toBe(2);

    await using screen = await render(<ChatMarkdownAssetImage {...image.props} />);
    await expect.element(screen.getByRole("img", { name: "diagram" })).toBeInTheDocument();
    expect(assetQuery.mints).toBe(2);
  });
});

describe("markdownImageCopy", () => {
  it("copies an image whose path has a space as Markdown that is still that image", () => {
    // Raw HTML <img> and <picture> sources reach the copy with the space unencoded.
    const copied = markdownImageCopy("Shot", "/work/my shot.png", undefined);
    const [block] = markdownTree(copied).children;
    const images =
      block?.type === "element" && block.tagName === "p"
        ? block.children.filter((node) => node.type === "element" && node.tagName === "img")
        : [];
    expect(
      images.map((image) => image.type === "element" && decodeURI(String(image.properties.src))),
    ).toEqual(["/work/my shot.png"]);
  });
});

describe("ChatMarkdownImageFallback", () => {
  it("offers a working save button for an unavailable image with an asset", async () => {
    using toast = vi.spyOn(toastManager, "add");
    const names: string[] = [];
    using _click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download);
    });

    await using screen = await render(
      <ChatMarkdownImageFallback
        alt="chart"
        copyMarkdown="![chart](chart.png)"
        detail="detail"
        actionsSource={{
          kind: "image",
          name: "chart.png",
          src: null,
          asset: {
            environmentId: EnvironmentId.make("environment-1"),
            resource: {
              _tag: "attachment",
              attachmentId: "chart",
              fileName: "chart.png",
              mimeType: "image/png",
              disposition: "attachment",
            },
          },
        }}
      />,
    );

    await expect.element(screen.getByRole("button", { name: "Save chart" })).toBeInTheDocument();
    await screen.getByRole("button", { name: "Save chart" }).click();
    await expect.poll(() => names).toEqual(["chart.png"]);
    expect(toast).not.toHaveBeenCalled();
  });

  it("keeps the fallback inert when the media has no source to save", async () => {
    await using screen = await render(
      <ChatMarkdownImageFallback alt="chart" copyMarkdown="![chart](chart.png)" />,
    );

    await expect.element(screen.getByText("Image unavailable · chart")).toBeInTheDocument();
    expect(screen.container.querySelector("button[aria-label^='Save']")).toBeNull();
  });
});

import { describe, expect, it, vi } from "vite-plus/test";
import { downloadPackagingAsset } from "./package-download.ts";

const url = "https://example.test/pinned-archive";

describe("desktop packaging downloads", () => {
  it("retries a transport failure and a temporary HTTP response", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("temporary network failure"))
      .mockResolvedValueOnce(new Response("busy", { status: 503 }))
      .mockResolvedValueOnce(new Response("archive"));
    const wait = vi.fn(async () => undefined);
    expect(await downloadPackagingAsset(url, fetcher, wait)).toEqual(Buffer.from("archive"));
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(wait.mock.calls).toEqual([[1_000], [2_000]]);
  });

  it("retries a failed response body before returning the complete bytes", async () => {
    const failed = new Response("partial");
    vi.spyOn(failed, "arrayBuffer").mockRejectedValueOnce(new TypeError("stream ended"));
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(new Response("complete"));
    const wait = vi.fn(async () => undefined);
    expect(await downloadPackagingAsset(url, fetcher, wait)).toEqual(Buffer.from("complete"));
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("does not retry permanent 404/403 results", async () => {
    for (const status of [404, 403]) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("", { status }));
      const wait = vi.fn(async () => undefined);
      await expect(downloadPackagingAsset(url, fetcher, wait)).rejects.toThrow(
        `Download failed (${status})`,
      );
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(wait).not.toHaveBeenCalled();
    }
  });

  it("fails closed after three rate-limit responses", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response("busy", { status: 429 }));
    const wait = vi.fn(async () => undefined);
    await expect(downloadPackagingAsset(url, fetcher, wait)).rejects.toThrow(
      "Download failed (429)",
    );
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(wait).toHaveBeenCalledTimes(2);
  });
});

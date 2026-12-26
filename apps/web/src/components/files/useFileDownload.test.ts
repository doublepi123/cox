import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { useFileDownload } from "./useFileDownload";
import { useFileCopy } from "./useFileCopy";

const state = vi.hoisted(() => ({
  canRead: true,
  createUrl: vi.fn(async () => ({
    _tag: "Success",
    value: { relativeUrl: "/api/assets/t/a.zip" },
  })),
  download: vi.fn(async () => {}),
}));

vi.mock("~/i18n", () => ({
  useTranslation: () => ({ t: (text: string) => text }),
  translateCurrent: (text: string) => text,
}));
vi.mock("~/state/clientHostEnvironment", () => ({ useIsClientHostEnvironment: () => false }));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => state.canRead,
  readPreparedConnection: () => ({ httpBaseUrl: "https://host.example/" }) as never,
}));
vi.mock("~/state/use-atom-query-runner", () => ({ useAtomQueryRunner: () => state.createUrl }));
vi.mock("../media/mediaContent", () => ({ downloadMedia: state.download }));

const environmentId = EnvironmentId.make("env");

it("hands an attachment URL to the local desktop only with file access", async () => {
  const copyFile = vi.fn(async () => true);
  state.canRead = true;
  try {
    vi.stubGlobal("window", {});
    expect(useFileCopy(environmentId)).toBeNull();
    vi.stubGlobal("window", { coxDesktop: { copyFile } });
    await useFileCopy(environmentId)!("/repo", Promise.resolve("/repo/dist/a.zip"));
    expect(copyFile).toHaveBeenCalledWith("https://host.example/api/assets/t/a.zip");
    state.canRead = false;
    expect(useFileCopy(environmentId)).toBeNull();
  } finally {
    state.canRead = true;
    vi.unstubAllGlobals();
  }
});

it("saves the host file through an attachment asset URL, and only with file access", async () => {
  useFileDownload(environmentId)!("/repo", Promise.resolve("/repo/dist/a.zip"));
  await vi.waitFor(() => expect(state.download).toHaveBeenCalledOnce());
  expect(state.download).toHaveBeenCalledWith("https://host.example/api/assets/t/a.zip", "a.zip");
  expect(state.createUrl).toHaveBeenCalledWith({
    environmentId,
    input: {
      resource: {
        _tag: "draft-workspace-file",
        cwd: "/repo",
        path: "/repo/dist/a.zip",
        disposition: "attachment",
      },
    },
  });
  state.canRead = false;
  expect(useFileDownload(environmentId)).toBeNull();
});

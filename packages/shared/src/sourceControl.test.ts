import { describe, expect, it } from "vite-plus/test";

import { isSshRemoteUrl, userlessScpRemoteHost } from "./sourceControl.ts";

describe("userlessScpRemoteHost", () => {
  it("accepts an internal hyphen but rejects a leading hyphen", () => {
    expect(userlessScpRemoteHost("build-box:team/repo.git")).toBe("build-box");
    expect(userlessScpRemoteHost("-buildbox:team/repo.git")).toBeNull();
    expect(isSshRemoteUrl("-buildbox:team/repo.git")).toBe(false);
  });
});

describe("isSshRemoteUrl", () => {
  it.each([
    ["gitserver:repo.git", true],
    ["buildbox:/srv//git/repo.git", true],
    ["buildbox:/srv/git/repo.git//", true],
    ["gitserver:team/repo.git", true],
    ["ssh.dev.azure.com:v3/Org/My Project/My Repo", true],
    ["gitserver:/srv/git/repo.git", true],
    ["git@gitserver:repo.git", true],
    ["alice+ci@github.com:owner/repo.git", true],
    ["-oProxyCommand=x@github.com:owner/repo.git", false],
    ["@github.com:owner/repo.git", false],
    [".\\dir@github.com:owner/repo", false],
    ["ssh://gitserver/srv/git/repo.git", true],
    ["C:repo.git", false],
    ["C:\\repos\\repo.git", false],
    ["ssh.dev.azure.com :v3/Org/MyProject/MyRepo", false],
    ["hg::owner/repo", false],
    ["https://github.com/owner/repo.git", false],
    ["./team:group/repo", false],
  ] as const)("classifies %s as SSH: %s", (remote, expected) => {
    expect(isSshRemoteUrl(remote)).toBe(expected);
  });
});

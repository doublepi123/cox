import { strict as assert } from "node:assert";
import { it, vi } from "vite-plus/test";
import { ompNativeEnvironment, ompRawCommand } from "./ompNativeTestkit.ts";

it("runs the Windows npm CLI with Bun without shell-parsing RPC arguments", () => {
  const bun = String.raw`C:\Program Files\bun\bun.exe`;
  const launcher = String.raw`C:\OMP Test\node_modules\.bin\omp.cmd`;
  const args = ["--mode", "rpc", "--config", String.raw`C:\Test Home\A & B\config.yml`];
  assert.deepEqual(ompRawCommand(launcher, args, bun), {
    command: bun,
    args: [String.raw`C:\OMP Test\node_modules\@oh-my-pi\pi-coding-agent\dist\cli.js`, ...args],
  });
  assert.throws(() => ompRawCommand(launcher, args), /requires Bun/);
});

it("executes the musl standalone directly, without a Bun or npm dependency", () => {
  assert.deepEqual(ompRawCommand("/usr/local/bin/omp", ["--version"]), {
    command: "/usr/local/bin/omp",
    args: ["--version"],
  });
});

it("isolates agent data and temp files without forwarding provider or CI credentials", () => {
  vi.stubEnv("OPENAI_API_KEY", "fixture-only");
  vi.stubEnv("GITHUB_TOKEN", "fixture-only");
  vi.stubEnv("SystemRoot", String.raw`C:\Windows`);
  try {
    const home = "fixture/home";
    const env = ompNativeEnvironment(home, "fixture/home/agent");
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.GITHUB_TOKEN, undefined);
    assert.equal(env.SystemRoot, String.raw`C:\Windows`);
    for (const key of ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "TMPDIR"]) {
      assert.equal(env[key], home);
    }
    assert.equal(env.PI_CODING_AGENT_DIR, "fixture/home/agent");
    assert.equal(env.PI_CONFIG_DIR, undefined);
  } finally {
    vi.unstubAllEnvs();
  }
});

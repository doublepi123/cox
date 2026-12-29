// @effect-diagnostics nodeBuiltinImport:off - Reads the committed third-party notice file.

import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { assert, describe, it } from "@effect/vitest";

const pluginRoot = NodePath.resolve(import.meta.dirname, "..");

describe("oxlint plugin third-party notices", () => {
  it("publishes enfect's MIT grant, source URL and pinned commit", async () => {
    const notices = await NodeFSP.readFile(
      NodePath.join(pluginRoot, "THIRD_PARTY_NOTICES.md"),
      "utf8",
    );
    assert.include(notices, "https://github.com/mpsuesser/enfect");
    assert.include(notices, "bda449f0fd051fb977378e3bdf617319fb7abcb8");
    assert.include(notices, "rule and license verification");
    assert.include(notices, "not the revision of the original adaptation");
    assert.include(notices, "## enfect");
    assert.include(notices, "Copyright (c) 2026 Marc Suesser");
    assert.include(notices, "Permission is hereby granted, free of charge");
    assert.include(notices, 'THE SOFTWARE IS PROVIDED "AS IS"');
  });

  it("retains the anti-slop grant and treats cevr as historical only", async () => {
    const notices = await NodeFSP.readFile(
      NodePath.join(pluginRoot, "THIRD_PARTY_NOTICES.md"),
      "utf8",
    );
    assert.include(notices, "Copyright (c) 2026 Dillon Mulroy");
    assert.include(notices, "## anti-slop");
    assert.include(notices, "historical retry implementation");
  });

  it("attributes the local redacted-config rule to enfect", async () => {
    const rule = await NodeFSP.readFile(
      NodePath.join(pluginRoot, "rules", "prefer-redacted-config.ts"),
      "utf8",
    );
    assert.include(rule, "mpsuesser/enfect");
    assert.include(rule, "MIT");
  });
});

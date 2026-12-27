#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { runTests } from "./lib/port-test-cli.mjs";

process.exitCode = await runTests(
  realpathSync(new URL("..", import.meta.url)),
  process.argv.slice(2),
);

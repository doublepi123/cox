import { expect, it } from "vite-plus/test";
import { projectScriptTerminalInput } from "./projectScripts.ts";

it("ends every line of a project action with the carriage return Enter sends", () => {
  expect(projectScriptTerminalInput("pnpm dev")).toBe(" pnpm dev\r");
  expect(projectScriptTerminalInput("pnpm install\npnpm dev")).toBe(" pnpm install\rpnpm dev\r");
  expect(projectScriptTerminalInput("pnpm install\r\npnpm dev")).toBe(" pnpm install\rpnpm dev\r");
});

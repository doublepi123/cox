import {
  ProjectId,
  suggestMcpServerName,
  type AgentMcpServer,
  type McpServerConfig,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  hasToolsSettings,
  isAgentMcpServerInT3,
  mcpServerNote,
  projectMcpServerConfigs,
} from "./toolsSettings.logic";

const transport = { type: "http", url: "https://tracker.example/mcp", headers: [] } as const;
const agentServer = (name: string): AgentMcpServer => ({
  name,
  transport,
  valuesToEnter: [],
  dropped: [],
  sources: [],
});
const saved: McpServerConfig = { enabled: true, transport };

describe("isAgentMcpServerInT3", () => {
  it("recognizes the numbered name an import picks for a long or reserved name", () => {
    for (const [name, taken] of [
      ["a".repeat(60), new Set(["a".repeat(48)])],
      ["t3-code", new Set(["t3-code-2"])],
    ] as const) {
      const server = agentServer(name);
      const imported = suggestMcpServerName(name, taken);
      expect(isAgentMcpServerInT3(server, { [imported]: saved })).toBe(true);
      expect(
        isAgentMcpServerInT3(server, {
          [imported]: { ...saved, transport: { ...transport, url: "https://other.example/mcp" } },
        }),
      ).toBe(false);
    }
  });
});

describe("mcpServerNote", () => {
  it("carries the untrusted-certificate reason on an unreachable server", () => {
    expect(
      mcpServerNote(
        {
          name: "private",
          summary: "https://private.example/mcp",
          signIn: "unreachable",
          unreachableReason: "untrusted-certificate",
        },
        saved,
      ),
    ).toEqual({
      kind: "unreachable",
      tone: "error",
      unreachableReason: "untrusted-certificate",
    });
  });
});

describe("projectMcpServerConfigs", () => {
  it("lists a project's own servers, not its switches on the environment's", () => {
    const projectId = ProjectId.make("project-a");
    expect(
      projectMcpServerConfigs(
        {
          projectSettingsOverrides: {
            [projectId]: { mcpServers: { own: saved, inherited: { enabled: false } } },
          },
        },
        projectId,
      ),
    ).toEqual({ own: saved });
    expect(projectMcpServerConfigs(null, projectId)).toEqual({});
  });
});

describe("hasToolsSettings", () => {
  it("is true for any gateway, agent override or configured server", () => {
    expect(
      hasToolsSettings({ mcpGatewayEnabled: false, disabledAgentMcpServers: [], mcpServers: {} }),
    ).toBe(false);
    expect(
      hasToolsSettings({ mcpGatewayEnabled: true, disabledAgentMcpServers: [], mcpServers: {} }),
    ).toBe(true);
    expect(
      hasToolsSettings({
        mcpGatewayEnabled: false,
        disabledAgentMcpServers: ["x"],
        mcpServers: {},
      }),
    ).toBe(true);
    expect(
      hasToolsSettings({
        mcpGatewayEnabled: false,
        disabledAgentMcpServers: [],
        mcpServers: { x: saved },
      }),
    ).toBe(true);
  });
});

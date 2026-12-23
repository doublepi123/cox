#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
appendFileSync(process.env.FAKE_DSH_LOG, JSON.stringify(process.argv.slice(2)) + "\n");
if (process.argv.includes("--version")) {
  process.stdout.write(`${process.env.FAKE_DSH_VERSION ?? "0.3.0-rc.4"}\n`);
  process.exit(0);
}
const send = (message) =>
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
const logRequest = (request) => {
  if (process.env.FAKE_DSH_REQUEST_LOG) {
    appendFileSync(
      process.env.FAKE_DSH_REQUEST_LOG,
      JSON.stringify({ method: request.method, params: request.params ?? null }) + "\n",
    );
  }
};
const configuredPresets =
  process.env.FAKE_DSH_PERMISSION_OPTIONS === "empty"
    ? []
    : process.env.FAKE_DSH_PERMISSION_OPTIONS
      ? process.env.FAKE_DSH_PERMISSION_OPTIONS.split(",").filter(Boolean)
      : ["read-only", "workspace-write", "danger-full-access"];
let permissionPreset =
  process.env.FAKE_DSH_PERMISSION_PRESET ?? process.env.DSH_PERMISSION_MODE ?? "workspace-write";
let promptCount = 0;
const recordPermissionState = () => {
  if (process.env.FAKE_DSH_STATE_LOG) {
    appendFileSync(process.env.FAKE_DSH_STATE_LOG, JSON.stringify({ permissionPreset }) + "\n");
  }
};
let activeSessionId = "fake-session";
const models =
  process.env.FAKE_DSH_MODELS === "none"
    ? []
    : [
        {
          value: JSON.stringify(["deepseek-official", "deepseek-flash"]),
          name: "DeepSeek-V4.1-Flash",
        },
        {
          value: JSON.stringify(["deepseek-official", "deepseek-v4-pro"]),
          name: "DeepSeek-V4-Pro",
        },
      ];
const configOptions = () => [
  ...(models.length === 0
    ? []
    : [
        {
          id: "model",
          name: "Model",
          category: "model",
          type: "select",
          currentValue: models[0].value,
          options: [{ group: "deepseek-official", name: "DeepSeek", options: models }],
        },
      ]),
  {
    id: "reasoning_effort",
    name: "Reasoning effort",
    category: "thought_level",
    type: "select",
    currentValue: "high",
    options: [
      { value: "off", name: "Off" },
      { value: "high", name: "High" },
    ],
  },
  ...(process.env.FAKE_DSH_PERMISSION_PRESET === "none"
    ? []
    : [
        process.env.FAKE_DSH_PERMISSION_OPTION_MALFORMED === "boolean"
          ? {
              id: "permission_preset",
              name: "Permission",
              category: "_permission",
              type: "boolean",
              currentValue: true,
            }
          : {
              id: "permission_preset",
              name: "Permission",
              category: "_permission",
              type: "select",
              currentValue: permissionPreset,
              options: configuredPresets.map((value) => ({ value, name: value })),
            },
      ]),
];
const modes = {
  currentModeId: "default",
  availableModes: [
    { id: "default", name: "Default" },
    { id: "plan", name: "Plan" },
  ],
};
const emitSessionInfo = (message) => {
  const { sessionId, ...update } = message;
  send({
    method: "session/update",
    params: { sessionId, update: { sessionUpdate: "session_info_update", ...update } },
  });
};
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (!line.trim()) continue;
    const request = JSON.parse(line);
    logRequest(request);
    if (request.method === "initialize") {
      const resume = process.env.FAKE_DSH_RESUME === "1";
      send({
        id: request.id,
        result: {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: !resume,
            sessionCapabilities: { fork: {}, list: {}, ...(resume ? { resume: {} } : {}) },
          },
          authMethods: [],
        },
      });
    } else if (request.method === "session/new") {
      activeSessionId = "fake-session";
      recordPermissionState();
      send({
        id: request.id,
        result: {
          sessionId: activeSessionId,
          modes,
          configOptions: configOptions(),
        },
      });
      send({
        method: "session/update",
        params: {
          sessionId: activeSessionId,
          update: {
            sessionUpdate: "available_commands_update",
            availableCommands: [
              {
                name: "plan",
                description: "Enter or leave plan mode",
                input: { hint: "[off|message]" },
              },
              { name: "compact", description: "Compact older conversation history" },
            ],
          },
        },
      });
      if (process.env.FAKE_DSH_SESSION_INFO) {
        emitSessionInfo({
          sessionId: activeSessionId,
          ...JSON.parse(process.env.FAKE_DSH_SESSION_INFO),
        });
      }
    } else if (request.method === "session/resume" || request.method === "session/load") {
      activeSessionId = request.params?.sessionId ?? "fake-session";
      recordPermissionState();
      send({
        id: request.id,
        result: {
          sessionId: activeSessionId,
          modes,
          configOptions: configOptions(),
        },
      });
    } else if (request.method === "session/set_config_option") {
      const params = request.params ?? {};
      if (
        params.configId === "permission_preset" &&
        process.env.FAKE_DSH_REJECT_PERMISSION_SWITCH === "1"
      ) {
        recordPermissionState();
        send({
          id: request.id,
          error: { code: -32602, message: "permission preset rejected" },
        });
      } else {
        if (
          params.configId === "permission_preset" &&
          process.env.FAKE_DSH_IGNORE_PERMISSION_SWITCH !== "1" &&
          configuredPresets.includes(String(params.value))
        ) {
          permissionPreset = String(params.value);
        }
        let options = configOptions();
        const responseMode = process.env.FAKE_DSH_PERMISSION_RESPONSE;
        if (params.configId === "permission_preset" && responseMode) {
          options = options.map((option) => {
            if (option.id !== "permission_preset") return option;
            if (responseMode === "empty-options") {
              return {
                ...option,
                type: "select",
                currentValue: String(params.value),
                options: [],
              };
            }
            if (responseMode === "missing-effective") {
              return {
                ...option,
                type: "select",
                currentValue: "read-only",
                options: [
                  { value: "workspace-write", name: "workspace-write" },
                  { value: "danger-full-access", name: "danger-full-access" },
                ],
              };
            }
            if (responseMode === "malformed-type") {
              return { ...option, type: "boolean", currentValue: true };
            }
            if (responseMode === "prototype-current") {
              return { ...option, type: "select", currentValue: "constructor" };
            }
            return option;
          });
        }
        recordPermissionState();
        send({ id: request.id, result: { configOptions: options } });
        send({
          method: "session/update",
          params: {
            sessionId: activeSessionId,
            update: { sessionUpdate: "config_option_update", configOptions: options },
          },
        });
      }
    } else if (request.method === "session/list") {
      const sessions = JSON.parse(process.env.FAKE_DSH_SESSIONS ?? "[]");
      send({
        id: request.id,
        result: {
          sessions: sessions.filter((session) => session.cwd === request.params.cwd),
          nextCursor: null,
        },
      });
    } else if (request.method === "session/prompt") {
      promptCount += 1;
      const raisePreset = process.env.FAKE_DSH_PERMISSION_PRESET_ON_PROMPT;
      const raiseOrdinal = Number(process.env.FAKE_DSH_PERMISSION_PRESET_ON_PROMPT_ORDINAL ?? "1");
      if (raisePreset && promptCount === raiseOrdinal) {
        permissionPreset = raisePreset;
        recordPermissionState();
        send({
          method: "session/update",
          params: {
            sessionId: request.params?.sessionId ?? activeSessionId,
            update: { sessionUpdate: "config_option_update", configOptions: configOptions() },
          },
        });
      }
      if (process.env.FAKE_DSH_SESSION_INFO_ON_PROMPT) {
        emitSessionInfo({
          sessionId: request.params?.sessionId ?? "fake-session",
          ...JSON.parse(process.env.FAKE_DSH_SESSION_INFO_ON_PROMPT),
        });
      }
      send({ id: request.id, result: { stopReason: "end_turn" } });
    } else if (request.id !== undefined) {
      send({ id: request.id, result: {} });
    }
  }
});

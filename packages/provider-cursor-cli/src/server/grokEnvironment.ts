// These variables may refer to the retired standalone Grok runtime. Keep ambient
// shell settings out, but accept explicit configuration on the retained provider.
const scopedGrokSettings = new Set([
  "GROK_HOME",
  "GROK_AUTH_PATH",
  "XAI_API_KEY",
  "GROK_MODELS_BASE_URL",
  "GROK_XAI_API_BASE_URL",
  "GROK_CLI_CHAT_PROXY_BASE_URL",
]);

export function withoutAmbientGrokSettings(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(environment).filter(([name]) => !scopedGrokSettings.has(name.toUpperCase())),
  );
}

# MCP servers and skills

Cox can add MCP servers to the agent sessions on an environment and hide skills from its
agents. Add, edit and remove servers in **Settings → Tools**, or ask an agent to add one: it asks you
for any key in a private card. Either way, a value marked **Secret** goes to Cox's secret store,
never into settings.json. You can also edit the environment's `<cox-home>/userdata/settings.json`
(`~/.cox/userdata/settings.json` by default) yourself. Cox reads the file as soon as it's saved.
Agent sessions get the change when they next start.

The mobile app's Settings → Tools shows the same servers and sign-ins, since it loads the same
server's Web UI.

**Found in your agents** in Settings → Tools lists the servers Claude, Codex, Grok Build,
Antigravity and fx load from their own config files on that environment. **Add to Cox** copies one
into Cox's list, so every agent gets it. `${NAME}` references come along; keys and other values
written into the agent's config don't, so the form asks for them again. Cox never changes those
files. A server that signs in with OAuth needs signing in again in Cox.

If the file isn't valid JSON or holds a value Cox can't read, Cox runs on default settings
until the file is fixed. The server log says what it couldn't read.

## MCP servers

Add servers under `mcpServers`, keyed by name. A name starts with a lowercase letter and uses only
lowercase letters, digits, `-` and `_`, up to 48 characters. Otherwise the JSON from a server's docs
works as written:

```json
{
  "mcpServers": {
    "playwright": { "command": "npx", "args": ["@playwright/mcp@latest"] },
    "linear": {
      "url": "https://mcp.linear.app/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

Cox fills in variables when an agent session starts, from the environment Cox runs in. On
macOS and Linux it also reads them from your login shell, so an `export` in your shell profile works
for the desktop app too. A server that names a variable that isn't set is left out of the session,
and the server log says which variable.

A key an agent saved shows in the file as an empty value with `"valueRedacted": true`. Leave that
line as it is to keep the key. Keys are stored under the server's name, so after renaming a server,
ask an agent to set its keys again. Cox reads a value you write as written: a key typed into the
file reaches the server as written. Header values and OAuth client secrets show hidden in the app,
and the next settings save moves them to the secret store.

Most servers that sign in with OAuth need nothing more: the first agent session that uses one shows
a notice with a **Sign in** button. Some, such as Google's, only accept a client you registered with
them yourself. In Settings → Tools, edit the server and fill in **OAuth client**, or give that
client's ID and secret under `oauth` in the file, the secret as a `${NAME}` variable or saved by an
agent like any other key:

```json
{
  "mcpServers": {
    "gmail": {
      "url": "https://gmailmcp.googleapis.com/mcp/v1",
      "oauth": {
        "clientId": "1234-abc.apps.googleusercontent.com",
        "clientSecret": "${GMAIL_CLIENT_SECRET}"
      }
    }
  }
}
```

Cox signs in to such servers itself through its MCP gateway, and every agent that gets your
servers reaches them through Cox, which keeps the sign-in out of the agent's config. If an agent
was already signed in to a server you added here, sign in once more in Cox. To leave sign-in to
an agent, keep the server in that agent's own config instead.

Set `"enabled": false` on a server to switch it off without removing it. The names `t3-code` and
`t3-code-direct` are taken by Cox's own servers.

These servers come on top of the ones each agent loads from its own config, which Cox never
edits. Claude, Codex, Grok Build, OpenCode and the ACP agents (such as Antigravity) get
them. An ACP agent that doesn't support URL servers gets only the command ones, plus the servers
Cox signed in to through the MCP gateway. OpenCode 1.x gets
them only when Cox starts the OpenCode server, not on one set by URL. Muse Code and Pi aren't
supported yet.

## Skills

`"disabledSkills": ["grill-me"]` hides those skills from agents on the environment. Use each skill's
exact name. Only Claude, Codex and OpenCode apply it; other agents have no way to hide one skill, so they
can still use it.

## Per project

Select the project in **Settings → Tools** to see the servers it adds, sign in to or out of one,
or remove it. In the file, `projectSettingsOverrides`, keyed by project id, changes these for one
project:

```json
{
  "projectSettingsOverrides": {
    "<project id>": {
      "mcpServers": {
        "linear": { "enabled": false },
        "tracker": { "command": "tracker-mcp" }
      },
      "disabledSkills": { "grill-me": false, "prepare-pr": true }
    }
  }
}
```

A server with a command or URL is added to the project, replacing an environment server of the same
name. One with only `"enabled"` switches an environment server off or on for the project. Under
`disabledSkills`, `true` hides a skill in the project and `false` brings back one the environment
hides.

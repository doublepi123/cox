# Grok Build in Cox

Grok Build uses the official Grok Build 2.x CLI over ACP. In **Settings → Providers → Grok Build**, install the CLI, then sign in or configure an `XAI_API_KEY`. The old `CURSOR_API_KEY` value is not a Grok Build credential and is not sent to Grok. Cox keeps Grok Build sign-in and sessions in a private per-instance directory by default. A Grok login or key configured only on the host is not automatically reused; specify the key in this provider’s settings or sign in in Cox. An explicitly configured provider `GROK_HOME` opts in to that native store.

## Install and update

- **Install Grok Build** downloads the supported official runtime for the server host. Cox verifies it before activation and keeps its copy under the Cox data directory. It does not modify an existing global installation.
- **Update Grok Build** appears when an official stable 2.x update is available. **Automatically update Grok Build** is opt-in, only applies to a Cox-managed copy and respects the environment's update-check settings. Cox does not replace its active binary while a session is using it.
- A custom executable path is never changed by Cox. Use a Grok Build 2.x executable there and manage that installation yourself.

## Existing providers

The existing Cursor CLI provider keeps its Cox instance ID, configuration, model selections and conversation history. Grok Build uses a new CLI, so an old CLI credential or a native session that the new runtime cannot open does not transfer automatically. If you cannot resume, use a provider switch or a follow-up conversation with the carried-over context instead of changing or deleting the original thread.

Select **Cursor** in **Settings → Providers** to use the standalone Cursor SDK. Its existing instances keep their Cursor credentials and conversation history.

Legacy Grok ACP conversations remain readable. To continue one, choose Grok Build or another supported provider to start a new native session with the carried-over context.

See the [official Grok Build upgrade guide](https://docs.grok.com/build/whats-new) for separately managed command-line installations.

# OpenCode Cursor Native

An experimental **OpenCode v2** plugin that keeps Cursor agents available between turns and lets you continue the same conversation with another provider after a tool call is interrupted.

The plugin keeps the `cursor/...` model IDs, so existing ModelDeck profiles do not need renaming. It uses [StableKernel's Cursor provider](https://github.com/stablekernel/opencode-cursor) and the [Cursor SDK](https://cursor.com/docs/sdk/typescript) without an HTTP proxy. This is an independent project, not an official Cursor or OpenCode release.

**Test status:** offline fixtures cover agent reuse and provider switching. They do not establish a live speedup or guarantee that a damaged session can be recovered. See `BENCHMARK.md` in the package for the full methodology.

## Install from npm

Use OpenCode v2 (tested with 2.4.2) and Node.js 22.13 or later. You need a Cursor account and a valid user API key for live requests. No Git checkout or separate StableKernel installation is required.

1. Finish or interrupt active turns. Back up `~/.config/opencode/opencode.jsonc`.
2. Remove any `@stablekernel/opencode-cursor` entry from `plugin` or `plugins` and remove any older local copy of this plugin. Only one plugin should register the `cursor` provider.
3. Add the package to the existing **`plugins`** array. Preserve your other entries. This is a minimal configuration for the npm release:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-cursor-native@0.1.2"]
}
```

4. Restart the OpenCode server. OpenCode resolves the package and its dependencies. Use your existing Cursor connection, or run `opencode auth login` and choose Cursor. You can also supply `CURSOR_API_KEY` to the server environment. Get a key from [Cursor Dashboard](https://cursor.com/dashboard/integrations); never put it in a repository.
5. Run `opencode models` and select a `cursor/...` model. A fallback model list can appear even when authentication fails. Sending a prompt uses real Cursor quota.

To uninstall, remove the entry and restart OpenCode. To roll back, restore the configuration you backed up. Neither action requires editing the session database.

## Continue an interrupted session

Wait for the previous turn to stop. Check files and other side effects before repeating any write. Select OpenAI, Anthropic or another provider **in the same session** and send the next message. The plugin converts identifiable Cursor tool calls and results into historical notes for the outgoing request. It does not rewrite the original messages, replay a write, or automatically switch to another paid provider.

**Data sharing:** notes may include truncated tool arguments and output. Only switch providers if the destination is allowed to receive that information.

For an older session, use `/cursor-doctor` followed by `/cursor-repair` before switching. These commands do not call a model. They use non-resuming synthetic messages, so some interfaces may show a notice in the inbox until the next turn.

- `/cursor-status` shows whether the current session is `cold`, `warm`, `checkpoint` or `running`.
- `/cursor-doctor` counts identifiable Cursor tool IDs and unfinished calls in the active context.
- `/cursor-repair` clears the local checkpoint and rereads Cursor tool IDs to prepare the next request. It cannot recover compacted content or determine whether an interrupted write succeeded.
- `/cursor-reset` releases the idle agent and removes its checkpoint, keeping OpenCode history.

## Permissions and limitations

Cursor runs its own tools outside OpenCode's permission prompts. **Version 0.1.2 no longer forces local SDK sandboxing.** It leaves the choice to the SDK unless the provider explicitly sets `sandbox`. Depending on the SDK and environment, tools may run without isolation. Use a trusted, isolated workspace.

If 0.1.1 reported “Local SDK sandboxing was requested”, update the pinned version and restart the OpenCode server. A sandbox required by your own settings can still fail on an unsupported host. The plugin does not edit `~/.cursor/sandbox.json` or retry with weaker permissions.

The plugin does not automatically forward every OpenCode MCP server, skill or custom tool. File attachments are represented by name, not uploaded.

The plugin suppresses automatic Cursor retries, including transient network failures. If a request fails, inspect the working directory and decide whether to retry. History conversion requires matching Cursor metadata or tool IDs and may not work after compaction.

## Agent lifetime and storage

The plugin retains up to six idle agents per process for five minutes. Reuse requires a matching conversation prefix, working directory, account, model and configuration. Do not open the same session from two independent servers.

After successful turns, the plugin stores the agent ID, hashes, history length and a 24-hour expiry under `$XDG_CACHE_HOME/opencode-cursor-native` or `~/.cache/opencode-cursor-native`. These checkpoints contain no raw prompts or API keys. OpenCode and the SDK maintain their own storage. When reuse is unavailable, the plugin rebuilds a text prompt from history. System instructions are sent inline, not written into the project.

Version 0.1.2 pins StableKernel 0.10.0 and Cursor SDK 1.0.38. The plugin uses version-specific internal adapters. Leave `CURSOR_NATIVE_BASE` unset for normal npm use. For development and offline checks, see [BENCHMARK.md](BENCHMARK.md).

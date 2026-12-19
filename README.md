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
  "plugins": ["opencode-cursor-native@0.1.4"]
}
```

4. Restart the OpenCode server. OpenCode resolves the package and its dependencies. Use your existing Cursor connection, or run `opencode auth login` and choose Cursor. You can also supply `CURSOR_API_KEY` to the server environment. Get a key from [Cursor Dashboard](https://cursor.com/dashboard/integrations); never put it in a repository.
5. Run `opencode models` and select a `cursor/...` model. A fallback model list can appear even when authentication fails. Sending a prompt uses real Cursor quota.

To uninstall, remove the entry and restart OpenCode. To roll back, restore the configuration you backed up. Neither action requires editing the session database.

## Continue an interrupted session

Wait for the previous turn to stop. Check files and other side effects before repeating any write. Select OpenAI, Anthropic or another provider **in the same session** and send the next message. The plugin converts identifiable Cursor tool calls and results into historical notes for the outgoing request. It does not rewrite the original messages, replay a write, or automatically switch to another paid provider.

**Data sharing:** notes may include truncated tool arguments and output. Only switch providers if the destination is allowed to receive that information.

Version 0.1.4 identifies the originating provider by session and assistant message ID. Calls are paired with matching results only within the same assistant turn, including its immediately following tool messages. Another provider reusing a tool ID in a later turn cannot complete an interrupted Cursor action. A legacy ID alone is used only when the original message ID is absent and there is no known collision.

Run `/cursor-errors history` to inspect failed cards, or `/cursor-errors this` to check the current session's journal. A `HISTORY` entry flags an incomplete or ambiguous pairing. The plugin leaves unidentified tools intact rather than guessing. If compaction removed the original message and all identifying information, the plugin cannot reconstruct it.

For an older session, use `/cursor-doctor` followed by `/cursor-repair` before switching. These commands do not call a model. They use non-resuming synthetic messages, so some interfaces may show a notice in the inbox until the next turn.

- `/cursor-status` shows whether the current session is `cold`, `warm`, `checkpoint` or `running`.
- `/cursor-doctor` checks local helpers and reports session state, unfinished and failed tools, and recent project errors.
- `/cursor-repair` clears the local checkpoint, rereads Cursor tool IDs and rechecks missing helper settings. It cannot recover compacted content or determine whether an interrupted write succeeded.
- `/cursor-reset` releases the idle agent and removes its checkpoint, keeping OpenCode history.

## Diagnose search and shell issues

Starting with 0.1.3, the plugin resolves `@cursor/sdk-<platform>-<arch>` relative to the provider's SDK before agent initialization. This fixes a missing ripgrep path when OpenCode runs outside the npm plugin cache. It sets `CURSOR_RIPGREP_PATH` and `CURSOR_TREE_SITTER_VENDOR_DIR` in the server process only when unset, using the matching native package. It never edits shell profiles or sandbox policy.

Run `/cursor-doctor` in OpenCode after restarting the **server**. It tests the bundled ripgrep on the package manifest (text search and file glob), parses a fixed Bash sample without executing it, and checks for an executable sandbox helper. It does not run arbitrary override binaries, verify sandbox enforcement, validate credentials or send a model request. A helper passing is not a live agent test.

If search fails, check for stale environment overrides or a missing SDK optional dependency. Overrides must be absolute, trusted paths. Restart the server after correcting them. Do not point the SDK at executables inside an untrusted project.

## Find an earlier failure

Use these slash commands in the project where the problem happened:

- `/cursor-errors` — last ten recorded errors, newest first, across sessions in this directory.
- `/cursor-errors this` — only the current session. Combine terms, e.g. `/cursor-errors this ripgrep`.
- `/cursor-errors sandbox`, `/cursor-errors quota` or `/cursor-errors 2026-12-19` — search by category, tool, stage or UTC date.
- `/cursor-errors b7791bb4` — find a specific reference (example). A session hash also works.
- `/cursor-errors history` or `/cursor-errors history grep` — inspect failed Cursor tool cards still in the current context, including sessions from before 0.1.3. This does not import them into the journal.

When reporting a bug, include the matching line and `/cursor-doctor` output. For `UNKNOWN` or `TOOL`, also include the original error with any private details removed. The plugin cannot recover errors outside its own hooks or inspect another provider's internal failures.

The local journal records failed tool results even when the overall turn succeeds. It stores UTC timestamps, version, random references, hashed project/session identifiers, stage, tool category and error code. It does **not** store raw errors, prompts, credentials, file paths, tool arguments or output. Commands put a summary in the OpenCode session; treat it as part of the conversation if you later share it.

The journal is `$XDG_STATE_HOME/opencode-cursor-native/errors.jsonl` (default `~/.local/state/opencode-cursor-native/errors.jsonl`). It rotates at 256 KiB with one `.1` backup. Set `CURSOR_NATIVE_LOG_ERRORS=0` before starting the server to disable journal writes and searches. This does not erase existing files or change OpenCode's own history.

## Permissions and limitations

Cursor runs its own tools outside OpenCode's permission prompts. **Version 0.1.2 no longer forces local SDK sandboxing.** It leaves the choice to the SDK unless the provider explicitly sets `sandbox`. Depending on the SDK and environment, tools may run without isolation. Use a trusted, isolated workspace.

If 0.1.1 reported “Local SDK sandboxing was requested”, update the pinned version and restart the OpenCode server. A sandbox required by your own settings can still fail on an unsupported host. The plugin does not edit `~/.cursor/sandbox.json` or retry with weaker permissions.

The plugin does not automatically forward every OpenCode MCP server, skill or custom tool. File attachments are represented by name, not uploaded.

The plugin suppresses automatic Cursor retries, including transient network failures. If a request fails, inspect the working directory and decide whether to retry.

## Agent lifetime and storage

The plugin retains up to six idle agents per process for five minutes. Reuse requires a matching conversation prefix, working directory, account, model and configuration. Do not open the same session from two independent servers.

After successful turns, the plugin stores the agent ID, hashes, history length and a 24-hour expiry under `$XDG_CACHE_HOME/opencode-cursor-native` or `~/.cache/opencode-cursor-native`. These checkpoints contain no raw prompts or API keys. OpenCode and the SDK maintain their own storage. When reuse is unavailable, the plugin rebuilds a text prompt from history. System instructions are sent inline, not written into the project.

Ordinary Cursor turns skip the tool ownership index. On a provider switch, the plugin keeps up to 2,048 recent tool-message origins per session in memory for up to eight sessions. On compaction it can write one `.origins` file per session in the same cache directory. That snapshot contains only an expiry and hashes of Cursor assistant message IDs. It expires after seven days and is removed when next read after expiry. No extra service, database or per-tool disk write is required.

Version 0.1.4 pins StableKernel 0.10.0 and Cursor SDK 1.0.38. The plugin uses version-specific internal adapters. Leave `CURSOR_NATIVE_BASE` unset for normal npm use. For development and offline checks, see [BENCHMARK.md](BENCHMARK.md).

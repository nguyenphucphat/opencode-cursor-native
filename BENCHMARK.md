# OpenCode Cursor Native benchmark — December 19, 2026

## 0.1.4 vs 0.1.3

**The plugin prepared follow-up requests about 28% faster. Overall CLI latency was essentially unchanged.** No live model was called. These measurements do not establish a speedup in model inference or network latency.

On macOS arm64, OpenCode 2.4.2 ran two persistent servers using the same installed StableKernel 0.10.0 and Cursor SDK 1.0.38, offline fixture, and four tasks described below. Five alternating rounds produced 40 successful turns. In [version-results.json](version-results.json), `previous` is 0.1.3 (commit `7d291f9`) and `native` is 0.1.4. Both reused their agent in all 15 follow-ups.

Medians for the 15 follow-ups per version, 0.1.3 → 0.1.4:

- Provider preparation: 0.585 → 0.423 ms. This measures plugin work before sending to the SDK, not time to first token.
- First CLI text: 1,114 → 1,118 ms.
- CLI completion: 1,136 → 1,139 ms. Observed ranges were 1,126–1,287 and 1,125–1,165 ms respectively. The 3 ms difference is within run-to-run variability.

### Isolated component timings

`npm run bench:local` alternates the two implementations on Node 26.4.0. It does not invoke the CLI. Each pool processes one initial request and 300 warm requests with a growing prompt (600 characters of assistant text plus a short user message per turn), a no-op sender and actual local checkpoint files. The current version caches the checkpoint metadata, unlinks the checkpoint before sending, and extends the validated prefix hash instead of hashing the full prompt twice.

- Pool preparation median: 2.243 → 0.145 ms; p95: 3.520 → 0.297 ms.
- Pool including checkpoint persistence median: 2.752 → 0.447 ms; p95: 4.111 → 0.734 ms.
- Repeated switch projection of 500 unchanged tool pairs, 200 measured samples after 20 warmups: 0.145 → 0.119 ms median; p95: 0.282 → 0.173 ms. Context lookups were in-memory, not database queries. Including warmups, the original requested context 220 times and the new index once. A new tool-bearing message can require a fresh lookup.

These are separate workloads. Do not add the component times to the CLI results. Filesystem performance, runtime and history size affect them substantially.

To reproduce with the pinned dependencies already installed:

```sh
git worktree add --detach .bench/previous-013 7d291f9
BENCH_ROUNDS=5 npm run bench -- --previous --report
npm run bench:local
git worktree remove .bench/previous-013
```

`npm run test:compact` drives the OpenCode compaction endpoint with a mock model, verifying that a normal tool turn creates no ownership file and compaction saves only a hashed message ID and expiry. Unit tests separately simulate metadata and tool ID loss, same-ID collisions across providers, missing and expired snapshots, and checkpoint compatibility.

## Historical comparison with StableKernel

The original plugin reduced `Agent.resume()` calls from 15 to 1 over 15 follow-up turns. Median CLI time changed by only 2 ms, from 1134 to 1132 ms.

The 40-turn report below describes the original 0.1.0 build with StableKernel 0.10.4 and Cursor SDK 1.6.1. The 0.1.1 npm package pins StableKernel 0.10.0 and Cursor SDK 1.0.38. Its separate offline smoke test passed all eight turns. Do not attribute the historical performance figures to the new dependency set.

## Method

On macOS with Node 26.4.0 and OpenCode 2.4.2, two `opencode serve` processes ran on loopback. Each had a separate Git workspace, configuration, state, cache and OpenCode data directory. Neither loaded ModelDeck, DCP or Oh My OpenCode Slim. Both used the same StableKernel installation. The baseline wrapper changed only the provider factory path.

Each of five rounds started a new session per implementation, alternating which implementation ran first. Four sequential CLI calls used the same session ID: respond with `READY`, recall the previous answer, read `fixture.txt`, and recall the file value. Both servers stayed running between rounds.

The fixture replaced `models.list`, `Agent.create` and `Agent.resume`. It retained state, read a real file and emitted tool events without artificial delays. OpenCode ran its actual CLI, message conversion and session storage. The test excluded network latency, inference, live Cursor tools and real SDK restoration costs.

- `firstTextMs`: time from CLI invocation to the first JSON `text` event, not the model's time to first token.
- `totalMs`: time until the CLI process closed.
- `prepareMs`: Native only, from entry into `nativeRun` to message preparation before `send`. It excludes the final checkpoint write.

## Results

All 40 turns returned the expected answers, including 10 completed tool reads. The [per-turn data](offline-results.json) contains timings, labels and status only. `C` means create, `R` resume and `S` send.

Median `totalMs` by task, **StableKernel → Native**, five samples per implementation:

- First turn: 1137 → 1145 ms. Only the first round included initial plugin loading.
- Follow-up: 1133 → 1141 ms.
- File read: 1135 → 1131 ms.
- Recall: 1133 → 1132 ms.

Across 15 follow-up turns per implementation, median `firstTextMs` was 1113 → 1111 ms. Total time ranged from 1122–1647 ms for StableKernel and 1127–1165 ms for Native. Native reused an agent directly 14 times and resumed once. StableKernel resumed on all 15 turns. Native's median preparation time was 0.66 ms (0.42–1.34 ms). This short fixture does not measure overall plugin overhead in long conversations.

## Simulated interruption and provider switching

The SDK fixture reported a failure after opening a tool call but before returning its result. The test used no paid quota. Each step ran OpenCode standalone with the same session ID. Two endpoints on `127.0.0.1` inspected JSON from OpenCode's OpenAI Responses and Anthropic Messages encoders and returned synthetic SSE responses.

- **New session:** exactly one `send` on the failed turn. The session continued from Cursor to OpenAI, Anthropic and back to Cursor.
- **Legacy session:** the original StableKernel provider attempted four sends before the CLI's 25-second test cutoff. After switching the fixture configuration to Native, the same session ID worked with both encoders and Cursor again.
- Both `/v1/responses` and `/v1/messages` received history notes and the previous file value without executable Cursor tool blocks. These checks do not establish that every real provider will accept every recovered session.

## 0.1.3 runtime regression checks

On macOS arm64, `npm run test:doctor` starts isolated OpenCode processes without either helper override. It exercises the real bundled ripgrep search and glob commands and Tree-sitter Bash parser. The SDK model is a fixture: it emits a failed search followed by a successful answer. The test verifies that `/cursor-doctor` and `/cursor-errors` can find that failure after process restarts, filter by session and reference, and inspect old tool cards. It also checks that `/cursor-repair` does not send another turn. This is a local helper and command test, not a measurement of live Cursor latency or a test of sandbox enforcement.

## Reproduce offline from a development checkout

The npm runtime package excludes test scripts. In a source checkout with dependencies installed, run:

```sh
npm test
npm run check
npm run test:doctor
npm run test:compact
npm run test:switch
BENCH_ROUNDS=5 npm run bench -- --report
```

`--report` overwrites `offline-results.json`. Omit it to print results only. Fixtures live in the ignored `.bench/` directory. The default runs use a local SDK fixture. Do not enable `--live` if you want to avoid consuming quota. To reproduce the original dependency set, point `CURSOR_NATIVE_BASE` at a trusted existing StableKernel 0.10.4 package directory with Cursor SDK 1.6.1.

**Live benchmark:** an isolated Composer 2.5 request failed with `Invalid User API Key`. Testing stopped and the failed request was excluded. No direct comparison with Cursor IDE was made.

# @feniix/pi-statusline

A compact or expanded status display for pi.

Requires **pi 1.x** (tested with pi 1.0.3).

It renders in the footer in interactive TUI mode, including both fullscreen and regular terminal modes.
RPC clients cannot render custom terminal footers; in RPC mode only the explicit `statusline` tool is available.
It stays inert in non-UI modes (`-p`, JSON mode).
It is not injected into model context and is not sent as messages.
In TUI/RPC sessions, it exposes a model-callable `statusline` tool for explicit plain-text retrieval (not a slash command).

## Display

Compact (default):

```text
Model: ... | Thinking: ... | Ctx: ... | ⎇ ... | dirty: +... | ↑.../↓...
Provider: ... | <repo> | cwd: ... | 𖠰 ... | Skill: ...
```

Expanded, with optional cost and GitHub integration:

```text
Model: Opus | Thinking: medium | Ctx: 130K/400K (33%) | ↑18K/↓4K | Cost: $0.12
⎇ feature/foo ↑2 ↓1 | dirty: +3 | PR #142
Provider: anthropic | project | cwd: ~/src/project | Skill: tdd
```

Outside Git the middle row disappears unless a session PR is still visible.
Context uses the reported window or model capacity, warns at 80% usage, and falls back to a percentage or `n/a` when token counts are unavailable.
With `showProvider` enabled, the `openai-codex` footer shows `Acct: dev@example.com (Plus)` when the login includes an email, omitting the plan if absent. Other providers and unavailable account information show `Provider: <name>`. Both use the `provider` color (blue in the `claude` preset).

On session start and model changes, the extension asks Pi's model registry for the Codex login and decodes its JWT payload locally for display only. It does not verify the signature, make an account request, or save the token. The model-callable `statusline` tool shows the provider, never the account email. Set `showProvider` to `false` to skip the lookup and hide the slot, for example when sharing your screen.

Other extensions' status messages appear on the last row in status-key order, preserving their ANSI styling.
Newlines, carriage returns, and tabs in statuses are normalized to spaces.
Each row fits independently, keeping fields in order. A single `…` marks shortened text.
The first row protects model and context percentage, dropping cost before thinking and token totals.
The Git row first shortens a session PR's source branch with `…`, then omits it, leaving `↗ PR #448 merged`. It drops `dirty: +0` next and keeps the current branch, sync counts and PR number/state where possible.
The last row shortens the path to `…/last/two`, drops extension statuses first, and omits a redundant repository-root path before identity and skill. A distinct subdirectory takes priority over both.
Only the home directory itself and its descendants use `~`. Unknown thinking levels are omitted; an explicit `off` is shown.
Emoji, wide characters, combining characters, and ANSI escape sequences are measured using pi-tui's column-aware helpers.

### Settings

Set `pi-statusline` in `~/.pi/agent/settings.json` or `.pi/settings.json`. Valid project values override global ones. These are the defaults:

```json
{
  "pi-statusline": {
    "layout": "compact",
    "preset": "theme",
    "showProvider": true,
    "showGitSync": true,
    "showPullRequest": false,
    "trackSessionPullRequest": true,
    "showCost": false,
    "showCache": false
  }
}
```

For the three-row example, set `layout` to `expanded`, `preset` to `claude`, and both `showCost` and `showPullRequest` to `true`. Layout and palette are independent. The `claude` preset uses fixed foreground colors; explicit palette overrides always win.

### Git and optional GitHub links

Local snapshots run in the background after tools and about every five seconds in the TUI. Overlapping requests coalesce. `showGitSync` shows nonzero commits ahead (↑) and behind (↓) the local upstream reference. The extension never fetches.

**GitHub is off by default.** Enabling `showPullRequest` allows network requests through an already authenticated `gh` CLI. Lookups run on branch changes and about once a minute, without prompting, with a five-second timeout. No CLI or login is required for local Git information. RPC does not poll.

Open PRs appear on their branch. Merged and closed branch PRs appear only while their head matches the checkout. On terminals with OSC 8 support, the PR label links to GitHub without printing the URL. In **Herdr on Ghostty** with mouse capture enabled, hold **Ctrl** while hovering to underline the label and **Ctrl-click** to open it. The plain-text tool returns labels without terminal escapes.

With tracking enabled, a successful Bash call must run a single-PR command such as `cd ../wt && gh pr create` or `gh pr view` and print exactly one distinct GitHub PR URL. Repeated copies of that URL count once. Quoted examples, comments, failed calls and ambiguous results leave the tracked PR unchanged. A new PR replaces the previous one only after `gh pr view` confirms it.

When no branch PR qualifies, the latest tracked PR appears as `↗ EVA-966-trim-published-tests: PR #448 merged`, even after switching branches. The arrow and source branch use the branch colour and sit outside the link. Only the PR label is linked and coloured by state. The current branch's own PR has no arrow.

An open session PR stays across prompts. A closed or merged session PR stays until your next prompt, regardless of elapsed time. Tracking is session-local. Set `trackSessionPullRequest` to `false` to retain only branch lookups. It has no effect when GitHub is off.

## Included fields

- Model
- Thinking level
- Context usage percent
- Git branch
- Dirty file count
- Input/output token totals
- Repo name
- Current working directory
- Git worktree label
- Last explicitly invoked skill
- Other extensions' status messages
- Optional cost and cache-read/cache-write totals

## Live updates

The footer now updates continuously during active work instead of only at the end of a turn.
This includes:

- after user input is submitted
- when the agent starts and each turn starts
- while assistant messages are streaming
- when tools start and finish
- when the agent returns control to the user
- after thinking-level changes, compaction, or session-tree navigation

To avoid excessive redraws, streaming-triggered footer renders are throttled.

Pi's own working indicator and prompts handle activity. The footer does not repeat them.

## Skill behavior

The skill segment appears only after a skill is used and tracks the latest explicit skill invocation.
Examples:
- `/skill:release` -> `Skill: release`
- `/release` -> `Skill: release` if `release` is registered as a skill command in the current session

## Token behavior

Token totals follow the **active session branch**, not abandoned alternative histories.
They include assistant and tool-result usage, compaction, branch summaries, and standalone usage entries.
Nested model usage propagated into a tool result is counted through that result, not separately through nested tool execution events.

Completed usage is cached across streaming deltas. Live assistant usage is added to completed totals without replacing the previous assistant message.
Finalized messages are retained until pi persists them, so the display does not drop or double-count usage across `message_end`.
Later extensions can replace finalized messages; persisted replacement usage supersedes the pending usage.
Compaction, navigation, finalized messages, and session lifecycle boundaries invalidate the cache.

Enable optional detail in global or project settings:

```json
{
  "pi-statusline": {
    "showCost": true,
    "showCache": true
  }
}
```

Example: `↑18.2K/↓14.2K R120K W5K $0.125`.
Both flags default to `false`; project booleans override global booleans, and invalid values are ignored.
Cost is the model-reported cumulative estimate, not a subscription bill.

## Worktree behavior

- Linked checkout with a directory name matching the full branch: `𖠰`.
- Other linked checkouts: `𖠰 <directory>`, for example `𖠰 review-2` on branch `foo`.
- Main checkout or outside Git: no worktree marker.

## Palette configuration

The footer uses **pi's active theme** by default and follows theme changes without caching colored strings.
You can override individual foreground colors through pi's standard settings files.
Pi converts colors to truecolor or 256-color output according to terminal capabilities.
The exported `defaultPalette` remains the fallback for standalone formatting without a supplied pi theme.

Settings locations:

- global: `~/.pi/agent/settings.json`
- project: `.pi/settings.json`

Use the `pi-statusline` key for non-secret configuration:

```json
{
  "pi-statusline": {
    "palette": {
      "model": "#008787",
      "cost": "#5FAF00"
    }
  }
}
```

`pi-statusline` does not need secrets. As a general pi convention, keep `settings.json` for non-secret defaults; credentials belong in environment variables, OAuth/private auth files, or explicit custom config files used by extensions that support them.

Supported palette keys:

- `model`
- `repo`
- `thinking`
- `skill`
- `context`
- `branch`
- `dirty`
- `token`
- `separators`
- `cwd`
- `worktree`
- `provider`, `warning`, `cost`
- `open`, `merged`, `closed`

Behavior:

- project settings override global settings
- missing keys use the selected preset
- invalid color values are ignored
- colors must be 6-digit hex values like `#008787`
- the legacy `background` key remains accepted for compatibility but does not paint the footer

Settings are loaded at session start; use `/reload` after editing them.

## Development

Run from the repo root:

```bash
pnpm run test
pnpm run typecheck
```

### Automated terminal smoke tests

Run the separate TypeScript/Vitest integration suite from the repo root:

```bash
pnpm install --frozen-lockfile
pnpm run test:terminal
```

The suite launches the **workspace-installed pi** in real pseudo-terminals using the OS's existing `script` and `stty` utilities.
It interprets output with the pure-JavaScript `@xterm/headless` and Unicode 11 addon; no native npm addons, downloaded native binaries, build approvals, or Python test environment are needed.
Supported test hosts are **macOS and Linux**, with Node, Git, `script`, `stty`, and a POSIX shell on PATH.

Tests cover fullscreen/regular modes with dark/light themes, 20–140-column resizing, Unicode/status display and removal, prompts without duplicate activity, thinking refreshes, and distinct native theme colors.
Each session uses a temporary Git repo, isolated home/config, offline mode, and a fake provider that rejects model requests.
No user credentials/settings are inherited and no real provider calls are made.
A deliberate negative-control test verifies the request guard; another verifies timeout diagnostics.

`pnpm run test` remains the fast unit suite. CI additionally runs `test:terminal` in the statusline package job whenever that package is selected.
Changes to the terminal test config also trigger package validation.
Screen snapshots and raw ANSI logs are saved under `coverage/terminal/`, and uploaded as CI artifacts on failure.
Temporary processes/repos/configs are cleaned up after each test.

The emulator checks terminal cells and colors, not actual font rendering or subjective readability; those remain visual checks.

For quick manual testing from this monorepo:

```bash
cd packages/pi-statusline
pi
```

This repo's root `package.json` already auto-loads `packages/pi-statusline/extensions/index.ts`, so using `pi -e .` or `pi -e ./extensions/index.ts` from inside the workspace will load the extension twice and cause a tool-name conflict.

If you want to test it as a standalone extension outside this workspace, run pi from another directory and pass the explicit file path:

```bash
cd /tmp
pi -e /Users/feniix/src/personal/pi/pi-extensions/packages/pi-statusline/extensions/index.ts
```

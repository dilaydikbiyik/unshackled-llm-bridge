# Web ↔ Local Agent Bridge (MCP Server + `ulb` CLI + Native Messaging)

A razor-sharp, local-only bridge focused strictly on what single-vendor model pickers and
browser-only extensions cannot do: **two-way round-trip handoffs** between **web AI chats**
(ChatGPT, Claude, Gemini, DeepSeek — including uploaded documents and consumer web subscriptions)
and **local coding agents** (**Antigravity**, **Codex CLI**, **Claude Code**).

Everything stays on your machine inside `~/.unshackled/` (override with `UNSHACKLED_HOME`).

## Quick setup

```bash
npm run build

# 1. Connect Antigravity (~/.gemini/config/mcp_config.json)
node dist-bridge/ulb.mjs install-mcp --target antigravity

# 2. Optionally connect Codex CLI / Claude Desktop / Cursor
node dist-bridge/ulb.mjs install-mcp --target codex

# 3. Connect Chrome Extension <-> Local Vault (for 1-click Web <-> Antigravity round-trip)
node dist-bridge/ulb.mjs install-native-host --extension-id <your-32-char-chrome-extension-id>
```

## Two-way round-trip workflow

1. **Web → Local Agent:** On ChatGPT, Claude, Gemini, or DeepSeek Web, click **Fork → Send to local
   agent (MCP)**. The conversation lands in `~/.unshackled/capsules/`. In Antigravity (or Codex),
   call `bridge_pickup`.
2. **Local Agent → Web:** In Antigravity (or Codex), call `bridge_pack` (packing goal, confirmed
   decisions, rejected approaches, git diff, and optional skills). In Chrome's side panel under
   **Local agent bridge**, pick the capsule + target web platform and click **Pull to web** — the
   handoff opens in that web chat as an attached `.md` file, unsent.

## MCP tools (7 focused local tools)

| Tool | What it does |
|---|---|
| `bridge_pack` | Saves a handoff capsule (goal, confirmed decisions, rejected approaches, open task, git snapshot, optional skills, and transcript) — from current agent context or directly from a local Antigravity / Codex / Claude Code session log on disk. |
| `bridge_pickup` | Loads a capsule formatted for the receiving agent (XML for Claude family, Markdown for Antigravity / Codex / DeepSeek). Supports `relay: true` (delta turns only) and water-filling trimming. |
| `bridge_sessions` | Discovers recent local sessions on disk across `~/.gemini/antigravity/brain`, `~/.codex/sessions`, and `~/.claude/projects`. |
| `bridge_list` | Lists saved capsules in `~/.unshackled/capsules/`. |
| `bridge_skills` | Discovers, reads, embeds, or syncs custom skills bidirectionally across Antigravity (`~/.gemini/config/skills/`), Codex, Claude Code, project (`.agents/skills/`), and `~/.unshackled/skills/`. |
| `bridge_memory` | `get`, `set`, or `distil` your cross-platform portable persona and learned preferences. |
| `bridge_contrast` | Compares 2+ assistants' answers/plans locally, flagging polarity flips and numeric contradictions. |

Also exposes MCP resources `unshackled://capsules/latest` and `unshackled://memory/persona`.

## CLI commands (`ulb`)

```bash
node dist-bridge/ulb.mjs setup
node dist-bridge/ulb.mjs sessions
node dist-bridge/ulb.mjs switch antigravity deepseek --skills my-skill --out handoff.md
node dist-bridge/ulb.mjs pickup --for antigravity --relay
node dist-bridge/ulb.mjs skills list
node dist-bridge/ulb.mjs skills sync my-skill --to codex
```

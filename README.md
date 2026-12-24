# Claude-Mem for VS Code

Persistent cross-session memory for VS Code AI coding workflows: auto-registers the [Claude-Mem](https://github.com/thedotmack/claude-mem) MCP server (`npx -y claude-mem@17.18.1 mcp` and optional `https://cmem.ai/api/mcp`), monitors local worker health in the Status Bar, and adds workspace-scoped memory recall and save commands to the Command Palette.

## Why Claude-Mem for VS Code users

- **Adoption proof:** Powered by [`thedotmack/claude-mem`](https://github.com/thedotmack/claude-mem) (Apache-2.0, **124k+ GitHub stars**) — the most widely adopted open-source persistent memory layer for AI agents.
- **Concrete user value:** Uses 3-step progressive disclosure recall (`search` -> `timeline` -> `get_observations`) to avoid context bloat, tracks multi-revision architectural decisions across sessions, enforces strict per-workspace isolation, and requires **zero API keys** for local SQLite/FTS5 MCP reads (`npx -y claude-mem@17.18.1 mcp`) or hosted `https://cmem.ai/api/mcp` via OAuth 2.1 PKCE + RFC 7591 DCR.
- **Sealed held-out benchmark proof:** Evaluated with `gemini-2.5-flash` (`seed=20261222`, 4 unseen workspaces × 64 notes = 256 notes, 72 unseen questions): Claude-Mem Hybrid ranked **#1 overall at 60/72 (83.3%, 87.5% Ret@k, 12/12 prior-decision recall, 12/12 workspace isolation)** vs. **56/72** Mem0 vector-only proxy, **55/72** Cherry Studio memory proxy, **45/72** static monorepo markdown file, and **12/72** 5-turn sliding window. *(Note: the Mem0 and Cherry Studio baselines in that sealed evaluation are retrieval proxy reconstructions evaluated on the identical 256-note corpus rather than live external vendor SaaS runs.)*

## Features

- **Automatic MCP Server Registration (`vscode.lm.registerMcpServerDefinitionProvider`):**
  - **Local Stdio MCP (default enabled):** Registers `npx -y claude-mem@17.18.1 mcp` (`McpStdioServerDefinition`, scoped to the active workspace folder).
  - **Hosted Streamable-HTTP MCP (opt-in):** Registers `https://cmem.ai/api/mcp` (`McpHttpServerDefinition`, OAuth 2.1 PKCE + RFC 7591 DCR, zero static API keys).
- **Live Status Bar Health Indicator:** Probes `GET http://127.0.0.1:37777/api/health` and gracefully reports `Offline` without blocking VS Code when the local worker is not running.
- **Command Palette Integration:**
  - `Claude-Mem: Search Project Memory` — 3-step progressive disclosure (`GET /api/search?format=json` with `POST /api/context/semantic` fallback -> `GET /api/timeline` -> `POST /api/observations/batch` with `countAccess: false`), strictly scoped to the active workspace name.
  - `Claude-Mem: Save Selection to Memory` — opt-in durable save (`POST /api/memory/save`) that strips `<private>...</private>` blocks and secret tokens before sending.
  - `Claude-Mem: Check Worker Health` — refreshes worker status.

## Requirements

- VS Code `^1.101.0` (required for stable `mcpServerDefinitionProviders` and `vscode.lm.registerMcpServerDefinitionProvider` APIs).
- Node.js `^20.19.0 || >=22.12.0` and Bun `>=1.2.16` on `PATH` for local `npx -y claude-mem@17.18.1 mcp`.

## Extension Settings

- `claude-mem.workerUrl`: Local worker URL (default `http://127.0.0.1:37777`).
- `claude-mem.localApiToken`: Optional token sent via both `X-Claude-Mem-Token` and `Authorization: Bearer`.
- `claude-mem.projectName`: Optional project scope override (defaults to active workspace name).
- `claude-mem.enableLocalStdioMcp`: Enable local stdio MCP registration (`true` by default).
- `claude-mem.enableHostedHttpMcp`: Enable `https://cmem.ai/api/mcp` registration (`false` by default).
- `claude-mem.searchLimit`: Maximum index results per search (default `10`).

## License

Apache-2.0 — see [LICENSE](./LICENSE). Extension repository: https://github.com/ajsai47/vscode-claude-mem · Upstream Claude-Mem documentation: https://github.com/thedotmack/claude-mem

# Automation & MCP

Rayomand CMS ships with an MCP (Model Context Protocol) server that lets AI
agents — **Qoder, Claude Desktop, Codex, DeepSeek** and anything else that
speaks MCP — control the workspace. It is installed together with the CMS
(`./install.sh`, or the `mcp` service in Docker), and it never ships with
credentials: you create a token in Studio.

## How it works

```
Your agent (Qoder / Claude / Codex / DeepSeek)
  │  MCP ▸ stdio on your machine  ·  or ▸ Streamable HTTP
  ▼
rayomand-mcp  ── Bearer rma_… token ──▶  CMS REST API  ──▶  PostgreSQL
                                          └── every call recorded in the Studio audit log
```

Two ways to run it:

| Mode | When to use | How |
| --- | --- | --- |
| **stdio** | Agent runs on your machine (most agents) | `node mcp/dist/index.js stdio` |
| **Streamable HTTP** | Agent is remote, or you installed the bundled service | `127.0.0.1:8077/mcp` (put it behind Nginx/Caddy + TLS before exposing it) |

## 1. Create a token

Sign in to Studio as an **administrator** and open **Automation & MCP**
(`/studio/mcp`). In *Agent tokens*:

1. Name it after the agent (`Claude`, `Codex`, …).
2. Pick the **scopes** it may use. Start narrow.
3. Set an expiry (default 90 days).
4. Press **Create token** and copy it — it is shown once and stored only as a
   SHA-256 hash.

Tokens can be revoked at any time; an agent using a revoked token loses access
immediately. Every call is recorded in *Activity log* with tool, path, result,
duration and the agent name.

### Scopes

`resource:action`, where `action` is `read`, `write` or `*`, plus a global `*`.

| Scope | Grants |
| --- | --- |
| `system:read` | Health, version, identity |
| `content:read` / `content:write` | Posts, pages, categories, tags, search |
| `media:read` / `media:write` | Library, upload, optimize, delete |
| `commerce:read` / `commerce:write` | Products, orders, customers, coupons, reports, tickets, reviews |
| `assembly:read` / `assembly:write` | Forums, topics, replies, moderation |
| `learning:read` / `learning:write` | Courses, sections, lessons, progress |
| `discovery:read` / `discovery:write` | Redirects, plans, analysis, search settings |
| `mail:read` / `mail:write` | Mail settings, messages, sending |
| `sms:write` | Send SMS through the configured gateway |
| `users:read` / `users:write` | User accounts |
| `settings:read` / `settings:write` | Site settings, languages, themes |

`api.request` (the escape hatch) requires the global `*` scope.

## 2. Connect your agent

The *Connect an agent* tab in Studio prints ready-to-paste snippets.

### Qoder / Claude Desktop / Codex / DeepSeek (stdio)

```json
{
  "mcpServers": {
    "rayomand-cms": {
      "command": "node",
      "args": ["/opt/rayomand/mcp/dist/index.js", "stdio"],
      "env": {
        "RAYOMAND_URL": "https://cms.example.com",
        "RAYOMAND_TOKEN": "rma_paste_your_token_here"
      }
    }
  }
}
```

On Windows use `"command": "node"` with the absolute path to `mcp\dist\index.js`,
or run it through `npm --prefix mcp run dev` while developing.

### Remote agent (Streamable HTTP)

```json
{
  "mcpServers": {
    "rayomand-cms": {
      "url": "https://cms.example.com/mcp",
      "headers": { "Authorization": "Bearer rma_paste_your_token_here" }
    }
  }
}
```

Reverse-proxy example (Caddy), because the bundled service only listens on the
loopback interface:

```
cms.example.com {
    handle_path /mcp* {
        reverse_proxy 127.0.0.1:8077
    }
}
```

## 3. Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `RAYOMAND_URL` | — | Base URL of the CMS (required) |
| `RAYOMAND_TOKEN` | — | MCP token created in Studio (required) |
| `RAYOMAND_TIMEOUT_MS` | `20000` | Per-request timeout |
| `RAYOMAND_RATE_PER_MINUTE` | `60` | Calls allowed per minute |
| `MCP_HOST` / `MCP_PORT` | `127.0.0.1` / `8077` | HTTP bind address |
| `MCP_ALLOW_INSECURE=1` | off | Allow `http://` on a non-local host |

The token is only sent over `https://`, or over plain `http://` when the host is
`localhost`/`127.0.0.1`. Everything else is refused so a token cannot leak.

## Safety rules the server enforces

- **No scope → no call.** A token without `content:write` cannot publish.
- **Destructive tools need `confirm: true`.** Without it the tool returns
  `CONFIRM_REQUIRED` and does nothing.
- **`dry_run: true`** on any write returns the exact request that *would* be
  sent, without executing it.
- **Rate limit** per token, default 60 calls/minute.
- **Audit log** for every call, stored server-side, visible in Studio.
- Admin-only endpoints (issuing or revoking tokens) reject MCP tokens and
  require a real Studio session.

## Installing with the CMS

- **Bare metal:** `./install.sh` builds `mcp/` by default (`--no-mcp` skips it)
  and can install the optional HTTP systemd service `rayomand-mcp`.
- **Docker:** the `mcp` service in `compose.yaml` runs the HTTP bridge on
  `127.0.0.1:8077`. Set `RAYOMAND_MCP_TOKEN` to give it a token.
- **Manual:** `cd mcp && npm install && npm run build`, then
  `node dist/index.js stdio`.

## Development

```bash
cd mcp
npm run dev          # run from source with tsx
npm test             # unit + contract tests
npm run build        # emit dist/
```

From the repository root: `npm run mcp`, `npm run mcp:build`, `npm run test:mcp`.

## Troubleshooting

| Message | Cause | Fix |
| --- | --- | --- |
| `RAYOMAND_TOKEN is required` | Env not set | Create a token in Studio and export it |
| `Refusing to send an MCP token over plain HTTP` | Non-local `http://` URL | Use `https://` or set `MCP_ALLOW_INSECURE=1` |
| `This token does not include the "…" scope` | Scope too narrow | Issue a token with that scope |
| `This admin endpoint requires a Studio session` | Used a token on `/api/mcp/tokens` | Those routes are session-only by design |
| `RATE_LIMITED` | Burst limit reached | Wait a minute or raise `RAYOMAND_RATE_PER_MINUTE` |
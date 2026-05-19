# `@42fai/calcom-mcp`

A [Model Context Protocol](https://modelcontextprotocol.io) server for [Cal.com](https://cal.com). Lets Claude (or any MCP-capable client) list your event types, find open slots, and create / reschedule / cancel bookings on your behalf.

> *"Hey Claude, find a 30-minute slot next Tuesday afternoon and book it with sam@example.com."* — and it just does it.

<!-- Loom demo goes here once recorded. Placeholder until then. -->

[![npm version](https://img.shields.io/npm/v/@42fai/calcom-mcp.svg)](https://www.npmjs.com/package/@42fai/calcom-mcp)
[![license](https://img.shields.io/npm/l/@42fai/calcom-mcp.svg)](./LICENSE)

## What you can do with it

Once installed, any MCP client gets these 8 tools:

| Tool | What it does |
|---|---|
| `cal_list_event_types` | List your event types (intro call, demo, etc.) |
| `cal_get_event_type` | Read one event type's full detail |
| `cal_find_slots` | Find available time slots in a date range |
| `cal_create_booking` | Book a slot for an attendee |
| `cal_list_bookings` | List your bookings (upcoming, past, cancelled, etc.) |
| `cal_get_booking` | Read one booking's full detail |
| `cal_cancel_booking` | Cancel a booking |
| `cal_reschedule_booking` | Move a booking to a new time |

That's enough for the conversation above to work end to end.

## Install

You need a Cal.com API key first. Get one at <https://app.cal.com/settings/developer/api-keys>. Test keys start with `cal_`; live keys start with `cal_live_`.

### Claude Desktop

Add this to your `claude_desktop_config.json` (on macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`; on Windows: `%APPDATA%\Claude\claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "calcom": {
      "command": "npx",
      "args": ["-y", "@42fai/calcom-mcp"],
      "env": {
        "CAL_API_KEY": "cal_live_your_key_here"
      }
    }
  }
}
```

Restart Claude Desktop. You should see a 🔌 indicator and `calcom` listed under available tools.

### Claude Code

```bash
claude mcp add calcom -- npx -y @42fai/calcom-mcp
# then add CAL_API_KEY=... to whichever env file Claude Code reads (usually .env)
```

### Cursor

In Cursor settings → MCP → add server:

```json
{
  "name": "calcom",
  "command": "npx",
  "args": ["-y", "@42fai/calcom-mcp"],
  "env": { "CAL_API_KEY": "cal_live_your_key_here" }
}
```

## Configuration

All via env vars. Only `CAL_API_KEY` is required.

| Variable | Default | What it does |
|---|---|---|
| `CAL_API_KEY` | *(required)* | Your Cal.com API key. Must start with `cal_` or `cal_live_`. |
| `CAL_API_BASE` | `https://api.cal.com/v2` | Override if you're testing against a self-hosted Cal.com instance. |
| `CAL_API_VERSION` | `2024-08-13` | Sent as `cal-api-version` header. |
| `CAL_DEFAULT_TIMEZONE` | `UTC` | Fallback IANA timezone when a tool call doesn't supply one. |

## What it does NOT do (v0.1 limitations)

Honest list — these are intentional gaps, not promises in disguise.

- **No pagination over 100 items.** `cal_list_event_types` caps at 100. File an issue if you actually have more.
- **No OAuth.** Personal API key only. Each server instance is one user.
- **No multi-tenant routing.** If you want Cal.com access for several accounts, run several servers with different `CAL_API_KEY`s.
- **No HTTP/SSE transport.** stdio only. (PRs welcome.)
- **No webhooks / event subscriptions.** Out of scope — Cal.com sends webhooks to URLs, MCP doesn't speak that.
- **No recurring-event creation, no team/org event-type management.** v0.1 surfaces personal event types and bookings only.
- **No caching, no retry/backoff.** Every tool call is a fresh HTTP request. We let errors bubble up so you can see them.

See [`docs/SPEC.md`](./docs/SPEC.md) for the full specification, all edge cases, and the acceptance criteria the test suite covers.

## Local development

```bash
git clone https://github.com/42fai/calcom-mcp
cd calcom-mcp
npm install

# Type-check
npm run build

# Run the test suite (44 tests, all mocked — no API key needed)
npm test

# Live test against your Cal.com workspace via MCP Inspector
CAL_API_KEY=cal_test_... npm run inspect
```

## How it's built

- TypeScript (strict)
- `@modelcontextprotocol/sdk` for the protocol
- `zod` for input validation
- Plain `fetch` — no Cal.com SDK (none exists, and we don't need one)
- `vitest` for tests, all of which mock `fetch`

Three source files, ~700 lines total:
- [`src/calcom.ts`](./src/calcom.ts) — HTTP client with branded errors
- [`src/tools.ts`](./src/tools.ts) — the 8 MCP tools and their input schemas
- [`src/index.ts`](./src/index.ts) — server entry point

## License

MIT. See [LICENSE](./LICENSE).

---

Built by [@42fai](https://github.com/42fai). I build production MCP servers and agent integrations for tech teams. Reach me about a project at <https://github.com/42fai>.

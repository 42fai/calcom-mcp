# `@42fai/calcom-mcp` — Specification

## Purpose

A Model Context Protocol server that exposes a user's Cal.com account to LLM agents (Claude Desktop, Claude Code, Cursor, any MCP-capable client) so the agent can list event types, find open slots, book meetings, and inspect bookings on the user's behalf — turning "I need to schedule a call with this person next week" into a single conversational request.

## Scope (v0.1)

Eight tools, stdio transport, single-user (one `CAL_API_KEY` per server instance). No multi-tenant routing, no OAuth flow, no UI.

## Inputs (server-level)

| Input | Type | Required | Constraints | Default |
|---|---|---|---|---|
| `CAL_API_KEY` | env var, string | yes | Must begin with `cal_` (test) or `cal_live_` | none — server refuses to start without it |
| `CAL_API_BASE` | env var, string | no | Full URL to Cal.com API v2 base | `https://api.cal.com/v2` |
| `CAL_API_VERSION` | env var, string | no | Sent as `cal-api-version` header | `2024-08-13` (matches Cal.com docs current) |
| `CAL_DEFAULT_TIMEZONE` | env var, IANA tz string | no | e.g. `Asia/Dhaka`, `America/Los_Angeles` | `UTC` |

Server reads env at startup. Missing/malformed `CAL_API_KEY` → exit code 1 with a one-line message to stderr.

## Tools

For each tool: name, what it does, input shape (Zod), what's returned, errors.

### 1. `cal_list_event_types`

- **Purpose:** List the user's event types so the agent knows what kind of meetings can be booked.
- **Input:** none.
- **Output:** JSON array of `{ id: number, slug: string, title: string, length_minutes: number, description: string | null, hidden: boolean }`. At most 100 items in v0.1 (no pagination — see Excluded).
- **Cal.com endpoint:** `GET /v2/event-types`
- **Errors:** authentication failure → `Error: Cal.com auth failed (check CAL_API_KEY)`. Network failure → bubbles raw message with prefix `Cal.com network error: `.

### 2. `cal_get_event_type`

- **Purpose:** Fetch full detail of one event type (locations, custom fields, scheduling rules) so the agent can describe it to the user before booking.
- **Input:** `{ event_type_id: number }`.
- **Output:** JSON object — the raw event-type payload from Cal.com (no transformation — we want fidelity, the agent can summarize).
- **Cal.com endpoint:** `GET /v2/event-types/{id}`
- **Errors:** 404 → `Error: event type {id} not found`.

### 3. `cal_find_slots`

- **Purpose:** Find available booking slots for an event type within a date range.
- **Input:** `{ event_type_id: number, start: string (ISO-8601 date or datetime), end: string (ISO-8601 date or datetime), timezone?: string }`. Timezone defaults to `CAL_DEFAULT_TIMEZONE`.
- **Output:** JSON object `{ slots: Array<{ start: string (ISO-8601 with tz), end: string (ISO-8601 with tz) }>, count: number, timezone: string }`. Cal.com returns slots grouped by date; we flatten to a list and add `end` (computed from event-type length).
- **Cal.com endpoint:** `GET /v2/slots?eventTypeId={id}&start={start}&end={end}&timeZone={tz}`
- **Errors:** invalid date → `Error: invalid date 'X' (expected ISO-8601 like 2026-05-20 or 2026-05-20T09:00:00Z)`. Range > 31 days → `Error: date range too wide (max 31 days)`.

### 4. `cal_create_booking`

- **Purpose:** Book a slot.
- **Input:** `{ event_type_id: number, start: string (ISO-8601 datetime with offset), attendee_name: string, attendee_email: string, attendee_timezone?: string, notes?: string, location?: string }`.
- **Output:** JSON `{ id: number, uid: string, status: string, start: string, end: string, attendees: Array<{...}>, meeting_url?: string }`.
- **Cal.com endpoint:** `POST /v2/bookings`
- **Errors:** slot taken → `Error: slot unavailable (someone may have just booked it; try cal_find_slots again)`. Invalid email → `Error: invalid attendee_email`.

### 5. `cal_list_bookings`

- **Purpose:** List the user's recent bookings.
- **Input:** `{ status?: "upcoming" | "past" | "cancelled" | "unconfirmed", take?: number (1–100, default 25), skip?: number (default 0) }`.
- **Output:** JSON `{ bookings: Array<{ id, uid, title, start, end, status, attendees }>, count: number }`.
- **Cal.com endpoint:** `GET /v2/bookings` with query params.
- **Errors:** out-of-range `take` → `Error: take must be between 1 and 100`.

### 6. `cal_get_booking`

- **Purpose:** Fetch full detail of a single booking (for "what was the agenda for ENG-123 again?").
- **Input:** `{ booking_uid: string }`. (Cal.com uses `uid`, not numeric id, for the canonical handle.)
- **Output:** JSON — raw booking payload.
- **Cal.com endpoint:** `GET /v2/bookings/{uid}`
- **Errors:** 404 → `Error: booking '{uid}' not found`.

### 7. `cal_cancel_booking`

- **Purpose:** Cancel an upcoming booking.
- **Input:** `{ booking_uid: string, reason?: string }`.
- **Output:** JSON `{ id, uid, status: "cancelled" }`.
- **Cal.com endpoint:** `POST /v2/bookings/{uid}/cancel` with `{ cancellationReason?: reason }`.
- **Errors:** already cancelled → `Error: booking already cancelled`. 404 → `Error: booking '{uid}' not found`.

### 8. `cal_reschedule_booking`

- **Purpose:** Move a booking to a new slot.
- **Input:** `{ booking_uid: string, new_start: string (ISO-8601 datetime), reason?: string }`.
- **Output:** JSON `{ id, uid, status, start, end }` for the new booking (Cal.com issues a new uid on reschedule; we surface both old and new in the response).
- **Cal.com endpoint:** `POST /v2/bookings/{uid}/reschedule` with `{ start: new_start, reschedulingReason?: reason }`.
- **Errors:** new slot taken → `Error: new slot unavailable`. 404 → `Error: booking '{uid}' not found`.

## Behavior

### Standard path (illustrative agent conversation)

1. Agent calls `cal_list_event_types` → sees `{ id: 42, slug: "intro-30", title: "Intro call (30 min)", length_minutes: 30 }`.
2. Agent calls `cal_find_slots({ event_type_id: 42, start: "2026-05-25", end: "2026-05-29", timezone: "Asia/Dhaka" })` → gets 8 slots.
3. Agent picks one, calls `cal_create_booking(...)` → returns confirmed booking with `meeting_url`.

No state lives in the MCP server. Each tool call is one HTTP call to Cal.com (occasionally two for `cal_find_slots` because we fetch event-type length to compute `end`).

### Edge cases

| Case | Input | Expected behavior |
|---|---|---|
| Missing `CAL_API_KEY` | env unset | Exit 1 at startup, stderr: `CAL_API_KEY required (get one at https://app.cal.com/settings/developer/api-keys)` |
| Malformed `CAL_API_KEY` (doesn't start with `cal_`) | env set to `foo` | Same as missing, with `must start with 'cal_' or 'cal_live_'` |
| Cal.com returns 401 | any tool | Return MCP-tool-error: `Cal.com auth failed (check CAL_API_KEY)` |
| Cal.com returns 429 (rate limit) | any tool | Return MCP-tool-error: `Cal.com rate limit hit (120 req/min default); retry in a few seconds` |
| Network failure (timeout, DNS, ECONNREFUSED) | any tool | Return MCP-tool-error: `Cal.com network error: {raw}` |
| `cal_find_slots` with `end` before `start` | `start: 2026-06-01`, `end: 2026-05-01` | Return error: `start must be before end` |
| `cal_find_slots` range > 31 days | `start: 2026-01-01`, `end: 2026-04-01` | Return error: `date range too wide (max 31 days)` |
| `cal_create_booking` with timezone in `start` mismatched with `attendee_timezone` | `start: 2026-05-25T09:00:00Z`, `attendee_timezone: Asia/Dhaka` | Pass both through unchanged; let Cal.com decide. No client-side reconciliation. |
| Empty `cal_list_event_types` result | new Cal.com account | Return `[]`, not an error |
| Concurrent tool calls | 5 simultaneous `cal_find_slots` | All fire in parallel; no in-process serialization. We rely on Cal.com's rate limiter for protection. |
| Cal.com returns unexpected JSON shape | response missing `data` field | Return error: `Cal.com response malformed: {raw json snippet, max 200 chars}` |

### Cal.com v2 API quirks (live-verified 2026-05-19)

The default `cal-api-version` header value of `2024-08-13` does NOT work for every endpoint. Discovered against a real workspace; codified per-tool in `src/tools.ts`.

| Endpoint | Required version header | Notes |
|---|---|---|
| `GET /v2/event-types` | **omit header** | Returns 404 when ANY `cal-api-version` value is sent. Response shape: `{ data: { eventTypeGroups: [{ eventTypes: [...] }] } }`. |
| `GET /v2/event-types/{id}` | **omit header** | Same 404-on-versioned-header quirk as the list endpoint. |
| `GET /v2/slots` | `2024-09-04` | The `2024-08-13` default returns 404. Response shape: `{ data: { "YYYY-MM-DD": [{ start: "..." }] } }` — note `start`, not `time`. |
| `GET /v2/bookings`, `POST /v2/bookings`, `POST /v2/bookings/{uid}/cancel`, `POST /v2/bookings/{uid}/reschedule` | `2024-08-13` (default) | Default works. |

The HTTP client `calcomRequest` accepts two per-call options to handle this: `sendVersionHeader: false` to omit the header entirely, and `apiVersionOverride` to send a different version value.

## Acceptance criteria

Each is testable. Each maps to at least one Vitest test.

- [ ] **AC1** — Server starts only when `CAL_API_KEY` is set and well-formed. Confirmed by integration test: spawn server child process with no env → expect exit code 1 within 2s and stderr containing `CAL_API_KEY required`.
- [ ] **AC2** — Server registers exactly 8 tools with the names from §Tools. Confirmed by unit test: import the tool registry and assert `tools.map(t => t.name).sort()` equals the sorted spec list.
- [ ] **AC3** — Each tool's input schema rejects invalid input with a Zod error before calling Cal.com. Confirmed by 8 unit tests using mocked `fetch`: assert `fetch` is NOT called when schema validation fails.
- [ ] **AC4** — Each tool's success path calls the right Cal.com endpoint with the right method, headers, and body shape. Confirmed by 8 unit tests using mocked `fetch`: assert `fetch.mock.calls[0]` matches expectation.
- [ ] **AC5** — `cal_find_slots` rejects ranges > 31 days and reversed ranges with the exact error strings in §Edge cases. Confirmed by 2 unit tests.
- [ ] **AC6** — All Cal.com error responses (401, 404, 429, 5xx) map to user-readable tool errors per the table above. Confirmed by 4 unit tests with mocked `fetch` returning each status.
- [ ] **AC7** — Tool descriptions and parameter descriptions in the MCP `ListTools` response are non-empty strings. Confirmed by a single test asserting `tool.description.length > 30` for every tool.
- [ ] **AC8** — `npx @42fai/calcom-mcp` (after `npm pack` + `npm install -g`) starts the server and responds to `ListTools` over stdio. Confirmed by an integration test spawning the packed binary and exchanging one MCP frame.

## Explicitly excluded (YAGNI for v0.1)

- **Pagination over 100 items.** Most users have <100 event types. Add when someone complains.
- **OAuth flow.** API-key only. Documented limitation.
- **Multi-account / multi-tenant.** One key per server instance.
- **HTTP/SSE transport.** stdio only.
- **Webhooks / event subscriptions.** Out of scope — Cal.com sends webhooks to URLs, not to MCP clients.
- **Recurring event creation.** Read existing event types, don't create new ones in v0.1.
- **Team/organization event-type management.** v0.1 surfaces only personal event types.
- **Caching.** Every tool call is a fresh HTTP request. Cal.com's 120 req/min is plenty for one user.
- **Retry/backoff on 429.** Surface the error, let the agent decide. (Adding silent retries makes debugging worse.)
- **A pretty CLI.** It's a stdio server. No flags, no `--help`, no banner.
- **Anything beyond Cal.com API v2.** No v1 fallback, no platform/managed-user paths.

## Dependencies & versions (locked at write time)

| Package | Version | Why |
|---|---|---|
| `@modelcontextprotocol/sdk` | `^1.29.0` | MCP server runtime — version verified live |
| `zod` | `^3.23.8` | Input validation. Stay on v3; v4 is still moving. |
| TypeScript | `^5.5.0` | Build tool |
| `vitest` | `^2.0.0` | Test runner |
| `tsx` | `^4.21.0` | Local dev runner |

**No Cal.com SDK.** Cal.com has no official JS/TS SDK. We use `fetch` directly. This is a feature: fewer transitive deps, smaller install, clearer error surfaces.

## Out-of-scope work that the README will document honestly

- Limitations from §Excluded
- Token-handling: stored only in env, never logged
- License: MIT
- "Built by @42fai. I build production MCP servers and agent integrations through [Velto](https://velto.dev) (in development)."

## Provenance

- Cal.com API shape: verified live via `https://cal.com/docs/api-reference/v2/introduction` and `/slots` — auth, rate limits, header conventions confirmed [verified].
- npm name `calcom-mcp`: confirmed available 2026-05-19 via `npm view` [verified].
- npm name `@42fai/calcom-mcp`: confirmed available 2026-05-19 [verified].
- Existing Cal.com MCP repos on GitHub: 3 hobby attempts, all 0 stars, all looking abandoned — opening confirmed [verified].
- `@modelcontextprotocol/sdk` at v1.29.0, `@linear/sdk` not used [verified live via `npm view`].

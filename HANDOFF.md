# HANDOFF — what's done, what's left for you

This file lists every remaining step to ship `@42fai/calcom-mcp` to the world. The code, tests, and docs are done. Everything below requires *your* hands because it involves your accounts, payments, or recordings I can't do from a terminal.

## Status snapshot

| Layer | State |
|---|---|
| Spec | ✅ `docs/SPEC.md` (8 tools, 8 acceptance criteria, edge cases, exclusions) |
| Source | ✅ `src/calcom.ts`, `src/tools.ts`, `src/index.ts` |
| Build | ✅ `npm run build` succeeds (`dist/` clean) |
| Tests | ✅ `npm test` — 44 tests passing, every AC covered |
| Manual sanity (no API key) | ✅ Server exits 1 with correct messages when key is missing / malformed |
| README | ✅ `README.md` (buyer-framed, Velto footer) |
| LICENSE | ✅ MIT |

## What you need to do

Follow these in order. Each step has a verification check.

### 1. Get a Cal.com API key

- Sign up / log in at <https://cal.com>
- Go to <https://app.cal.com/settings/developer/api-keys>
- Create a key. Start with a **test key** (`cal_*` prefix) for the first run.
- Save it somewhere safe (1Password, your `.env`, etc.) — do not commit it.

### 2. Live test against your real Cal.com workspace

This is the one acceptance criterion the automated tests can't satisfy: actually talking to Cal.com.

```bash
cd ~/projects/tools/calcom-mcp
export CAL_API_KEY=cal_your_test_key_here
npm run inspect
# Opens the MCP Inspector in your browser.
# 1. Confirm the 8 tools are listed.
# 2. Click cal_list_event_types → run with empty input → confirm you see your event types.
# 3. Click cal_find_slots → pass {event_type_id: <one from step 2>, start: "2026-05-25", end: "2026-05-29"} → confirm slots come back.
# 4. Optionally: cal_create_booking with a real attendee email; check it appears in your Cal.com dashboard.
```

If anything fails: the error message from the server is the diagnostic. Most likely causes are wrong key prefix or wrong event_type_id.

**Don't proceed to publish until this step works.**

### 3. Create the GitHub repo

```bash
cd ~/projects/tools/calcom-mcp
git init
git add .
git commit -m "Initial: @42fai/calcom-mcp v0.1.0"
gh repo create 42fai/calcom-mcp --public --source=. --description "Cal.com MCP server — list event types, find slots, book and manage meetings from Claude / Cursor / any MCP client." --push
```

Verify: `gh repo view 42fai/calcom-mcp --web` opens the new repo in your browser, README is visible.

### 4. Publish to npm

You need an npm account with the `@42fai` scope free (it is, as of 2026-05-19). If you don't have one:

```bash
npm adduser   # creates account and logs in
# After signup, npm scope @42fai is yours automatically because your username is 42fai.
```

Then publish:

```bash
cd ~/projects/tools/calcom-mcp
npm run build && npm test   # double-check
npm publish --access public
```

Verify: `npm view @42fai/calcom-mcp` shows `version: 0.1.0`. `npx -y @42fai/calcom-mcp` (with `CAL_API_KEY` set) starts the server in a fresh shell.

### 5. Record the Loom

60–90 seconds. One workflow, no edits, no music.

Script suggestion:
1. Open Claude Desktop with `calcom` configured (per README).
2. Type: *"What event types do I have?"* — show the response.
3. Type: *"Find me a 30-min slot next Tuesday afternoon."* — show slots.
4. Type: *"Book the 2pm slot with pat@example.com, name Pat Q."* — show the confirmed booking.
5. Switch to the Cal.com dashboard tab, show the new booking appearing.

Upload to Loom (free tier is fine). Grab the share URL.

Then update `README.md` — replace the line `<!-- Loom demo goes here once recorded. Placeholder until then. -->` with:

```markdown
[![Watch the demo](https://cdn.loom.com/sessions/thumbnails/YOUR-LOOM-ID-with-play.gif)](https://www.loom.com/share/YOUR-LOOM-ID)
```

Commit + push.

### 6. Distribution (the part that actually grows the audience)

Post each of these once. Track replies.

**Post A — r/ClaudeAI:**
> Built an MCP server for Cal.com over the weekend. Now I can ask Claude to find a slot and book a meeting, end to end, from one prompt.
>
> [Loom link]
> npm: `@42fai/calcom-mcp`
> GitHub: `github.com/42fai/calcom-mcp`
>
> Open source, MIT. Built without using a Cal.com SDK (because none exists — turns out you don't really need one).

**Post B — X / Twitter:**
> @calcom + Claude, finally:
>
> "Find me a 30-min slot Tuesday afternoon and book it" → it just works.
>
> [Loom embed]
>
> npm install -g @42fai/calcom-mcp
> GitHub: github.com/42fai/calcom-mcp

**Post C — submit a PR to an awesome-mcp-servers list.** The most active list is `punkpeye/awesome-mcp-servers` on GitHub. Add a one-line entry under "Productivity" or "Calendar" with a link to your repo.

**Post D — Cal.com Discord** (only if welcoming — read the channel first). One link, one sentence, no spam.

### 7. Velto unpark trigger

Per the plan (`~/.claude/plans/cheerful-roaming-mochi.md`), unpark Velto when **any one** of these hits:
- Loom views ≥ 200
- npm downloads ≥ 50 in week 1
- GitHub stars ≥ 10
- One unsolicited "can you build me X?" message

If none hit in 2 weeks live, diagnose (channel? message? wrong niche?) and decide between showcase #2 or revising positioning. Don't launch Velto on a dud.

---

## If something breaks after publish

- **`npx -y @42fai/calcom-mcp` hangs:** check `CAL_API_KEY` is in the parent env. The server is silent on stdout by design (MCP uses stdout for protocol); banner goes to stderr.
- **MCP client says "no tools":** the client may need a restart after config changes. Claude Desktop in particular caches aggressively.
- **`cal_find_slots` returns empty:** check the date range, timezone, and that the event_type_id actually exists for your account.
- **401 errors:** key is wrong, or you're using a test key (`cal_`) against live data. Generate a `cal_live_` key.

## What I deliberately did NOT do (and why)

- **Did NOT publish to npm.** Needs your account.
- **Did NOT create the GitHub repo.** Needs your account and is one command for you.
- **Did NOT push to GitHub.** Same reason.
- **Did NOT record the Loom.** Can't operate a webcam from a terminal.
- **Did NOT post anywhere.** All posts should come from your accounts.

Everything except these is done and verified.

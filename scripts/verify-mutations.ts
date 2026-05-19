/**
 * Live mutation verification — exercises cal_create_booking and
 * cal_cancel_booking end-to-end against a real Cal.com account.
 *
 * Strategy: find a slot ~24h out, book it with a test attendee, then
 * immediately cancel it. Net effect on the calendar: zero (one created,
 * one cancelled entry).
 *
 * Run:  CAL_API_KEY=cal_live_xxx npx tsx scripts/verify-mutations.ts
 */

import { loadConfig } from "../src/calcom.js";
import { TOOLS_BY_NAME } from "../src/tools.js";

const config = loadConfig();
const tool = (name: string) => {
  const t = TOOLS_BY_NAME.get(name);
  if (!t) throw new Error(`unknown tool: ${name}`);
  return t;
};

// Surface raw response bodies on failure
const debugFetch: typeof fetch = async (input, init) => {
  const res = await fetch(input, init);
  if (!res.ok) {
    const text = await res.text();
    console.error(`  [http ${res.status}] ${init?.method ?? "GET"} ${String(input)}`);
    if (init?.body) console.error(`    sent: ${init.body}`);
    console.error(`    body: ${text.slice(0, 500)}`);
    return new Response(text, { status: res.status, headers: res.headers });
  }
  return res;
};

(async () => {
  // 1. Pick an event type
  const eventTypes = (await tool("cal_list_event_types").handler({}, config, debugFetch)) as Array<{
    id: number;
    slug: string;
    length_minutes: number;
  }>;
  if (!Array.isArray(eventTypes) || eventTypes.length === 0) {
    console.error("no event types on account — cannot verify mutations");
    process.exit(1);
  }
  const et = eventTypes[0];
  console.log(`event type: id=${et.id} slug='${et.slug}' (${et.length_minutes}min)`);

  // 2. Find a slot ~24h out (window: +24h .. +48h)
  const now = new Date();
  const start = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const end = new Date(now.getTime() + 48 * 60 * 60 * 1000);
  const slotsResult = (await tool("cal_find_slots").handler(
    {
      event_type_id: et.id,
      start: start.toISOString(),
      end: end.toISOString(),
    },
    config,
    debugFetch,
  )) as { slots: Array<{ start: string }>; count: number };
  console.log(`slots found: ${slotsResult.count}`);
  if (slotsResult.count === 0) {
    console.error("no slots in the 24-48h window — try a wider range");
    process.exit(1);
  }
  const chosenSlot = slotsResult.slots[0].start;
  console.log(`chosen slot: ${chosenSlot}`);

  // 3. Book it
  let bookingUid: string | undefined;
  try {
    const created = (await tool("cal_create_booking").handler(
      {
        event_type_id: et.id,
        start: chosenSlot,
        attendee_name: "MCP Verify",
        attendee_email: "test+calcom-mcp@example.com",
        
      },
      config,
      debugFetch,
    )) as { data?: { uid?: string }; uid?: string };
    bookingUid =
      (created as { data?: { uid?: string } }).data?.uid ??
      (created as { uid?: string }).uid;
    if (!bookingUid) {
      console.error("create_booking succeeded but no uid in response:");
      console.error(JSON.stringify(created, null, 2).slice(0, 500));
      process.exit(1);
    }
    console.log(`booking created: uid=${bookingUid}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`cal_create_booking FAILED: ${msg}`);
    process.exit(1);
  }

  // 4. Cancel it
  try {
    const cancelled = await tool("cal_cancel_booking").handler(
      {
        booking_uid: bookingUid,
        reason: "Automated verification — auto-cancelled by @42fai/calcom-mcp test script",
      },
      config,
      debugFetch,
    );
    const status =
      (cancelled as { data?: { status?: string } }).data?.status ??
      (cancelled as { status?: string }).status ??
      "(no status field)";
    console.log(`booking cancelled: status=${status}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`cal_cancel_booking FAILED (booking ${bookingUid} still live!): ${msg}`);
    process.exit(1);
  }

  console.log("");
  console.log("✅ create + cancel verified end-to-end");
})();

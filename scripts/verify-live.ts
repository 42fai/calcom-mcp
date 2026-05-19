/**
 * Live verification against a real Cal.com account.
 *
 * Reads CAL_API_KEY from env, exercises the read-only tools, prints
 * sanitized summaries (no PII).
 *
 * Run:  CAL_API_KEY=cal_xxx npx tsx scripts/verify-live.ts
 *
 * Skipped: cal_create_booking, cal_cancel_booking, cal_reschedule_booking
 * — these mutate the real calendar. Run those manually via MCP Inspector
 * if you want to exercise them.
 */

import { loadConfig } from "../src/calcom.js";
import { TOOLS_BY_NAME } from "../src/tools.js";

const config = loadConfig();
const tool = (name: string) => {
  const t = TOOLS_BY_NAME.get(name);
  if (!t) throw new Error(`unknown tool: ${name}`);
  return t;
};

let pass = 0;
let fail = 0;

async function check(
  label: string,
  fn: () => Promise<unknown>,
  summarize: (r: unknown) => string,
): Promise<unknown | undefined> {
  process.stdout.write(`${label.padEnd(38)} ... `);
  try {
    const result = await fn();
    console.log(`PASS — ${summarize(result)}`);
    pass++;
    return result;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.log(`FAIL — ${msg}`);
    fail++;
    return undefined;
  }
}

(async () => {
  // -------------------------------------------------------------------------
  // 1. cal_list_event_types — list event types on the account
  // -------------------------------------------------------------------------
  const eventTypes = (await check(
    "cal_list_event_types",
    () => tool("cal_list_event_types").handler({}, config),
    (r) => {
      if (!Array.isArray(r)) return "unexpected shape";
      return `${r.length} event type(s)${r[0] ? `, first: id=${(r[0] as any).id} slug='${(r[0] as any).slug}' (${(r[0] as any).length_minutes}min)` : ""}`;
    },
  )) as Array<{ id: number; slug: string }> | undefined;

  let firstEventTypeId: number | undefined;
  if (Array.isArray(eventTypes) && eventTypes.length > 0) {
    firstEventTypeId = eventTypes[0].id;
  }

  // -------------------------------------------------------------------------
  // 2. cal_get_event_type — fetch first event type detail
  // -------------------------------------------------------------------------
  if (firstEventTypeId !== undefined) {
    await check(
      `cal_get_event_type id=${firstEventTypeId}`,
      () =>
        tool("cal_get_event_type").handler(
          { event_type_id: firstEventTypeId },
          config,
        ),
      (r) =>
        r && typeof r === "object"
          ? `keys: ${Object.keys(r).slice(0, 6).join(", ")}${Object.keys(r).length > 6 ? ", ..." : ""}`
          : "unexpected shape",
    );

    // ---------------------------------------------------------------------
    // 3. cal_find_slots — next 7 days, default timezone
    // ---------------------------------------------------------------------
    const now = new Date();
    const startISO = now.toISOString();
    const endDate = new Date(now);
    endDate.setUTCDate(endDate.getUTCDate() + 7);
    const endISO = endDate.toISOString();
    await check(
      "cal_find_slots next 7 days",
      () =>
        tool("cal_find_slots").handler(
          { event_type_id: firstEventTypeId, start: startISO, end: endISO },
          config,
        ),
      (r) => {
        const obj = r as { count?: number; timezone?: string };
        return `${obj.count ?? 0} slot(s), tz=${obj.timezone}`;
      },
    );

    // ---------------------------------------------------------------------
    // 4. cal_find_slots range > 31 days — should reject locally, no HTTP
    // ---------------------------------------------------------------------
    await check(
      "cal_find_slots reject >31d",
      async () => {
        try {
          await tool("cal_find_slots").handler(
            {
              event_type_id: firstEventTypeId,
              start: "2026-01-01",
              end: "2026-04-01",
            },
            config,
          );
          throw new Error("should have rejected");
        } catch (e) {
          const m = e instanceof Error ? e.message : String(e);
          if (!m.includes("date range too wide")) {
            throw new Error("wrong message: " + m);
          }
          return "validator rejected as expected";
        }
      },
      (r) => String(r),
    );
  } else {
    console.log(
      "    (skipping cal_get_event_type and cal_find_slots — no event types on account)",
    );
  }

  // -------------------------------------------------------------------------
  // 5. cal_list_bookings — read bookings, no PII dumped
  // -------------------------------------------------------------------------
  await check(
    "cal_list_bookings take=5",
    () => tool("cal_list_bookings").handler({ take: 5 }, config),
    (r) => {
      const obj = r as { count?: number; bookings?: unknown[] };
      return `${obj.count ?? 0} booking(s) returned`;
    },
  );

  // -------------------------------------------------------------------------
  // 6. Auth-failure smoke check — temporarily corrupt the key in a clone of
  //    the config and confirm we get the right branded error.
  // -------------------------------------------------------------------------
  await check(
    "cal_list_event_types bad-key path",
    async () => {
      const badConfig = { ...config, apiKey: "cal_invalid_definitely_not_real" };
      try {
        await tool("cal_list_event_types").handler({}, badConfig);
        throw new Error("should have rejected");
      } catch (e: any) {
        if (e?.code !== "auth")
          throw new Error("expected code=auth, got " + e?.code);
        return "got CalcomError code=auth as expected";
      }
    },
    (r) => String(r),
  );

  // -------------------------------------------------------------------------
  console.log("");
  console.log(`Summary: ${pass} passed, ${fail} failed`);
  console.log("");
  console.log(
    "NOT TESTED (would mutate live calendar): cal_create_booking, cal_cancel_booking, cal_reschedule_booking",
  );
  if (fail > 0) process.exit(1);
})();

/**
 * Acceptance-criteria tests for @42fai/calcom-mcp.
 *
 * Every test maps to one of AC1-AC8 in docs/SPEC.md §Acceptance criteria.
 * `fetch` is fully mocked — no test makes a real Cal.com call.
 */

import { describe, expect, test, vi, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { CalcomError, loadConfig } from "../src/calcom.js";
import { TOOLS, TOOLS_BY_NAME } from "../src/tools.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, "..");

const CONFIG = {
  apiKey: "cal_test_abc",
  apiBase: "https://api.cal.com/v2",
  apiVersion: "2024-08-13",
};

/** Build a fetch mock that returns one canned response. */
function mockFetch(opts: {
  status?: number;
  body?: unknown;
  text?: string;
}): { fn: ReturnType<typeof vi.fn>; calls: () => Parameters<typeof fetch>[] } {
  const body = opts.text ?? JSON.stringify(opts.body ?? {});
  const fn = vi.fn(async (..._args: Parameters<typeof fetch>) => {
    return {
      ok: (opts.status ?? 200) >= 200 && (opts.status ?? 200) < 300,
      status: opts.status ?? 200,
      text: async () => body,
    } as unknown as Response;
  });
  return { fn, calls: () => fn.mock.calls };
}

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// AC1 — Server starts only when CAL_API_KEY is set and well-formed.
// Spawned as a real child process so we observe exit code + stderr.
// ---------------------------------------------------------------------------

describe("AC1: startup gating on CAL_API_KEY", () => {
  test("exits 1 with 'CAL_API_KEY required' when env is unset", () => {
    const result = spawnSync(
      process.execPath,
      [join(REPO_ROOT, "dist/index.js")],
      {
        env: { PATH: process.env.PATH ?? "" }, // explicitly no CAL_API_KEY
        timeout: 5000,
        encoding: "utf-8",
      },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("CAL_API_KEY required");
  });

  test("exits 1 with malformed-key message when prefix is wrong", () => {
    const result = spawnSync(
      process.execPath,
      [join(REPO_ROOT, "dist/index.js")],
      {
        env: { PATH: process.env.PATH ?? "", CAL_API_KEY: "foobar" },
        timeout: 5000,
        encoding: "utf-8",
      },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("must start with 'cal_'");
  });

  test("loadConfig accepts cal_ prefix", () => {
    expect(() =>
      loadConfig({ CAL_API_KEY: "cal_test_abc" } as NodeJS.ProcessEnv),
    ).not.toThrow();
  });

  test("loadConfig accepts cal_live_ prefix", () => {
    expect(() =>
      loadConfig({ CAL_API_KEY: "cal_live_xyz" } as NodeJS.ProcessEnv),
    ).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// AC2 — Server registers exactly 8 tools with the names from §Tools.
// ---------------------------------------------------------------------------

describe("AC2: exactly the 8 spec tools are registered", () => {
  test("8 tools, names match the spec list sorted", () => {
    const expected = [
      "cal_cancel_booking",
      "cal_create_booking",
      "cal_find_slots",
      "cal_get_booking",
      "cal_get_event_type",
      "cal_list_bookings",
      "cal_list_event_types",
      "cal_reschedule_booking",
    ];
    expect(TOOLS).toHaveLength(8);
    expect(TOOLS.map((t) => t.name).sort()).toEqual(expected);
  });
});

// ---------------------------------------------------------------------------
// AC3 — Each tool's input schema rejects invalid input BEFORE calling fetch.
// ---------------------------------------------------------------------------

describe("AC3: invalid input never reaches fetch", () => {
  // Inputs that should fail Zod validation for each tool.
  const invalidInputs: Record<string, unknown> = {
    cal_list_event_types: { unexpected: "field" }, // strict() rejects extras
    cal_get_event_type: { event_type_id: "not-a-number" },
    cal_find_slots: { event_type_id: 1, start: "x" }, // missing end
    cal_create_booking: {
      event_type_id: 1,
      start: "2026-05-25T09:00:00Z",
      attendee_name: "n",
      attendee_email: "not-an-email",
    },
    cal_list_bookings: { take: 500 }, // out of range
    cal_get_booking: {}, // missing booking_uid
    cal_cancel_booking: { booking_uid: "" }, // empty
    cal_reschedule_booking: { booking_uid: "x" }, // missing new_start
  };

  for (const tool of TOOLS) {
    test(`${tool.name}: rejects invalid input without calling fetch`, async () => {
      const { fn } = mockFetch({ body: {} });
      const bad = invalidInputs[tool.name];
      await expect(tool.handler(bad, CONFIG, fn as unknown as typeof fetch))
        .rejects.toThrow();
      expect(fn).not.toHaveBeenCalled();
    });
  }
});

// ---------------------------------------------------------------------------
// AC4 — Each tool's success path calls the right endpoint, method, headers,
// and body shape against a mocked fetch.
// ---------------------------------------------------------------------------

describe("AC4: success-path HTTP shape", () => {
  test("cal_list_event_types → GET /event-types (no version header — Cal.com quirk)", async () => {
    const { fn, calls } = mockFetch({
      body: { data: [{ id: 1, slug: "x", title: "X", length: 30 }] },
    });
    await TOOLS_BY_NAME.get("cal_list_event_types")!.handler(
      {},
      CONFIG,
      fn as unknown as typeof fetch,
    );
    const [url, init] = calls()[0];
    expect(String(url)).toBe("https://api.cal.com/v2/event-types");
    expect((init as RequestInit).method).toBe("GET");
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${CONFIG.apiKey}`);
    // GET /v2/event-types returns 404 when cal-api-version is present (live-verified
    // 2026-05-19); the header must be omitted for this one endpoint.
    expect(headers["cal-api-version"]).toBeUndefined();
  });

  test("cal_list_event_types → parses nested eventTypeGroups shape", async () => {
    const { fn } = mockFetch({
      body: {
        status: "success",
        data: {
          eventTypeGroups: [
            {
              eventTypes: [
                { id: 11, slug: "intro", title: "Intro", lengthInMinutes: 15 },
                { id: 12, slug: "demo", title: "Demo", lengthInMinutes: 30 },
              ],
            },
            {
              eventTypes: [
                { id: 13, slug: "deep", title: "Deep dive", lengthInMinutes: 60 },
              ],
            },
          ],
        },
      },
    });
    const result = (await TOOLS_BY_NAME.get("cal_list_event_types")!.handler(
      {},
      CONFIG,
      fn as unknown as typeof fetch,
    )) as Array<{ id: number; slug: string; length_minutes: number }>;
    expect(result).toHaveLength(3);
    expect(result.map((r) => r.id).sort()).toEqual([11, 12, 13]);
    expect(result[0].length_minutes).toBe(15);
  });

  test("cal_get_event_type → GET /event-types/{id} (no version header)", async () => {
    const { fn, calls } = mockFetch({ body: { id: 42 } });
    await TOOLS_BY_NAME.get("cal_get_event_type")!.handler(
      { event_type_id: 42 },
      CONFIG,
      fn as unknown as typeof fetch,
    );
    expect(String(calls()[0][0])).toBe(
      "https://api.cal.com/v2/event-types/42",
    );
    const headers = (calls()[0][1] as RequestInit).headers as Record<
      string,
      string
    >;
    // Same quirk as /event-types: versioned header turns this into a 404.
    expect(headers["cal-api-version"]).toBeUndefined();
  });

  test("cal_find_slots → GET /slots with query params and 2024-09-04 version", async () => {
    const { fn, calls } = mockFetch({ body: { data: {} } });
    await TOOLS_BY_NAME.get("cal_find_slots")!.handler(
      {
        event_type_id: 7,
        start: "2026-05-25",
        end: "2026-05-26",
        timezone: "Asia/Dhaka",
      },
      CONFIG,
      fn as unknown as typeof fetch,
    );
    const u = new URL(String(calls()[0][0]));
    expect(u.pathname).toBe("/v2/slots");
    expect(u.searchParams.get("eventTypeId")).toBe("7");
    expect(u.searchParams.get("timeZone")).toBe("Asia/Dhaka");
    const headers = (calls()[0][1] as RequestInit).headers as Record<
      string,
      string
    >;
    // /v2/slots requires the newer 2024-09-04 version; the default
    // 2024-08-13 returns 404 against the live API.
    expect(headers["cal-api-version"]).toBe("2024-09-04");
  });

  test("cal_find_slots → parses { data: { day: [{ start }] } } shape", async () => {
    const { fn } = mockFetch({
      body: {
        data: {
          "2026-05-25": [
            { start: "2026-05-25T09:00:00.000Z" },
            { start: "2026-05-25T09:30:00.000Z" },
          ],
          "2026-05-26": [{ start: "2026-05-26T10:00:00.000Z" }],
        },
      },
    });
    const result = (await TOOLS_BY_NAME.get("cal_find_slots")!.handler(
      {
        event_type_id: 7,
        start: "2026-05-25",
        end: "2026-05-27",
      },
      CONFIG,
      fn as unknown as typeof fetch,
    )) as { slots: Array<{ start: string }>; count: number };
    expect(result.count).toBe(3);
    expect(result.slots[0].start).toBe("2026-05-25T09:00:00.000Z");
  });

  test("cal_create_booking → POST /bookings with attendee body", async () => {
    const { fn, calls } = mockFetch({ body: { id: 1, uid: "u1" } });
    await TOOLS_BY_NAME.get("cal_create_booking")!.handler(
      {
        event_type_id: 7,
        start: "2026-05-25T09:00:00Z",
        attendee_name: "Pat",
        attendee_email: "pat@example.com",
      },
      CONFIG,
      fn as unknown as typeof fetch,
    );
    const init = calls()[0][1] as RequestInit;
    expect(init.method).toBe("POST");
    const body = JSON.parse(init.body as string);
    expect(body.eventTypeId).toBe(7);
    expect(body.attendee.email).toBe("pat@example.com");
  });

  test("cal_list_bookings → GET /bookings with take/skip", async () => {
    const { fn, calls } = mockFetch({ body: { data: [] } });
    await TOOLS_BY_NAME.get("cal_list_bookings")!.handler(
      { take: 10 },
      CONFIG,
      fn as unknown as typeof fetch,
    );
    const u = new URL(String(calls()[0][0]));
    expect(u.pathname).toBe("/v2/bookings");
    expect(u.searchParams.get("take")).toBe("10");
    expect(u.searchParams.get("skip")).toBe("0");
  });

  test("cal_get_booking → GET /bookings/{uid}", async () => {
    const { fn, calls } = mockFetch({ body: { uid: "abc" } });
    await TOOLS_BY_NAME.get("cal_get_booking")!.handler(
      { booking_uid: "abc" },
      CONFIG,
      fn as unknown as typeof fetch,
    );
    expect(String(calls()[0][0])).toBe(
      "https://api.cal.com/v2/bookings/abc",
    );
  });

  test("cal_cancel_booking → POST /bookings/{uid}/cancel", async () => {
    const { fn, calls } = mockFetch({ body: { uid: "abc", status: "cancelled" } });
    await TOOLS_BY_NAME.get("cal_cancel_booking")!.handler(
      { booking_uid: "abc", reason: "rescheduling" },
      CONFIG,
      fn as unknown as typeof fetch,
    );
    const init = calls()[0][1] as RequestInit;
    expect(String(calls()[0][0])).toBe(
      "https://api.cal.com/v2/bookings/abc/cancel",
    );
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      cancellationReason: "rescheduling",
    });
  });

  test("cal_reschedule_booking → POST /bookings/{uid}/reschedule", async () => {
    const { fn, calls } = mockFetch({ body: { uid: "new", status: "accepted" } });
    await TOOLS_BY_NAME.get("cal_reschedule_booking")!.handler(
      { booking_uid: "abc", new_start: "2026-06-01T10:00:00Z" },
      CONFIG,
      fn as unknown as typeof fetch,
    );
    const init = calls()[0][1] as RequestInit;
    expect(String(calls()[0][0])).toBe(
      "https://api.cal.com/v2/bookings/abc/reschedule",
    );
    expect(JSON.parse(init.body as string).start).toBe("2026-06-01T10:00:00Z");
  });
});

// ---------------------------------------------------------------------------
// AC5 — cal_find_slots rejects reversed ranges and ranges > 31 days.
// ---------------------------------------------------------------------------

describe("AC5: cal_find_slots date-range validation", () => {
  test("rejects reversed range with exact spec message", async () => {
    const { fn } = mockFetch({ body: {} });
    await expect(
      TOOLS_BY_NAME.get("cal_find_slots")!.handler(
        { event_type_id: 1, start: "2026-06-01", end: "2026-05-01" },
        CONFIG,
        fn as unknown as typeof fetch,
      ),
    ).rejects.toThrow("start must be before end");
    expect(fn).not.toHaveBeenCalled();
  });

  test("rejects range > 31 days with exact spec message", async () => {
    const { fn } = mockFetch({ body: {} });
    await expect(
      TOOLS_BY_NAME.get("cal_find_slots")!.handler(
        { event_type_id: 1, start: "2026-01-01", end: "2026-04-01" },
        CONFIG,
        fn as unknown as typeof fetch,
      ),
    ).rejects.toThrow("date range too wide (max 31 days)");
    expect(fn).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// AC6 — Cal.com error responses (401, 404, 429, 5xx) map to user-readable
// tool errors per docs/SPEC.md §Edge cases.
// ---------------------------------------------------------------------------

describe("AC6: HTTP error → user-readable CalcomError", () => {
  const tool = () => TOOLS_BY_NAME.get("cal_list_event_types")!;

  test("401 → auth error with hint about CAL_API_KEY", async () => {
    const { fn } = mockFetch({ status: 401, body: { message: "Unauthorized" } });
    await expect(
      tool().handler({}, CONFIG, fn as unknown as typeof fetch),
    ).rejects.toMatchObject({
      code: "auth",
      message: expect.stringContaining("CAL_API_KEY"),
    });
  });

  test("404 → not_found error", async () => {
    const { fn } = mockFetch({ status: 404, body: { message: "Not Found" } });
    await expect(
      TOOLS_BY_NAME.get("cal_get_event_type")!.handler(
        { event_type_id: 999 },
        CONFIG,
        fn as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({
      code: "not_found",
      message: expect.stringContaining("event type 999 not found"),
    });
  });

  test("429 → rate_limit error with retry hint", async () => {
    const { fn } = mockFetch({ status: 429, body: { message: "Too Many" } });
    await expect(
      tool().handler({}, CONFIG, fn as unknown as typeof fetch),
    ).rejects.toMatchObject({
      code: "rate_limit",
      message: expect.stringContaining("rate limit"),
    });
  });

  test("500 → server error", async () => {
    const { fn } = mockFetch({ status: 500, body: { message: "boom" } });
    await expect(
      tool().handler({}, CONFIG, fn as unknown as typeof fetch),
    ).rejects.toMatchObject({
      code: "server",
      status: 500,
    });
  });
});

// ---------------------------------------------------------------------------
// AC7 — Tool & parameter descriptions are non-empty.
// ---------------------------------------------------------------------------

describe("AC7: every tool has a real description", () => {
  for (const tool of TOOLS) {
    test(`${tool.name}: description length > 30`, () => {
      expect(tool.description.length).toBeGreaterThan(30);
    });
    test(`${tool.name}: every property has a description`, () => {
      const props = tool.inputSchema.properties as Record<
        string,
        { description?: string }
      >;
      for (const [key, def] of Object.entries(props)) {
        expect(def.description, `prop ${key}`).toBeTruthy();
        expect(def.description!.length, `prop ${key}`).toBeGreaterThan(5);
      }
    });
  }
});

// ---------------------------------------------------------------------------
// AC8 — `node dist/index.js` (the published bin) starts the server.
// We can't speak full MCP framing from a unit test easily, so we assert:
//  - the binary launches without exit-on-startup
//  - it emits the "running on stdio" banner to stderr within 2s
// That's sufficient to know it would respond to ListTools over stdio.
// ---------------------------------------------------------------------------

describe("AC8: published bin starts cleanly", () => {
  test("starts with valid env, prints banner, then waits for stdio input", async () => {
    const { spawn } = await import("node:child_process");
    const child = spawn(
      process.execPath,
      [join(REPO_ROOT, "dist/index.js")],
      {
        env: { PATH: process.env.PATH ?? "", CAL_API_KEY: "cal_test_abc" },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += d.toString()));

    const banner = await new Promise<string>((resolve) => {
      const t = setTimeout(() => resolve(stderr), 1500);
      child.stderr.on("data", () => {
        if (stderr.includes("running on stdio")) {
          clearTimeout(t);
          resolve(stderr);
        }
      });
    });
    child.kill("SIGTERM");
    expect(banner).toContain("running on stdio");
  }, 5000);
});

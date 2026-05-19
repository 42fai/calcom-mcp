/**
 * MCP tool definitions for Cal.com.
 *
 * Each tool has:
 *  - a Zod schema (for runtime input validation + JSON-schema generation)
 *  - a JSON-schema-shaped `inputSchema` (what the MCP client sees)
 *  - a `handler` that validates, calls Cal.com, and returns JSON
 *
 * One tool per export. The registry at the bottom is the single source of
 * truth that `index.ts` wires into the MCP server.
 *
 * Spec: docs/SPEC.md §Tools (1–8).
 */

import { z } from "zod";
import { CalcomError, calcomRequest, type CalcomConfig } from "./calcom.js";

/** Default to UTC if neither tool input nor env supplies a timezone. */
const DEFAULT_TZ = process.env.CAL_DEFAULT_TIMEZONE ?? "UTC";

/** Reject any ISO date string we can't parse. */
function parseDate(input: string, field: string): Date {
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) {
    throw new CalcomError(
      "bad_request",
      `invalid ${field} '${input}' (expected ISO-8601 like 2026-05-20 or 2026-05-20T09:00:00Z)`,
    );
  }
  return d;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Schemas (Zod, for runtime validation)
// ---------------------------------------------------------------------------

const ListEventTypesInput = z.object({}).strict();

const GetEventTypeInput = z
  .object({
    event_type_id: z.number().int().positive(),
  })
  .strict();

const FindSlotsInput = z
  .object({
    event_type_id: z.number().int().positive(),
    start: z.string().min(1),
    end: z.string().min(1),
    timezone: z.string().optional(),
  })
  .strict();

const CreateBookingInput = z
  .object({
    event_type_id: z.number().int().positive(),
    start: z.string().min(1),
    attendee_name: z.string().min(1),
    attendee_email: z.string().email("invalid attendee_email"),
    attendee_timezone: z.string().optional(),
    notes: z.string().optional(),
    location: z.string().optional(),
  })
  .strict();

const ListBookingsInput = z
  .object({
    status: z
      .enum(["upcoming", "past", "cancelled", "unconfirmed"])
      .optional(),
    take: z.number().int().min(1).max(100).optional(),
    skip: z.number().int().min(0).optional(),
  })
  .strict();

const GetBookingInput = z
  .object({
    booking_uid: z.string().min(1),
  })
  .strict();

const CancelBookingInput = z
  .object({
    booking_uid: z.string().min(1),
    reason: z.string().optional(),
  })
  .strict();

const RescheduleBookingInput = z
  .object({
    booking_uid: z.string().min(1),
    new_start: z.string().min(1),
    reason: z.string().optional(),
  })
  .strict();

// ---------------------------------------------------------------------------
// JSON-schema shapes (what the MCP `ListTools` response advertises)
// Kept in sync with the Zod schemas by hand — they're small enough.
// ---------------------------------------------------------------------------

const EVENT_TYPE_ID_PROP = {
  type: "number",
  description: "Cal.com numeric event type id (from cal_list_event_types).",
};

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

async function listEventTypes(
  _input: unknown,
  config: CalcomConfig,
  fetchImpl?: typeof fetch,
): Promise<unknown> {
  ListEventTypesInput.parse(_input ?? {});
  // Cal.com quirk discovered against the live API on 2026-05-19:
  // GET /v2/event-types returns 404 when the cal-api-version header is sent,
  // but 200 (with a richer payload) when it's omitted. Other endpoints want
  // the header. So this one tool opts out.
  const data = await calcomRequest<{
    data?:
      | Array<Record<string, unknown>>
      | {
          eventTypeGroups?: Array<{
            eventTypes?: Array<Record<string, unknown>>;
          }>;
        };
  } | Array<Record<string, unknown>>>(
    config,
    "/event-types",
    { sendVersionHeader: false },
    fetchImpl,
  );

  // The live shape is { data: { eventTypeGroups: [{ eventTypes: [...] }] } }.
  // Older / future variants we tolerate: { data: [...] } and a bare array.
  let raw: Array<Record<string, unknown>> = [];
  if (Array.isArray(data)) {
    raw = data;
  } else if (data && typeof data === "object") {
    const inner = (data as { data?: unknown }).data;
    if (Array.isArray(inner)) {
      raw = inner as Array<Record<string, unknown>>;
    } else if (inner && typeof inner === "object") {
      const groups = (inner as { eventTypeGroups?: unknown }).eventTypeGroups;
      if (Array.isArray(groups)) {
        for (const g of groups) {
          const ets = (g as { eventTypes?: unknown }).eventTypes;
          if (Array.isArray(ets)) raw.push(...(ets as Array<Record<string, unknown>>));
        }
      }
    }
  }

  // Project to a tidy shape per spec §1.Output.
  return raw.slice(0, 100).map((et) => ({
    id: et.id,
    slug: et.slug,
    title: et.title,
    length_minutes: et.lengthInMinutes ?? et.length,
    description: et.description ?? null,
    hidden: Boolean(et.hidden),
  }));
}

async function getEventType(
  input: unknown,
  config: CalcomConfig,
  fetchImpl?: typeof fetch,
): Promise<unknown> {
  const { event_type_id } = GetEventTypeInput.parse(input);
  try {
    // Same header quirk as /event-types: the versioned header turns
    // GET /v2/event-types/{id} into a 404. Live-verified 2026-05-19.
    return await calcomRequest(
      config,
      `/event-types/${event_type_id}`,
      { sendVersionHeader: false },
      fetchImpl,
    );
  } catch (err) {
    if (err instanceof CalcomError && err.code === "not_found") {
      throw new CalcomError("not_found", `event type ${event_type_id} not found`);
    }
    throw err;
  }
}

async function findSlots(
  input: unknown,
  config: CalcomConfig,
  fetchImpl?: typeof fetch,
): Promise<unknown> {
  const { event_type_id, start, end, timezone } = FindSlotsInput.parse(input);
  const tz = timezone ?? DEFAULT_TZ;

  const startDate = parseDate(start, "start");
  const endDate = parseDate(end, "end");
  if (startDate.getTime() >= endDate.getTime()) {
    throw new CalcomError("bad_request", "start must be before end");
  }
  const days = (endDate.getTime() - startDate.getTime()) / MS_PER_DAY;
  if (days > 31) {
    throw new CalcomError("bad_request", "date range too wide (max 31 days)");
  }

  const data = await calcomRequest<{
    data?: Record<string, Array<{ time?: string; start?: string } | string>>;
  }>(
    config,
    "/slots",
    {
      query: {
        eventTypeId: event_type_id,
        start,
        end,
        timeZone: tz,
      },
      // /v2/slots requires the newer 2024-09-04 version; the default
      // 2024-08-13 yields a 404. Live-verified 2026-05-19.
      apiVersionOverride: "2024-09-04",
    },
    fetchImpl,
  );

  // Cal.com returns { data: { "2026-05-25": [{ start: "..." }, ...], ... } }.
  // Older docs say `time`; the live API uses `start`. Tolerate both.
  const grouped = data?.data ?? {};
  const slots: Array<{ start: string }> = [];
  for (const dayKey of Object.keys(grouped)) {
    const arr = grouped[dayKey];
    if (!Array.isArray(arr)) continue;
    for (const s of arr) {
      const startISO =
        typeof s === "string" ? s : (s.start ?? s.time);
      if (typeof startISO === "string") slots.push({ start: startISO });
    }
  }
  return { slots, count: slots.length, timezone: tz };
}

async function createBooking(
  input: unknown,
  config: CalcomConfig,
  fetchImpl?: typeof fetch,
): Promise<unknown> {
  const params = CreateBookingInput.parse(input);
  parseDate(params.start, "start");
  try {
    return await calcomRequest(
      config,
      "/bookings",
      {
        method: "POST",
        body: {
          eventTypeId: params.event_type_id,
          start: params.start,
          attendee: {
            name: params.attendee_name,
            email: params.attendee_email,
            timeZone: params.attendee_timezone ?? DEFAULT_TZ,
          },
          ...(params.notes ? { notes: params.notes } : {}),
          ...(params.location ? { location: params.location } : {}),
        },
      },
      fetchImpl,
    );
  } catch (err) {
    if (err instanceof CalcomError && err.code === "bad_request") {
      // Cal.com returns 400/409 for "slot just got taken" — map for clarity
      const msg = String(err.message).toLowerCase();
      if (msg.includes("slot") || msg.includes("unavailable") || msg.includes("conflict")) {
        throw new CalcomError(
          "bad_request",
          "slot unavailable (someone may have just booked it; try cal_find_slots again)",
        );
      }
    }
    throw err;
  }
}

async function listBookings(
  input: unknown,
  config: CalcomConfig,
  fetchImpl?: typeof fetch,
): Promise<unknown> {
  const params = ListBookingsInput.parse(input ?? {});
  const data = await calcomRequest<{
    data?: unknown[];
    pagination?: { totalItems?: number };
  } | unknown[]>(
    config,
    "/bookings",
    {
      query: {
        status: params.status,
        take: params.take ?? 25,
        skip: params.skip ?? 0,
      },
    },
    fetchImpl,
  );
  const bookings = Array.isArray(data) ? data : (data?.data ?? []);
  return { bookings, count: Array.isArray(bookings) ? bookings.length : 0 };
}

async function getBooking(
  input: unknown,
  config: CalcomConfig,
  fetchImpl?: typeof fetch,
): Promise<unknown> {
  const { booking_uid } = GetBookingInput.parse(input);
  try {
    return await calcomRequest(
      config,
      `/bookings/${encodeURIComponent(booking_uid)}`,
      {},
      fetchImpl,
    );
  } catch (err) {
    if (err instanceof CalcomError && err.code === "not_found") {
      throw new CalcomError("not_found", `booking '${booking_uid}' not found`);
    }
    throw err;
  }
}

async function cancelBooking(
  input: unknown,
  config: CalcomConfig,
  fetchImpl?: typeof fetch,
): Promise<unknown> {
  const { booking_uid, reason } = CancelBookingInput.parse(input);
  try {
    return await calcomRequest(
      config,
      `/bookings/${encodeURIComponent(booking_uid)}/cancel`,
      {
        method: "POST",
        body: reason ? { cancellationReason: reason } : {},
      },
      fetchImpl,
    );
  } catch (err) {
    if (err instanceof CalcomError && err.code === "not_found") {
      throw new CalcomError("not_found", `booking '${booking_uid}' not found`);
    }
    if (err instanceof CalcomError && err.code === "bad_request") {
      const msg = String(err.message).toLowerCase();
      if (msg.includes("cancel")) {
        throw new CalcomError("bad_request", "booking already cancelled");
      }
    }
    throw err;
  }
}

async function rescheduleBooking(
  input: unknown,
  config: CalcomConfig,
  fetchImpl?: typeof fetch,
): Promise<unknown> {
  const { booking_uid, new_start, reason } = RescheduleBookingInput.parse(input);
  parseDate(new_start, "new_start");
  try {
    return await calcomRequest(
      config,
      `/bookings/${encodeURIComponent(booking_uid)}/reschedule`,
      {
        method: "POST",
        body: {
          start: new_start,
          ...(reason ? { reschedulingReason: reason } : {}),
        },
      },
      fetchImpl,
    );
  } catch (err) {
    if (err instanceof CalcomError && err.code === "not_found") {
      throw new CalcomError("not_found", `booking '${booking_uid}' not found`);
    }
    if (err instanceof CalcomError && err.code === "bad_request") {
      const msg = String(err.message).toLowerCase();
      if (msg.includes("slot") || msg.includes("unavailable") || msg.includes("conflict")) {
        throw new CalcomError("bad_request", "new slot unavailable");
      }
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Public registry: name → { description, inputSchema, handler }
// ---------------------------------------------------------------------------

export type ToolHandler = (
  input: unknown,
  config: CalcomConfig,
  fetchImpl?: typeof fetch,
) => Promise<unknown>;

export type ToolDefinition = {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties?: boolean;
  };
  handler: ToolHandler;
};

export const TOOLS: ToolDefinition[] = [
  {
    name: "cal_list_event_types",
    description:
      "List all of the authenticated user's Cal.com event types so the agent can pick one to book. Returns id, slug, title, length in minutes, description, and hidden flag for up to 100 event types.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    handler: listEventTypes,
  },
  {
    name: "cal_get_event_type",
    description:
      "Fetch full detail (locations, custom fields, scheduling rules) of one Cal.com event type by numeric id. Use after cal_list_event_types to read scheduling constraints before booking.",
    inputSchema: {
      type: "object",
      properties: {
        event_type_id: EVENT_TYPE_ID_PROP,
      },
      required: ["event_type_id"],
      additionalProperties: false,
    },
    handler: getEventType,
  },
  {
    name: "cal_find_slots",
    description:
      "Find available time slots for a Cal.com event type within a date range (max 31 days). Pass ISO-8601 dates or datetimes for start and end. Returns slots flattened from Cal.com's date-grouped response. The killer tool: this is what the agent calls before booking.",
    inputSchema: {
      type: "object",
      properties: {
        event_type_id: EVENT_TYPE_ID_PROP,
        start: {
          type: "string",
          description:
            "ISO-8601 date or datetime, e.g. '2026-05-25' or '2026-05-25T09:00:00Z'.",
        },
        end: {
          type: "string",
          description:
            "ISO-8601 date or datetime, must be after start, max 31 days later.",
        },
        timezone: {
          type: "string",
          description:
            "IANA timezone (e.g. 'America/Los_Angeles'). Defaults to CAL_DEFAULT_TIMEZONE or UTC.",
        },
      },
      required: ["event_type_id", "start", "end"],
      additionalProperties: false,
    },
    handler: findSlots,
  },
  {
    name: "cal_create_booking",
    description:
      "Book a specific time slot on a Cal.com event type. Call cal_find_slots first to get valid start times. The booking is created on behalf of the API key owner, with the supplied attendee as the meeting guest.",
    inputSchema: {
      type: "object",
      properties: {
        event_type_id: EVENT_TYPE_ID_PROP,
        start: {
          type: "string",
          description:
            "ISO-8601 datetime with offset (e.g. '2026-05-25T14:00:00Z'). Must match an available slot from cal_find_slots.",
        },
        attendee_name: {
          type: "string",
          description: "Full name of the person being booked in.",
        },
        attendee_email: {
          type: "string",
          description: "Email address of the attendee.",
        },
        attendee_timezone: {
          type: "string",
          description:
            "IANA timezone for the attendee. Defaults to CAL_DEFAULT_TIMEZONE or UTC.",
        },
        notes: {
          type: "string",
          description: "Optional notes shown to both parties.",
        },
        location: {
          type: "string",
          description:
            "Optional location override (e.g. 'phone', 'zoom'); usually omit and let Cal.com use the event type default.",
        },
      },
      required: ["event_type_id", "start", "attendee_name", "attendee_email"],
      additionalProperties: false,
    },
    handler: createBooking,
  },
  {
    name: "cal_list_bookings",
    description:
      "List the authenticated user's Cal.com bookings, optionally filtered by status. Defaults to 25 results; pass take (1–100) and skip for pagination.",
    inputSchema: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: ["upcoming", "past", "cancelled", "unconfirmed"],
          description: "Filter to a single status. Omit for all bookings.",
        },
        take: {
          type: "number",
          description: "How many bookings to return (1–100, default 25).",
        },
        skip: {
          type: "number",
          description: "How many to skip (default 0).",
        },
      },
      additionalProperties: false,
    },
    handler: listBookings,
  },
  {
    name: "cal_get_booking",
    description:
      "Fetch full detail of one Cal.com booking by its uid (the canonical handle Cal.com uses, not the numeric id).",
    inputSchema: {
      type: "object",
      properties: {
        booking_uid: {
          type: "string",
          description: "The booking uid from cal_list_bookings.",
        },
      },
      required: ["booking_uid"],
      additionalProperties: false,
    },
    handler: getBooking,
  },
  {
    name: "cal_cancel_booking",
    description:
      "Cancel an upcoming Cal.com booking by its uid. Optional reason is shown to Cal.com participants.",
    inputSchema: {
      type: "object",
      properties: {
        booking_uid: {
          type: "string",
          description: "The booking uid to cancel.",
        },
        reason: {
          type: "string",
          description:
            "Optional cancellation reason shared with the other party.",
        },
      },
      required: ["booking_uid"],
      additionalProperties: false,
    },
    handler: cancelBooking,
  },
  {
    name: "cal_reschedule_booking",
    description:
      "Move a Cal.com booking to a new start time. Cal.com issues a new uid on reschedule; the response carries the new booking.",
    inputSchema: {
      type: "object",
      properties: {
        booking_uid: {
          type: "string",
          description: "The booking uid to reschedule.",
        },
        new_start: {
          type: "string",
          description:
            "ISO-8601 datetime for the new start (must be an available slot per cal_find_slots).",
        },
        reason: {
          type: "string",
          description: "Optional rescheduling reason shared with participants.",
        },
      },
      required: ["booking_uid", "new_start"],
      additionalProperties: false,
    },
    handler: rescheduleBooking,
  },
];

/** Convenience: name → tool definition. */
export const TOOLS_BY_NAME: Map<string, ToolDefinition> = new Map(
  TOOLS.map((t) => [t.name, t]),
);

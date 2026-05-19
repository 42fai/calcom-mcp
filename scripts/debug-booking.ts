import { loadConfig } from "../src/calcom.js";
import { TOOLS_BY_NAME } from "../src/tools.js";

const config = loadConfig();

// Wrap fetch to print exactly what we send + receive
const debugFetch: typeof fetch = async (input, init) => {
  console.log("→", init?.method ?? "GET", String(input));
  if (init?.body) console.log("  body:", init.body);
  const res = await fetch(input, init);
  const text = await res.text();
  console.log("←", res.status, text.slice(0, 400));
  return new Response(text, {
    status: res.status,
    headers: res.headers,
  });
};

(async () => {
  try {
    const r = await TOOLS_BY_NAME.get("cal_create_booking")!.handler(
      {
        event_type_id: 5748137,
        start: "2026-05-21T03:00:00.000Z",
        attendee_name: "MCP Verify",
        attendee_email: "test+calcom-mcp@example.com",
      },
      config,
      debugFetch,
    );
    console.log("OK:", JSON.stringify(r).slice(0, 200));
  } catch (e) {
    console.log("ERR:", e instanceof Error ? e.message : String(e));
  }
})();

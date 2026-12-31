// Static metadata and instructions for the built-in Sky Dive MCP server (skydive/skydive_mcp.py).
// No runtime imports: bundled into harness-mcp-proxy.ts as well as server/index.ts.

export const SKYDIVE_MCP_SERVER = "skydive" as const;
export const SKYDIVE_INTERNAL_MCP_PATH = "/api/internal/skydive/mcp" as const;
export const SKYDIVE_OWNER_REQUEST_META = "skydive/owner_request" as const;

export const SKYDIVE_INSTRUCTIONS =
  "Sky Dive controls the local macOS screen through three tiers: instant (sky_quick), controls by name (sky_controls, sky_find, sky_click, sky_type, sky_key), and whole requests (sky_do). "
  + "Any action that returns needs_approval waits for the owner's 4-digit code from their macOS notification; ask the owner in chat and only call sky_approve with the approval_id and the code they give you.";

export const SKYDIVE_PROMPT =
  "Sky Dive tools (sky_parse, sky_quick, sky_controls, sky_find, sky_click, sky_type, sky_key, sky_do, sky_approve, sky_cancel, sky_stop, sky_box, sky_resume) are available for fast macOS screen control. "
  + "When a Sky Dive tool returns needs_approval, ask the owner in chat and wait for their 4-digit confirmation code before calling sky_approve.";

const STR = { type: "string" } as const;

/** Mirror of skydive/skydive_mcp.py TOOLS for session tool-budget estimation. */
export const SKYDIVE_TOOLS = [
  { name: "sky_parse", description: "Parse a short command with no model and no action.", inputSchema: { type: "object", properties: { said: STR }, required: ["said"] } },
  { name: "sky_quick", description: "Instant tier: scroll and safe keys run at once; other keys/typing need approval.", inputSchema: { type: "object", properties: { said: STR }, required: ["said"] } },
  { name: "sky_controls", description: "List the front app's controls (name, role, place).", inputSchema: { type: "object", properties: { query: STR, limit: { type: "integer" } } } },
  { name: "sky_find", description: "Find a control by name (controls tier, vision fallback).", inputSchema: { type: "object", properties: { target: STR }, required: ["target"] } },
  { name: "sky_click", description: "Click a control by name or x,y.", inputSchema: { type: "object", properties: { target: STR, x: { type: "integer" }, y: { type: "integer" }, button: STR, double: { type: "boolean" } } } },
  { name: "sky_type", description: "Type text (optionally into a named control).", inputSchema: { type: "object", properties: { text: STR, target: STR }, required: ["text"] } },
  { name: "sky_key", description: "Press a key combo.", inputSchema: { type: "object", properties: { keys: STR }, required: ["keys"] } },
  { name: "sky_do", description: "Do a whole request in one go (instant, controls, then vision).", inputSchema: { type: "object", properties: { request: STR }, required: ["request"] } },
  { name: "sky_approve", description: "Run a pending action with the owner's 4-digit code.", inputSchema: { type: "object", properties: { approval_id: STR, code: STR }, required: ["approval_id", "code"] } },
  { name: "sky_cancel", description: "Drop a pending action.", inputSchema: { type: "object", properties: { approval_id: STR }, required: ["approval_id"] } },
  { name: "sky_stop", description: "Stop all Sky Dive actions now.", inputSchema: { type: "object", properties: {} } },
  { name: "sky_box", description: "Thought box beside the cursor: on/off and language (pa or en).", inputSchema: { type: "object", properties: { on: { type: "boolean" }, lang: { type: "string", enum: ["pa", "en"] } } } },
  { name: "sky_resume", description: "Resume after a stop (returns needs_approval).", inputSchema: { type: "object", properties: {} } },
] as const;

import { advanceDaily, isStaff } from "./api.mjs";

const dailyTool = {
  name: "advance_daily_search",
  description: "Run the next configured FirstRole source or vacancy recheck for the current four-hour search window in India. Repeat until completed or partial. A busy result means another invocation holds the lease.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
};

export async function handleMCP(request, env) {
  const reply = (id, payload) => Response.json({ jsonrpc: "2.0", id, ...payload }, {
    headers: { "Cache-Control": "no-store" },
  });
  let message;
  try {
    message = JSON.parse(await request.text());
  } catch {
    return reply(null, { error: { code: -32700, message: "Invalid JSON" } });
  }
  const { id = null, method, params } = message ?? {};
  switch (method) {
    case "server/discover":
      return reply(id, { result: { supportedVersions: ["2026-07-28"], capabilities: { tools: {} } } });
    case "tools/list":
      return reply(id, { result: { tools: [dailyTool] } });
    case "tools/call": {
      if (params?.name !== dailyTool.name)
        return reply(id, { error: { code: -32602, message: "Unknown tool" } });
      try {
        if (!isStaff(request, env)) throw new Error("FirstRole staff access required.");
        const outcome = await advanceDaily(env);
        const result = outcome instanceof Response ? await outcome.json() : outcome;
        return reply(id, { result: {
          content: [{ type: "text", text: JSON.stringify(result) }],
          isError: outcome instanceof Response ? !outcome.ok : Boolean(result.error),
        } });
      } catch (error) {
        return reply(id, { result: {
          content: [{ type: "text", text: error.message }],
          isError: true,
        } });
      }
    }
    default:
      return reply(id, { error: { code: -32601, message: "Unknown method" } });
  }
}

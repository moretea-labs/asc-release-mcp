import { createInterface } from "node:readline";
import { makeReleaseReceipt, resumeRelease } from "./resume.mjs";
import { buildReleasePlan, errorReply, readReleaseStatus } from "./asc.mjs";

const versions = new Set(["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]);
const fields = {
  appId: { type: "string", description: "Explicit App Store Connect numeric app ID" },
  platform: { type: "string", enum: ["IOS", "MAC_OS", "TV_OS", "VISION_OS"] },
  version: { type: "string", description: "Exact App Store marketing version" },
  buildId: { type: "string", description: "Exact ASC build resource UUID (not a version number)" },
  buildNumber: { type: "string", description: "Exact build number" },
  receipt: { type: "object", description: "Pass the receipt object returned by asc_release_plan. Do not edit it." },
};
const makeTool = (name, description, required) => ({
  name, description,
  inputSchema: {
    type: "object", additionalProperties: false, required,
    properties: Object.fromEntries(required.map(key => [key, fields[key]])),
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
});
export const readOnlyTools = [
  makeTool("asc_status", "Read the exact App Store version and associated build. Makes no changes.",
    ["appId", "platform", "version"]),
  makeTool("asc_release_plan", "Check the exact attached build and version preconditions. Does not upload, submit, or verify review readiness.",
    ["appId", "platform", "version", "buildId", "buildNumber"]),
  makeTool("asc_release_resume", "Re-read the exact release from an earlier plan receipt. Returns one next action or shows drift; never writes to Apple.", ["receipt"]),
];

const demoTool = makeTool("asc_demo", "Practice release status lookup on a bundled offline sample. No live credentials or Apple requests.", []);
const demoTarget = { appId: "1234567890", platform: "IOS", version: "1.2.3" };

export async function serveStdio(reader, input = process.stdin, output = process.stdout, options = {}) {
  const tools = options.demo && reader.source === "synthetic_fixture" ? [...readOnlyTools, demoTool] : readOnlyTools;
  let protocol = null;
  let ready = false;
  const write = data => output.write(JSON.stringify(data) + "\n");
  const fail = (id, code, message) => write({ jsonrpc: "2.0", id, error: { code, message } });
  const success = (id, result) => write({ jsonrpc: "2.0", id, result });
  const lines = createInterface({ input, crlfDelay: Infinity, terminal: false });
  for await (const line of lines) {
    if (!line.trim()) continue;
    if (Buffer.byteLength(line) > 65_536) { fail(null, -32600, "Request frame too large"); continue; }
    let message;
    try { message = JSON.parse(line); } catch { fail(null, -32700, "Parse error"); continue; }
    const hasId = message && Object.hasOwn(message, "id");
    const id = hasId && ["string", "number"].includes(typeof message.id) ? message.id : null;
    if (!message || Array.isArray(message) || message.jsonrpc !== "2.0" ||
        typeof message.method !== "string" || (hasId && id === null)) {
      fail(null, -32600, "Invalid request");
      continue;
    }
    if (!hasId) {
      if (message.method === "notifications/initialized" && protocol) ready = true;
      continue;
    }
    if (message.method === "initialize") {
      if (protocol || typeof message.params?.protocolVersion !== "string") {
        fail(id, -32602, "Invalid initialization");
        continue;
      }
      protocol = versions.has(message.params.protocolVersion) ? message.params.protocolVersion : "2025-11-25";
      success(id, { protocolVersion: protocol, capabilities: { tools: {} }, serverInfo: { name: "moretea-asc", version: "0.1.1" } });
      continue;
    }
    if (message.method === "ping") { success(id, {}); continue; }
    if (!ready) { fail(id, -32002, "Server has not been initialized"); continue; }
    if (message.method === "tools/list") { success(id, { tools }); continue; }
    if (message.method !== "tools/call") { fail(id, -32601, "Method not found"); continue; }
    const name = message.params?.name;
    if (!tools.some(tool => tool.name === name)) {
      fail(id, -32602, "Unknown tool. This server does not expose App Store writes.");
      continue;
    }
    try {
      const args = message.params.arguments;
      if (name === "asc_demo" && args && Object.keys(args).length)
        throw new Error("Unexpected demo arguments.");
      let data;
      if (name === "asc_demo") {
        const plan = await buildReleasePlan(reader, { ...demoTarget,
          buildId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", buildNumber: "45" });
        data = await resumeRelease(reader, makeReleaseReceipt(plan));
      } else if (name === "asc_status") data = await readReleaseStatus(reader, args);
      else if (name === "asc_release_resume") {
        if (!args || Object.keys(args).length !== 1 || !Object.hasOwn(args, "receipt"))
          throw new Error("Invalid receipt input");
        data = await resumeRelease(reader, args.receipt);
      } else {
        const plan = await buildReleasePlan(reader, args);
        data = { ...plan, receipt: makeReleaseReceipt(plan) };
      }
      success(id, { content: [{ type: "text", text: JSON.stringify(data) }],
        ...(protocol > "2025-03-26" ? { structuredContent: data } : {}) });
    } catch (error) {
      success(id, { isError: true, content: [{ type: "text", text: JSON.stringify(errorReply(error)) }] });
    }
  }
}

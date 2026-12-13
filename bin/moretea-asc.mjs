#!/usr/bin/env node
import { parseArgs } from "node:util";
import { PublicError, errorReply, createAppleReader, loadFixture, readReleaseStatus, buildReleasePlan } from "../src/asc.mjs";
import { serveStdio } from "../src/mcp.mjs";

const usage = [
  "moretea-asc status --app APP_ID --platform IOS --version 1.2.3 [--fixture FILE]",
  "moretea-asc plan --app APP_ID --platform IOS --version 1.2.3 --build-id UUID --build-number 45 [--fixture FILE]",
  "moretea-asc mcp [--fixture FILE]",
  "No upload, submit, release, or other write commands are available.",
].join("\n");

async function main(argv) {
  if (!argv.length || argv[0] === "--help") { process.stdout.write(usage + "\n"); return; }
  const [command, ...args] = argv;
  if (!["status", "plan", "mcp"].includes(command)) throw new PublicError("UNKNOWN_COMMAND", "This release only supports status, plan, and mcp.");
  const fields = { fixture: { type: "string" }, help: { type: "boolean" } };
  if (command !== "mcp") {
    Object.assign(fields, { app: { type: "string" }, platform: { type: "string" }, version: { type: "string" } });
  }
  if (command === "plan") {
    Object.assign(fields, { "build-id": { type: "string" }, "build-number": { type: "string" } });
  }
  let values;
  try {
    const parsed = parseArgs({ args, options: fields, strict: true, tokens: true });
    const names = parsed.tokens.filter(token => token.kind === "option").map(token => token.name);
    if (new Set(names).size !== names.length) throw new Error("duplicate flag");
    values = parsed.values;
  } catch {
    throw new PublicError("INVALID_ARGUMENTS", "Specify the supported options exactly once. Use --help for usage.");
  }
  if (values.help && command !== "mcp") { process.stdout.write(usage + "\n"); return; }
  if (values.help) { process.stderr.write(usage + "\n"); return; }
  const reader = values.fixture ? await loadFixture(values.fixture) : createAppleReader();
  if (command === "mcp") return serveStdio(reader);
  const target = { appId: values.app, platform: values.platform, version: values.version };
  const result = command === "status"
    ? await readReleaseStatus(reader, target)
    : await buildReleasePlan(reader, { ...target, buildId: values["build-id"], buildNumber: values["build-number"] });
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  if (result.status === "blocked") process.exitCode = 2;
}
try {
  await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(JSON.stringify(errorReply(error)) + "\n");
  process.exitCode = 1;
}

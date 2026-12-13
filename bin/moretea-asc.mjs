#!/usr/bin/env node
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { makeReleaseReceipt, resumeRelease } from "../src/resume.mjs";
import { resolveLocalProfile, setupTerminal } from "../src/local-profile.mjs";
import { PublicError, errorReply, createAppleReader, loadFixture, readReleaseStatus, buildReleasePlan } from "../src/asc.mjs";
import { serveStdio } from "../src/mcp.mjs";

const demoFixture = fileURLToPath(new URL("../fixtures/synthetic-asc.json", import.meta.url));
const demoTarget = { appId: "1234567890", platform: "IOS", version: "1.2.3" };
const usage = [
  "moretea-asc demo  # offline; no Apple account needed",
  "moretea-asc setup  # configure a live Apple key file once in the terminal",
  "moretea-asc status --app APP_ID --platform IOS --version 1.2.3 [--fixture FILE]",
  "moretea-asc plan --app APP_ID --platform IOS --version 1.2.3 --build-id UUID --build-number 45 [--fixture FILE]",
  "moretea-asc resume --receipt FILE [--demo | --fixture FILE]",
  "moretea-asc mcp [--demo | --fixture FILE]",
  "No upload, submit, release, or other write commands are available.",
].join("\n");

async function readReceipt(path) {
  if (!path) throw new PublicError("RECEIPT_REQUIRED", "Save the plan JSON and pass it via --receipt FILE.");
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await file.stat();
    if (!info.isFile() || info.size > 32_768) throw new Error("Invalid receipt file");
    const parsed = JSON.parse(await file.readFile("utf8"));
    return parsed?.receipt ?? parsed;
  } catch {
    throw new PublicError("INVALID_RECEIPT_FILE", "Use a regular bounded JSON file from this tool's plan output.");
  } finally { if (file) await file.close(); }
}

async function main(argv) {
  if (!argv.length || argv[0] === "--help") { process.stdout.write(usage + "\n"); return; }
  const [command, ...args] = argv;
  if (command === "demo" || command === "setup") {
    if (args.length) throw new PublicError("INVALID_ARGUMENTS", "This command does not accept options.");
    const result = command === "setup" ? await setupTerminal()
      : await readReleaseStatus(await loadFixture(demoFixture), demoTarget);
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    return;
  }
  if (!["status", "plan", "resume", "mcp"].includes(command)) throw new PublicError("UNKNOWN_COMMAND", "This release supports demo, setup, status, plan, resume, and mcp.");
  const fields = { fixture: { type: "string" }, help: { type: "boolean" }, demo: { type: "boolean" } };
  if (command === "resume") fields.receipt = { type: "string" };
  if (command === "status" || command === "plan") {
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
  if (values.demo && values.fixture) throw new PublicError("INVALID_ARGUMENTS", "Choose either --demo or --fixture.");
  const fixturePath = values.demo ? demoFixture : values.fixture;
  const reader = fixturePath ? await loadFixture(fixturePath) : createAppleReader((await resolveLocalProfile()).env);
  if (command === "mcp") return serveStdio(reader, process.stdin, process.stdout, { demo: values.demo === true });
  const target = { appId: values.app ?? (values.demo ? demoTarget.appId : undefined),
    platform: values.platform ?? (values.demo ? demoTarget.platform : undefined),
    version: values.version ?? (values.demo ? demoTarget.version : undefined) };
  let result;
  if (command === "resume") result = await resumeRelease(reader, await readReceipt(values.receipt));
  else if (command === "status") result = await readReleaseStatus(reader, target);
  else {
    const plan = await buildReleasePlan(reader, { ...target,
      buildId: values["build-id"] ?? (values.demo ? "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" : undefined),
      buildNumber: values["build-number"] ?? (values.demo ? "45" : undefined) });
    result = { ...plan, receipt: makeReleaseReceipt(plan) };
  }
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  if (["blocked", "ambiguous", "drift"].includes(result.status)) process.exitCode = 2;
}
try {
  await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(JSON.stringify(errorReply(error)) + "\n");
  process.exitCode = 1;
}

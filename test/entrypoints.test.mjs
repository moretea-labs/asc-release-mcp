import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, verify } from "node:crypto";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildReleasePlan, createAppleReader, loadFixture, readReleaseStatus } from "../src/asc.mjs";
import { consumeLocalApproval, requestLocalApproval } from "../src/approval.mjs";

const bin = fileURLToPath(new URL("../bin/moretea-asc.mjs", import.meta.url));
const fixture = fileURLToPath(new URL("../fixtures/synthetic-asc.json", import.meta.url));
const target = { appId: "1234567890", platform: "IOS", version: "1.2.3" };
const expected = { ...target, buildId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", buildNumber: "45" };
const args = ["--fixture", fixture, "--app", target.appId, "--platform", target.platform, "--version", target.version];
const run = (argv, options = {}) => spawnSync(process.execPath, [bin, ...argv], { encoding: "utf8", timeout: 8000, ...options });

test("actual CLI reads the exact version and valid build from offline synthetic fixture", () => {
  const status = run(["status", ...args]);
  assert.equal(status.status, 0, status.stderr);
  assert.equal(status.stderr, "");
  const parsed = JSON.parse(status.stdout);
  assert.equal(parsed.source, "synthetic_fixture");
  assert.equal(parsed.attachedBuild.id, expected.buildId);
  assert.deepEqual(parsed.target, target);
});

test("actual CLI exact plan is deterministic, read-only, and blocked on mismatched build", () => {
  const planArgs = ["plan", ...args, "--build-id", expected.buildId, "--build-number"];
  const run1 = run([...planArgs, "45"]);
  const run2 = run([...planArgs, "45"]);
  assert.equal(run1.status, 0, run1.stderr);
  assert.equal(run1.stdout, run2.stdout);
  const plan = JSON.parse(run1.stdout);
  assert.equal(plan.status, "exact_build_checks_passed");
  assert.equal(plan.appleMutations, false);
  assert.match(plan.digest, /^[a-f0-9]{64}$/);
  assert.ok(plan.notChecked.includes("review_submission"));
  const mismatch = run([...planArgs, "46"]);
  assert.equal(mismatch.status, 2, mismatch.stderr);
  assert.deepEqual(JSON.parse(mismatch.stdout).blockers, ["ATTACHED_BUILD_DOES_NOT_MATCH"]);
});

test("CLI rejects all App Store write commands and keeps supplied arguments out of diagnostics", () => {
  for (const command of ["upload", "submit", "release", "approve"]) {
    const proc = run([command, "secret-input-must-not-leak"]);
    assert.equal(proc.status, 1);
    assert.equal(proc.stdout, "");
    assert.equal(JSON.parse(proc.stderr).code, "UNKNOWN_COMMAND");
    assert.doesNotMatch(proc.stderr, /secret-input-must-not-leak/);
  }
});

test("MCP child stdio handshake lists only read tools, serves exact plan, and refuses submit", () => {
  const frames = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {} } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "asc_release_plan", arguments: expected } },
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "asc_submit", arguments: {} } },
    { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "asc_status", arguments: { ...target, keyFile: "do-not-echo" } } },
  ];
  const proc = run(["mcp", "--fixture", fixture], { input: frames.map(frame => JSON.stringify(frame)).join("\n") + "\n" });
  assert.equal(proc.status, 0, proc.stderr);
  assert.equal(proc.stderr, "");
  const [initial, list, call, write, invalid] = proc.stdout.trim().split("\n").map(JSON.parse);
  assert.equal(initial.result.protocolVersion, "2025-11-25");
  assert.deepEqual(list.result.tools.map(tool => tool.name), ["asc_status", "asc_release_plan", "asc_release_resume"]);
  assert.ok(list.result.tools.every(tool => tool.annotations.readOnlyHint));
  assert.equal(call.result.structuredContent.status, "exact_build_checks_passed");
  assert.equal(write.error.code, -32602);
  assert.equal(invalid.result.isError, true);
  assert.doesNotMatch(proc.stdout, /do-not-echo/);
});

test("fails closed on ambiguous version and unknown app-version/build relationship", async () => {
  const good = await loadFixture(fixture);
  const appVersions = "/v1/apps/" + target.appId + "/appStoreVersions";
  const duplicateReader = {
    source: "synthetic_fixture",
    async json(path) {
      assert.equal(path, appVersions);
      const reply = await good.json(path);
      return { data: [...reply.data, ...reply.data] };
    },
  };
  await assert.rejects(readReleaseStatus(duplicateReader, target), { code: "VERSION_AMBIGUOUS" });
  const unboundReader = {
    source: "synthetic_fixture",
    async json(path) { return path === appVersions ? good.json(path) : { data: null }; },
  };
  const plan = await buildReleasePlan(unboundReader, expected);
  assert.deepEqual(plan.blockers, ["NO_BUILD_ATTACHED"]);
  assert.equal(plan.appleMutations, false);
});

test("Apple reader signs a synthetic P-256 key locally, sends only bounded GETs, and hides upstream details", async () => {
  if (process.platform === "win32") return;
  const dir = await mkdtemp(join(tmpdir(), "asc-release-test-"));
  try {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const file = join(dir, "synthetic.p8");
    await writeFile(file, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
    const env = { ASC_KEY_ID: "FAKEKEY0001", ASC_ISSUER_ID: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", ASC_KEY_FILE: file };
    const local = await loadFixture(fixture);
    const calls = [];
    const apple = createAppleReader(env, async (url, config) => {
      assert.equal(url.origin, "https://api.appstoreconnect.apple.com");
      assert.equal(config.method, "GET");
      assert.equal(config.redirect, "error");
      const [header, payload, signature] = config.headers.authorization.slice(7).split(".");
      assert.equal(JSON.parse(Buffer.from(header, "base64url")).alg, "ES256");
      const claims = JSON.parse(Buffer.from(payload, "base64url"));
      assert.equal(claims.exp - claims.iat, 300);
      assert.equal(claims.aud, "appstoreconnect-v1");
      assert.equal(verify("sha256", Buffer.from(header + "." + payload), {
        key: publicKey, dsaEncoding: "ieee-p1363",
      }, Buffer.from(signature, "base64url")), true);
      calls.push(url.pathname);
      return Response.json(await local.json(url.pathname));
    });
    const result = await readReleaseStatus(apple, target);
    assert.equal(calls.length, 2);
    assert.equal(result.source, "app_store_connect");
    assert.doesNotMatch(JSON.stringify(result), /FAKEKEY|Bearer/);

    const unavailable = createAppleReader(env, async () =>
      new Response("private upstream data", { status: 403 }));
    await assert.rejects(readReleaseStatus(unavailable, target), error =>
      error.code === "ASC_FORBIDDEN" && !error.message.includes("private upstream"));
    const fakeLink = join(dir, "symlink.p8");
    await symlink(file, fakeLink);
    await assert.rejects(readReleaseStatus(createAppleReader({ ...env, ASC_KEY_FILE: fakeLink }, async () => {
      assert.fail("Unsafe key path must fail before any request");
    }), target), { code: "KEY_FILE_UNSAFE" });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

function terminalAnswer(line) {
  const input = new PassThrough();
  const output = new PassThrough();
  input.isTTY = true;
  output.isTTY = true;
  let wrote = false;
  output.on("data", chunk => {
    if (!wrote && chunk.toString().includes("Review the exact release plan")) {
      wrote = true;
      setImmediate(() => input.write(line + "\n"));
    }
  });
  return { input, output };
}

test("the dormant local-only approval primitive binds one exact operation and cannot be replayed", async () => {
  const fixtureClient = await loadFixture(fixture);
  const offline = await buildReleasePlan(fixtureClient, expected);
  const liveSynthetic = await buildReleasePlan({ ...fixtureClient, source: "app_store_connect" }, expected);
  await assert.rejects(requestLocalApproval(liveSynthetic, "submit", new PassThrough(), new PassThrough()), { code: "APPROVAL_LOCAL_ONLY" });
  const invalid = terminalAnswer("SUBMIT " + offline.digest);
  await assert.rejects(requestLocalApproval(offline, "submit", invalid.input, invalid.output), { code: "APPROVAL_PLAN_INVALID" });

  const mock = terminalAnswer("SUBMIT " + liveSynthetic.digest);
  const grant = await requestLocalApproval(liveSynthetic, "submit", mock.input, mock.output);
  const changed = { ...liveSynthetic, target: { ...liveSynthetic.target, buildNumber: "46" } };
  assert.throws(() => consumeLocalApproval(grant, changed, "submit"), { code: "APPROVAL_PLAN_CHANGED" });
  assert.throws(() => consumeLocalApproval(grant, liveSynthetic, "submit"), { code: "APPROVAL_REQUIRED" });

  const next = terminalAnswer("SUBMIT " + liveSynthetic.digest);
  const approved = await requestLocalApproval(liveSynthetic, "submit", next.input, next.output);
  assert.doesNotThrow(() => consumeLocalApproval(approved, liveSynthetic, "submit"));
  assert.throws(() => consumeLocalApproval(approved, liveSynthetic, "submit"), { code: "APPROVAL_REQUIRED" });
});

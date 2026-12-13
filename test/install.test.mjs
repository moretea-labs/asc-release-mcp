import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { resolveLocalProfile, saveLocalProfile } from "../src/local-profile.mjs";

const run = (args, env = {}) => spawnSync(process.execPath, ["bin/moretea-asc.mjs", ...args], {
  encoding: "utf8", env: { ...process.env, ASC_KEY_FILE: "", ASC_KEY_ID: "", ASC_ISSUER_ID: "", ...env },
});

test("demo ignores a misconfigured live profile and needs no key or path", () => {
  const cli = run(["demo"], { ASC_KEY_ID: "INVALID_PARTIAL" });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(JSON.parse(cli.stdout).source, "synthetic_fixture");
});

test("resume accepts saved CLI plan JSON and returns one exact next action", async () => {
  const base = await mkdtemp(join(tmpdir(), "asc-resume-cli-"));
  try {
    const file = join(base, "r.json");
    const plan = run(["plan", "--demo"]);
    assert.equal(plan.status, 0, plan.stderr);
    assert.equal(JSON.parse(plan.stdout).receipt.kind, "release_receipt");
    await writeFile(file, plan.stdout);
    const result = run(["resume", "--demo", "--receipt", file]);
    assert.equal(result.status, 0, result.stderr);
    const data = JSON.parse(result.stdout);
    assert.equal(data.source, "synthetic_fixture");
    assert.equal(data.nextAction.code, "review_remaining_checks");
    assert.equal(data.appleMutations, false);
  } finally { await rm(base, { recursive: true, force: true }); }
});

test("setup cannot be invoked by a non-interactive process", () => {
  const cli = run(["setup"]);
  assert.equal(cli.status, 1);
  assert.equal(JSON.parse(cli.stderr).code, "TTY_REQUIRED");
});

test("profile stores owner-only reference, refuses replacement and no partial-env mixing", async () => {
  const base = await mkdtemp(join(tmpdir(), "asc-profile-"));
  try {
    const path = join(base, "AuthKey_SYNTHETIC8.p8");
    await writeFile(path, "# Synthetic filesystem fixture; not a usable Apple key. ".repeat(2), {mode:0o600});
    const env = {XDG_CONFIG_HOME: base};
    const config = {ASC_KEY_FILE:path, ASC_KEY_ID:"SYNTHETIC8", ASC_ISSUER_ID:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"};
    await saveLocalProfile(config,env,base);
    const stored = join(base,"moretea-asc","profile.json");
    assert.equal((await stat(stored)).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(await readFile(stored,"utf8")), config);
    await assert.rejects(saveLocalProfile(config,env,base), {code:"PROFILE_EXISTS"});
    assert.deepEqual(await resolveLocalProfile(env,base),{source:"local_profile",env:config});
    await assert.rejects(resolveLocalProfile({...env,ASC_KEY_ID:"PARTIAL"},base),{code:"INVALID_LOCAL_PROFILE"});
  } finally { await rm(base, { recursive: true, force: true }); }
});

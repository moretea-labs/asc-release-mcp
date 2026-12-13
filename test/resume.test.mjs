import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildReleasePlan, loadFixture, PublicError } from "../src/asc.mjs";
import { makeReleaseReceipt, resumeRelease } from "../src/resume.mjs";

const fixture = fileURLToPath(new URL("../fixtures/synthetic-asc.json", import.meta.url));
const target = {
  appId: "1234567890", platform: "IOS", version: "1.2.3",
  buildId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", buildNumber: "45",
};
async function prepare() {
  const reader = await loadFixture(fixture);
  const plan = await buildReleasePlan(reader, target);
  const receipt = makeReleaseReceipt(plan);
  const reads = [];
  return {
    reader, plan, receipt, reads,
    change(fn) {
      return {
        source: reader.source,
        async json(path, query) {
          reads.push({ path, query });
          return fn(await reader.json(path), path);
        },
      };
    },
  };
}

test("compact receipt round-trip rereads only the exact version and build, with one next action", async () => {
  const { receipt, change, reads } = await prepare();
  assert.ok(Buffer.byteLength(JSON.stringify(receipt)) < 600);
  const safeRoundTrip = JSON.parse(JSON.stringify(receipt));
  const result = await resumeRelease(change(value => value), safeRoundTrip);
  assert.equal(result.status, "continue");
  assert.deepEqual(result.changes, []);
  assert.equal(result.nextAction.code, "review_remaining_checks");
  assert.deepEqual(Object.keys(result.nextAction), ["code", "description"]);
  assert.deepEqual(result.receipt, receipt);
  assert.equal(result.appleMutations, false);
  assert.equal(reads.length, 2);
  assert.equal(reads[0].path, "/v1/apps/1234567890/appStoreVersions");
  assert.equal(reads[0].query["filter[platform]"], target.platform);
  assert.equal(reads[0].query["filter[versionString]"], target.version);
  assert.match(reads[1].path, /^\/v1\/appStoreVersions\/[a-f0-9-]+\/build$/);
});

test("changed build is drift, and an empty relationship does not recommend an upload", async () => {
  const { receipt, change } = await prepare();
  const switched = await resumeRelease(change((value, path) => {
    if (path.endsWith("/build")) value.data.attributes.version = "46";
    return value;
  }), receipt);
  assert.equal(switched.status, "drift");
  assert.deepEqual(switched.changes, ["ATTACHED_BUILD_CHANGED"]);
  assert.equal(switched.nextAction.code, "verify_attached_build");
  assert.equal(switched.receipt.observation.build.number, "46");

  const detached = await resumeRelease(change((value, path) => path.endsWith("/build") ? { data: null } : value), receipt);
  assert.equal(detached.status, "drift");
  assert.equal(detached.receipt.observation.build, null);
  assert.equal(detached.nextAction.code, "verify_expected_build_binding");
  assert.doesNotMatch(detached.nextAction.description, /upload/i);
});

test("processing and already-in-review each yield a conservative single next action", async () => {
  const { receipt, change } = await prepare();
  const processing = await resumeRelease(change((value, path) => {
    if (path.endsWith("/build")) value.data.attributes.processingState = "PROCESSING";
    return value;
  }), receipt);
  assert.equal(processing.status, "drift");
  assert.equal(processing.nextAction.code, "wait_for_processing");
  assert.deepEqual(processing.changes, ["BUILD_STATE_CHANGED"]);
  const review = await resumeRelease(change((value, path) => {
    if (!path.endsWith("/build")) value.data[0].attributes.appVersionState = "IN_REVIEW";
    return value;
  }), receipt);
  assert.equal(review.status, "drift");
  assert.equal(review.nextAction.code, "check_existing_review_or_release_status");
  assert.deepEqual(review.changes, ["VERSION_STATE_CHANGED"]);
});

test("ambiguous read never retries, claims progress, or exposes raw failure detail", async () => {
  const { receipt, change, reads } = await prepare();
  const ambiguous = await resumeRelease(change(value => ({ data: [...value.data, ...value.data] })), receipt);
  assert.equal(ambiguous.status, "ambiguous");
  assert.equal(ambiguous.reason, "VERSION_AMBIGUOUS");
  assert.equal(ambiguous.nextAction.code, "verify_exact_version");
  assert.equal(ambiguous.current, null);
  assert.equal(reads.length, 1);
  let failures = 0;
  const limited = await resumeRelease({
    source: "synthetic_fixture",
    async json() { failures++; throw new PublicError("ASC_RATE_LIMITED", "private-details"); },
  }, receipt);
  assert.equal(limited.reason, "ASC_RATE_LIMITED");
  assert.equal(failures, 1);
  assert.doesNotMatch(JSON.stringify(limited), /private-details/);
});

test("different source or tampered receipt cannot cause a local key read or network call", async () => {
  const { receipt } = await prepare();
  let calls = 0;
  const wrong = { source: "app_store_connect", async json() { calls++; throw new Error("unreachable"); } };
  const mismatch = await resumeRelease(wrong, receipt);
  assert.equal(mismatch.status, "ambiguous");
  assert.equal(mismatch.reason, "SOURCE_MISMATCH");
  assert.equal(calls, 0);
  await assert.rejects(resumeRelease(wrong, {
    ...receipt, target: { ...receipt.target, buildNumber: "999" },
  }), { code: "RELEASE_RECEIPT_CHANGED" });
  assert.equal(calls, 0);
});

test("modified plan cannot mint a receipt; confirmed release mode drift is explicit", async () => {
  const { receipt, plan, change } = await prepare();
  assert.throws(() => makeReleaseReceipt({
    ...plan, appStoreVersion: { ...plan.appStoreVersion, releaseType: "AFTER_APPROVAL" },
  }), { code: "RELEASE_PLAN_CHANGED" });

  const result = await resumeRelease(change((value, path) => {
    if (!path.endsWith("/build")) value.data[0].attributes.releaseType = "AFTER_APPROVAL";
    return value;
  }), receipt);
  assert.equal(result.status, "drift");
  assert.deepEqual(result.changes, ["RELEASE_TYPE_CHANGED"]);
  assert.equal(result.nextAction.code, "verify_release_method");
});

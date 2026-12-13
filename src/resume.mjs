import { PublicError, buildReleasePlan, errorReply, releaseDigest, validateInput } from "./asc.mjs";

const sources = new Set(["app_store_connect", "synthetic_fixture"]);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const token = /^[a-zA-Z0-9_.-]{1,80}$/;
const checkable = new Set(["PREPARE_FOR_SUBMISSION", "READY_FOR_REVIEW"]);
const reviewFlow = new Set([
  "WAITING_FOR_REVIEW", "IN_REVIEW", "ACCEPTED", "PENDING_APPLE_RELEASE",
  "PENDING_DEVELOPER_RELEASE", "PROCESSING_FOR_APP_STORE", "READY_FOR_SALE",
  "READY_FOR_DISTRIBUTION", "PREORDER_READY_FOR_SALE",
]);
const versionBlockers = new Set([
  "DEVELOPER_REMOVED_FROM_SALE", "DEVELOPER_REJECTED", "INVALID_BINARY", "METADATA_REJECTED",
  "PENDING_CONTRACT", "REJECTED", "REMOVED_FROM_SALE", "WAITING_FOR_EXPORT_COMPLIANCE",
  "REPLACED_WITH_NEW_VERSION", "NOT_APPLICABLE",
]);

function exactKeys(value, keys) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function optionalToken(value) {
  return value === null || (typeof value === "string" && token.test(value));
}

function snapshot(version, build) {
  if (!exactKeys(version, ["id", "state", "releaseType"]) ||
      typeof version.id !== "string" || !uuid.test(version.id) ||
      !optionalToken(version.state) || !optionalToken(version.releaseType) ||
      !(build === null || (
        exactKeys(build, ["id", "number", "processingState", "expired"]) &&
        typeof build.id === "string" && uuid.test(build.id) &&
        optionalToken(build.number) && optionalToken(build.processingState) &&
        (build.expired === null || typeof build.expired === "boolean")
      ))) {
    throw new PublicError("INVALID_RELEASE_RECEIPT", "The receipt is missing bounded version or build observations.");
  }
  return {
    version: { id: version.id, state: version.state, releaseType: version.releaseType },
    build: build && { id: build.id, number: build.number, processingState: build.processingState, expired: build.expired },
  };
}

function receiptBody(source, target, observation) {
  if (!sources.has(source)) throw new PublicError("INVALID_RELEASE_RECEIPT", "The receipt has an unknown source.");
  return { schemaVersion: 1, kind: "release_receipt", source, target: validateInput(target, true), observation };
}

/** Portable readback context, not an approval or a signature of Apple state. */
export function makeReleaseReceipt(plan) {
  if (!plan || plan.kind !== "release_preflight" || plan.schemaVersion !== 1 || plan.appleMutations !== false) {
    throw new PublicError("INVALID_RELEASE_PLAN", "Use a release preflight created by this tool.");
  }
  const { digest, receipt: _alreadyAttached, ...preflight } = plan;
  if (!/^[a-f0-9]{64}$/.test(digest ?? "") || releaseDigest(preflight) !== digest) {
    throw new PublicError("RELEASE_PLAN_CHANGED", "The preflight has changed. Read the exact version again.");
  }
  const body = receiptBody(plan.source, plan.target, snapshot(plan.appStoreVersion, plan.attachedBuild));
  return { ...body, digest: releaseDigest(body) };
}

function validateReceipt(receipt) {
  if (!exactKeys(receipt, ["schemaVersion", "kind", "source", "target", "observation", "digest"]) ||
      receipt.kind !== "release_receipt" || receipt.schemaVersion !== 1 ||
      !exactKeys(receipt.observation, ["version", "build"]) ||
      typeof receipt.digest !== "string" || !/^[a-f0-9]{64}$/.test(receipt.digest)) {
    throw new PublicError("INVALID_RELEASE_RECEIPT", "Pass the receipt object returned by an exact preflight.");
  }
  const body = receiptBody(receipt.source, receipt.target, snapshot(receipt.observation.version, receipt.observation.build));
  if (releaseDigest(body) !== receipt.digest) {
    throw new PublicError("RELEASE_RECEIPT_CHANGED", "The receipt has changed. Generate a new preflight instead.");
  }
  return body;
}

function differences(before, after) {
  const result = [];
  if (before.version.id !== after.version.id) result.push("VERSION_ID_CHANGED");
  if (before.version.state !== after.version.state) result.push("VERSION_STATE_CHANGED");
  if (before.version.releaseType !== after.version.releaseType) result.push("RELEASE_TYPE_CHANGED");
  if (before.build?.id !== after.build?.id || before.build?.number !== after.build?.number) result.push("ATTACHED_BUILD_CHANGED");
  if (before.build && after.build && before.build.id === after.build.id &&
      (before.build.processingState !== after.build.processingState || before.build.expired !== after.build.expired)) {
    result.push("BUILD_STATE_CHANGED");
  }
  return result;
}

const action = (code, description) => ({ code, description });

/** One fresh exact readback, one actionable answer; no retries, uploads or edits. */
export async function resumeRelease(reader, receipt) {
  const saved = validateReceipt(receipt);
  const base = { schemaVersion: 1, kind: "release_resume", source: saved.source, target: saved.target,
    appleMutations: false, previous: saved.observation };
  const ambiguous = (reason, nextAction) => ({
    ...base, status: "ambiguous", reason, changes: [], current: null, nextAction,
  });
  if (reader?.source !== saved.source) {
    return ambiguous("SOURCE_MISMATCH", action("use_matching_receipt_source",
      "Use the same live or fixture mode that created this receipt."));
  }

  let plan;
  try {
    plan = await buildReleasePlan(reader, saved.target);
  } catch (error) {
    const { code } = errorReply(error);
    const allowed = new Set([
      "VERSION_AMBIGUOUS", "VERSION_READ_INCOMPLETE", "VERSION_NOT_FOUND", "BUILD_READ_INCOMPLETE",
      "AUTH_NOT_CONFIGURED", "KEY_FILE_UNSAFE", "ASC_AUTH_FAILED", "ASC_FORBIDDEN",
      "ASC_NOT_FOUND", "ASC_RATE_LIMITED", "ASC_HTTP_FAILURE", "ASC_RESPONSE_UNAVAILABLE", "FIXTURE_MISS",
    ]);
    const reason = allowed.has(code) ? code : "EXACT_READ_UNAVAILABLE";
    const nextAction = ["AUTH_NOT_CONFIGURED", "KEY_FILE_UNSAFE", "ASC_AUTH_FAILED", "ASC_FORBIDDEN"].includes(reason)
      ? action("check_local_asc_access", "Verify the local read-only key and app access before running resume again.")
      : action("verify_exact_version", "Verify the exact app, platform and version in App Store Connect before continuing.");
    return ambiguous(reason, nextAction);
  }

  const current = snapshot(plan.appStoreVersion, plan.attachedBuild);
  const changes = differences(saved.observation, current);
  const settled = {
    ...base, status: changes.length ? "drift" : "continue",
    changes, current, receipt: makeReleaseReceipt(plan),
  };

  let nextAction;
  const state = current.version.state;
  const build = current.build;
  if (changes.includes("VERSION_ID_CHANGED")) {
    nextAction = action("reconcile_version_identity", "Confirm which App Store version record you intend to use; its resource ID changed.");
  } else if (changes.includes("RELEASE_TYPE_CHANGED")) {
    nextAction = action("verify_release_method", "Confirm the release method on this exact version; it changed since the saved receipt.");
  } else if (reviewFlow.has(state)) {
    nextAction = action("check_existing_review_or_release_status",
      "Check the existing review or release in App Store Connect instead of preparing a new submission.");
  } else if (versionBlockers.has(state)) {
    nextAction = action("inspect_version_blocker", "Open this exact App Store version and resolve its current blocking state.");
  } else if (!checkable.has(state)) {
    return { ...settled, status: "ambiguous", reason: "VERSION_STATE_UNVERIFIED",
      nextAction: action("verify_exact_version", "Confirm this version's status in App Store Connect.") };
  } else if (!build) {
    nextAction = action("verify_expected_build_binding",
      "In App Store Connect, verify whether the expected build is already available and should be attached to this exact version.");
  } else if (build.id !== saved.target.buildId || build.number !== saved.target.buildNumber) {
    nextAction = action("verify_attached_build",
      "Check the attached build ID and build number against the expected release build.");
  } else if (build.expired === null || !build.processingState) {
    return { ...settled, status: "ambiguous", reason: "BUILD_STATE_UNVERIFIED",
      nextAction: action("inspect_attached_build_state", "Confirm processing and expiry for the attached build in App Store Connect.") };
  } else if (build.expired) {
    nextAction = action("inspect_expired_build", "Inspect why this exact build expired before choosing a replacement.");
  } else if (build.processingState === "PROCESSING") {
    nextAction = action("wait_for_processing", "Wait for this exact build's processing state to settle, then run resume again.");
  } else if (build.processingState !== "VALID") {
    nextAction = action("inspect_build_processing", "Check the processing result for this exact build before continuing.");
  } else {
    nextAction = action("review_remaining_checks",
      "Review metadata, agreements and export compliance; the exact version and attached build checks passed.");
  }
  return { ...settled, nextAction };
}

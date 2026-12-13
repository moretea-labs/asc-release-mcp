import { createPrivateKey, sign, createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";

const origin = "https://api.appstoreconnect.apple.com";
const platformSet = new Set(["IOS", "MAC_OS", "TV_OS", "VISION_OS"]);
const appIdPattern = /^\d{1,20}$/;
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const versionPattern = /^\d{1,9}(?:\.\d{1,9}){0,2}$/;
const tokenAudience = "appstoreconnect-v1";
const maxResponse = 2 * 1024 * 1024;

export class PublicError extends Error {
  constructor(code, message) {
    super(message); this.name = "PublicError"; this.code = code;
  }
}

export function errorReply(error) {
  return error instanceof PublicError
    ? { code: error.code, message: error.message }
    : { code: "INTERNAL_FAILURE", message: "The local operation failed without changing App Store Connect." };
}

export function validateInput(input, planning = false) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new PublicError("INVALID_INPUT", "Provide an exact app ID, platform, and App Store version.");
  }
  const fields = planning ? ["appId", "platform", "version", "buildId", "buildNumber"] : ["appId", "platform", "version"];
  if (Object.keys(input).some(field => !fields.includes(field)) ||
      !fields.every(field => typeof input[field] === "string") ||
      !appIdPattern.test(input.appId) || !platformSet.has(input.platform) || !versionPattern.test(input.version) ||
      (planning && (!uuidPattern.test(input.buildId) || !versionPattern.test(input.buildNumber)))) {
    throw new PublicError("INVALID_INPUT", planning
      ? "Use an explicit valid app ID, platform, version, build resource UUID, and build number."
      : "Use an explicit valid app ID, platform, and version.");
  }
  return Object.fromEntries(fields.map(key => [key, input[key]]));
}

async function readPrivateKey(path) {
  if (typeof path !== "string" || !isAbsolute(path) || process.platform === "win32") {
    throw new PublicError("KEY_FILE_UNSAFE", "Use an absolute private key file path on a Unix-like host.");
  }
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await file.stat();
    if (!info.isFile() || (info.mode & 0o077) !== 0 || info.size < 64 || info.size > 16_384 ||
        (typeof process.getuid === "function" && info.uid !== process.getuid())) {
      throw new Error("not a private regular file");
    }
    const pem = await file.readFile();
    try {
      const key = createPrivateKey(pem);
      if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
        throw new Error("not a P-256 private key");
      }
      return key;
    } finally { pem.fill(0); }
  } catch {
    throw new PublicError("KEY_FILE_UNSAFE", "Use an owner-only (chmod 600) P-256 private key file, not a symlink.");
  } finally {
    if (file) await file.close().catch(() => {});
  }
}

// Adapted JWT claims from Forge's MIT App Store Connect adapter; see NOTICE.
// Keep the short-lived signed token inside this transport; it is never returned as tool output.
export function mintTeamToken({ issuerId, keyId, key, issuedAt = Math.floor(Date.now() / 1000) }) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = encode({ alg: "ES256", kid: keyId, typ: "JWT" });
  const payload = encode({ iss: issuerId, aud: tokenAudience, iat: issuedAt, exp: issuedAt + 300 });
  const unsigned = header + "." + payload;
  return unsigned + "." + sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" }).toString("base64url");
}

async function readBoundedJson(response) {
  const reader = response.body?.getReader();
  const chunks = [];
  let size = 0;
  if (!reader) throw new Error("empty response");
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxResponse) throw new Error("response too large");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function createAppleReader(env = process.env, fetchImpl = globalThis.fetch) {
  let keyPromise;
  return {
    source: "app_store_connect",
    async json(path, query) {
      const keyId = env.ASC_KEY_ID;
      const issuerId = env.ASC_ISSUER_ID;
      if (!/^[A-Za-z0-9]{6,32}$/.test(keyId ?? "") || !uuidPattern.test(issuerId ?? "")) {
        throw new PublicError("AUTH_NOT_CONFIGURED", "Set a Team API Key ID and Issuer ID via local environment variables.");
      }
      keyPromise ??= readPrivateKey(env.ASC_KEY_FILE);
      const token = mintTeamToken({ keyId, issuerId, key: await keyPromise });
      const url = new URL(path, origin);
      if (url.origin !== origin || !url.pathname.startsWith("/v1/")) {
        throw new PublicError("UNAUTHORIZED_TARGET", "Only the official App Store Connect API is allowed.");
      }
      url.search = new URLSearchParams(query ?? {}).toString();
      try {
        const res = await fetchImpl(url, {
          method: "GET", redirect: "error", signal: AbortSignal.timeout(10_000),
          headers: { authorization: "Bearer " + token, accept: "application/json" },
        });
        if (!res.ok) {
          void res.body?.cancel().catch(() => {});
          const codes = { 401: "ASC_AUTH_FAILED", 403: "ASC_FORBIDDEN", 404: "ASC_NOT_FOUND", 429: "ASC_RATE_LIMITED" };
          throw new PublicError(codes[res.status] ?? "ASC_HTTP_FAILURE", "App Store Connect returned HTTP " + res.status + ".");
        }
        return await readBoundedJson(res);
      } catch (error) {
        if (error instanceof PublicError) throw error;
        throw new PublicError("ASC_RESPONSE_UNAVAILABLE", "App Store Connect did not return a usable bounded response.");
      }
    },
  };
}

export async function loadFixture(path) {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    const info = await handle.stat();
    if (!info.isFile() || info.size > 65_536) throw new Error("not a bounded file");
    const data = JSON.parse(await handle.readFile("utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data) || data.synthetic !== true) throw new Error("not a synthetic fixture");
    return {
      source: "synthetic_fixture",
      async json(path) {
        if (!Object.hasOwn(data.responses ?? {}, path)) throw new PublicError("FIXTURE_MISS", "Synthetic fixture has no response for this request.");
        return structuredClone(data.responses[path]);
      },
    };
  } catch {
    throw new PublicError("INVALID_FIXTURE", "Use a bounded synthetic fixture JSON file.");
  } finally { if (handle) await handle.close().catch(() => {}); }
}

function short(value) { return typeof value === "string" && /^[a-zA-Z0-9_.-]{1,80}$/.test(value) ? value : null; }

export async function readReleaseStatus(reader, input) {
  const target = validateInput(input);
  const versionData = await reader.json("/v1/apps/" + target.appId + "/appStoreVersions", {
    "filter[platform]": target.platform, "filter[versionString]": target.version, limit: "25",
  });
  if (!Array.isArray(versionData?.data) || versionData.links?.next) {
    throw new PublicError("VERSION_READ_INCOMPLETE", "Could not prove a unique exact App Store version from a complete response.");
  }
  const matches = versionData.data.filter(row => row?.type === "appStoreVersions" &&
    row.attributes?.versionString === target.version && row.attributes?.platform === target.platform);
  if (matches.length !== 1 || !uuidPattern.test(matches[0]?.id ?? "")) {
    throw new PublicError(matches.length > 1 ? "VERSION_AMBIGUOUS" : "VERSION_NOT_FOUND", "Could not identify exactly one matching App Store version.");
  }
  const row = matches[0];
  const linked = await reader.json("/v1/appStoreVersions/" + row.id + "/build");
  if (!linked || !Object.hasOwn(linked, "data")) {
    throw new PublicError("BUILD_READ_INCOMPLETE", "Could not verify the build relationship for that exact version.");
  }
  const b = linked.data;
  if (b !== null && (b?.type !== "builds" || !uuidPattern.test(b.id ?? ""))) {
    throw new PublicError("BUILD_READ_INCOMPLETE", "Could not verify the build relationship for that exact version.");
  }
  return {
    source: reader.source, target,
    appStoreVersion: { id: row.id, state: short(row.attributes?.appVersionState ?? row.attributes?.appStoreState), releaseType: short(row.attributes?.releaseType) },
    attachedBuild: b === null ? null : {
      id: b.id, number: short(b.attributes?.version), processingState: short(b.attributes?.processingState),
      expired: typeof b.attributes?.expired === "boolean" ? b.attributes.expired : null,
    },
  };
}

export function releaseDigest(body) {
  return createHash("sha256").update(JSON.stringify(body)).digest("hex");
}

export async function buildReleasePlan(reader, input) {
  const target = validateInput(input, true);
  const { buildId, buildNumber, ...versionTarget } = target;
  const status = await readReleaseStatus(reader, versionTarget);
  const blockers = [];
  const build = status.attachedBuild;
  if (!build) blockers.push("NO_BUILD_ATTACHED");
  else {
    if (build.id !== buildId || build.number !== buildNumber) blockers.push("ATTACHED_BUILD_DOES_NOT_MATCH");
    if (build.expired !== false) blockers.push("BUILD_EXPIRY_NOT_CLEAR");
    if (build.processingState !== "VALID") blockers.push("BUILD_NOT_VALID");
  }
  if (!["PREPARE_FOR_SUBMISSION", "READY_FOR_REVIEW"].includes(status.appStoreVersion.state)) blockers.push("VERSION_NOT_IN_PREFLIGHT_STATE");
  const body = {
    schemaVersion: 1, kind: "release_preflight", source: reader.source,
    target, appStoreVersion: status.appStoreVersion, attachedBuild: build,
    status: blockers.length ? "blocked" : "exact_build_checks_passed",
    blockers,
    notChecked: ["metadata", "review_submission", "agreements", "export_compliance", "asset_contracts"],
    appleMutations: false,
  };
  return { ...body, digest: releaseDigest(body) };
}

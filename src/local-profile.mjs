import { constants } from "node:fs";
import { mkdir, open, lstat, link, unlink, mkdtemp, rmdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { PublicError } from "./asc.mjs";

const flag = constants.O_NOFOLLOW | constants.O_NONBLOCK;
const envNames = ["ASC_KEY_FILE", "ASC_KEY_ID", "ASC_ISSUER_ID"];
const owns = info => typeof process.getuid !== "function" || info.uid === process.getuid();
const profileDir = (env, home) => join(isAbsolute(env.XDG_CONFIG_HOME ?? "") ? env.XDG_CONFIG_HOME : join(home, ".config"), "moretea-asc");
const bad = () => new PublicError("UNSAFE_LOCAL_PROFILE", "The local ASC profile and private-key file must be owner-only regular files.");
const hint = () => new PublicError("INVALID_LOCAL_PROFILE", "Use an absolute .p8 file path, its Key ID and a Team Issuer ID.");

function normalize(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(k => !envNames.includes(k)) ||
      typeof value.ASC_KEY_FILE !== "string" || !isAbsolute(value.ASC_KEY_FILE) || value.ASC_KEY_FILE.length > 2048 || /[\r\n\0]/.test(value.ASC_KEY_FILE) ||
      !/\.p8$/i.test(value.ASC_KEY_FILE) || !/^[a-z0-9]{6,32}$/i.test(value.ASC_KEY_ID ?? "") ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value.ASC_ISSUER_ID ?? "")) throw hint();
  return Object.fromEntries(envNames.map(k => [k, value[k]]));
}

async function safeDirectory(path) {
  const st = await lstat(path);
  if (!st.isDirectory() || !owns(st) || (st.mode & 0o077) !== 0) throw bad();
}

export async function resolveLocalProfile(env = process.env, home = homedir()) {
  if (envNames.some(k => env[k])) {
    return { source: "environment", env: normalize(Object.fromEntries(envNames.map(k => [k, env[k]]))) };
  }
  if (process.platform === "win32") return { source: "unconfigured", env: {} };
  const directory = profileDir(env, home);
  let file;
  try {
    await safeDirectory(directory);
    file = await open(join(directory, "profile.json"), constants.O_RDONLY | flag);
    const st = await file.stat();
    if (!st.isFile() || !owns(st) || (st.mode & 0o077) !== 0 || st.size > 4096) throw bad();
    return { source: "local_profile", env: normalize(JSON.parse(await file.readFile("utf8"))) };
  } catch (error) {
    if (error?.code === "ENOENT") return { source: "unconfigured", env: {} };
    if (error instanceof PublicError) throw error;
    throw bad();
  } finally { if (file) await file.close(); }
}

export async function saveLocalProfile(value, env = process.env, home = homedir()) {
  if (process.platform === "win32") throw bad();
  const normalized = normalize(value);
  const key = await open(normalized.ASC_KEY_FILE, constants.O_RDONLY | flag).catch(() => { throw bad(); });
  try {
    const check = await key.stat();
    if (!check.isFile() || !owns(check) || (check.mode & 0o077) !== 0 || check.size < 64 || check.size > 16_384) throw bad();
  } finally { await key.close(); }
  const directory = profileDir(env, home);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await safeDirectory(directory);
  const stagedDirectory = await mkdtemp(join(directory, ".setup-"));
  const staged = join(stagedDirectory, "profile.json");
  let file;
  try {
    file = await open(staged, "wx", 0o600);
    try { await file.writeFile(JSON.stringify(normalized) + "\n"); } finally { await file.close(); }
    try { await link(staged, join(directory, "profile.json")); }
    catch (error) {
      if (error?.code === "EEXIST") throw new PublicError("PROFILE_EXISTS", "A local profile already exists and was not changed. To try another account use a complete set of ASC_* environment variables.");
      throw bad();
    }
  } finally {
    await unlink(staged).catch(() => {});
    await rmdir(stagedDirectory).catch(() => {});
  }
}

export async function setupTerminal(input = process.stdin, output = process.stderr) {
  if (!input.isTTY || !output.isTTY) throw new PublicError("TTY_REQUIRED", "Run setup in your terminal; MCP tools cannot read or configure credentials.");
  const prompts = createInterface({ input, output });
  try {
    const raw = (await prompts.question("Path to your Apple .p8 file (not the contents): ")).trim();
    if (raw.includes("\n") || raw.includes("PRIVATE KEY")) throw hint();
    const path = isAbsolute(raw) ? raw : raw.startsWith("~/") ? resolve(homedir(), raw.slice(2)) : resolve(raw);
    const suggested = /^AuthKey_([a-z0-9]{6,32})\.p8$/i.exec(basename(path))?.[1];
    const keyId = (await prompts.question(suggested ? "Key ID [" + suggested + "]: " : "Key ID: ")).trim() || suggested;
    const issuerId = (await prompts.question("Team Issuer ID: ")).trim();
    await saveLocalProfile({ ASC_KEY_FILE: path, ASC_KEY_ID: keyId, ASC_ISSUER_ID: issuerId });
    return { status: "configured", stored: "local_key_reference_only", appleConnectionVerified: false };
  } finally { prompts.close(); }
}

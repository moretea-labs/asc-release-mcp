import { timingSafeEqual } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { PublicError, releaseDigest } from "./asc.mjs";

const liveApprovals = new WeakMap();
const expiresAfter = 120_000;

function exactPlanDigest(plan) {
  if (!plan || plan.kind !== "release_preflight" || plan.source !== "app_store_connect" ||
      plan.status !== "exact_build_checks_passed" || plan.appleMutations !== false) {
    throw new PublicError("APPROVAL_PLAN_INVALID", "Approval needs a live, exact, unblocked preflight.");
  }
  const { digest, ...body } = plan;
  const calculated = releaseDigest(body);
  if (typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest) ||
      !timingSafeEqual(Buffer.from(digest), Buffer.from(calculated))) {
    throw new PublicError("APPROVAL_PLAN_CHANGED", "The exact preflight changed.");
  }
  return digest;
}

// Reserved for future CLI adapter only. There is deliberately no call site in
// the current CLI/MCP product. Require a TTY, an exact digest, and one effect.
export async function requestLocalApproval(plan, operation, input = process.stdin, output = process.stderr) {
  if (!input.isTTY || !output.isTTY || !["upload", "submit"].includes(operation)) {
    throw new PublicError("APPROVAL_LOCAL_ONLY", "This operation requires explicit local terminal approval.");
  }
  const digest = exactPlanDigest(plan);
  const phrase = operation.toUpperCase() + " " + digest;
  const terminal = createInterface({ input, output });
  try {
    const typed = (await terminal.question("Review the exact release plan. To approve one effect, type " + phrase + "\n")).trim();
    if (typed !== phrase) throw new PublicError("APPROVAL_DENIED", "The exact operation was not approved.");
  } catch (error) {
    if (error instanceof PublicError) throw error;
    throw new PublicError("APPROVAL_DENIED", "The exact operation was not approved.");
  } finally { terminal.close(); }
  const approval = Object.freeze({});
  liveApprovals.set(approval, { digest, operation, deadline: Date.now() + expiresAfter });
  return approval;
}

export function consumeLocalApproval(approval, plan, operation) {
  const known = liveApprovals.get(approval);
  if (!known) throw new PublicError("APPROVAL_REQUIRED", "A fresh local approval is required.");
  // Consume even a mismatched use; callers must obtain fresh approval.
  liveApprovals.delete(approval);
  if (known.deadline < Date.now() || known.digest !== exactPlanDigest(plan) || known.operation !== operation) {
    throw new PublicError("APPROVAL_SCOPE_MISMATCH", "Approval does not match this exact release plan and operation.");
  }
}

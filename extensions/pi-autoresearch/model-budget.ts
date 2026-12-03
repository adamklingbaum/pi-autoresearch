import { closeSync, existsSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { AUTO_DIR, ensureParentDir } from "./paths.ts";

interface ModelBudget {
  spentUsd: number;
  overrideUsd?: number;
  checkpoint?: { sessionId: string; costUsd: number };
}

export type BudgetAction =
  | { type: "open"; overrideUsd?: number }
  | { type: "record" | "close" | "clear" };

export type BudgetStop =
  | { type: "limit"; spendUsd: number; limitUsd: number }
  | { type: "error"; message: string };

// Compare integer nanodollars so a small charge is not lost when subtracting
// two larger session totals. Persist dollars for compatibility with old files.
const NANODOLLARS_PER_USD = 1_000_000_000;
const nanodollars = (usd: number) => Math.round(usd * NANODOLLARS_PER_USD);
// Another session holds the lock only for one synchronous read and write.
const LOCK_WAIT_MS = 1_000;
const LOCK_RETRY_MS = 10;
const lockRetrySleeper = new Int32Array(new SharedArrayBuffer(4));

export function modelBudgetPath(workDir: string): string {
  return join(workDir, AUTO_DIR, "model-budget.json");
}

function sessionCost(ctx: ExtensionContext): number {
  let total = 0;
  for (const entry of ctx.sessionManager.getEntries()) {
    if (entry.type === "usage" || entry.type === "compaction" || entry.type === "branch_summary") {
      total += nanodollars(entry.usage?.cost.total ?? 0);
    } else if (entry.type === "message" && (entry.message.role === "assistant" || entry.message.role === "toolResult")) {
      total += nanodollars(entry.message.usage?.cost.total ?? 0);
    }
  }
  if (!Number.isSafeInteger(total) || total < 0) throw new Error("Invalid Pi session cost");
  return total;
}

export function updateModelBudget(
  ctx: ExtensionContext,
  workDir: string,
  action: BudgetAction,
  defaultUsd: number | undefined,
): BudgetStop | null {
  const filePath = modelBudgetPath(workDir);
  const lockPath = `${filePath}.lock`;
  const overrideUsd = action.type === "open" ? action.overrideUsd : undefined;
  const canCreateBudget = action.type === "open" && (defaultUsd !== undefined || overrideUsd !== undefined);
  if (!canCreateBudget && !existsSync(filePath) && !existsSync(lockPath)) return null;
  let ownsLock = false;
  try {
    ensureParentDir(filePath);
    // The exclusive file serializes updates and becomes the snapshot on commit.
    for (const deadline = Date.now() + LOCK_WAIT_MS; !ownsLock;) {
      try {
        closeSync(openSync(lockPath, "wx"));
        ownsLock = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (Date.now() >= deadline) {
          return {
            type: "error",
            message: `The model budget is locked at ${lockPath}. If no Pi process is updating it, delete that lock file; the recorded spend in ${filePath} is kept.`,
          };
        }
        Atomics.wait(lockRetrySleeper, 0, 0, LOCK_RETRY_MS);
      }
    }
    let contents: string | undefined;
    try {
      contents = readFileSync(filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (contents === undefined && !canCreateBudget) return null;

    let budget: ModelBudget;
    try {
      budget = contents === undefined ? { spentUsd: 0 } : JSON.parse(contents);
    } catch (error) {
      if (action.type !== "clear") throw error;
      rmSync(filePath, { force: true });
      return null;
    }
    if (!Number.isFinite(budget.spentUsd) || budget.spentUsd < 0) throw new Error("Invalid recorded spend");
    if (budget.overrideUsd !== undefined && (!Number.isFinite(budget.overrideUsd) || budget.overrideUsd <= 0)) {
      throw new Error("Invalid budget override");
    }
    const sessionId = ctx.sessionManager.getSessionId();
    const checkpoint = budget.checkpoint;
    if (checkpoint && (typeof checkpoint.sessionId !== "string" || !Number.isFinite(checkpoint.costUsd) || checkpoint.costUsd < 0)) {
      throw new Error("Invalid session checkpoint");
    }
    if (checkpoint && checkpoint.sessionId !== sessionId) {
      if (action.type === "close") return null;
      return {
        type: "error",
        message: `The model budget is in use by another Pi session (${checkpoint.sessionId}). Pause or close that session first. ` +
          `If its process is gone, reopen that session to save its spend; if you cannot, remove only the "checkpoint" field from ${filePath} to keep the recorded spend.`,
      };
    }
    if (action.type === "clear") {
      rmSync(filePath, { force: true });
      return null;
    }

    if (overrideUsd !== undefined) budget.overrideUsd = overrideUsd;
    const limitUsd = budget.overrideUsd ?? defaultUsd;
    const limit = limitUsd === undefined ? Infinity : Math.max(1, nanodollars(limitUsd));
    const cost = checkpoint || action.type === "open" ? sessionCost(ctx) : 0;
    const spend = nanodollars(budget.spentUsd) + (checkpoint ? Math.max(0, cost - nanodollars(checkpoint.costUsd)) : 0);
    budget.spentUsd = spend / NANODOLLARS_PER_USD;
    if (action.type === "close") {
      delete budget.checkpoint;
    } else if (checkpoint || (action.type === "open" && spend < limit)) {
      budget.checkpoint = { sessionId, costUsd: cost / NANODOLLARS_PER_USD };
    }
    const nextContents = JSON.stringify(budget) + "\n";
    if (contents !== nextContents) {
      writeFileSync(lockPath, nextContents);
      renameSync(lockPath, filePath);
      ownsLock = false;
    }
    return limitUsd !== undefined && spend >= limit
      ? { type: "limit", spendUsd: budget.spentUsd, limitUsd }
      : null;
  } catch (error) {
    return { type: "error", message: `Could not track the model budget in ${filePath} (fix or delete this file): ${error instanceof Error ? error.message : String(error)}` };
  } finally {
    if (ownsLock) rmSync(lockPath, { force: true });
  }
}

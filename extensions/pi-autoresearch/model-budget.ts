import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { AUTO_DIR, ensureParentDir } from "./paths.ts";

interface ModelBudget {
  spentUsd: number;
  overrideUsd?: number;
  checkpoint?: { sessionId: string; costUsd: number };
}

export function modelBudgetPath(workDir: string): string {
  return join(workDir, AUTO_DIR, "model-budget.json");
}

function sessionCostUsd(ctx: ExtensionContext): number {
  let total = 0;
  for (const entry of ctx.sessionManager.getEntries()) {
    if (entry.type === "usage" || entry.type === "compaction" || entry.type === "branch_summary") {
      total += entry.usage?.cost.total ?? 0;
    } else if (entry.type === "message" && (entry.message.role === "assistant" || entry.message.role === "toolResult")) {
      total += entry.message.usage?.cost.total ?? 0;
    }
  }
  return total;
}

export function updateModelBudget(
  ctx: ExtensionContext,
  workDir: string,
  tracking: boolean,
  defaultUsd: number | undefined,
  overrideUsd?: number,
): string | null {
  const filePath = modelBudgetPath(workDir);
  try {
    let contents: string | undefined;
    try {
      contents = readFileSync(filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (contents === undefined && (!tracking || (defaultUsd === undefined && overrideUsd === undefined))) return null;

    const budget: ModelBudget = contents === undefined ? { spentUsd: 0 } : JSON.parse(contents);
    if (!Number.isFinite(budget.spentUsd) || budget.spentUsd < 0) throw new Error("Invalid recorded spend");
    if (budget.overrideUsd !== undefined && (!Number.isFinite(budget.overrideUsd) || budget.overrideUsd <= 0)) {
      throw new Error("Invalid budget override");
    }
    if (overrideUsd !== undefined) budget.overrideUsd = overrideUsd;
    const limitUsd = budget.overrideUsd ?? defaultUsd;
    const sessionId = ctx.sessionManager.getSessionId();
    const checkpoint = budget.checkpoint;
    if (checkpoint && (typeof checkpoint.sessionId !== "string" || !Number.isFinite(checkpoint.costUsd) || checkpoint.costUsd < 0)) {
      throw new Error("Invalid session checkpoint");
    }
    if (tracking || checkpoint?.sessionId === sessionId) {
      const costUsd = sessionCostUsd(ctx);
      if (checkpoint?.sessionId === sessionId) {
        budget.spentUsd += Math.max(0, costUsd - checkpoint.costUsd);
      }
      budget.checkpoint = tracking ? { sessionId, costUsd } : undefined;
    }

    const spentUsd = budget.spentUsd;
    const reached = limitUsd !== undefined && spentUsd + Number.EPSILON * limitUsd >= limitUsd;
    if (reached && budget.checkpoint?.sessionId === sessionId) delete budget.checkpoint;
    const nextContents = JSON.stringify(budget) + "\n";
    if (contents !== nextContents) {
      ensureParentDir(filePath);
      const temporary = `${filePath}.${randomUUID()}.tmp`;
      try {
        writeFileSync(temporary, nextContents);
        renameSync(temporary, filePath);
      } finally {
        rmSync(temporary, { force: true });
      }
    }
    return reached ? `Model budget reached ($${spentUsd.toFixed(2)} / $${limitUsd.toFixed(2)})` : null;
  } catch (error) {
    return `Could not track the model budget: ${error instanceof Error ? error.message : String(error)}`;
  }
}

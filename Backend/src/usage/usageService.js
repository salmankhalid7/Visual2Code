import { prisma } from "../prisma.js";
import { env } from "../env.js";
import { logger } from "../lib/logger.js";
import { badRequest, httpError } from "../lib/httpError.js";
import { assertCan, Permission } from "../auth/permissions.js";
import { AuditAction, recordAudit } from "../audit/auditLog.js";
import { workspaceOf } from "../ai/credentials.js";
import { catalogEntry } from "../ai/catalog.js";
import { costMicros, formatUsd, priceFor } from "../ai/pricing.js";

const log = logger.child({ component: "usage" });

/**
 * What AI calls cost, per workspace, and the monthly limits:
 *
 *   - the allowance on YOUR platform keys (AI_INCLUDED_MONTHLY_USD), so
 *     free use of your keys can't run up your bill; a workspace's own keys
 *     are not limited by it;
 *   - a limit a workspace's admins may set for all of its AI spending.
 *
 * Months are calendar months in UTC. Limits are checked when a generation
 * starts, so the run that crosses a limit still finishes.
 */

const MICROS = 1_000_000;

/** The first moment of `date`'s month (UTC), and of the next one. */
export function monthBounds(date = new Date()) {
  const start = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
  const end = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));
  return { start, end };
}

/** "2026-11" -> that month's bounds; throws 400 for anything else. */
export function parseMonth(value) {
  if (value === undefined) return monthBounds();
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(value));
  if (!match) throw badRequest("month must look like 2026-11");
  return monthBounds(new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1)));
}

/** "u:12" / "o:<uuid>" for a project's workspace. */
export function workspaceOfProject(project, fallbackUserId) {
  return project?.organizationId ? `o:${project.organizationId}` : `u:${project?.userId ?? fallbackUserId}`;
}

/**
 * Records one AI call and returns its estimated cost (micro-dollars, or
 * null when the model's price is unknown). Never throws: a failed write is
 * logged, and the generation goes on.
 */
export async function recordAiCall({ workspace, userId = null, projectId = null, jobId = null, purpose, provider, model, keySource, usage, durationMs = null }, { config = env } = {}) {
  let cost = null;
  try {
    cost = costMicros(await priceFor(provider, model, { config }), usage);
    await prisma.aiUsage.create({
      data: {
        workspace,
        userId,
        projectId,
        jobId,
        purpose,
        provider,
        model: String(model).slice(0, 120),
        keySource,
        inputTokens: usage?.inputTokens ?? 0,
        outputTokens: usage?.outputTokens ?? 0,
        costMicros: cost,
        durationMs,
      },
    });
  } catch (error) {
    log.error("Could not record AI usage", { workspace, jobId, provider, model, error });
  }
  return cost;
}

async function spentSince(workspace, since, { keySource } = {}) {
  const { _sum } = await prisma.aiUsage.aggregate({
    where: { workspace, createdAt: { gte: since }, ...(keySource ? { keySource } : {}) },
    _sum: { costMicros: true },
  });
  return _sum.costMicros ?? 0;
}

/** This month's spending against both limits. */
export async function budgetStatus(workspace, { config = env, now = new Date() } = {}) {
  const { start, end } = monthBounds(now);
  const [total, platform, budget] = await Promise.all([
    spentSince(workspace, start),
    spentSince(workspace, start, { keySource: "platform" }),
    prisma.workspaceBudget.findUnique({ where: { workspace } }),
  ]);
  const included = config.aiIncludedMonthlyUsd === null ? null : Math.round(config.aiIncludedMonthlyUsd * MICROS);
  return {
    month: start.toISOString().slice(0, 7),
    resetsAt: end.toISOString(),
    spentMicros: total,
    // Your platform keys: how much of the monthly allowance is used.
    included: { limitMicros: included, spentMicros: platform },
    // The workspace's own limit on all of its AI spending.
    workspaceLimit: { limitMicros: budget?.monthlyLimitMicros ?? null, spentMicros: total },
  };
}

/**
 * Refuses a new generation (402) when it would go past a limit. `ai` is the
 * resolved choice ({ provider, keySource }); the demo provider is free.
 */
export async function assertWithinBudget(access, ai, { config = env, now = new Date() } = {}) {
  if (!ai || ai.provider === "mock") return;
  const { workspace } = workspaceOf(access);
  const message = budgetProblem(await budgetStatus(workspace, { config, now }), ai);
  if (message) throw httpError(402, message);
}

/** Pure: why `ai` may not start a run under `status`, or null. */
export function budgetProblem(status, ai) {
  // The demo is free, and a person's own ChatGPT plan isn't this workspace's spending.
  if (!ai || ai.provider === "mock" || ai.keySource === "chatgpt_plan") return null;
  const resets = new Date(status.resetsAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });

  const { limitMicros: ownLimit, spentMicros: total } = status.workspaceLimit;
  if (ownLimit !== null && total >= ownLimit) {
    return `This workspace has reached its monthly AI spending limit of ${formatUsd(ownLimit)}. An admin can raise it on the Usage page, or it resets on ${resets}.`;
  }
  const { limitMicros: included, spentMicros: platform } = status.included;
  if (ai.keySource === "platform" && included !== null && platform >= included) {
    const label = catalogEntry(ai.provider)?.label ?? ai.provider;
    return included === 0
      ? `To use ${label}, connect your own ${label} key on the Connect an AI page.`
      : `This workspace has used this month's included AI (${formatUsd(included)}). Connect your own AI key on the Connect an AI page to keep going, or wait until ${resets}.`;
  }
  return null;
}

const MAX_GROUPS = 50;

/**
 * The workspace's AI spending for a month ("2026-11", default this month):
 * totals, by day, by AI model, by project and by person, plus the limits.
 */
export async function getUsage(access, { month } = {}, { config = env } = {}) {
  assertCan(access, Permission.USAGE_READ);
  const { start, end } = parseMonth(month);
  const { workspace } = workspaceOf(access);
  const where = { workspace, createdAt: { gte: start, lt: end } };
  const sums = { costMicros: true, inputTokens: true, outputTokens: true };

  const [totals, unpriced, rows, byModel, byProject, byUser, status] = await Promise.all([
    prisma.aiUsage.aggregate({ where, _sum: sums, _count: { _all: true } }),
    prisma.aiUsage.count({ where: { ...where, costMicros: null } }),
    prisma.aiUsage.findMany({ where, select: { createdAt: true, costMicros: true } }),
    prisma.aiUsage.groupBy({ by: ["provider", "model", "keySource"], where, _sum: sums, _count: { _all: true }, orderBy: { _sum: { costMicros: "desc" } }, take: MAX_GROUPS }),
    prisma.aiUsage.groupBy({ by: ["projectId"], where, _sum: sums, _count: { _all: true }, orderBy: { _sum: { costMicros: "desc" } }, take: MAX_GROUPS }),
    prisma.aiUsage.groupBy({ by: ["userId"], where, _sum: sums, _count: { _all: true }, orderBy: { _sum: { costMicros: "desc" } }, take: MAX_GROUPS }),
    // Limits are always about the current month, whichever month is shown.
    budgetStatus(workspace, { config }),
  ]);

  // By day: every day of the month, zeros included, for a simple chart.
  const days = new Map();
  for (let day = new Date(start); day < end; day = new Date(day.getTime() + 86_400_000)) {
    days.set(day.toISOString().slice(0, 10), { date: day.toISOString().slice(0, 10), costMicros: 0, calls: 0 });
  }
  for (const row of rows) {
    const entry = days.get(row.createdAt.toISOString().slice(0, 10));
    entry.costMicros += row.costMicros ?? 0;
    entry.calls += 1;
  }

  const projectIds = byProject.map((group) => group.projectId).filter(Boolean);
  const userIds = byUser.map((group) => group.userId).filter((id) => id !== null);
  const [projects, users] = await Promise.all([
    prisma.project.findMany({ where: { id: { in: projectIds } }, select: { id: true, name: true, archivedAt: true } }),
    prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, email: true } }),
  ]);
  const projectName = new Map(projects.map((p) => [p.id, p.archivedAt ? `${p.name} (deleted)` : p.name]));
  const person = new Map(users.map((u) => [u.id, u.name || u.email]));
  const group = (entry) => ({
    calls: entry._count._all,
    costMicros: entry._sum.costMicros ?? 0,
    inputTokens: entry._sum.inputTokens ?? 0,
    outputTokens: entry._sum.outputTokens ?? 0,
  });

  return {
    month: start.toISOString().slice(0, 7),
    totals: { ...group(totals), unpricedCalls: unpriced },
    byDay: [...days.values()],
    byModel: byModel.map((entry) => ({
      provider: entry.provider,
      providerLabel: catalogEntry(entry.provider, { includeMock: true })?.label ?? entry.provider,
      model: entry.model,
      keySource: entry.keySource,
      ...group(entry),
    })),
    byProject: byProject.map((entry) => ({
      projectId: entry.projectId,
      name: entry.projectId ? projectName.get(entry.projectId) ?? "Deleted project" : "Other",
      ...group(entry),
    })),
    byUser: byUser.map((entry) => ({
      userId: entry.userId,
      name: entry.userId === null ? "Former member" : person.get(entry.userId) ?? "Former member",
      ...group(entry),
    })),
    limits: status,
  };
}

const MAX_LIMIT_USD = 100_000;

/** Sets (or with null, removes) the workspace's own monthly limit, in USD. */
export async function setMonthlyLimit(access, body, { config = env } = {}) {
  assertCan(access, Permission.USAGE_MANAGE);
  if (body === null || typeof body !== "object" || !("monthlyLimitUsd" in body)) {
    throw badRequest('Send { "monthlyLimitUsd": 20 } (or null for no limit)');
  }
  const usd = body.monthlyLimitUsd;
  if (usd !== null && (typeof usd !== "number" || !Number.isFinite(usd) || usd < 0 || usd > MAX_LIMIT_USD)) {
    throw badRequest(`monthlyLimitUsd must be an amount from 0 to ${MAX_LIMIT_USD}, or null for no limit`);
  }
  const { workspace } = workspaceOf(access);
  const monthlyLimitMicros = usd === null ? null : Math.round(usd * MICROS);
  await prisma.workspaceBudget.upsert({
    where: { workspace },
    create: { workspace, monthlyLimitMicros, updatedById: access.user.id },
    update: { monthlyLimitMicros, updatedById: access.user.id },
  });
  await recordAudit(access, AuditAction.USAGE_LIMIT_CHANGED, { metadata: { monthlyLimitUsd: usd } });
  return budgetStatus(workspace, { config });
}

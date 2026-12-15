import { createHash, randomBytes } from "node:crypto";
import { Prisma } from "../generated/prisma/client.ts";
import { prisma } from "../prisma.js";
import { env } from "../env.js";
import { badRequest } from "../lib/httpError.js";
import { findAccessibleProject } from "../projects/projectService.js";

/**
 * Built-in visitor stats for published sites. A tiny script (statsScript) in
 * each published page reports page views to POST /stats/:token. No cookies
 * and nothing personal is stored: a visitor is a hash of the day, the site,
 * the address and the browser, so each person counts once a day and can't
 * be followed across days. Bots and "do not track" browsers are skipped.
 */

const BOT = /bot|crawl|spider|slurp|headless|lighthouse|preview|facebookexternalhit|whatsapp|telegram|curl|wget|python|node-fetch|axios|monitor|uptime/i;
const MAX_PER_PROJECT_PER_DAY = 50_000;
const PROCESS_SECRET = randomBytes(32).toString("hex");

function secret() {
  return env.statsSecret ?? (env.clerkSecretKey ? createHash("sha256").update(`stats:${env.clerkSecretKey}`).digest("hex") : PROCESS_SECRET);
}

/** Today's (UTC) visitor id: changes every day, can't be turned back into an address. */
export function visitorHash({ projectId, ip, userAgent, day = new Date().toISOString().slice(0, 10) }) {
  const salt = createHash("sha256").update(`${secret()}:${day}`).digest("hex");
  return createHash("sha256").update(`${salt}:${projectId}:${ip}:${userAgent}`).digest("hex").slice(0, 24);
}

/** The project's stats address, created the first time it's needed. */
export async function statsEndpoint(project) {
  let token = project.settings?.stats?.token;
  if (!token) {
    token = randomBytes(18).toString("base64url");
    const fresh = await prisma.project.findUnique({ where: { id: project.id }, select: { settings: true } });
    const settings = fresh?.settings ?? {};
    if (settings.stats?.token) token = settings.stats.token;
    else await prisma.project.update({ where: { id: project.id }, data: { settings: { ...settings, stats: { ...(settings.stats ?? {}), token } } } });
  }
  return `${env.formsPublicUrl}/stats/${token}`;
}

export const statsEnabled = (project) => project.settings?.stats?.enabled !== false;

/** The script added to each published page (before </head>). */
export function statsScript(endpoint) {
  const url = JSON.stringify(endpoint).replace(/</g, "\\u003c");
  return `<script>(function(){try{if(navigator.doNotTrack==="1"||navigator.webdriver||/bot|crawl|spider|headless/i.test(navigator.userAgent))return;var u=${url},l=null;function s(){var p=location.pathname;if(p===l)return;l=p;var b=JSON.stringify({p:p,r:document.referrer,h:location.host,w:window.innerWidth,l:navigator.language});if(navigator.sendBeacon&&navigator.sendBeacon(u,new Blob([b],{type:"text/plain"})))return;fetch(u,{method:"POST",body:b,keepalive:true,headers:{"Content-Type":"text/plain"}}).catch(function(){})}s();var h=history.pushState;history.pushState=function(){var r=h.apply(this,arguments);setTimeout(s,0);return r};addEventListener("popstate",s)}catch(e){}})();</script>`;
}

const deviceOf = (width) => (!Number.isFinite(width) || width <= 0 ? "desktop" : width < 768 ? "mobile" : width < 1100 ? "tablet" : "desktop");

/** Checks a reported page view. Returns null for anything to ignore. */
export function readVisit(raw, { userAgent = "" } = {}) {
  if (BOT.test(userAgent) || !userAgent) return null;
  let body = raw;
  if (typeof raw === "string") {
    try {
      body = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!body || typeof body !== "object") return null;
  const path = typeof body.p === "string" && body.p.startsWith("/") ? body.p.split(/[?#]/)[0].slice(0, 200) : null;
  if (!path) return null;
  let referrer = null;
  if (typeof body.r === "string" && /^https?:\/\//.test(body.r)) {
    try {
      const host = new URL(body.r).hostname.replace(/^www\./, "").toLowerCase();
      const own = typeof body.h === "string" ? body.h.split(":")[0].replace(/^www\./, "").toLowerCase() : "";
      if (host && host !== own) referrer = host.slice(0, 100);
    } catch {
      /* not an address */
    }
  }
  const language = typeof body.l === "string" && /^[a-z]{2,3}/i.test(body.l) ? body.l.slice(0, 2).toLowerCase() : null;
  return { path, referrer, device: deviceOf(Number(body.w)), language };
}

/** Records one page view (silently ignores bots, unknown sites and floods). */
export async function recordVisit(token, raw, { ip, userAgent, country } = {}) {
  if (typeof token !== "string" || !/^[\w-]{10,64}$/.test(token)) return false;
  const visit = readVisit(raw, { userAgent });
  if (!visit) return false;
  const project = await prisma.project.findFirst({
    where: { settings: { path: ["stats", "token"], equals: token }, archivedAt: null },
    select: { id: true, settings: true },
  });
  if (!project || !statsEnabled(project)) return false;
  const since = new Date();
  since.setUTCHours(0, 0, 0, 0);
  if ((await prisma.siteVisit.count({ where: { projectId: project.id, createdAt: { gte: since } } })) >= MAX_PER_PROJECT_PER_DAY) return false;
  await prisma.siteVisit.create({
    data: {
      projectId: project.id,
      ...visit,
      country: typeof country === "string" && /^[A-Z]{2}$/.test(country) && country !== "XX" ? country : null,
      visitor: visitorHash({ projectId: project.id, ip: ip ?? "", userAgent }),
    },
  });
  return true;
}

const RANGES = { 1: 1, 7: 7, 30: 30, 90: 90 };

/** The numbers for the owner: totals, a line per day, top pages, sources, devices, languages, countries and who's on now. */
export async function getStats(access, projectId, { days: rawDays } = {}) {
  const project = await findAccessibleProject(access, projectId);
  const days = RANGES[Number(rawDays)] ?? 30;
  const end = new Date();
  const start = new Date(end);
  start.setUTCHours(0, 0, 0, 0);
  start.setUTCDate(start.getUTCDate() - (days - 1));
  const where = Prisma.sql`"projectId" = ${projectId}::uuid AND "createdAt" >= ${start}`;
  // Visitors are counted once a day (the hash changes daily), so a range adds up each day's visitors.
  const [daily, pages, sources, devices, languages, countries, live] = await Promise.all([
    prisma.$queryRaw`SELECT to_char(date_trunc('day', "createdAt"), 'YYYY-MM-DD') AS day, count(*)::int AS views, count(DISTINCT visitor)::int AS visitors FROM "SiteVisit" WHERE ${where} GROUP BY 1 ORDER BY 1`,
    prisma.$queryRaw`SELECT path AS name, count(*)::int AS views, count(DISTINCT (visitor, date_trunc('day', "createdAt")))::int AS visitors FROM "SiteVisit" WHERE ${where} GROUP BY 1 ORDER BY 2 DESC LIMIT 10`,
    prisma.$queryRaw`SELECT coalesce(referrer, '') AS name, count(DISTINCT (visitor, date_trunc('day', "createdAt")))::int AS visitors FROM "SiteVisit" WHERE ${where} GROUP BY 1 ORDER BY 2 DESC LIMIT 10`,
    prisma.$queryRaw`SELECT device AS name, count(DISTINCT (visitor, date_trunc('day', "createdAt")))::int AS visitors FROM "SiteVisit" WHERE ${where} GROUP BY 1 ORDER BY 2 DESC`,
    prisma.$queryRaw`SELECT coalesce(language, '') AS name, count(DISTINCT (visitor, date_trunc('day', "createdAt")))::int AS visitors FROM "SiteVisit" WHERE ${where} GROUP BY 1 ORDER BY 2 DESC LIMIT 8`,
    prisma.$queryRaw`SELECT country AS name, count(DISTINCT (visitor, date_trunc('day', "createdAt")))::int AS visitors FROM "SiteVisit" WHERE ${where} AND country IS NOT NULL GROUP BY 1 ORDER BY 2 DESC LIMIT 8`,
    prisma.$queryRaw`SELECT count(DISTINCT visitor)::int AS n FROM "SiteVisit" WHERE "projectId" = ${projectId}::uuid AND "createdAt" >= ${new Date(end.getTime() - 5 * 60_000)}`,
  ]);
  // Every day in the range, including days with no visits.
  const byDay = new Map(daily.map((d) => [d.day, d]));
  const series = [];
  for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const key = d.toISOString().slice(0, 10);
    series.push({ day: key, views: byDay.get(key)?.views ?? 0, visitors: byDay.get(key)?.visitors ?? 0 });
  }
  const published = await prisma.deployment.findFirst({ where: { projectId, status: "ready" }, select: { id: true } });
  return {
    days,
    enabled: statsEnabled(project),
    published: Boolean(published),
    totals: {
      views: series.reduce((n, d) => n + d.views, 0),
      visitors: series.reduce((n, d) => n + d.visitors, 0),
      live: live[0]?.n ?? 0,
    },
    series,
    pages,
    sources: sources.map((s) => ({ name: s.name || "Direct", visitors: s.visitors })),
    devices,
    languages: languages.filter((l) => l.name),
    countries,
  };
}

/** Turns counting on or off for the next publish ({ enabled }). */
export async function setStatsEnabled(access, projectId, body) {
  const { Permission } = await import("../auth/permissions.js");
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  if (typeof body?.enabled !== "boolean") throw badRequest("enabled must be true or false");
  const settings = project.settings ?? {};
  await prisma.project.update({ where: { id: projectId }, data: { settings: { ...settings, stats: { ...(settings.stats ?? {}), enabled: body.enabled } } } });
  return { enabled: body.enabled };
}

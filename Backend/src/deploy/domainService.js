import { promises as dnsPromises } from "node:dns";
import { prisma } from "../prisma.js";
import { badRequest, conflict, httpError } from "../lib/httpError.js";
import { logger } from "../lib/logger.js";
import { Permission } from "../auth/permissions.js";
import { AuditAction, recordAudit } from "../audit/auditLog.js";
import { findAccessibleProject } from "../projects/projectService.js";
import { withVercel } from "./deployService.js";
import { VercelError } from "./vercelClient.js";

const log = logger.child({ component: "domains" });

/**
 * A published site's own domain ("www.mybakery.com"): added to the site's
 * Vercel project, then the owner sets a DNS record where they bought the
 * domain. Vercel serves the site there (with HTTPS) once the record points
 * at it. Each domain's state tells the owner exactly which record to add.
 */

// Vercel's documented defaults, used when it doesn't say which records to use.
export const DEFAULT_A = "76.76.21.21";
export const DEFAULT_CNAME = "cname.vercel-dns.com";
const MAX_DOMAINS = 5;

const DOMAIN_FORMAT = /^(?=.{4,253}$)(?!-)([a-z0-9-]{1,63}(?<!-)\.)+[a-z]{2,63}$/;

/** Tidies what the user typed ("https://WWW.MyBakery.com/" → "www.mybakery.com"). */
export function normalizeDomain(input) {
  let value = typeof input === "string" ? input.trim().toLowerCase() : "";
  value = value.replace(/^[a-z]+:\/\//, "").replace(/[/?#].*$/, "").replace(/\.$/, "");
  if (!value) throw badRequest("Type the domain, like www.mybakery.com.");
  try {
    // Turns a name with accents or other scripts into the form DNS uses.
    value = new URL(`http://${value}`).hostname;
  } catch {
    throw badRequest("That doesn't look like a domain, like www.mybakery.com.");
  }
  if (!DOMAIN_FORMAT.test(value)) throw badRequest("That doesn't look like a domain, like www.mybakery.com.");
  if (value.endsWith(".vercel.app")) throw badRequest("That's already a Vercel address. Add a domain you own, like www.mybakery.com.");
  return value;
}

/** The Vercel project behind the project's site; 409 until it has been published. */
async function publishedSite(access, projectId, permission) {
  const project = await findAccessibleProject(access, projectId, permission);
  const live = await prisma.deployment.findFirst({ where: { projectId, status: "ready" }, orderBy: { createdAt: "desc" } });
  if (!live) throw conflict("Publish the site first, then you can give it your own domain.", { code: "domain_needs_site" });
  return { project, name: live.vercelProject };
}

/** The record to add where the domain is managed, for an address at the top of the domain or below it. */
function dnsRecords(domain, config) {
  const apex = domain.name === domain.apexName;
  const host = apex ? "@" : domain.name.slice(0, -(domain.apexName.length + 1));
  const records = [apex
    ? { type: "A", name: host, value: config?.ipv4 ?? DEFAULT_A }
    : { type: "CNAME", name: host, value: config?.cname ?? DEFAULT_CNAME }];
  for (const check of domain.verification) {
    const name = check.domain.endsWith(`.${domain.apexName}`) ? check.domain.slice(0, -(domain.apexName.length + 1)) : check.domain;
    records.push({ type: check.type, name, value: check.value, purpose: "verify" });
  }
  return records;
}

/**
 * One domain as the owner sees it. status:
 *  - "ready": it works
 *  - "dns": the DNS record isn't there (or not yet seen)
 *  - "verify": Vercel needs proof the domain is theirs (it's used elsewhere on Vercel)
 */
function domainState(domain, config) {
  const status = !domain.verified ? "verify" : config && !config.misconfigured ? "ready" : "dns";
  return {
    name: domain.name,
    apex: domain.name === domain.apexName,
    status,
    url: `https://${domain.name}`,
    redirect: domain.redirect,
    records: dnsRecords(domain, config),
  };
}

async function configOf(api, domain, name) {
  try {
    return await api.getDomainConfig(domain.name, name);
  } catch (error) {
    // Vercel couldn't be asked (the integration may not be allowed to read
    // domains): look the DNS up directly instead.
    log.info("Couldn't read a domain's DNS state from Vercel", { domain: domain.name, error: error?.message });
    return { misconfigured: !(await pointsAtVercel(domain.name)), ipv4: null, cname: null };
  }
}

/** Whether a name's DNS sends visitors to Vercel (its address, or a Vercel CNAME). */
export async function pointsAtVercel(hostname, resolver = dnsPromises) {
  const [addresses, cnames] = await Promise.all([
    resolver.resolve4(hostname).catch(() => []),
    resolver.resolveCname(hostname).catch(() => []),
  ]);
  return cnames.some((c) => /(^|\.)vercel-dns(-\d+)?\.com\.?$/i.test(c)) || addresses.some((a) => a === DEFAULT_A || a.startsWith("76.76.21."));
}

/** The address the live site is shown under: a working own domain, else "<name>.vercel.app". */
async function updateLiveAddress(projectId, name, states) {
  const ready = states.find((d) => d.status === "ready" && !d.redirect);
  const address = ready ? ready.url : `https://${name}.vercel.app`;
  await prisma.deployment.updateMany({ where: { projectId, vercelProject: name, status: "ready" }, data: { siteUrl: address } });
  return address;
}

/** The site's own domains and what each still needs. */
export async function listDomains(access, projectId) {
  const { name } = await publishedSite(access, projectId, Permission.PROJECT_READ);
  return withVercel(access, async (api) => {
    const domains = (await api.listProjectDomains(name)).filter((d) => !d.name.endsWith(".vercel.app"));
    const states = await Promise.all(domains.map(async (d) => domainState(d, await configOf(api, d, name))));
    return { domains: states, liveUrl: await updateLiveAddress(projectId, name, states) };
  });
}

/** Adds the owner's domain to the site. */
export async function addDomain(access, projectId, body) {
  const domainName = normalizeDomain(body?.domain);
  const { name } = await publishedSite(access, projectId, Permission.PROJECT_EDIT);
  const state = await withVercel(access, async (api) => {
    const existing = (await api.listProjectDomains(name)).filter((d) => !d.name.endsWith(".vercel.app"));
    if (existing.some((d) => d.name === domainName)) throw conflict("This domain is already added.");
    if (existing.length >= MAX_DOMAINS) throw conflict(`A site can have at most ${MAX_DOMAINS} of its own domains.`);
    let domain;
    try {
      domain = await api.addProjectDomain(name, domainName);
    } catch (error) {
      if (error instanceof VercelError && error.code === "invalid") {
        throw httpError(422, /in use|already/i.test(error.message)
          ? "This domain is already used by another Vercel site. Remove it there first, or use another one (like www. or shop.)."
          : `Vercel didn't accept this domain: ${error.message}`, { code: "domain_refused" });
      }
      throw error;
    }
    return domainState(domain, await configOf(api, domain, name));
  });
  await recordAudit(access, AuditAction.DOMAIN_ADDED, { projectId, targetType: "domain", targetId: domainName });
  return state;
}

/** Checks a domain again (after the owner changed their DNS). */
export async function checkDomain(access, projectId, domainName) {
  const domainValue = normalizeDomain(domainName);
  const { name } = await publishedSite(access, projectId, Permission.PROJECT_EDIT);
  return withVercel(access, async (api) => {
    let domain = (await api.listProjectDomains(name)).find((d) => d.name === domainValue);
    if (!domain) throw httpError(404, "This domain isn't on the site any more.");
    if (!domain.verified) {
      try {
        domain = await api.verifyProjectDomain(name, domainValue);
      } catch (error) {
        // Not verified yet: the record isn't there (or not seen yet).
        if (!(error instanceof VercelError && error.code === "invalid")) throw error;
      }
    }
    const state = domainState(domain, await configOf(api, domain, name));
    if (state.status === "ready") {
      const all = (await api.listProjectDomains(name)).filter((d) => !d.name.endsWith(".vercel.app"));
      const states = all.map((d) => (d.name === state.name ? state : domainState(d, { misconfigured: true })));
      await updateLiveAddress(projectId, name, states);
    }
    return state;
  });
}

export async function removeDomain(access, projectId, domainName) {
  const domainValue = normalizeDomain(domainName);
  const { name } = await publishedSite(access, projectId, Permission.PROJECT_EDIT);
  await withVercel(access, async (api) => {
    try {
      await api.removeProjectDomain(name, domainValue);
    } catch (error) {
      if (!(error instanceof VercelError && error.status === 404)) throw error;
    }
  });
  // If the site was shown under this domain, show it under the Vercel address again.
  await prisma.deployment.updateMany({ where: { projectId, vercelProject: name, status: "ready", siteUrl: `https://${domainValue}` }, data: { siteUrl: `https://${name}.vercel.app` } });
  await recordAudit(access, AuditAction.DOMAIN_REMOVED, { projectId, targetType: "domain", targetId: domainValue });
}

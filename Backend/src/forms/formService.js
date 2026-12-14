import { randomBytes } from "node:crypto";
import { prisma } from "../prisma.js";
import { env } from "../env.js";
import { badRequest, conflict, notFound } from "../lib/httpError.js";
import { logger } from "../lib/logger.js";
import { Permission } from "../auth/permissions.js";
import { findAccessibleProject, requireId } from "../projects/projectService.js";

const log = logger.child({ component: "forms" });

/**
 * Forms on a project's site (contact, booking, newsletter…) send here: the
 * site's code posts to `<FORMS_PUBLIC_URL>/forms/<token>`, the message is kept
 * for the project's people (the Inbox) and, if email is set up, sent to the
 * project's owner. The token only lets someone send a message, nothing more.
 */

const TOKEN_FORMAT = /^[A-Za-z0-9_-]{24}$/;
export const MAX_FIELDS = 20;
export const MAX_VALUE = 2000;
const MAX_KEY = 60;
const MAX_STORED = 5000;
// Hidden fields bots fill in and people don't.
const HONEYPOTS = ["_hp", "_gotcha", "website_url"];

/** The address a project's forms send to (made the first time it's asked for). */
export async function formEndpoint(project) {
  let token = project.settings?.forms?.token;
  if (!token) {
    token = randomBytes(18).toString("base64url");
    const fresh = await prisma.project.findUnique({ where: { id: project.id }, select: { settings: true } });
    token = fresh?.settings?.forms?.token ?? token;
    await prisma.project.update({ where: { id: project.id }, data: { settings: { ...(fresh?.settings ?? {}), forms: { ...(fresh?.settings?.forms ?? {}), token } } } });
  }
  return `${env.formsPublicUrl}/forms/${token}`;
}

const cleanKey = (key) => String(key).replace(/[^\w .-]/g, "").trim().slice(0, MAX_KEY);
const cleanValue = (value) => String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, MAX_VALUE);

/** The fields of a form post: { fields } JSON, or the form's own fields (JSON or urlencoded). */
export function readSubmission(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw badRequest("Send the form's fields.");
  const raw = body.fields && typeof body.fields === "object" && !Array.isArray(body.fields) ? body.fields : body;
  const spam = HONEYPOTS.some((name) => typeof raw[name] === "string" ? raw[name].trim() : typeof body[name] === "string" && body[name].trim());
  const fields = {};
  for (const [key, value] of Object.entries(raw)) {
    if (["form", "page", "fields", ...HONEYPOTS].includes(key)) continue;
    if (value === null || value === undefined || typeof value === "object") continue;
    const name = cleanKey(key);
    const text = cleanValue(value);
    if (!name || !text) continue;
    fields[name] = text;
    if (Object.keys(fields).length >= MAX_FIELDS) break;
  }
  if (!Object.keys(fields).length) throw badRequest("The form was empty.");
  const form = typeof body.form === "string" && /^[\w -]{1,40}$/.test(body.form.trim()) ? body.form.trim().toLowerCase() : "contact";
  const page = typeof body.page === "string" && /^https?:\/\//.test(body.page) ? body.page.slice(0, 500) : null;
  return { form, fields, page, spam: Boolean(spam) };
}

/** A visitor sends a form. Returns { ok: true } (also for spam, which is dropped quietly). */
export async function receiveSubmission(token, body, { referer } = {}) {
  if (typeof token !== "string" || !TOKEN_FORMAT.test(token)) throw notFound("This form isn't set up.");
  const project = await prisma.project.findFirst({
    where: { archivedAt: null, settings: { path: ["forms", "token"], equals: token } },
    include: { user: { select: { email: true } } },
  });
  if (!project) throw notFound("This form isn't set up.");
  const { form, fields, page, spam } = readSubmission(body);
  if (spam) return { ok: true };
  const stored = await prisma.formSubmission.count({ where: { projectId: project.id } });
  if (stored >= MAX_STORED) throw conflict("This site can't take more messages right now.");
  const row = await prisma.formSubmission.create({
    data: { projectId: project.id, form, fields, pageUrl: page ?? (typeof referer === "string" ? referer.slice(0, 500) : null) },
  });
  // Emailed in the background: the visitor doesn't wait for it.
  notifyOwner(project, row).catch((error) => log.warn("Couldn't email a form message", { projectId: project.id, error: error?.message }));
  return { ok: true };
}

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** Emails the project's owner about a message, if email is set up (RESEND_API_KEY, FORM_EMAIL_FROM). */
export async function notifyOwner(project, row, { fetchImpl = fetch, config = env } = {}) {
  const to = project.user?.email;
  if (!config.resendApiKey || !config.formEmailFrom || !to || project.settings?.forms?.email === false) return false;
  const label = { contact: "message", booking: "booking request", newsletter: "newsletter sign-up" }[row.form] ?? `"${row.form}" form message`;
  const lines = Object.entries(row.fields).map(([key, value]) => `<p><strong>${escapeHtml(key)}</strong><br>${escapeHtml(value).replace(/\n/g, "<br>")}</p>`).join("");
  const replyTo = Object.entries(row.fields).find(([key, value]) => /e-?mail/i.test(key) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))?.[1];
  const response = await fetchImpl("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${config.resendApiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: config.formEmailFrom,
      to: [to],
      ...(replyTo ? { reply_to: replyTo } : {}),
      subject: `New ${label} from your site ${project.name}`,
      html: `<p>Someone filled in the ${escapeHtml(row.form)} form on ${escapeHtml(project.name)}${row.pageUrl ? ` (${escapeHtml(row.pageUrl)})` : ""}:</p>${lines}<p><a href="${escapeHtml(config.appUrl)}/projects/${project.id}">See all messages in Visual2Code</a></p>`,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Resend answered ${response.status}`);
  return true;
}

const publicSubmission = (row) => ({ id: row.id, form: row.form, fields: row.fields, pageUrl: row.pageUrl, createdAt: row.createdAt, readAt: row.readAt });

/** The project's messages, newest first, and how many are unread. */
export async function listSubmissions(access, projectId, { form, before } = {}) {
  await findAccessibleProject(access, projectId, Permission.PROJECT_READ);
  const where = { projectId, ...(typeof form === "string" && form ? { form } : {}) };
  const beforeDate = typeof before === "string" && !Number.isNaN(Date.parse(before)) ? new Date(before) : null;
  const [rows, unread, forms] = await Promise.all([
    prisma.formSubmission.findMany({ where: { ...where, ...(beforeDate ? { createdAt: { lt: beforeDate } } : {}) }, orderBy: { createdAt: "desc" }, take: 50 }),
    prisma.formSubmission.count({ where: { projectId, readAt: null } }),
    prisma.formSubmission.groupBy({ by: ["form"], where: { projectId }, _count: { _all: true } }),
  ]);
  return {
    submissions: rows.map(publicSubmission),
    unread,
    forms: forms.map((f) => ({ form: f.form, count: f._count._all })),
    nextBefore: rows.length === 50 ? rows.at(-1).createdAt : null,
  };
}

async function findSubmission(access, projectId, id, permission) {
  await findAccessibleProject(access, projectId, permission);
  requireId(id, "message");
  const row = await prisma.formSubmission.findFirst({ where: { id, projectId } });
  if (!row) throw notFound("Message not found");
  return row;
}

export async function markSubmission(access, projectId, id, body) {
  if (typeof body?.read !== "boolean") throw badRequest('Send { "read": true } or false');
  await findSubmission(access, projectId, id, Permission.PROJECT_READ);
  return publicSubmission(await prisma.formSubmission.update({ where: { id }, data: { readAt: body.read ? new Date() : null } }));
}

export async function deleteSubmission(access, projectId, id) {
  await findSubmission(access, projectId, id, Permission.PROJECT_EDIT);
  await prisma.formSubmission.delete({ where: { id } });
}

/** Whether new messages are emailed to the owner (on by default when email is set up). */
export async function setFormEmails(access, projectId, body) {
  if (typeof body?.email !== "boolean") throw badRequest('Send { "email": true } or false');
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  await prisma.project.update({ where: { id: projectId }, data: { settings: { ...(project.settings ?? {}), forms: { ...(project.settings?.forms ?? {}), email: body.email } } } });
  return { email: body.email, available: Boolean(env.resendApiKey && env.formEmailFrom) };
}

export function formEmailState(project) {
  return { email: project.settings?.forms?.email !== false, available: Boolean(env.resendApiKey && env.formEmailFrom) };
}

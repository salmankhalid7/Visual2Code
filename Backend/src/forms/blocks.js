import { prisma } from "../prisma.js";
import { badRequest, conflict } from "../lib/httpError.js";
import { Permission } from "../auth/permissions.js";
import { findAccessibleProject, startGeneration } from "../projects/projectService.js";
import { formEndpoint } from "./formService.js";

/**
 * Ready-made sections for small businesses, added to the site by the AI as
 * an edit: a contact form and a booking request that really reach the owner
 * (src/forms/formService.js), a menu or price list, a WhatsApp button, a map
 * and reviews. Each one asks for the few details it needs.
 */

const formRules = (endpoint, form) => `
The form must really send. On submit: prevent the page from reloading, disable the button and show "Sending…", then
  fetch("${endpoint}", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ form: "${form}", page: window.location.href, fields: { /* every field by its label, e.g. "name": …, "email": … */ } }) })
If the answer is ok, replace the form with a friendly thank-you message; otherwise show "Something went wrong, please try again" and enable the button again. Use required fields and the right input types (email, tel, date…). Add one hidden field the visitor can't see or tab to, named "_hp" (leave it empty; send it in fields as "_hp"): it catches spam bots. Don't use any other service or library for the form.`.trim();

const text = (value, max = 1500) => (typeof value === "string" ? value.trim().slice(0, max) : "");

export const BLOCKS = [
  {
    id: "contact",
    name: "Contact form",
    description: "Visitors send you a message. It arrives in your Inbox (and by email, if set up).",
    fields: [{ id: "note", label: "Anything to ask besides name, email and message? (optional)", placeholder: "e.g. phone number, which service" }],
    form: "contact",
    prompt: ({ note }, endpoint) => `Add a "Contact us" section with a contact form (name, email, message${note ? `, and also: ${note}` : ""}). Place it near the end of the home page, before the footer, and link to it from the navigation if there is one. Match the site's style.\n${formRules(endpoint, "contact")}`,
  },
  {
    id: "booking",
    name: "Booking requests",
    description: "Visitors ask for a date and time. You confirm it with them yourself.",
    fields: [
      { id: "services", label: "What can be booked? (optional)", placeholder: "e.g. Haircut, Colour, Beard trim" },
      { id: "hours", label: "Opening hours (optional)", placeholder: "e.g. Mon–Sat 9:00–18:00" },
    ],
    form: "booking",
    prompt: ({ services, hours }, endpoint) => `Add a "Book an appointment" section with a booking request form: name, phone, email, ${services ? `a choice of service (${services}), ` : ""}preferred date (not in the past), preferred time${hours ? ` (within the opening hours: ${hours}; show the hours next to the form)` : ""}, and a note. Make clear it's a request that will be confirmed. Add a "Book now" button in the header or hero that scrolls to it. Match the site's style.\n${formRules(endpoint, "booking")}`,
  },
  {
    id: "menu",
    name: "Menu or price list",
    description: "Your dishes, products or services with prices, in groups.",
    fields: [{ id: "items", label: "Your items and prices (optional: leave empty for examples to edit)", placeholder: "Coffee\nEspresso 2.50\nLatte 3.20\n\nCakes\nCheesecake 4.00", multiline: true }],
    prompt: ({ items }) => `Add a "Menu" (or "Prices", whichever fits this business) section: items in groups, each with its name, a short description where useful, and its price aligned to the right, laid out in columns on wide screens. ${items ? `Use exactly these items and prices:\n${items}` : "Write realistic example items and prices that fit this business."} Link to it from the navigation if there is one. Match the site's style.`,
  },
  {
    id: "whatsapp",
    name: "WhatsApp button",
    description: "A chat button in the corner that opens WhatsApp with you.",
    fields: [
      { id: "phone", label: "Your WhatsApp number, with country code", placeholder: "+92 300 1234567", required: true },
      { id: "message", label: "First message for visitors (optional)", placeholder: "Hi! I have a question about…" },
    ],
    validate: ({ phone }) => {
      const digits = phone.replace(/[^\d]/g, "");
      if (digits.length < 8 || digits.length > 15) return "Type the WhatsApp number with its country code, like +92 300 1234567.";
      return null;
    },
    prompt: ({ phone, message }) => {
      const digits = phone.replace(/[^\d]/g, "");
      const link = `https://wa.me/${digits}${message ? `?text=${encodeURIComponent(message)}` : ""}`;
      return `Add a round WhatsApp chat button fixed to the bottom-right corner of every page (above other content, not covering important buttons on phones). It's a link to ${link} that opens in a new tab, in WhatsApp green (#25D366) with a white WhatsApp-style chat icon (an inline SVG) and an accessible label "Chat with us on WhatsApp". Also add the number ${phone} as a WhatsApp link in the contact details or footer.`;
    },
  },
  {
    id: "map",
    name: "Map and directions",
    description: "Where to find you: a Google map, your address and a directions button.",
    fields: [
      { id: "address", label: "Your address", placeholder: "12 Mall Road, Lahore", required: true },
      { id: "hours", label: "Opening hours (optional)", placeholder: "Mon–Fri 9–17, Sat 10–14" },
    ],
    validate: ({ address }) => (address.length < 5 ? "Type the full address." : null),
    prompt: ({ address, hours }) => {
      const q = encodeURIComponent(address);
      return `Add a "Find us" section with: an embedded Google map (an <iframe src="https://www.google.com/maps?q=${q}&output=embed"> with loading="lazy", a title, rounded corners, responsive width and about 350px tall), the address "${address}"${hours ? `, the opening hours (${hours})` : ""}, and a "Get directions" button linking to https://www.google.com/maps/dir/?api=1&destination=${q} (new tab). Place it near the end of the home page. Match the site's style.`;
    },
  },
  {
    id: "reviews",
    name: "Customer reviews",
    description: "What customers say: quotes with names and star ratings.",
    fields: [{ id: "reviews", label: "Real reviews to show (optional: leave empty for examples to replace)", placeholder: "\"Best coffee in town!\" — Sara K., 5 stars", multiline: true }],
    prompt: ({ reviews }) => `Add a "What our customers say" section with review cards: the quote, the customer's name and a 5-star rating (filled stars as inline SVGs, with an accessible label like "5 out of 5 stars"), in a grid that becomes one column on phones. ${reviews ? `Use exactly these reviews:\n${reviews}` : "Write 3 short, believable example reviews for this business, and add a code comment saying they are examples to replace with real ones."} Match the site's style.`,
  },
  {
    id: "newsletter",
    name: "Newsletter sign-up",
    description: "Visitors leave their email to hear from you. Sign-ups arrive in your Inbox.",
    fields: [{ id: "offer", label: "What do they get? (optional)", placeholder: "e.g. 10% off their first order" }],
    form: "newsletter",
    prompt: ({ offer }, endpoint) => `Add a newsletter sign-up section (a short heading, ${offer ? `the offer "${offer}", ` : ""}an email field and a "Sign up" button) just above the footer. Match the site's style.\n${formRules(endpoint, "newsletter")}`,
  },
];

const publicBlock = ({ id, name, description, fields, form }) => ({ id, name, description, fields, sendsToInbox: Boolean(form) });

export const listBlocks = () => BLOCKS.map(publicBlock);

/** Adds a block to the project's site: an AI edit of its newest version. Returns the started job. */
export async function addBlock(access, projectId, body) {
  const block = BLOCKS.find((b) => b.id === body?.block);
  if (!block) throw badRequest("Pick one of the blocks.");
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  const latest = await prisma.projectVersion.findFirst({ where: { projectId }, orderBy: { number: "desc" }, select: { id: true } });
  if (!latest) throw conflict("Generate the site first, then add blocks to it.");
  const options = {};
  for (const field of block.fields) {
    options[field.id] = text(body?.options?.[field.id], field.multiline ? 4000 : 300);
    if (field.required && !options[field.id]) throw badRequest(`${field.label.replace(/\s*\(.*\)$/, "")} is needed.`);
  }
  const problem = block.validate?.(options);
  if (problem) throw badRequest(problem);
  const endpoint = block.form ? await formEndpoint(project) : null;
  return startGeneration(access, projectId, {
    prompt: block.prompt(options, endpoint),
    baseVersionId: latest.id,
    metadata: { label: `Added: ${block.name}` },
    ...(body?.ai && typeof body.ai === "object" ? { ai: body.ai } : {}),
  }, typeof body?.idempotencyKey === "string" ? body.idempotencyKey : undefined);
}

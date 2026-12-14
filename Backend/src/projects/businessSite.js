import { prisma } from "../prisma.js";
import { badRequest, conflict } from "../lib/httpError.js";
import { Permission } from "../auth/permissions.js";
import { findAccessibleProject, startGeneration } from "./projectService.js";
import { formEndpoint } from "../forms/formService.js";

/**
 * "Start from your business": no screenshot needed. The owner types the
 * business's name, kind and a few details; the AI plans the pages, writes
 * the text, picks colours and builds a complete site, with a contact form
 * that really sends (src/forms/) and the map, hours and WhatsApp link when
 * given.
 */

export const BUSINESS_KINDS = [
  { id: "restaurant", label: "Restaurant, café or bakery", seo: "local_business", pages: ["Home", "Menu", "About", "Contact"], sections: "a hero with an appetising photo and a reservation/order button, signature dishes, the menu with prices, the story of the place, opening hours, reviews, location" },
  { id: "salon", label: "Salon, barber or spa", seo: "local_business", pages: ["Home", "Services", "About", "Contact"], sections: "a hero with a booking button, services with prices and durations, the team, a gallery of work, reviews, opening hours, location" },
  { id: "clinic", label: "Clinic, doctor or dentist", seo: "local_business", pages: ["Home", "Services", "Our team", "Contact"], sections: "a calm, trustworthy hero with an appointment button, treatments or services, the doctors with their qualifications, what to expect on a first visit, insurance/payment notes, opening hours, location" },
  { id: "fitness", label: "Gym, studio or coach", seo: "local_business", pages: ["Home", "Classes", "Pricing", "Contact"], sections: "an energetic hero with a free-trial button, classes or programmes, the schedule, trainers, membership prices, member results/reviews" },
  { id: "shop", label: "Shop or brand", seo: "organization", pages: ["Home", "Products", "About", "Contact"], sections: "a hero with the best-selling products, product categories, featured products with prices, why buy from us, reviews, delivery and returns information" },
  { id: "services", label: "Trades and home services", seo: "local_business", pages: ["Home", "Services", "About", "Contact"], sections: "a hero with a 'get a free quote' button and phone number, services, areas served, why choose us, past work, reviews, a quote request" },
  { id: "agency", label: "Agency, studio or consultant", seo: "organization", pages: ["Home", "Services", "Work", "About", "Contact"], sections: "a confident hero, services, selected work/case studies with results, process, clients' logos and testimonials, a call to start a project" },
  { id: "portfolio", label: "Personal site or portfolio", seo: "portfolio", pages: ["Home", "Work", "About", "Contact"], sections: "a personal hero with name and role, selected work, skills, experience, testimonials, a way to get in touch" },
  { id: "school", label: "School, course or tutor", seo: "organization", pages: ["Home", "Courses", "About", "Contact"], sections: "a hero with an enrol button, courses with levels and prices, teachers, how it works, results and testimonials, FAQs" },
  { id: "realestate", label: "Real estate or rentals", seo: "local_business", pages: ["Home", "Listings", "About", "Contact"], sections: "a hero with a property search or featured listing, listings with price, size and location, services for buyers/sellers, the agents, reviews" },
  { id: "hotel", label: "Hotel, guesthouse or travel", seo: "local_business", pages: ["Home", "Rooms", "Experiences", "Contact"], sections: "a beautiful hero with a booking button, rooms with prices and amenities, things to do nearby, the location, guest reviews, a booking request" },
  { id: "events", label: "Events, wedding or photography", seo: "local_business", pages: ["Home", "Packages", "Gallery", "Contact"], sections: "an emotive hero, packages with prices, a gallery, how it works, testimonials, an enquiry with the event date" },
  { id: "nonprofit", label: "Charity or community", seo: "organization", pages: ["Home", "Our work", "Get involved", "Contact"], sections: "a mission-led hero with a donate/volunteer button, the impact in numbers, programmes, stories, how to help, partners" },
  { id: "other", label: "Something else", seo: "website", pages: ["Home", "About", "Contact"], sections: "the sections that best fit this business" },
];

export const STYLES = {
  modern: "modern and clean: generous white space, a bold sans-serif, one strong accent colour",
  elegant: "elegant and premium: refined serif headings, muted rich colours, lots of space, subtle details",
  friendly: "warm and friendly: rounded shapes, soft colours, approachable wording",
  bold: "bold and energetic: big type, strong contrasting colours, dynamic layouts",
  minimal: "minimal: black, white and one accent, simple typography, nothing extra",
};

const clean = (value, max) => (typeof value === "string" ? value.trim().replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").slice(0, max) : "");

/** Checks what the owner typed. */
export function readBusiness(body) {
  const name = clean(body?.name, 80);
  if (!name) throw badRequest("Type your business's name.");
  const kind = BUSINESS_KINDS.find((k) => k.id === body?.kind) ?? BUSINESS_KINDS.at(-1);
  const style = Object.hasOwn(STYLES, body?.style) ? body.style : "modern";
  const pages = Array.isArray(body?.pages)
    ? [...new Set(body.pages.map((p) => clean(p, 30)).filter(Boolean))].slice(0, 8)
    : kind.pages;
  const whatsapp = clean(body?.whatsapp, 25);
  if (whatsapp && !/^\+?[\d\s()-]{8,20}$/.test(whatsapp)) throw badRequest("Type the WhatsApp number with its country code, like +92 300 1234567.");
  return {
    name,
    kind,
    style,
    pages: pages.length ? (pages.includes("Home") ? pages : ["Home", ...pages]) : kind.pages,
    about: typeof body?.about === "string" ? body.about.trim().slice(0, 1500) : "",
    location: clean(body?.location, 120),
    address: clean(body?.address, 200),
    phone: clean(body?.phone, 40),
    email: clean(body?.email, 120),
    hours: clean(body?.hours, 200),
    whatsapp,
    colors: clean(body?.colors, 120),
    language: clean(body?.language, 40),
  };
}

/** The instructions for the AI: a complete site from the brief. */
export function businessPrompt(b, endpoint) {
  const details = [
    `Name: ${b.name}`,
    `What it is: ${b.kind.id === "other" ? "see the description" : b.kind.label}`,
    b.location && `Where: ${b.location}`,
    b.about && `About it, in the owner's words: ${b.about}`,
    b.address && `Address: ${b.address}`,
    b.phone && `Phone: ${b.phone}`,
    b.email && `Email: ${b.email}`,
    b.hours && `Opening hours: ${b.hours}`,
    b.whatsapp && `WhatsApp: ${b.whatsapp}`,
  ].filter(Boolean).join("\n");
  const digits = b.whatsapp.replace(/[^\d]/g, "");
  return `Build a complete, ready-to-publish website for this business. There is no design to copy: plan it and design it yourself, like a professional web designer and copywriter would.

${details}

Pages: ${b.pages.join(", ")}. Each page in the navigation (with a menu that works on phones), the same header and footer on every page.
Sections that suit this kind of business: ${b.kind.sections}. Use what fits; leave out what doesn't.
Look and feel: ${STYLES[b.style]}.${b.colors ? ` Colours: ${b.colors}.` : " Pick a colour palette that suits the business and its mood."} Make it look like a real, polished site of a successful ${b.kind.id === "other" ? "business" : b.kind.label.toLowerCase()}, not a template, and good on phones.
Text: write all the real text: headings, descriptions, services, prices where they make sense, calls to action. Make it specific to ${b.name}${b.location ? ` in ${b.location}` : ""}, warm and convincing, never "Lorem ipsum". ${b.language ? `Write the whole site in ${b.language}.` : "Write it in English unless the details are in another language."} Where you have to invent facts (prices, team names, reviews), keep them believable and add a code comment saying they're examples to check.
Images: where a photo belongs, use https://placehold.co/<width>x<height>?text=<what the photo should show, URL-encoded> (e.g. https://placehold.co/1600x900?text=Fresh+bread+on+the+counter) so it can be swapped for a real photo later; give every image a meaningful alt text.
Contact page: show the contact details${b.address ? `, an embedded Google map (<iframe src="https://www.google.com/maps?q=${encodeURIComponent(b.address)}&output=embed" loading="lazy">) and a "Get directions" link to https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(b.address)}` : ""}${b.hours ? ", the opening hours" : ""}, and a contact form (name, email, message${["restaurant", "salon", "clinic", "hotel", "events", "fitness"].includes(b.kind.id) ? ", and a preferred date" : ""}).
The contact form must really send: on submit, prevent the reload, disable the button with "Sending…", then fetch("${endpoint}", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ form: "contact", page: window.location.href, fields: { /* each field by its label */ } }) }); on success show a thank-you message, otherwise "Something went wrong, please try again". Add a hidden empty field "_hp" sent in fields (it catches spam bots).${digits ? `\nAdd a round WhatsApp button fixed to the bottom-right of every page, linking to https://wa.me/${digits} (new tab), WhatsApp green with a white chat icon.` : ""}${b.phone ? `\nMake the phone number a tel: link everywhere it appears.` : ""}`;
}

/** Starts the first generation of a project from its business details. */
export async function startFromBusiness(access, projectId, body) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  const business = readBusiness(body);
  const existing = await prisma.projectVersion.count({ where: { projectId } });
  if (existing && body?.replace !== true) throw conflict("This project already has a site. Start a new project for another one.", { code: "has_versions" });
  // The details go into the SEO settings too (the AI may refine them; a saved SEO form wins).
  const current = project.settings?.seo;
  if (!current || current.source !== "user") {
    await prisma.project.update({
      where: { id: projectId },
      data: {
        settings: {
          ...(project.settings ?? {}),
          seo: {
            ...(current ?? {}),
            siteName: business.name,
            businessType: business.kind.seo,
            ...(business.phone ? { phone: business.phone } : {}),
            ...(business.address ? { address: business.address } : {}),
            source: "ai",
            updatedAt: new Date().toISOString(),
          },
        },
      },
    });
  }
  const endpoint = await formEndpoint(await prisma.project.findUnique({ where: { id: projectId } }));
  return startGeneration(access, projectId, {
    prompt: businessPrompt(business, endpoint),
    metadata: { label: `New site for ${business.name}` },
    ...(body?.ai && typeof body.ai === "object" ? { ai: body.ai } : {}),
  });
}

export const businessOptions = () => ({
  kinds: BUSINESS_KINDS.map(({ id, label, pages }) => ({ id, label, pages })),
  styles: Object.keys(STYLES).map((id) => ({ id, label: id[0].toUpperCase() + id.slice(1), description: STYLES[id] })),
});

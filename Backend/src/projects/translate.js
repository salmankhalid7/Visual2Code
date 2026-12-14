import { prisma } from "../prisma.js";
import { badRequest, conflict } from "../lib/httpError.js";
import { Permission } from "../auth/permissions.js";
import { findAccessibleProject, startGeneration } from "./projectService.js";

/**
 * One-click translations, as an AI edit of the newest version: either add
 * languages with a switcher (text in one translations file, right-to-left
 * layout and fitting fonts where needed), or translate the whole site into
 * one language.
 */

export const LANGUAGES = [
  { code: "en", name: "English", native: "English" },
  { code: "ur", name: "Urdu", native: "اردو", rtl: true, font: "Noto Nastaliq Urdu" },
  { code: "ar", name: "Arabic", native: "العربية", rtl: true, font: "Noto Sans Arabic" },
  { code: "hi", name: "Hindi", native: "हिन्दी", font: "Noto Sans Devanagari" },
  { code: "bn", name: "Bengali", native: "বাংলা", font: "Noto Sans Bengali" },
  { code: "pa", name: "Punjabi", native: "ਪੰਜਾਬੀ", font: "Noto Sans Gurmukhi" },
  { code: "fa", name: "Persian", native: "فارسی", rtl: true, font: "Vazirmatn" },
  { code: "tr", name: "Turkish", native: "Türkçe" },
  { code: "es", name: "Spanish", native: "Español" },
  { code: "fr", name: "French", native: "Français" },
  { code: "de", name: "German", native: "Deutsch" },
  { code: "pt", name: "Portuguese", native: "Português" },
  { code: "it", name: "Italian", native: "Italiano" },
  { code: "nl", name: "Dutch", native: "Nederlands" },
  { code: "pl", name: "Polish", native: "Polski" },
  { code: "ru", name: "Russian", native: "Русский" },
  { code: "uk", name: "Ukrainian", native: "Українська" },
  { code: "el", name: "Greek", native: "Ελληνικά" },
  { code: "he", name: "Hebrew", native: "עברית", rtl: true, font: "Noto Sans Hebrew" },
  { code: "sw", name: "Swahili", native: "Kiswahili" },
  { code: "id", name: "Indonesian", native: "Bahasa Indonesia" },
  { code: "ms", name: "Malay", native: "Bahasa Melayu" },
  { code: "th", name: "Thai", native: "ไทย", font: "Noto Sans Thai" },
  { code: "vi", name: "Vietnamese", native: "Tiếng Việt" },
  { code: "zh", name: "Chinese (Simplified)", native: "简体中文", font: "Noto Sans SC" },
  { code: "ja", name: "Japanese", native: "日本語", font: "Noto Sans JP" },
  { code: "ko", name: "Korean", native: "한국어", font: "Noto Sans KR" },
];
const BY_CODE = new Map(LANGUAGES.map((l) => [l.code, l]));
const MAX_ADDED = 6;

/** Checks the request: { mode: "add" | "replace", languages: ["ur", …], from? }. */
export function readTranslation(body) {
  const mode = body?.mode === "replace" ? "replace" : "add";
  const codes = Array.isArray(body?.languages) ? [...new Set(body.languages.filter((c) => typeof c === "string"))] : [];
  const languages = codes.map((c) => BY_CODE.get(c)).filter(Boolean);
  if (!languages.length) throw badRequest("Pick a language.");
  if (mode === "replace" && languages.length !== 1) throw badRequest("Pick one language to translate the site into.");
  if (languages.length > MAX_ADDED) throw badRequest(`Pick up to ${MAX_ADDED} languages at a time.`);
  const from = BY_CODE.get(body?.from) ?? null;
  return { mode, languages: languages.filter((l) => l.code !== from?.code), from };
}

const describe = (l) => `${l.name} (${l.code}${l.rtl ? ", written right to left" : ""})`;

function fontNote(languages) {
  const fonts = languages.filter((l) => l.font);
  if (!fonts.length) return "";
  return `\nFonts: the site's font may not have these letters. Load from Google Fonts and use for that language: ${fonts.map((l) => `${l.font} for ${l.name}`).join(", ")} (only while that language is shown, keeping the site's own font for the rest).${fonts.some((l) => l.code === "ur") ? " Nastaliq Urdu needs extra line height (about 2) so lines don't overlap." : ""}`;
}

function rtlNote(languages) {
  if (!languages.some((l) => l.rtl)) return "";
  return `\nRight-to-left: when ${languages.filter((l) => l.rtl).map((l) => l.name).join(" or ")} is shown, set dir="rtl" on <html> so the whole layout mirrors (menus, text alignment, icons that point a direction, the WhatsApp button's side). Prefer start/end (ms-, me-, ps-, pe-, text-start, text-end, start-, end-) over left/right so it mirrors by itself; check nothing overlaps or runs off the screen in both directions.`;
}

const RULES = `Translation rules:
- Translate every piece of text people see: navigation, headings, paragraphs, buttons, form labels, placeholders and messages (sending, thank-you, errors), image alt text, footer, page titles and meta descriptions.
- Write it like a native speaker would for local customers: natural and warm, not word for word; keep the meaning and tone. Adapt dates and number formats where it matters.
- Don't translate the business name, people's names, street addresses, email addresses, phone numbers, web addresses or prices (keep the currency).
- Forms: keep the field names sent to the server (the keys in fields: { … }) exactly as they are, so messages in the Inbox stay the same; only translate what visitors see.
- Keep all features, links, layout and styling working as before.`;

export function translationPrompt({ mode, languages, from }) {
  if (mode === "replace") {
    const to = languages[0];
    return `Translate this whole website into ${describe(to)}. Replace the text in place (no language switcher), and set <html lang="${to.code}"${to.rtl ? ' dir="rtl"' : ""}>.
${RULES}${rtlNote(languages)}${fontNote(languages)}`;
  }
  const list = languages.map(describe).join(", ");
  return `Make this website multilingual: keep its current language${from ? ` (${from.name})` : ""} as the main one and add ${list}.
How:
- Put all the text in one translations file (e.g. src/i18n.js, or a <script> in an HTML-only site): an object per language code with the same keys, and a small t(key) helper. No i18n libraries, nothing to install.
- A language switcher in the header (inside the mobile menu too) showing each language in its own name (${[from ?? { native: "the current language" }, ...languages].map((l) => l.native).join(", ")}).
- The chosen language is remembered (localStorage); on a first visit, use the visitor's browser language if the site has it, otherwise the main language.
- When the language changes, update everything at once without reloading, and set <html lang> to its code${languages.some((l) => l.rtl) ? " and dir" : ""}.
${RULES}${rtlNote(languages)}${fontNote(languages)}`;
}

export async function startTranslation(access, projectId, body) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  const request = readTranslation(body);
  if (!request.languages.length) throw badRequest("The site is already in that language.");
  const latest = await prisma.projectVersion.findFirst({ where: { projectId }, orderBy: { number: "desc" }, select: { id: true } });
  if (!latest) throw conflict("Generate the site first, then translate it.");
  const names = request.languages.map((l) => l.name).join(", ");
  const started = await startGeneration(access, projectId, {
    prompt: translationPrompt(request),
    baseVersionId: latest.id,
    metadata: { label: request.mode === "replace" ? `Translated into ${names}` : `Added languages: ${names}` },
    ...(body?.ai && typeof body.ai === "object" ? { ai: body.ai } : {}),
  });
  // A site now in another language: search engines are told so (unless the owner set it by hand).
  const seo = project.settings?.seo;
  if (request.mode === "replace" && (!seo || seo.source !== "user")) {
    await prisma.project.update({
      where: { id: projectId },
      data: { settings: { ...(project.settings ?? {}), seo: { ...(seo ?? {}), language: request.languages[0].code, source: seo?.source ?? "ai", updatedAt: new Date().toISOString() } } },
    });
  }
  return started;
}

export const translationLanguages = () => LANGUAGES.map(({ code, name, native, rtl }) => ({ code, name, native, rtl: Boolean(rtl) }));

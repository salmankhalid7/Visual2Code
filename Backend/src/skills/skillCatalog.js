/**
 * Recommended skills for building websites. Two kinds:
 *
 *   - "builtin": written for Visual2Code, shipped with the app;
 *   - "github": popular open-source packs, read from GitHub when added
 *     (their licence allows it: MIT or Apache 2.0).
 *
 * Every entry is safe to switch on in any workspace.
 */

const builtin = (entry) => ({ kind: "builtin", author: "Visual2Code", license: null, ...entry });

const ACCESSIBLE = `# Accessible for everyone

Build every page so people using a keyboard, a screen reader, zoom or a phone in sunlight can use it.

- Text contrast at least 4.5:1 (3:1 for text 24px and larger). Never put text on a busy photo without a solid or dimmed layer behind it.
- One h1 per page, then h2/h3 in order. Use header, nav, main, section and footer.
- Every image that carries meaning gets alt text that says what it shows; decorative images get alt="".
- Every form field has a visible label, not only a placeholder. Errors say what went wrong and how to fix it.
- Buttons are <button>, links are <a href>. Never a clickable div.
- A visible focus style on every link, button and field (a 2px outline in the brand colour, offset 2px).
- Tap targets at least 44×44px with space between them.
- Don't use colour alone to show state: add an icon or words.
- Respect prefers-reduced-motion: turn off non-essential animation.
- Icon-only buttons get an aria-label.`;

const MOBILE_FIRST = `# Mobile-first

Most visitors arrive on a phone. Design for a 390px wide screen first, then add room for larger screens.

- Start with a single column; add columns at md (768px) and lg (1024px).
- Body text 16px or larger, line height about 1.5, lines no longer than about 70 characters on desktop.
- The main call to action is visible on a phone without scrolling.
- Navigation collapses into a menu button on small screens; the menu is easy to close.
- No horizontal scrolling at any width: images and tables shrink or scroll inside their own box.
- Section padding: about 48px top and bottom on phones, 96px on desktop.
- Put phone numbers in tel: links and addresses in map links.
- Test the layout in your head at 390px, 768px and 1440px before finishing.`;

const SALES_COPY = `# Copy that sells

Write the words on the page so a visitor knows in five seconds what this is, who it's for and what to do next.

- Headline: the main benefit in plain words, under 10 words. No vague slogans ("Elevate your journey").
- Under it, one sentence on who it's for and how it works.
- One main call to action, repeated at the top, the middle and the end. Use a verb and the result: "Book a free call", not "Submit".
- Speak to the reader ("you"), in short sentences. Cut jargon and filler words like "seamless", "cutting-edge", "unlock".
- Back claims with something concrete: numbers, named customers, quotes with a name and role.
- Answer the common worries near the call to action: price, time, risk (guarantee, free trial, cancel any time).
- Feature lists lead with the benefit, then the feature.
- Use the owner's real details when given; otherwise write believable, specific placeholder copy, never lorem ipsum.`;

const SEO_READY = `# SEO-ready pages

Make every page easy for search engines and link previews to understand.

- One clear h1 that contains the main topic; headings describe their sections.
- A page title under 60 characters and a meta description of 120–160 characters.
- Real text in HTML for every important message, not text baked into images.
- Descriptive link text ("See our pricing"), never "click here".
- Images: meaningful file names, alt text, width and height set to avoid layout shift.
- Local businesses: show name, address and phone in the footer the same way on every page.
- Internal links between related pages and sections.
- Use semantic HTML and lists for lists; keep the important content near the top.`;

const FAST_PAGES = `# Fast pages

Keep pages light so they load quickly on a slow phone connection.

- At most two font families and three weights; use font-display: swap.
- Images: modern formats where possible, sized for how they're shown, loading="lazy" below the first screen, width and height always set.
- No heavy libraries for small effects: CSS transitions before animation libraries, native elements before UI kits.
- Videos don't autoplay with sound; give them a poster image and preload="none" unless they are the hero.
- Avoid huge background images on phones; use a gradient or a smaller image.
- No layout shift: reserve space for images, embeds and fonts.`;

const SUBTLE_MOTION = `# Subtle motion

Add a little motion that feels polished, never distracting.

- Use motion to guide attention: a hero that fades and rises in (about 400ms), sections that fade in once as they scroll into view.
- Hover states on buttons and cards: a small lift or colour change, 150–200ms, ease-out.
- Never animate everything at once; stagger lists by about 60ms.
- No endless spinning, bouncing or parallax that makes people dizzy.
- Every animation is turned off under prefers-reduced-motion.
- Animate transform and opacity only, for smooth performance.`;

export const SKILL_CATALOG = [
  {
    id: "ui-ux-pro-max",
    kind: "github",
    title: "UI/UX Pro Max",
    tagline: "Design intelligence: styles, palettes, font pairs and UX rules.",
    category: "Design",
    author: "nextlevelbuilder",
    license: "MIT",
    stars: "164k",
    url: "https://github.com/nextlevelbuilder/ui-ux-pro-max-skill/tree/main/.claude/skills/ui-ux-pro-max",
  },
  {
    id: "taste-skill",
    kind: "github",
    title: "Taste Skill",
    tagline: "The anti-generic frontend skill: sites that don't look AI-made.",
    category: "Design",
    author: "Leonxlnx",
    license: "MIT",
    stars: "130k",
    url: "https://github.com/Leonxlnx/taste-skill/tree/main/skills/taste-skill",
  },
  {
    id: "frontend-design",
    kind: "github",
    title: "Frontend Design",
    tagline: "Anthropic's guide to distinctive, intentional visual design.",
    category: "Design",
    author: "Anthropic",
    license: "Apache-2.0",
    stars: "209k",
    url: "https://github.com/anthropics/skills/tree/main/skills/frontend-design",
  },
  {
    id: "ponytail",
    kind: "github",
    title: "Ponytail",
    tagline: "Lazy senior dev mode: the smallest change that fully works. Best for edits.",
    category: "Code",
    author: "DietrichGebert",
    license: "MIT",
    stars: "215k",
    url: "https://github.com/DietrichGebert/ponytail/tree/main/skills/ponytail",
  },
  builtin({
    id: "accessible",
    title: "Accessible for everyone",
    tagline: "Readable contrast, labels, keyboard use and screen readers.",
    category: "Quality",
    skill: { name: "accessible-for-everyone", description: "Use on every page: make it usable with a keyboard, screen reader, zoom and on a phone, with readable contrast.", instructions: ACCESSIBLE },
  }),
  builtin({
    id: "mobile-first",
    title: "Mobile-first",
    tagline: "Designed for phones first, then bigger screens.",
    category: "Quality",
    skill: { name: "mobile-first", description: "Use on every page: design for a phone screen first, then add room for tablets and desktops.", instructions: MOBILE_FIRST },
  }),
  builtin({
    id: "sales-copy",
    title: "Copy that sells",
    tagline: "Clear headlines, one call to action, no filler words.",
    category: "Content",
    skill: { name: "copy-that-sells", description: "Use when writing the words on a page: clear benefit-led headlines, one call to action, concrete proof.", instructions: SALES_COPY },
  }),
  builtin({
    id: "seo-ready",
    title: "SEO-ready",
    tagline: "Headings, titles and text that search engines understand.",
    category: "Content",
    skill: { name: "seo-ready", description: "Use on every page: structure headings, titles, links and images so search engines and link previews understand them.", instructions: SEO_READY },
  }),
  builtin({
    id: "fast-pages",
    title: "Fast pages",
    tagline: "Light fonts, lazy images, no heavy libraries.",
    category: "Quality",
    skill: { name: "fast-pages", description: "Use on every page: keep fonts, images and scripts light so the page loads fast on a phone.", instructions: FAST_PAGES },
  }),
  builtin({
    id: "subtle-motion",
    title: "Subtle motion",
    tagline: "Polished fades and hovers that respect reduced motion.",
    category: "Design",
    skill: { name: "subtle-motion", description: "Use when adding animation: small, polished entrances and hover states that respect reduced motion.", instructions: SUBTLE_MOTION },
  }),
];

export const catalogEntry = (id) => SKILL_CATALOG.find((entry) => entry.id === id) ?? null;

/** The catalogue as shown on the Skills page (no instructions). */
export const publicCatalog = () => SKILL_CATALOG.map(({ skill, ...entry }) => ({
  ...entry,
  description: skill?.description ?? entry.tagline,
}));

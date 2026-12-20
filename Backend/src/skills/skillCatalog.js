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


// ---------------------------------------------------------------------------
// Site types: what a kind of site needs, used by the packs below.

const RESTAURANT = `# Restaurant or café site

Visitors want three things fast: is it open, what's on the menu, how do I book or order. Answer them before anything else.

## Top of the page
- Hero: a mouth-watering food or room photo (not a stock illustration), the name, one line on the style of food, and two buttons: "Book a table" (or "Order online") and "See the menu".
- Opening hours for today and the address visible in the first screen on a phone, or one tap away.

## Menu
- A real menu section with categories (Starters, Mains, Desserts, Drinks), each dish with name, short description and price. Mark vegetarian, vegan and gluten-free with a small label and a key.
- No menu as a PDF or picture only: text, so it's readable on phones and by Google.

## Trust and visiting
- A short story of the place and the people (2-3 sentences, one photo).
- 3 reviews with names and stars, and the overall rating if known.
- Location: address as a map link, a small map, parking or transport in one line, phone as a tel: link.
- Hours as a clear table; mark today's day.

## Look
- Warm, appetising colours; photos large; generous spacing. Food photos never smaller than half the screen width on desktop.
- A sticky "Book a table" button on phones.
- Footer: hours, address, phone, social links, allergy note.`;

const SAAS_LANDING = `# SaaS or app landing page

One page that turns a visitor into a sign-up. Every section answers a doubt on the way there.

## Order of sections
1. Hero: a headline with the main outcome (not the feature), a one-line subheadline on how, a primary button ("Start free" / "Get started") and a secondary one ("See how it works"). A product screenshot or short UI mock on the right (below on phones).
2. Logos of customers or "Trusted by N teams" in one quiet row.
3. The problem in 2-3 short points, then how the product solves it.
4. 3-6 features as cards: an icon, a 3-5 word title, one sentence on the benefit.
5. How it works in 3 numbered steps.
6. Proof: 2-3 testimonials with name, role, company and photo; a number if there is one ("Saves 6 hours a week").
7. Pricing: 2-3 plans side by side, the recommended one highlighted, monthly/yearly toggle if relevant, what's included as a checklist, one button per plan.
8. FAQ: 5-8 questions as an accordion (price, trial, cancel, data, support).
9. A final call to action that repeats the hero button.

## Look
- Clean and modern: plenty of white space, one accent colour for buttons and highlights, a crisp sans-serif.
- Product visuals in a browser or device frame with a soft shadow.
- Navigation: logo, 3-5 links, "Log in" as text and the main button.
- The main button looks the same everywhere on the page.`;

const PORTFOLIO = `# Portfolio site

The work is the hero. Everything else gets out of its way.

## Structure
- Hero: the person's name, what they do in one line ("Product designer helping fintechs ship faster"), and a link to the work and to contact. No long intro.
- Work: a grid of 4-9 projects, each a large image with title and one-line result or role; hovering slightly lifts or zooms the image. Each opens a case study section or page: the challenge, what they did, the result, 3-6 big images.
- About: a short paragraph in the first person, a real photo, and the services or skills as a simple list.
- Clients or testimonials: 2-3 quotes, or a quiet row of logos.
- Contact: one clear way (email as a mailto link or a short form), plus 2-4 social links.

## Look
- Minimal and confident: lots of white (or dark) space, one or two typefaces, a restrained palette so the work's colours stand out.
- Big type for the name and section titles; images edge to edge or in a strict grid with equal gaps.
- No sliders that hide work, no skill percentage bars.`;

const LOCAL_SERVICE = `# Local service business site

For plumbers, cleaners, salons, clinics, tutors, builders and similar: people want to know you serve their area, what it costs and how to reach you, now.

## Top of the page
- Hero: what you do and where ("Emergency plumber in Leeds, 7 days a week"), a big "Call now" button (tel: link) and "Get a free quote".
- Trust strip right under it: years in business, rating and number of reviews, licences or insurance, "No call-out fee" if true.

## Sections
- Services as cards with a short description and a "from" price when possible.
- Areas served as a list of towns or a simple map.
- Why choose us: 3-4 concrete points (response time, guarantee, qualified staff).
- Before/after photos or a small gallery of real jobs.
- Reviews: 3-6 with names, town and stars.
- How it works: call or form → visit or quote → job done.
- Quote or booking form: name, phone, postcode, what they need, preferred time. Short.
- FAQ about prices, timing and payment.

## Look
- Friendly and trustworthy: clear contrast, a calm brand colour plus one strong colour for call buttons.
- Phone number in the header on every screen size; a sticky call button on phones.
- Footer: address, hours, phone, email, company number if relevant.`;

const ONLINE_SHOP = `# Online shop or product site

Make products look desirable and buying feel safe and easy.

## Structure
- Hero: the best product or collection in a large photo, a short line on what makes it special, and "Shop now".
- Featured products in a grid: photo on a clean background, name, price, rating, and an "Add to cart" button or a quick view. Sale prices show the old price crossed out.
- Categories as large image tiles.
- Why buy here: free delivery threshold, returns, secure payment, handmade or sustainable, in a row of 3-4 icons with short text.
- Reviews with photos when possible.
- A newsletter sign-up with a clear reason ("10% off your first order").

## Product details
- Several photos with zoom, clear price, options (size, colour) as buttons not dropdowns where possible, stock or delivery time, and one big "Add to cart" button.
- Description in short paragraphs and bullet points; size guide and materials as an accordion.

## Look
- Product photos are the star: consistent backgrounds and ratios, lots of white space.
- One accent colour for buying buttons only.
- Cart icon with a count in the header; prices always visible near the product name.`;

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
    id: "impeccable",
    kind: "github",
    title: "Impeccable",
    tagline: "Design vocabulary for polished UI: bolder, polish, critique, audit, no AI slop.",
    category: "Design",
    author: "pbakaus",
    license: "Apache-2.0",
    stars: "129k",
    url: "https://github.com/pbakaus/impeccable/tree/main/.claude/skills/impeccable",
  },
  {
    id: "hallmark",
    kind: "github",
    title: "Hallmark",
    tagline: "Anti-AI-slop design: sites that don't look AI-generated.",
    category: "Design",
    author: "Nutlope",
    license: "MIT",
    stars: "71k",
    url: "https://github.com/Nutlope/hallmark/tree/main/skills/hallmark",
  },
  {
    id: "unslop",
    kind: "github",
    title: "Unslop",
    tagline: "Finds and removes AI slop from the design and the words.",
    category: "Design",
    author: "SalvatoreCampagnese",
    license: "MIT",
    stars: "13",
    url: "https://github.com/SalvatoreCampagnese/unslop-skill",
  },
  {
    id: "astryx",
    kind: "github",
    title: "Astryx",
    tagline: "Meta's open design system: components, layout, styling and theming.",
    category: "Design",
    author: "Meta",
    license: "MIT",
    stars: "37k",
    url: "https://github.com/meta/astryx/tree/main/plugins/astryx/skills/astryx",
  },
  {
    id: "hairline",
    kind: "github",
    title: "Hairline",
    tagline: "Fine-line isometric figures that react to the pointer.",
    category: "Design",
    author: "lucasmarkes",
    license: "MIT",
    stars: "5.1k",
    url: "https://github.com/lucasmarkes/hairline/tree/main/skills/hairline-create",
  },
  {
    id: "kokonutui",
    kind: "github",
    title: "Kokonut UI",
    tagline: "Modern animated components: cards, buttons, text effects, backgrounds.",
    category: "Design",
    author: "kokonut-labs",
    license: "MIT",
    stars: "2.5k",
    url: "https://github.com/kokonut-labs/kokonutui/tree/main/plugins/kokonutui/skills/kokonutui",
  },
  {
    id: "21st-dev",
    kind: "github",
    title: "21st.dev",
    tagline: "21st.dev's own skill for its community UI components.",
    category: "Design",
    author: "21st-dev",
    license: "Apache-2.0",
    stars: "37",
    url: "https://github.com/21st-dev/claude-code-plugin/tree/main/plugins/21st/skills/21st-ai",
  },
  {
    id: "anime-js",
    kind: "github",
    title: "Anime.js",
    tagline: "Smooth, fast animations with the Anime.js library.",
    category: "Design",
    author: "Mindrally",
    license: "Apache-2.0",
    stars: "336",
    url: "https://github.com/Mindrally/skills/tree/main/anime-js",
  },
  {
    id: "landing-page-design",
    kind: "github",
    title: "Landing Page Design",
    tagline: "A full rule set for high-converting landing pages: sections, copy, type and spacing.",
    category: "Design",
    author: "elayadesign",
    license: "MIT",
    stars: "18k",
    url: "https://github.com/elayadesign/ai-design-skills/tree/main/skills/landing-page-design",
  },
  {
    id: "apple-design",
    kind: "github",
    title: "Apple Design",
    tagline: "Apple-style fluid motion and transitions for the web: springs, materials, type.",
    category: "Design",
    author: "emilkowalski",
    license: "MIT",
    stars: "67k",
    url: "https://github.com/emilkowalski/skills/tree/main/skills/apple-design",
  },
  {
    id: "smoothui",
    kind: "github",
    title: "SmoothUI",
    tagline: "Animated components and blocks: heroes, pricing, testimonials, FAQs.",
    category: "Design",
    author: "educlopez",
    license: "MIT",
    stars: "1.1k",
    url: "https://github.com/educlopez/smoothui/tree/main/apps/docs/registry-assets",
  },
  {
    id: "bklit-ui",
    kind: "github",
    title: "Bklit UI",
    tagline: "Animated charts and dashboard components.",
    category: "Design",
    author: "bklit",
    license: "MIT",
    stars: "2.2k",
    url: "https://github.com/bklit/bklit-ui/tree/main/skills/bklit-ui",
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
  builtin({
    id: "restaurant-site",
    title: "Restaurant & café",
    tagline: "Hours, menu, booking and location first, with food front and centre.",
    category: "Site type",
    skill: { name: "restaurant-site", description: "Use for restaurant, café, bar and bakery sites: hours, menu, booking and location first, with appetising photos.", instructions: RESTAURANT },
  }),
  builtin({
    id: "saas-landing",
    title: "SaaS landing page",
    tagline: "Outcome headline, features, proof, pricing and FAQ that lead to sign-up.",
    category: "Site type",
    skill: { name: "saas-landing-page", description: "Use for software, app and startup landing pages: an outcome-led hero, features, proof, pricing and FAQ that lead to sign-up.", instructions: SAAS_LANDING },
  }),
  builtin({
    id: "portfolio-site",
    title: "Portfolio",
    tagline: "The work as the hero: a project grid, case studies and an easy way to get in touch.",
    category: "Site type",
    skill: { name: "portfolio-site", description: "Use for portfolios of designers, photographers, developers and creatives: the work first, case studies, a short about and contact.", instructions: PORTFOLIO },
  }),
  builtin({
    id: "local-service",
    title: "Local business",
    tagline: "Call-now buttons, areas served, prices, reviews and a quick quote form.",
    category: "Site type",
    skill: { name: "local-service-business", description: "Use for local service businesses (trades, salons, clinics, tutors): what and where, call now, prices, reviews and a quote form.", instructions: LOCAL_SERVICE },
  }),
  builtin({
    id: "online-shop",
    title: "Online shop",
    tagline: "Desirable product photos, clear prices and an easy, safe path to buy.",
    category: "Site type",
    skill: { name: "online-shop", description: "Use for online shops and product sites: desirable product photos, clear prices and options, trust and an easy path to buy.", instructions: ONLINE_SHOP },
  }),
];

export const catalogEntry = (id) => SKILL_CATALOG.find((entry) => entry.id === id) ?? null;

/** The catalogue as shown on the Skills page (no instructions). */
export const publicCatalog = () => SKILL_CATALOG.map(({ skill, ...entry }) => ({
  ...entry,
  description: skill?.description ?? entry.tagline,
}));

/**
 * Packs: a ready set of skills for a kind of site, all written for
 * Visual2Code (no download needed). Using one switches its skills on; for a
 * project, only there. At most 5 skills each, well under the limit of 8.
 */
export const SKILL_PACKS = [
  { id: "restaurant", title: "Restaurant & café", emoji: "🍽️", tagline: "Menu, hours, booking and location, with food front and centre.", skills: ["restaurant-site", "mobile-first", "seo-ready", "accessible"] },
  { id: "saas", title: "SaaS & apps", emoji: "🚀", tagline: "A landing page that turns visitors into sign-ups.", skills: ["saas-landing", "sales-copy", "subtle-motion", "fast-pages", "accessible"] },
  { id: "portfolio", title: "Portfolio", emoji: "🎨", tagline: "Show off the work, then make it easy to get in touch.", skills: ["portfolio-site", "subtle-motion", "fast-pages", "accessible"] },
  { id: "local", title: "Local business", emoji: "📍", tagline: "Call-now buttons, reviews, prices and a quote form.", skills: ["local-service", "mobile-first", "seo-ready", "sales-copy", "accessible"] },
  { id: "shop", title: "Online shop", emoji: "🛍️", tagline: "Desirable products, clear prices and an easy path to buy.", skills: ["online-shop", "mobile-first", "fast-pages", "sales-copy", "accessible"] },
];

export const packEntry = (id) => SKILL_PACKS.find((pack) => pack.id === id) ?? null;
/** The site-type skills: a project uses one at a time. */
export const SITE_TYPE_IDS = new Set(SKILL_CATALOG.filter((entry) => entry.category === "Site type").map((entry) => entry.id));

/** The packs as shown on the Skills page, with each skill's title. */
export const publicPacks = () => SKILL_PACKS.map((pack) => ({ ...pack, skills: pack.skills.map((id) => ({ id, title: catalogEntry(id)?.title ?? id })) }));

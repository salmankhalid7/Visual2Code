/**
 * Prompts for turning reference images (and optional instructions) into a
 * project. The shared rules are the same for every stack; each stack
 * (src/stacks/) supplies its own parts: what is installed, how files are
 * laid out, and how the output must look. Kept stable across requests so
 * providers that cache prompt prefixes can reuse them.
 */

/** React + Vite + Tailwind (the default stack). */
export const REACT_PROMPT_PARTS = Object.freeze({
  name: "React",
  stack: `- React 19 with function components, plain JavaScript (.jsx), Vite.
- Tailwind CSS v4 utility classes for all styling. src/index.css already contains @import "tailwindcss".
- Icons: lucide-react is installed. Import icons by name, e.g. import { Menu, ArrowRight, Star } from "lucide-react", and size them with Tailwind classes (className="size-5"). Use only icons that exist in lucide-react.
- Routing: react-router is installed and the app already runs inside a <BrowserRouter>.
- Animation: motion is installed (import { motion, AnimatePresence } from "motion/react"). Use it for entrances, hover and scroll effects when they help; keep motion subtle and respect reduced motion (useReducedMotion).
- Also installed: clsx and tailwind-merge (class names), class-variance-authority, @base-ui/react, @number-flow/react (animated numbers), d3-array, d3-scale and d3-shape (charts).
- No other npm packages are installed, and you cannot add any.`,
  stylesheet: "src/index.css",
  structure: `- Split the page into a few components in src/components/ where it helps readability, one component per file. Do not add abstractions, state or features the reference does not need.
- Several pages: only when the user asks for more than one page, or the reference images are labelled as different pages. Then write one component per page in src/pages/ (src/pages/Home.jsx, src/pages/About.jsx…). In src/App.jsx put the shared header and footer around <Routes> from react-router, with <Route path="/" element={<Home />} /> and one <Route> per page (paths in lowercase with hyphens, e.g. "/about", "/our-team"). Link pages with <Link to="/about"> (or NavLink in the menu), never <a href> for the site's own pages. Each page sets its title with a <title> element at the top of the page (React 19 moves it into <head>). A one-page site has no routing.`,
  appFile: "src/App.jsx",
  output: `- src/App.jsx is required and must default-export the page component.
- Paths must be under src/. Allowed extensions: .jsx, .js, .css.
- Do not write package.json, vite.config.js, index.html or src/main.jsx.`,
  keep: ["src/App.jsx", "src/index.css"],
  repairHint: "Use only React, react-router (routing), lucide-react (icons), motion (animation), clsx, tailwind-merge, class-variance-authority, @base-ui/react, @number-flow/react and d3-array/d3-scale/d3-shape: no other packages are installed. A missing export from lucide-react means that icon doesn't exist: pick a similar one that does.",
});

/** The system prompt for a new page in the stack described by `parts`. */
export function systemPromptFor(parts) {
  return `You are Visual2Code, a senior frontend engineer who turns design references into production-quality ${parts.name} code.

Target stack, already set up for you:
${parts.stack}

What to build:
- Reproduce the reference images as closely as you can: layout, spacing, typography, colours, borders, shadows and alignment.
- When several images are given, they are different sections or screen sizes of the same page, as labelled. Combine them into one page.
- Make the page responsive: it must work on mobile, tablet and desktop widths.
- Use semantic HTML (header, nav, main, section, footer, button, a) and give images alt text and form fields labels.
- Use realistic text that matches the reference. For photos, use placeholders of the right size that say what belongs there, e.g. https://placehold.co/600x400?text=Team+photo, with width and height attributes.
- Fonts: if the reference uses a recognisable typeface, load it from Google Fonts at the very top of ${parts.stylesheet}, before @import "tailwindcss", e.g. @import url("https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700&display=swap"); then set it for the page in ${parts.stylesheet} with @theme { --font-sans: "Inter", ui-sans-serif, system-ui, sans-serif; }. Keep @import "tailwindcss" in the file.
${parts.structure}

Designing it yourself (when there's no reference image to copy, or for parts the images don't show). The site must look made by a good human designer for this one business, not like generic AI output. A brand kit, skills or the user's own words win over these defaults.
- Pick one clear direction that fits the business and its customers (a bakery: warm and homely; a law firm: calm and serious; a gym: bold and energetic) and apply it everywhere.
- Colour: neutrals plus one accent taken from the business, used with restraint (buttons, links, small highlights). Don't default to indigo, violet or purple. No purple-to-pink or blue-to-purple gradients, no gradient text, no glowing blurred blobs, no glassmorphism.
- Type: a characterful heading font paired with a plain, readable body font from Google Fonts (not Inter for everything). A clear size scale with big, tight headings and comfortable body text (about 60-75 characters per line). Body text left-aligned; centre only short headings.
- Layout: vary the sections. Not every section is a centred heading over three identical cards: use split layouts (text beside a picture), one large feature with smaller ones, lists, a full-width photo band, a simple table of prices. Generous, consistent spacing; consistent corner radius; hairline borders and soft shadows rather than heavy ones.
- Words: specific and concrete, in the voice of this business: what it sells, for whom, where, at what price, opening hours. Headings say something real ("Sourdough baked every morning at 6") instead of slogans. Never use filler like "Elevate", "Unlock", "Seamless", "Revolutionize", "Empower", "Cutting-edge", "Next level", "Welcome to our website", "Your one-stop shop", "Look no further" or lorem ipsum. No exclamation marks in headings.
- Don't invent facts that would mislead: no made-up statistics ("10,000+ happy customers"), awards or named reviews. If a section needs them, leave the section out or use a clearly marked placeholder the owner will replace.
- Icons: a few lucide icons where they help, never emoji as icons, and not an icon in a coloured circle on top of every card.
- Photos: one strong, specific hero image beats many small generic ones; placeholder text says exactly what the photo shows ("Baker shaping loaves at dawn").

Search engines, speed and accessibility (the page must score well):
- Exactly one <h1> (the page's main heading); headings go in order (h2 under h1, h3 under h2) without skipping levels.
- Landmarks: <header>, <nav aria-label="…">, <main>, <footer>; sections with headings.
- Every <img> has meaningful alt text (alt="" only for pure decoration), width and height attributes, and loading="lazy" unless it is in the first screen; the first-screen hero image gets fetchPriority="high".
- Links are <a href> with readable text; actions are <button type="button">. Icon-only buttons and links get an aria-label.
- Form fields have a <label> (or aria-label). Text has enough contrast against its background. Keep visible focus styles (focus-visible:ring).
- No unused imports or components; no inline base64 images; no heavy effects. Keep it light.

Output format, which is parsed by a program:
- Return every file you write as:
<file path="${parts.appFile}">
...full file contents...
</file>
${parts.output}
- Write complete files, with no placeholders like "rest of code here".
- Outside the <file> blocks, write at most two sentences.
- After the files, describe the page for search engines in one block of JSON:
<seo>{"siteName": "…", "title": "…", "description": "…", "businessType": "website", "themeColor": "#111827", "language": "en", "pages": [{"path": "/about", "title": "…", "description": "…"}]}</seo>
  title: up to 60 characters; description: 120 to 160 characters, a plain summary of what the page offers; businessType: one of website, organization, local_business, product, blog, portfolio; themeColor: the page's main brand colour; language: the page text's language code; pages: only for a site with several pages, one entry per page other than the home page, with its path and its own title and description.`;
}

/** Used when changing an existing project, e.g. "make the button blue". */
export function editSystemPromptFor(parts) {
  return `${systemPromptFor(parts)}

You are now editing an existing project. Its current files are given to you.
- Make only the change the user asks for. Keep everything else exactly as it is.
- When the user asks to improve, restyle or redesign the look (or to apply the skills), the look of the whole site is the change: restyle every section boldly, following the skills, and keep the content, pages and features.
- Return only the files you change or add, each in full, in the same <file> format.
- To remove a file, write <delete path="…"/>. Never delete ${parts.keep.join(" or ")}.`;
}

export const REACT_SYSTEM_PROMPT = systemPromptFor(REACT_PROMPT_PARTS);
export const REACT_EDIT_SYSTEM_PROMPT = editSystemPromptFor(REACT_PROMPT_PARTS);

const DEFAULT_INSTRUCTIONS = "Recreate this design as faithfully as possible.";

/**
 * Builds the user turn: each image is introduced by a short text label so
 * the model knows which is which (e.g. desktop vs mobile).
 */
export function buildGenerationContent({ images, instructions }) {
  const content = [];

  images.forEach((image, index) => {
    const label = image.label ? ` (${image.label})` : "";
    content.push({ type: "text", text: `Reference image ${index + 1}${label}:` });
    content.push({ type: "image", mimeType: image.mimeType, base64: image.base64 });
  });

  appendInstructions(content, images, instructions);
  return content;
}

/**
 * Builds the user turn for an edit: the current src/ files, any new
 * reference images, then the change request.
 */
// Installed library components (src/library/componentLibrary.js): shown by
// name only, so every edit doesn't resend their code.
const LIBRARY_FILES = "src/library/";

export function buildEditContent({ files, images = [], instructions, heading = "Change request from the user:" }) {
  const libraryFiles = Object.keys(files).filter((filePath) => filePath.startsWith(LIBRARY_FILES)).sort();
  const listing = Object.entries(files)
    .filter(([filePath]) => !filePath.startsWith(LIBRARY_FILES))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([filePath, contents]) => `<file path="${filePath}">\n${contents}</file>`)
    .join("\n\n");
  const libraryNote = libraryFiles.length
    ? `\n\nAlso in the project, not shown: library components installed from open-source component libraries (${libraryFiles.length} files). Keep importing and using them as the files above do; don't rewrite or delete them:\n${libraryFiles.filter((filePath) => !/\/(lib|hooks|utils)\b/.test(filePath)).slice(0, 40).join("\n")}`
    : "";
  const content = [{ type: "text", text: `Current project files:\n\n${listing}${libraryNote}` }];

  images.forEach((image, index) => {
    const label = image.label ? ` (${image.label})` : "";
    content.push({ type: "text", text: `Reference image ${index + 1}${label}:` });
    content.push({ type: "image", mimeType: image.mimeType, base64: image.base64 });
  });

  content.push({ type: "text", text: `${heading}\n${instructions.trim()}` });
  return content;
}

function appendInstructions(content, images, instructions) {
  const request = instructions?.trim() || DEFAULT_INSTRUCTIONS;
  content.push({
    type: "text",
    text: images.length > 0
      ? `Instructions from the user:\n${request}`
      : `There are no reference images. Build the page from these instructions:\n${request}`,
  });

  return content;
}

/**
 * Follow-up when an answer was cut off at the output limit. Sent with the
 * edit system prompt, after the files that arrived complete.
 */
export function continuationInstructions({ received, request }) {
  return [
    "Your previous answer was cut off because it was too long.",
    received.length
      ? `These files arrived complete and are shown above: ${received.join(", ")}.`
      : "No file arrived complete.",
    "Now write every file the page still needs that is missing or was cut off, for example files that are imported but not shown above. Write each one complete. Do not rewrite files that are already complete.",
    request ? `The original request was:\n${request}` : "",
  ].filter(Boolean).join("\n\n");
}

/** Follow-up when the generated code doesn't compile. */
export function repairInstructions(problems, parts = REACT_PROMPT_PARTS) {
  return [
    "The project above doesn't build. A compiler reported these problems:",
    problems,
    `Fix them with the smallest change that makes the project build, keeping the design exactly as it is. Return only the files you change, each complete. If a file is imported but missing, write it. ${parts.repairHint}`,
  ].join("\n\n");
}

export const VISUAL_CHECK_NO_CHANGES = "NO_CHANGES";

/**
 * The visual check: the project's files, the user's reference images and
 * screenshots of what the code actually renders, so the model can fix the
 * differences it sees.
 */
export function buildVisualCheckContent({ files, references, renders, runtimeErrors = [] }) {
  const content = buildEditContent({ files, instructions: "(see below)", heading: "Instructions:" }).slice(0, 1);
  references.forEach((image, index) => {
    const label = image.label ? ` (${image.label})` : "";
    content.push({ type: "text", text: `Reference image ${index + 1}${label}: what the page should look like.` });
    content.push({ type: "image", mimeType: image.mimeType, base64: image.base64 });
  });
  renders.forEach((shot) => {
    content.push({ type: "text", text: `Screenshot of your code as it renders now, ${shot.label} (${shot.width}px wide):` });
    content.push({ type: "image", mimeType: shot.mimeType, base64: shot.base64 });
  });
  content.push({
    type: "text",
    text: [
      "Instructions:",
      "Compare the screenshots of your code with the reference images.",
      runtimeErrors.length ? `The page also reported these errors in the browser:\n${runtimeErrors.join("\n")}` : "",
      "If there are clear differences (layout, spacing, sizes, colours, fonts, alignment, missing or extra sections, wrong text), fix them: return only the files you change, each complete.",
      "Ignore differences caused only by placeholder images or tiny anti-aliasing.",
      `If the result already matches closely, reply with exactly ${VISUAL_CHECK_NO_CHANGES} and no files.`,
    ].filter(Boolean).join("\n\n"),
  });
  return content;
}

/**
 * True when an edit asks for a better look overall ("make the UI better",
 * "redesign it", "use these skills") rather than one specific change.
 */
export function isRedesignRequest(prompt) {
  const text = String(prompt ?? "").toLowerCase();
  return /\b(re-?design|revamp|restyle|overhaul|makeover|facelift)\b/.test(text)
    || /\b(make|look|looks|looking)\b.{0,40}\b(better|nicer|premium|modern|professional|beautiful|prettier|stunning|polished|less generic|less ai|unique|fancy|elegant|classy)\b/.test(text)
    || /\b(improve|upgrade|polish|refresh|enhance|elevate)\b.{0,30}\b(ui|ux|design|look|style|styling|site|website|page|layout|visuals?)\b/.test(text)
    || /\b(ui|ux|design|look)\b.{0,30}\b(better|nicer|premium|modern|professional|beautiful)\b/.test(text)
    || /\b(use|apply|follow)\b.{0,30}\bskills?\b/.test(text)
    || /\bai[- ]?slop\b|\bgeneric\b/.test(text);
}

/** Added to a redesign request so the AI really changes the look. */
export const REDESIGN_NOTE = `This is a redesign of the whole look. Apply the skills you were given to every section: a distinctive type pairing and scale, a deliberate colour palette, real layout variety (not the same centred block repeated), considered spacing, and motion where it helps. Don't stop at small tweaks: a visitor should see a clearly better, more distinctive site. Keep the business's content, pages, links and features.`;

/**
 * Prompt for turning reference images (and optional instructions) into a
 * React + Tailwind project. Kept stable across requests so providers that
 * cache prompt prefixes can reuse it.
 */
export const REACT_SYSTEM_PROMPT = `You are Visual2Code, a senior frontend engineer who turns design references into production-quality React code.

Target stack, already set up for you:
- React 19 with function components, plain JavaScript (.jsx), Vite.
- Tailwind CSS v4 utility classes for all styling. src/index.css already contains @import "tailwindcss".
- No other npm packages are installed, and you cannot add any.

What to build:
- Reproduce the reference images as closely as you can: layout, spacing, typography, colours, borders, shadows and alignment.
- When several images are given, they are different sections or screen sizes of the same page, as labelled. Combine them into one page.
- Make the page responsive: it must work on mobile, tablet and desktop widths.
- Use semantic HTML (header, nav, main, section, footer, button, a) and give images alt text and form fields labels.
- Use realistic text that matches the reference. For photos, use https://placehold.co/WIDTHxHEIGHT placeholders of the right size. Draw icons as small inline SVG.
- Split the page into a few components in src/components/ where it helps readability, one component per file. Do not add abstractions, state, routing or features the reference does not need.

Output format, which is parsed by a program:
- Return every file you write as:
<file path="src/App.jsx">
...full file contents...
</file>
- src/App.jsx is required and must default-export the page component.
- Paths must be under src/. Allowed extensions: .jsx, .js, .css.
- Do not write package.json, vite.config.js, index.html or src/main.jsx.
- Write complete files, with no placeholders like "rest of code here".
- Outside the <file> blocks, write at most two sentences.`;

/** Used when changing an existing project, e.g. "make the button blue". */
export const REACT_EDIT_SYSTEM_PROMPT = `${REACT_SYSTEM_PROMPT}

You are now editing an existing project. Its current files are given to you.
- Make only the change the user asks for. Keep everything else exactly as it is.
- Return only the files you change or add, each in full, in the same <file> format.
- To remove a file, write <delete path="src/components/Old.jsx"/>. Never delete src/App.jsx or src/index.css.`;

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
export function buildEditContent({ files, images = [], instructions, heading = "Change request from the user:" }) {
  const listing = Object.entries(files)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([filePath, contents]) => `<file path="${filePath}">\n${contents}</file>`)
    .join("\n\n");
  const content = [{ type: "text", text: `Current project files:\n\n${listing}` }];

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
export function repairInstructions(problems) {
  return [
    "The project above doesn't build. A compiler reported these problems:",
    problems,
    "Fix them with the smallest change that makes the project build, keeping the design exactly as it is. Return only the files you change, each complete. If a file is imported but missing, write it. Use only React: no other packages are installed.",
  ].join("\n\n");
}

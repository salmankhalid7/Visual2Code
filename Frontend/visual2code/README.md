This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

Start the Express backend first (from `Backend/`), then the frontend:

```bash
# terminal 1 — Backend/
npm run dev   # http://localhost:3000

# terminal 2 — Frontend/visual2code/
npm run dev   # http://localhost:3001
```

Open [http://localhost:3001](http://localhost:3001) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Backend connection

The backend runs on port 3000, so the frontend runs on port 3001 (`next dev -p 3001`).

`next.config.ts` rewrites every `/api/*` request to the Express server, which keeps
browser requests same-origin and means the backend needs no CORS configuration:

```
/api/users  ->  http://localhost:3000/users
```

Override the target with `BACKEND_URL` (see `.env.example`) when the backend is not
on `http://localhost:3000`.

Use the typed client in [`lib/api`](./lib/api) instead of calling `fetch` directly:

```ts
import { createUser, listUsers } from "@/lib/api";

const users = await listUsers();
const user = await createUser({ email: "ada@example.com", name: "Ada" });
```

In Client Components these calls go through the `/api` proxy. In Server Components,
Server Actions, and Route Handlers they call `BACKEND_URL` directly, because
relative URLs cannot be fetched on the server.

Failed responses throw `ApiError`, which carries the HTTP `status` and the backend's
`error` message (for example `409` for a duplicate email).

## The workspace: Design and Code

A switch at the top picks how to work, remembered in this browser:

- **Design** (the default): the AI chat and a big preview with the visual
  editor already on. No code in sight.
- **Code**: files and the code editor next to the live preview. **View in
  code** in the editor panel's Advanced section opens the selected element's
  file at its line.

Both share the same unsaved changes, undo and Save. The header keeps only
the essentials (mode, version, Share, Save, Publish); the tools sit in a
labelled rail on the left (AI chat, which can be folded away, Add section,
Photos, Files, Brand, Languages, Ideas, Google, Visitors, Messages,
Feedback, Time-lapse), with the rarely used ones under **More** (Compare
AIs, Does it match?, GitHub backup, Download ZIP, Make a copy). On small
screens the rail becomes a row and the panels stack.

## The visual editor

**Edit visually** in the preview's toolbar turns the preview into an editor:
click any element to change it, without touching the code by hand. It works
for React, Vue and plain HTML projects (`lib/visualEdit.ts`).

How it links a click to the code:

1. **Every element in the source gets an id.** React files are parsed with
   Babel (loaded on demand from Vue's browser compiler), Vue templates and
   HTML pages with a small tag scanner. Only files you may edit are included
   (`src/**` components, root `*.html`), never the scaffold.
2. **The preview is built from a copy** of the files where each element
   carries `data-v2c-id`, so a click names the exact place in the code. The
   files themselves are never instrumented.
3. **In edit mode clicks do nothing else:** links, buttons and forms are
   stopped, and the page outlines what's under the pointer.
4. **Each change is written into the source text**, leaving the rest exactly
   as the AI wrote it, and lands as an unsaved edit, like typing in the code
   editor. **Save** keeps it as a new version; **Discard** throws it away.

**Made for non-technical people.** Everything is named the way a shop
owner would say it ("Main heading", "Button", "Image", "Section"), with
plain choices ("Large", "Bold", "Very rounded") instead of class names. The
code details sit under **Advanced**.

- **Type on the page:** double-click any text (or select it and press Enter,
  or click it a second time) and type. Enter keeps it, Shift+Enter adds a
  line break, Esc cancels. Pasted text arrives as plain text. While typing,
  select words to make them **bold**, *italic*, underlined, a link (only
  safe addresses; other websites open in a new tab) or a colour (brand
  colours first). It's written as clean code (`<strong>`, `<em>`,
  `text-[#hex]`); anything else is dropped.
- **＋ Add** panel: drag a heading, text, button, photo, icon, card, 2 or 3
  columns, section, divider, space, YouTube video or Google map onto the
  page (the same blue line shows where), or click one to add it after the
  selection. Written for the project (`className` in React and so on).
  "Contact form, bookings…" opens the ready-made sections that really work.
- **Layers** panel: everything on the page as a tree (fast on big pages);
  click to select (Shift+click for several), drag to reorder, find by name,
  and hide one for now (not saved) to reach what's behind it.
- **Resize handles** on the selection: right edge (width), bottom (height),
  corner (both; photos keep their shape, Shift for anything). Snaps to the
  full width of the box around it ("Full width" → `w-full`), 4px steps (Alt
  for exact). Saved as `w-[Npx] max-w-full`, so it never overflows a phone.
- **Phone-only edits:** in the Mobile view, look and size changes apply to
  phones only (`max-md:`), with a note saying so. "Show on" phones /
  tablets & computers, and "Stack on phones" for rows and grids.
- **Several at once:** Shift+click to select more; change their look
  together, duplicate, copy or delete them, put them in a new row or
  column, drag them together, and in Free mode line them up (edges,
  middles) or space them evenly.
- **Apply to similar:** after changing a look, "N more look like this one
  did · Change them too" does the same to the matching elements.
- **Copy and paste:** Ctrl+C / Ctrl+X / Ctrl+V copy elements between pages
  and projects (React and HTML are converted); Ctrl+Alt+C / Ctrl+Alt+V copy
  and paste a look.
- **A toolbar over the selected element** offers only what will work for it:
  Edit text, Replace photo, Link, Move up and down, Duplicate, Delete,
  "select the box around it", and Ask the AI.
- **Photos:** upload one from the computer, drag one from the desktop
  straight onto an image in the preview, pick a free stock photo (the
  photographer is credited through `POST /projects/:id/photos/used`), or
  reuse an uploaded image; plus a "describe the photo" field (alt text).
- **Links in plain terms:** a page on this site, a part of this page, another
  website, call a phone number (`tel:`), send an email (`mailto:`), or a
  WhatsApp chat (`wa.me`), with a check of what was typed and "open in a new
  tab".
- **Look:** text size, weight, alignment, space above and below, padding,
  corners, shadow and border; for rows and grids, direction, columns, gap
  and alignment; text, border and background colours with the **brand kit's colours first**,
  a few swatches, and any colour (saved as Tailwind's `bg-[#hex]`).
- **Drag to move**, two ways (switch in the preview's header):
  - **Snap** (default): drop it anywhere in the layout. A blue line shows
    the exact spot (between two cards, after a heading, in another
    section); a blue box means it goes into an empty box. The code is
    reordered, so it works on every screen. Plain markup (no `{values}`, no
    components) can go anywhere, even into another section's file; parts
    that show data stay in their group, where the code needs them.
  - **Free**: it follows the mouse and stays exactly where it's dropped,
    with pink guides to line it up with the box around it and its
    neighbours. Saved as `md:translate-x/y-[Npx]`, so on tablets and
    computers it's where you put it and on phones the page keeps its tidy
    layout. ⤺ on the toolbar puts it back. Arrow keys nudge the selection
    1px (Shift: 10px).
  - Smooth on long pages (one update per frame); the result shows at once,
    and a rebuilt page loads behind the shown one and swaps in at the same
    scroll spot, with no flash and no jump to the top. Esc cancels a drag;
    Undo reverses it (also moves between files).
- **Arrange:** move an element up or down among its neighbours (refused
  when code decides the order, like a list), duplicate, delete, and a
  "Inside: Section › Box" trail to select what's around it.
- **Undo and redo** (buttons and Ctrl+Z / Ctrl+Shift+Z; typing in a box is
  one step), **Save changes** (and Ctrl+S) right in the preview, and saved
  versions get a caption such as "Visual edits: text, photos".
- **Shortcuts:** Delete, Ctrl+D (duplicate), Ctrl+C/X/V, Ctrl+Alt+C/V
  (style), Alt+↑/↓ (move), arrows (nudge in Free), Shift+Enter (the box
  around it), Esc (deselect).
- **Popups stay out of the way:** while editing, sign-up boxes, sale
  banners, cookie bars, corner "subscribe" boxes and `<dialog>`s are hidden
  the moment they appear (on a timer, fading in, after a scroll, after each
  rebuild, when the page re-renders them), before they're ever drawn. A
  modal and its dark backdrop go together. What they do to the page is
  undone too: scroll locks, a frozen page (`inert`, `pointer-events:none`),
  a blocked mouse wheel and focus traps that steal the cursor while typing.
  A note at the top names each one, with **Show it to edit** / **Hide it**.
  Menus, headers, side bars, chat bubbles, a hero's overlay and fixed
  backgrounds are left alone. Changes are checked as they happen; a full
  look runs in small slices while the browser is idle, so big pages never
  stutter.
- **Test** uses the page like a visitor (close popups, click links, try
  forms); **Back to editing** returns to selecting. Edits are kept.

`npm test` runs the editing logic's tests (`lib/visualEdit.test.mjs`).

What it refuses, with a message rather than a bad edit: text that is mixed
with other elements or code, values worked out in code (`className={...}`),
and deleting the outermost element of a component. Those still go through
the code editor or the AI.

Note that a class you set is still ordinary Tailwind: an element that also
has a responsive class such as `sm:text-5xl` keeps that at wider widths, so
the preview may not change until you edit that class in the full list.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

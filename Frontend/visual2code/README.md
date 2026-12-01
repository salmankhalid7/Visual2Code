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

What the inspector can change: the element's text, the common Tailwind
classes (size, weight, alignment, padding, corners, text and background
colour) with the full class list to hand, an `<img>`'s source (including the
project's uploaded images) and alt text, a link's address, and Duplicate and
Delete. It can also send the AI a request about that one element, already
naming its file and line.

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

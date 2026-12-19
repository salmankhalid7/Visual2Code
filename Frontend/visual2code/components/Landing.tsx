import Link from "next/link";

const FEATURES = [
  { title: "Start from anything", body: "A screenshot, a PDF, a sketch, a Figma frame, a website you like, or just a few words about your business." },
  { title: "Change it your way", body: "Click any part to edit it, ask the AI in plain words, or see 3 design options side by side and pick one." },
  { title: "Make it look like you", body: "Your colours, fonts and logo across the whole site in one click. Every change is saved, so you can always go back." },
  { title: "Ready for customers", body: "Contact and booking forms, payments and deposits, Google-friendly pages, and visitor stats, all built in." },
  { title: "Publish in a click", body: "Put it online with your own domain, back it up to GitHub, or download the code. It's yours." },
  { title: "Built for teams", body: "Invite your team or your clients, share a link for feedback, and keep personal work separate." },
];

/** What signed-out visitors see at "/". */
export function Landing() {
  return (
    <div className="flex flex-1 flex-col">
      <header className="flex items-center gap-3 px-4 py-3 sm:px-8">
        <span className="font-semibold tracking-tight">Visual2Code</span>
        <nav className="ml-auto flex items-center gap-2 text-sm">
          <Link href="/sign-in" className="rounded-md px-3 py-1.5 hover:bg-zinc-100 dark:hover:bg-zinc-800">Sign in</Link>
          <Link
            href="/sign-up"
            className="rounded-md bg-zinc-900 px-3 py-1.5 font-medium text-white dark:bg-zinc-100 dark:text-zinc-900"
          >
            Get started
          </Link>
        </nav>
      </header>

      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-16 sm:px-8">
        <h1 className="max-w-2xl text-4xl font-semibold tracking-tight sm:text-5xl">
          Your business website, ready in minutes.
        </h1>
        <p className="mt-4 max-w-xl text-lg text-zinc-600 dark:text-zinc-400">
          Show the AI a picture, a website you like or a few words. Get a real site you can change, publish and take payments on, no coding needed.
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link href="/sign-up" className="rounded-md bg-zinc-900 px-4 py-2 font-medium text-white dark:bg-zinc-100 dark:text-zinc-900">
            Create a free account
          </Link>
          <Link href="/sign-in" className="rounded-md border border-zinc-300 px-4 py-2 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800">
            Sign in
          </Link>
        </div>
        <p className="mt-3 text-sm text-zinc-500">Continue with Google, Microsoft, GitHub, GitLab or email.</p>

        <ul className="mt-16 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((feature) => (
            <li key={feature.title} className="rounded-lg border border-zinc-200 p-5 dark:border-zinc-800">
              <h2 className="font-medium">{feature.title}</h2>
              <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{feature.body}</p>
            </li>
          ))}
        </ul>
      </main>
    </div>
  );
}

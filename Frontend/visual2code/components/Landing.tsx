import Link from "next/link";

const FEATURES = [
  { title: "Screenshot to React", body: "Upload desktop and mobile screenshots and get a working React + Tailwind project." },
  { title: "Edit with AI or by hand", body: "Ask for changes in plain words, or open the code editor. Every change is a version you can restore." },
  { title: "Built for teams", body: "Share projects with your team, invite members, and keep personal work separate." },
  { title: "Take your code anywhere", body: "Download any version as a ZIP that runs with npm install && npm run dev." },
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

      <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-16 sm:px-8">
        <h1 className="max-w-2xl text-4xl font-semibold tracking-tight sm:text-5xl">
          Turn screenshots into working React code.
        </h1>
        <p className="mt-4 max-w-xl text-lg text-zinc-600 dark:text-zinc-400">
          Drop in a design, get a real project you can edit, version and download, alone or with your team.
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

        <ul className="mt-16 grid gap-6 sm:grid-cols-2">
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

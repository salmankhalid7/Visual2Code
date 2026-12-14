import type { Metadata } from "next";
import { Suspense } from "react";
import { SharedPreview } from "@/components/SharedPreview";

// A share link is private to whoever has it: keep it out of search engines.
export const metadata: Metadata = { title: "Shared preview · Visual2Code", robots: { index: false, follow: false } };

// Public: anyone with the link sees the project's preview, signed in or not.
export default function SharedPage({ params }: PageProps<"/s/[token]">) {
  return (
    <Suspense fallback={null}>
      {params.then(({ token }) => <SharedPreview token={token} />)}
    </Suspense>
  );
}

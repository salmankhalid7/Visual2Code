import { Suspense } from "react";
import { Workspace } from "@/components/workspace/Workspace";

// Data loads in the browser (the session lives there), so the page only
// resolves the route param and hands it to the client workspace.
export default function ProjectPage({ params }: PageProps<"/projects/[id]">) {
  return (
    <Suspense fallback={null}>
      {params.then(({ id }) => <Workspace projectId={id} />)}
    </Suspense>
  );
}

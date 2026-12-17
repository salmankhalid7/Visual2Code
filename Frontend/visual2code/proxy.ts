import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";

// Pages that need a signed-in user. Visitors are sent to /sign-in and come
// back here afterwards. "/" is public: it shows the landing page when signed
// out and the dashboard when signed in.
const isProtectedPage = createRouteMatcher(["/projects(.*)", "/activity(.*)", "/settings(.*)", "/usage(.*)", "/skills(.*)"]);

export default clerkMiddleware(async (auth, request) => {
  if (isProtectedPage(request)) await auth.protect();
});

export const config = {
  matcher: [
    // Every page except Next.js internals and static files. /api is left
    // out: it is proxied to the Express backend, which verifies the Clerk
    // session token on every request itself.
    "/((?!_next|api/|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
  ],
};

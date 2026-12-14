import type { NextConfig } from "next";

// Express backend. Keep in sync with Backend/.env (PORT).
const BACKEND_URL = process.env.BACKEND_URL ?? "http://localhost:3000";

const nextConfig: NextConfig = {
  /* config options here */
  experimental: {
    agentFeedback: true,
    // Some API calls take a while (taking pictures of a website, comparing a
    // page with its design): don't cut them off at the default 30 seconds.
    proxyTimeout: 120_000,
  },
  // Proxy same-origin `/api/*` calls to the Express backend, so the browser
  // never makes a cross-origin request and the backend needs no CORS config.
  async rewrites() {
    return [
      {
        source: "/api/:path*",
        destination: `${BACKEND_URL}/:path*`,
      },
    ];
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;

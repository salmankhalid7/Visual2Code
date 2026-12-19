/**
 * The npm packages a generated React site may use, besides React itself.
 * The same list is in the site's package.json (scaffold.js), the build check
 * (checkProject.js), the server's preview render (the server has them
 * installed) and the workspace preview (Frontend lib/preview.ts, from esm.sh).
 *
 * Besides icons and routing, they are what the component libraries need
 * (src/components/registries.js): Motion for animation, clsx and
 * tailwind-merge for class names, d3 helpers for charts.
 */
export const SITE_PACKAGES = Object.freeze({
  "lucide-react": "^1.84.0",
  "react-router": "^8.5.3",
  motion: "^15.0.3",
  clsx: "^2.1.1",
  "tailwind-merge": "^3.7.3",
  "class-variance-authority": "^0.7.1",
  "@base-ui/react": "^1.10.0",
  "@number-flow/react": "^0.6.2",
  "d3-array": "^3.2.5",
  "d3-scale": "^4.0.3",
  "d3-shape": "^3.2.1",
});

export const SITE_PACKAGE_NAMES = Object.freeze(Object.keys(SITE_PACKAGES));

/** The package an import specifier belongs to ("motion/react" → "motion"), or null for a local file. */
export function packageOf(specifier) {
  if (typeof specifier !== "string" || specifier.startsWith(".") || specifier.startsWith("/")) return null;
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

export const isSitePackage = (specifier) => SITE_PACKAGE_NAMES.includes(packageOf(specifier));

import { MOTION_JS, MOTION_PATH } from "./motionKit.js";
import { SITE_PACKAGES } from "./sitePackages.js";

/**
 * Fixed files of every generated React + Vite + Tailwind project. The model
 * writes only the app code under src/; these files make it a project that
 * runs with `npm install && npm run dev`.
 */
export const REACT_SCAFFOLD = Object.freeze({
  "package.json": `${JSON.stringify(
    {
      name: "visual2code-app",
      private: true,
      version: "0.1.0",
      type: "module",
      scripts: {
        dev: "vite",
        build: "vite build",
        preview: "vite preview",
      },
      dependencies: {
        react: "^19.3.1",
        "react-dom": "^19.3.1",
        ...SITE_PACKAGES,
      },
      devDependencies: {
        "@tailwindcss/vite": "^4.3.5",
        "@vitejs/plugin-react": "^6.3.0",
        tailwindcss: "^4.3.5",
        vite: "^8.4.0",
      },
    },
    null,
    2,
  )}\n`,

  "vite.config.js": `import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
});
`,

  "index.html": `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Visual2Code app</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.jsx"></script>
  </body>
</html>
`,

  "src/main.jsx": `import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import "./index.css";
import "./motion.js";
import App from "./App.jsx";

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
`,

  "src/index.css": `@import "tailwindcss";
`,

  // Animations from data attributes (motionKit.js).
  [MOTION_PATH]: MOTION_JS,

  ".gitignore": `node_modules
dist
`,
});

// Files the model may not replace: they wire the project together.
export const PROTECTED_PATHS = new Set(["package.json", "vite.config.js", "index.html", "src/main.jsx", MOTION_PATH]);

const REACT_EXTENSIONS = new Set([".jsx", ".js", ".css"]);

/**
 * Which files the AI may write in a React project, and which it must keep
 * (see parseFiles.js; every stack has rules like these, src/stacks/).
 */
export const REACT_FILE_RULES = Object.freeze({
  id: "react",
  protectedPaths: PROTECTED_PATHS,
  /** Why a (normalised) path can't be written, or null. */
  pathProblem(filePath) {
    if (!filePath.startsWith("src/")) return "path is not allowed";
    if (!REACT_EXTENSIONS.has(filePath.slice(filePath.lastIndexOf(".")))) return "type is not allowed";
    return null;
  },
  // main.jsx imports both, so a project can never lose them.
  required: Object.freeze(["src/App.jsx", "src/index.css"]),
  // The file a fresh answer must contain.
  appFile: "src/App.jsx",
  isSource: (filePath) => filePath.startsWith("src/") && !PROTECTED_PATHS.has(filePath),
  /** Keeps what the project needs, e.g. the Tailwind import. */
  fixup(files) {
    if (typeof files["src/index.css"] === "string" && !/@import\s+["']tailwindcss["']/.test(files["src/index.css"])) {
      files["src/index.css"] = `@import "tailwindcss";\n\n${files["src/index.css"]}`;
    }
    return files;
  },
});

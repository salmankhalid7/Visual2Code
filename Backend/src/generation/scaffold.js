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
        "lucide-react": "^1.84.0",
        react: "^19.3.1",
        "react-dom": "^19.3.1",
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
import "./index.css";
import App from "./App.jsx";

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
`,

  "src/index.css": `@import "tailwindcss";
`,

  ".gitignore": `node_modules
dist
`,
});

// Files the model may not replace: they wire the project together.
export const PROTECTED_PATHS = new Set(["package.json", "vite.config.js", "index.html", "src/main.jsx"]);

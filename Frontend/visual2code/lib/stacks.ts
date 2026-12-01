/**
 * The technologies a project can be generated in, as the UI needs them.
 * Mirrors Backend/src/stacks (file rules are re-checked by the API).
 */

export type StackId = "react" | "html" | "vue" | "angular";
/** A project's stack, or "auto" while the AI still has to pick one. */
export type ProjectStack = StackId | "auto";

export const STACK_LABEL: Record<ProjectStack, string> = {
  auto: "AI's choice",
  react: "React",
  html: "HTML",
  vue: "Vue",
  angular: "Angular",
};

const HTML_PAGE = /^[a-z0-9][a-z0-9-]*\.html$/i;

/** Whether a file is the project's own code (editable) or fixed scaffold. */
export function isEditableFile(path: string, stack: ProjectStack): boolean {
  // The server's own files (index.js, dev.js, db.js) are fixed; its endpoints and tables are the project's.
  if (path.startsWith("server/")) return path === "server/routes.js" || path === "server/schema.sql";
  if (stack === "html") return HTML_PAGE.test(path) || path.startsWith("src/");
  if (stack === "vue") return path.startsWith("src/") && path !== "src/main.js";
  if (stack === "angular") return path.startsWith("src/") && path !== "src/main.ts";
  return path.startsWith("src/") && path !== "src/main.jsx";
}

/** The file to open first. */
export function mainFile(stack: ProjectStack): string {
  return stack === "html" ? "index.html"
    : stack === "vue" ? "src/App.vue"
      : stack === "angular" ? "src/app.component.ts"
        : "src/App.jsx";
}

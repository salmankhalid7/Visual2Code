import { REACT_FILE_RULES, REACT_SCAFFOLD } from "../generation/scaffold.js";
import { REACT_PROMPT_PARTS } from "../generation/prompt.js";
import { checkProject } from "../generation/checkProject.js";
import { buildPreviewPage } from "../generation/renderPreview.js";
import { buildSeoFiles, spaPageFiles } from "../seo/seoFiles.js";
import {
  HTML_FILE_RULES,
  HTML_PROMPT_PARTS,
  HTML_SCAFFOLD,
  buildHtmlPreviewPage,
  checkHtmlProject,
  htmlSeoFiles,
} from "./html.js";
import { angularRoutes, htmlRoutes, reactRoutes, vueRoutes } from "./routes.js";
import { withBackend } from "./backend.js";
import {
  ANGULAR_FILE_RULES,
  ANGULAR_PROMPT_PARTS,
  ANGULAR_SCAFFOLD,
  angularSeoFiles,
  buildAngularPreviewPage,
  checkAngularProject,
} from "./angular.js";
import { VUE_FILE_RULES, VUE_PROMPT_PARTS, VUE_SCAFFOLD, buildVuePreviewPage, checkVueProject, vueSeoFiles } from "./vue.js";

/**
 * The technologies a project can be generated in. Each stack supplies:
 *   scaffold      fixed files every project of this stack has
 *   rules         which files the AI may write (parseFiles.js)
 *   prompt        its part of the AI instructions (prompt.js)
 *   check         the build check run before a version is saved
 *   previewPage   a self-contained page for the server's headless browser,
 *                 at a route ("/", "/about")
 *   routes        the site's pages, read from its code (routes.js)
 *   rootSelector  where the page's content is, for the SEO score
 *   prerender     whether exports need the page pre-rendered for SEO
 *   seoFiles      the SEO files of an export
 *
 * `framework` is the value stored on Project.framework.
 */
export const STACKS = Object.freeze({
  react: Object.freeze({
    id: "react",
    label: "React",
    framework: "REACT",
    description: "Interactive pages and web apps, built from components. The most popular choice.",
    available: true,
    scaffold: REACT_SCAFFOLD,
    rules: REACT_FILE_RULES,
    prompt: REACT_PROMPT_PARTS,
    check: (files) => checkProject(files),
    previewPage: (files, options) => buildPreviewPage(files, options),
    routes: (files) => reactRoutes(files),
    rootSelector: "#root",
    prerender: true,
    seoFiles: (files, settings, options) => ({
      ...buildSeoFiles(settings, options),
      ...spaPageFiles(settings, options.pages ?? [], { packageJson: files["package.json"] }),
    }),
  }),
  html: Object.freeze({
    id: "html",
    label: "HTML",
    framework: "VANILLA",
    description: "Plain HTML, CSS and a little JavaScript. Simplest to host and edit: best for landing pages and brochure sites.",
    available: true,
    scaffold: HTML_SCAFFOLD,
    rules: HTML_FILE_RULES,
    prompt: HTML_PROMPT_PARTS,
    check: (files) => checkHtmlProject(files),
    previewPage: (files, { route = "/" } = {}) => buildHtmlPreviewPage(files, { page: route === "/" ? "index.html" : route.replace(/^\//, "") }),
    routes: (files) => htmlRoutes(files),
    rootSelector: "body",
    prerender: false,
    seoFiles: (files, settings, options) => htmlSeoFiles(files, settings, options),
  }),
  vue: Object.freeze({
    id: "vue",
    label: "Vue",
    framework: "VUE",
    description: "Interactive pages and apps with Vue single-file components. Approachable and fast.",
    available: true,
    scaffold: VUE_SCAFFOLD,
    rules: VUE_FILE_RULES,
    prompt: VUE_PROMPT_PARTS,
    check: (files) => checkVueProject(files),
    previewPage: (files, options) => buildVuePreviewPage(files, options),
    routes: (files) => vueRoutes(files),
    rootSelector: "#app",
    prerender: true,
    seoFiles: (files, settings, options) => ({
      ...vueSeoFiles(files, settings, options),
      ...spaPageFiles(settings, options.pages ?? [], { packageJson: files["package.json"] }),
    }),
  }),
  angular: Object.freeze({
    id: "angular",
    label: "Angular",
    framework: "ANGULAR",
    description: "A full framework in TypeScript, with its own structure and routing. Common in larger teams and companies.",
    available: true,
    scaffold: ANGULAR_SCAFFOLD,
    rules: ANGULAR_FILE_RULES,
    prompt: ANGULAR_PROMPT_PARTS,
    check: (files) => checkAngularProject(files),
    previewPage: (files, options) => buildAngularPreviewPage(files, options),
    routes: (files) => angularRoutes(files),
    rootSelector: "app-root",
    prerender: true,
    seoFiles: (files, settings, options) => angularSeoFiles(files, settings, options),
  }),
});

export const DEFAULT_STACK = STACKS.react;

/** A stack by id ("react", "html"…), or null. */
export function stackById(id) {
  return Object.hasOwn(STACKS, id) ? STACKS[id] : null;
}

/** The technology a project is generated in (from Project.framework), without its backend. */
export function baseStackOfProject(project) {
  return Object.values(STACKS).find((stack) => stack.framework === project?.framework && stack.available) ?? DEFAULT_STACK;
}

/**
 * The stack a project is generated in: its technology, plus the Express and
 * SQLite backend when the project has one (src/stacks/backend.js).
 */
export function stackOfProject(project) {
  const stack = baseStackOfProject(project);
  return project?.settings?.backend?.enabled === true ? withBackend(stack) : stack;
}

/** The choices for the UI, plus "auto" (the AI picks; for beginners). */
export function stackChoices() {
  return [
    { id: "auto", label: "Let AI choose", description: "Recommended if you're not sure: the AI picks the best fit for your design.", available: true },
    ...Object.values(STACKS).map(({ id, label, description, available }) => ({ id, label, description, available })),
  ];
}

/**
 * What the UI shows about a project's stack: "auto" until the AI has picked
 * one for a beginner, else the stack's id; and who picked it. Includes the
 * backend (projectBackendInfo).
 */
export function projectStackInfo(project) {
  const settings = project?.settings?.stack ?? {};
  const backend = projectBackendInfo(project);
  if (settings.mode === "auto" && !settings.chosenBy) return { stack: "auto", stackChosenBy: null, ...backend };
  return { stack: baseStackOfProject(project).id, stackChosenBy: settings.chosenBy ?? "user", ...backend };
}

/**
 * What the UI shows about a project's backend: "none" (a site that is only
 * pages), "express" (it has a server and database), or "auto" while the AI
 * still has to decide for a beginner; and who decided.
 */
export function projectBackendInfo(project) {
  const settings = project?.settings?.backend ?? {};
  if (settings.enabled === null || (settings.mode === "auto" && !settings.chosenBy)) return { backend: "auto", backendChosenBy: null };
  return { backend: settings.enabled === true ? "express" : "none", backendChosenBy: settings.chosenBy ?? "user" };
}

/** Whether the AI still has to decide if this project needs a backend. */
export function backendPending(project) {
  const settings = project?.settings?.backend;
  return Boolean(settings) && settings.mode === "auto" && !settings.chosenBy;
}

/** Whether the AI still has to pick this project's stack. */
export function stackPending(project) {
  const settings = project?.settings?.stack ?? {};
  return settings.mode === "auto" && !settings.chosenBy;
}

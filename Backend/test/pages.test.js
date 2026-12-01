import test from "node:test";
import assert from "node:assert/strict";
import { angularRoutes, htmlRoutes, reactRoutes, routeLabel, vueRoutes } from "../src/stacks/routes.js";
import { STACKS } from "../src/stacks/index.js";
import { buildSeoFiles, spaPageFiles } from "../src/seo/seoFiles.js";
import { cleanAiSuggestion, defaultSeoSettings, validateSeoSettings } from "../src/seo/seoSettings.js";
import { runGeneration } from "../src/generation/pipeline.js";
import { createMockProvider } from "../src/ai/providers/mock.js";
import { checkProject } from "../src/generation/checkProject.js";
import { REACT_SCAFFOLD } from "../src/generation/scaffold.js";
import { findBrowser, withRenderedProject } from "../src/generation/renderPreview.js";

test("routes are read from the code of each stack", () => {
  assert.deepEqual(reactRoutes({
    "src/App.jsx": `<Routes>
      <Route path="/" element={<Home />} />
      <Route path="/about" element={<About />} />
      <Route path={"/our-team"} element={<Team />} />
      <Route path='/blog/' element={<Blog />} />
      <Route path="/blog/:slug" element={<Post />} />
      <Route path="*" element={<NotFound />} />
    </Routes>`,
    "src/pages/Home.jsx": "export default function Home() { return null; }",
  }), ["/", "/about", "/our-team", "/blog"]);
  assert.deepEqual(reactRoutes({ "src/App.jsx": "export default function App() { return <h1>x</h1>; }" }), ["/"]);
  assert.deepEqual(vueRoutes({ "src/router.js": 'export const routes = [{ path: "/", component: Home }, { path: "/pricing", component: Pricing }, { path: "/u/:id" }];' }), ["/", "/pricing"]);
  assert.deepEqual(vueRoutes({}), ["/"]);
  assert.deepEqual(angularRoutes({ "src/routes.ts": 'export const routes: Routes = [{ path: "", component: Home }, { path: "about", component: About }, { path: "u/:id" }];' }), ["/", "/about"], "Angular writes its paths without a leading slash");
  // The scaffolds explain the shape in a comment; those examples are not pages.
  assert.deepEqual(angularRoutes(STACKS.angular.scaffold), ["/"]);
  assert.deepEqual(vueRoutes(STACKS.vue.scaffold), ["/"]);
  assert.deepEqual(reactRoutes({ "src/App.jsx": '<Route path="/" />\n// <Route path="/old" />' }), ["/"]);
  assert.deepEqual(htmlRoutes({ "index.html": "", "about.html": "", "contact.html": "", "src/main.js": "" }), ["/", "/about.html", "/contact.html"]);
  assert.equal(routeLabel("/our-team"), "Our team");
  assert.equal(routeLabel("/about.html"), "About");
  assert.equal(routeLabel("/"), "Home");
});

test("React: react-router is allowed; react-router-dom gets a clear message", async () => {
  const app = (code) => ({ ...REACT_SCAFFOLD, "src/App.jsx": code });
  assert.deepEqual(await checkProject(app('import { Link, Routes, Route } from "react-router";\nexport default function App() { return <Routes><Route path="/" element={<Link to="/">x</Link>} /></Routes>; }\n')), { ok: true });
  const old = await checkProject(app('import { Link } from "react-router-dom";\nexport default function App() { return <Link to="/">x</Link>; }\n'));
  assert.match(old.errors[0].message, /Import routing from "react-router"/);
  assert.match(REACT_SCAFFOLD["src/main.jsx"], /<BrowserRouter>/);
  assert.ok(JSON.parse(REACT_SCAFFOLD["package.json"]).dependencies["react-router"]);
});

test("SEO settings keep per-page titles; AI suggestions are cleaned", () => {
  const current = defaultSeoSettings({ name: "Bloom" });
  const cleaned = cleanAiSuggestion({ title: "Bloom", pages: [{ path: "/about/", title: "About Bloom", description: "Who we are" }, { path: "about", title: "x" }, { path: "/", title: "Home" }, { path: "/x" }] }, current);
  assert.deepEqual(cleaned.pages, [{ path: "/about", title: "About Bloom", description: "Who we are" }]);
  const saved = validateSeoSettings({ title: "New title" }, { ...current, pages: cleaned.pages });
  assert.deepEqual(saved.pages, cleaned.pages, "saving the form keeps the pages");
  assert.throws(() => validateSeoSettings({ pages: [{ path: "/", title: "x" }] }, current), /needs a path like \/about/);
  assert.throws(() => validateSeoSettings({ pages: "x" }, current), /pages must be a list/);
});

test("export of a multi-page React/Vue site: sitemap, build step and per-page data", () => {
  const settings = { ...defaultSeoSettings({ name: "Bloom" }), siteName: "Bloom", description: "Fresh bread.", url: "https://bloom.example", pages: [{ path: "/about", title: "About Bloom", description: "Who we are" }] };
  const seo = buildSeoFiles(settings, { prerendered: "<h1>Home</h1>", routes: ["/", "/about", "/menu"] });
  assert.match(seo["public/sitemap.xml"], /bloom.example\/about<\/loc>[\s\S]*bloom.example\/menu<\/loc>/);
  assert.match(seo["index.html"], /<!--v2c-page--><h1>Home<\/h1><!--\/v2c-page-->/);

  const files = spaPageFiles(settings, [{ path: "/", html: "home" }, { path: "/about", html: "<h1>About</h1>" }, { path: "/menu", html: "" }], { packageJson: REACT_SCAFFOLD["package.json"] });
  assert.equal(JSON.parse(files["package.json"]).scripts.build, "vite build && node scripts/write-pages.mjs");
  const pages = JSON.parse(files["scripts/pages.json"]);
  assert.deepEqual(pages.map((p) => [p.path, p.title, p.url]), [["/about", "About Bloom", "https://bloom.example/about"], ["/menu", "Menu – Bloom", "https://bloom.example/menu"]]);
  assert.equal(pages[1].description, "Fresh bread.", "pages without their own description use the site's");
  assert.deepEqual(spaPageFiles(settings, [{ path: "/", html: "" }], { packageJson: "{}" }), {}, "one-page sites get nothing extra");
});

test("Vue: projects from before routing get an empty page list", async () => {
  const { validateSourceFiles } = await import("../src/generation/parseFiles.js");
  const fixed = validateSourceFiles({ "src/App.vue": "<template><h1>x</h1></template>", "src/index.css": "" }, { complete: true, rules: STACKS.vue.rules });
  assert.match(fixed["src/router.js"], /export const routes = \[\];/);
});

test("two-page sites in every stack: generated, routed and rendered per page", { skip: !findBrowser() && "no Chromium installed" }, async () => {
  for (const id of ["react", "vue", "html", "angular"]) {
    const stack = STACKS[id];
    const result = await runGeneration({ provider: createMockProvider(), stack, base: null, images: [], prompt: "a site with two pages" });
    assert.equal(result.pipeline.repairs, 0, id);
    assert.deepEqual(result.seo.pages.map((p) => p.path), ["/about"]);
    const routes = stack.routes(result.files);
    assert.equal(routes.length, 2, `${id}: ${routes}`);
    const { results, runtimeErrors } = await withRenderedProject(
      result.files,
      { executablePath: findBrowser(), widths: [{ label: "page", width: 1024 }], html: await stack.previewPage(result.files, { route: routes[1] }) },
      (page) => page.textContent("h1"),
    );
    assert.equal(results[0], "About us", `${id} renders the about page`);
    assert.deepEqual(runtimeErrors, [], id);
  }
});

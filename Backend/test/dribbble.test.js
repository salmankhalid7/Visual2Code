import test from "node:test";
import assert from "node:assert/strict";
import { deriveQuery, pickReferences } from "../src/dribbble/dribbbleSearch.js";
import {
  DESIGN_EXTRACT_SYSTEM,
  designSystemInstructions,
  parseDesignSystem,
} from "../src/dribbble/designExtract.js";
import { buildSitePrompt, resolveStack } from "../src/dribbble/rebuild.js";
import { DEFAULT_STACK } from "../src/stacks/index.js";

test("the user's prompt becomes a clean Dribbble search query", () => {
  assert.equal(deriveQuery("a bakery website"), "bakery website");
  assert.equal(deriveQuery("The best cafe"), "cafe website");
  assert.equal(deriveQuery("  our family bakery!  "), "bakery website", "describing words are left out");
  assert.equal(deriveQuery("bakery website"), "bakery website");
});

test("the strongest website references are picked first, deduped, and junk dropped", () => {
  const shots = [
    { url: "/shots/1-logo", title: "Logo mark", image: "a.png", width: 400, height: 400 },
    { url: "/shots/2-web", title: "Bakery website design", image: "b.png", width: 1600, height: 1200 },
    { url: "/shots/3-web", title: "Coffee shop landing page", image: "c.png", width: 1400, height: 1000 },
    { url: "/shots/4-dup", title: "Another", image: "b.png", width: 1600, height: 1200 },
    { url: "/users/5-avatar", title: "Not a shot", image: "d.png", width: 100, height: 100 },
    { url: "/shots/6-nopic", title: "Web thing", image: "", width: 0, height: 0 },
  ];
  const picked = pickReferences(shots, { max: 3 });
  assert.deepEqual(picked.map((shot) => shot.url.split("/")[4]), ["2-web", "3-web", "6-nopic"]);
  assert.equal(picked[0].web >= picked[1].web, true, "web-titled shots rank above the logo");
  assert.equal(picked.some((shot) => shot.url.includes("/users/")), false, "non-shot links are dropped");
  assert.equal(picked.some((shot) => shot.title === "Another"), false, "duplicate images are dropped");
});

test("the design system is read from JSON even with text around it, and sanitised", () => {
  const answer = `Here you go:\n{"mood": "warm  and artisanal", "palette": {"background": "#FAF6EF", "accent": "coral", "accentText": "#fff"}, "typography": {"display": {"family": "a warm serif"}}, "layout": ["full-width hero", "three cards"], "buttons": "rounded"}\nHope this helps.`;
  const design = parseDesignSystem(answer);
  assert.equal(design.mood, "warm and artisanal");
  assert.equal(design.palette.background, "#FAF6EF");
  assert.equal(design.palette.accent, "", "a non-hex colour is dropped");
  assert.equal(design.palette.accentText, "#fff", "three-digit hex is kept");
  assert.equal(design.typography.display.family, "a warm serif");
  assert.deepEqual(design.layout, ["full-width hero", "three cards"]);
  assert.equal(design.buttons, "rounded");
});

test("an unusable design-system answer becomes null", () => {
  assert.equal(parseDesignSystem("no json here"), null);
  assert.equal(parseDesignSystem("{broken"), null);
  assert.equal(parseDesignSystem("{}"), null);
  assert.equal(parseDesignSystem('{"palette": {}}'), null);
});

test("the design-system instructions borrow the feel but forbid copying content", () => {
  const instructions = designSystemInstructions({
    mood: "warm",
    palette: { background: "#fff", accent: "#c2703d", text: "#111", muted: "", surface: "", accentText: "" },
    typography: { display: { family: "serif" }, body: { family: "sans" } },
    spacing: { sections: "generous", density: "airy" },
    layout: ["full-width hero", "three cards"],
    buttons: "rounded",
    imagery: "large photos",
    notes: "",
  });
  assert.match(instructions, /warm/);
  assert.match(instructions, /#c2703d/);
  assert.match(instructions, /Section rhythm/);
  assert.match(instructions, /full-width hero/);
  assert.match(instructions, /never copy the reference's logo/);
});

test("the rebuild prompt joins the user's request with the design system", () => {
  const prompt = buildSitePrompt({ prompt: "A bakery website", designSystem: { mood: "warm", palette: { background: "", surface: "", text: "", muted: "", accent: "#c2703d", accentText: "" }, typography: { display: {}, body: {} }, spacing: {}, layout: [], buttons: "", imagery: "", notes: "" } });
  assert.match(prompt, /^A bakery website/);
  assert.match(prompt, /Design system to follow/);
  assert.match(prompt, /#c2703d/);
});

test("the stack defaults to React and rejects unknown ids", () => {
  assert.equal(resolveStack(undefined), DEFAULT_STACK);
  assert.equal(resolveStack("react").id, "react");
  assert.throws(() => resolveStack("nope"), /Unknown stack/);
});

test("the extraction prompt asks only for the design system, never the content", () => {
  assert.match(DESIGN_EXTRACT_SYSTEM, /JSON only/);
  assert.match(DESIGN_EXTRACT_SYSTEM, /design system/);
  assert.match(DESIGN_EXTRACT_SYSTEM, /Never copy the reference's logo/);
  assert.match(DESIGN_EXTRACT_SYSTEM, /layout/);
});

test("menu links are not designs, and shot pictures are asked for at a readable size", async () => {
  const { pickReferences, largeImage } = await import("../src/dribbble/dribbbleSearch.js");
  const picked = pickReferences([
    { url: "/shots/popular/web-design", title: "Web Design", image: "" },
    { url: "/shots/26254052-Rollin-Website-Design", title: "View Rollin - Website Design for Bakery Brand", image: "https://cdn.dribbble.com/userupload/1/file/a.png?resize=420x&vertical=center", width: 4, height: 3 },
  ]);
  assert.equal(picked.length, 1);
  assert.equal(picked[0].url, "https://dribbble.com/shots/26254052-Rollin-Website-Design");
  assert.equal(picked[0].title, "Rollin - Website Design for Bakery Brand");
  assert.equal(picked[0].image, "https://cdn.dribbble.com/userupload/1/file/a.png?resize=1600x&vertical=center");
  assert.equal(largeImage("https://cdn.dribbble.com/users/9/avatars/small/x.jpg"), "", "avatars are not designs");
});

test("a shot's picture is downloaded directly; videos and failures are explained", async () => {
  const { downloadShotImage } = await import("../src/dribbble/dribbbleCapture.js");
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const asked = [];
  const ok = await downloadShotImage("https://cdn.dribbble.com/userupload/1/file/a.jpg?resize=400x300", {
    fetchImpl: async (url) => { asked.push(url); return new Response(jpeg, { status: 200, headers: { "content-type": "image/jpeg" } }); },
  });
  assert.equal(asked[0], "https://cdn.dribbble.com/userupload/1/file/a.jpg?resize=1600x&vertical=center");
  assert.equal(ok.mimeType, "image/jpeg");
  assert.equal(ok.ext, "jpg");
  await assert.rejects(
    downloadShotImage("https://cdn.dribbble.com/userupload/1/file/a.mp4", { fetchImpl: async () => new Response("x", { status: 200, headers: { "content-type": "video/mp4" } }) }),
    /isn't a picture/,
  );
  await assert.rejects(downloadShotImage("https://evil.example/a.jpg"), /no picture/);
});

test("designs about the topic searched for win over off-topic ones", async () => {
  const { pickReferences, topicWords } = await import("../src/dribbble/dribbbleSearch.js");
  assert.deepEqual(topicWords("bakery website"), ["bakery"]);
  const picked = pickReferences([
    { url: "/shots/1-stadium", title: "Football Stadium - Website Relaunch", image: "https://cdn.dribbble.com/userupload/1/file/a.png", width: 4, height: 3 },
    { url: "/shots/2-cake", title: "Landing page for bakery Color Cake", image: "https://cdn.dribbble.com/userupload/2/file/b.png", width: 4, height: 3 },
    { url: "/shots/3-bakeries", title: "Bakeries app", image: "https://cdn.dribbble.com/userupload/3/file/c.png", width: 4, height: 3 },
  ], { max: 2, query: "bakery website" });
  assert.deepEqual(picked.map((shot) => shot.url), ["https://dribbble.com/shots/2-cake", "https://dribbble.com/shots/3-bakeries"]);
});

test("a request sentence is cut down to its topic, and off-topic designs are dropped", async () => {
  const { deriveQuery, pickReferences } = await import("../src/dribbble/dribbbleSearch.js");
  assert.equal(deriveQuery("make a school website please"), "school website");
  assert.equal(deriveQuery("I want a nice bakery site for my shop"), "bakery website");
  const picked = pickReferences([
    { url: "/shots/1-gear", title: "tactical gear landing page", image: "https://cdn.dribbble.com/userupload/1/file/a.png", width: 4, height: 3 },
    { url: "/shots/2-mind", title: "Mental Wellbeing App Landing Page", image: "https://cdn.dribbble.com/userupload/2/file/b.png", width: 4, height: 3 },
  ], { max: 2, query: "school website" });
  assert.deepEqual(picked, [], "never a random design");
  assert.equal(pickReferences([{ url: "/shots/3-school", title: "Schools & Academy Website", image: "https://cdn.dribbble.com/userupload/3/file/c.png", width: 4, height: 3 }], { query: "school website" }).length, 1);
});

test("Behance projects: real ones about the topic, each once, at the large cover size", async () => {
  const { pickProjects, behanceCover } = await import("../src/dribbble/behanceSearch.js");
  assert.equal(behanceCover("https://mir-s3-cdn-cf.behance.net/projects/max_808_webp/abc.png 2x"), "https://mir-s3-cdn-cf.behance.net/projects/max_808/abc.png");
  assert.equal(behanceCover("https://evil.example/projects/x.png"), "");
  const cover = "https://mir-s3-cdn-cf.behance.net/projects/404/a.png";
  const picked = pickProjects([
    { path: "/gallery/1/Muncho-Burger-Website", title: "Muncho | Burger Restaurant Website", image: cover },
    { path: "/gallery/1/Muncho-Burger-Website", title: "Muncho again", image: cover },
    { path: "/gallery/2/Khooneh", title: "Khooneh Restaurant | Brand Identity", image: cover },
    { path: "/search/projects", title: "Burger", image: cover },
  ], { query: "burger website" });
  assert.deepEqual(picked.map((p) => [p.url, p.source]), [["https://www.behance.net/gallery/1/Muncho-Burger-Website", "behance"]]);
});

test("designs from all sites are ranked together, vary between builds, and skip ones already used", async () => {
  const { mixDesigns, searchDesigns } = await import("../src/dribbble/designSearch.js");
  const d = ["d1", "d2", "d3"].map((url) => ({ url, source: "dribbble" }));
  const b = ["b1", "b2"].map((url) => ({ url, source: "behance" }));
  const mixed = mixDesigns([d, b], { max: 4 });
  assert.equal(mixed.length, 4);
  assert.equal(mixDesigns([d, b], { max: 1, random: () => 0 })[0].source, "dribbble", "the better site first when chance is equal");
  const runs = new Set(Array.from({ length: 30 }, () => mixDesigns([d, b], { max: 2 }).map((x) => x.url).sort().join()));
  assert.ok(runs.size > 1, "not the same picks every time");
  assert.ok(!mixDesigns([d, b], { max: 4, used: new Set(["d1", "b1"]) }).some((x) => ["d1", "b1"].includes(x.url)));
  assert.equal(mixDesigns([d, b], { max: 2, used: new Set(["d1", "d2", "d3", "b1", "b2"]) }).length, 2, "all used: reuse rather than nothing");
  // One site failing still gives designs from the other.
  const none = async () => [];
  const noSources = { aura: none, lapa: none, v0: none, lovable: none, saaslandingpage: none };
  const one = await searchDesigns("burger", { max: 2, search: { ...noSources, dribbble: async () => { throw new Error("down"); }, behance: async () => b, awwwards: none, webflow: none, onepagelove: none, landbook: none } });
  assert.equal(one.length, 2);
  const down = async () => { throw new Error("down"); };
  await assert.rejects(searchDesigns("burger", { search: { dribbble: down, behance: down, awwwards: down, webflow: down, aura: down, lapa: down, v0: down, lovable: down, saaslandingpage: down, onepagelove: down, landbook: down } }));
});

test("a 'phone store' search keeps phone designs, not any store", async () => {
  const { isAboutTopic, matchWords } = await import("../src/dribbble/dribbbleSearch.js");
  assert.deepEqual(matchWords("phone store website"), ["phone"]);
  assert.deepEqual(matchWords("online store website"), ["online", "store"]);
  assert.equal(isAboutTopic("VORS ONLINE STORE WEBSITE", "phone store website"), false);
  assert.equal(isAboutTopic("Supplement Ecommerce Website Design | DTC product store UI UX", "phone store website"), false);
  assert.equal(isAboutTopic("SIGNAL | Microphone Store", "phone store website"), false);
  assert.equal(isAboutTopic("Phone version of a responsive sport shoes online store website", "phone store website"), false);
  assert.equal(isAboutTopic("Phone Store E-commerce Website", "phone store website"), true);
  assert.equal(isAboutTopic("Mobile Phones Shop UI", "phone store website"), true);
});

test("galleries of live sites: each entry is paired with the site it links to, on topic only", async () => {
  const { pickGallerySites, cleanSiteUrl } = await import("../src/dribbble/gallerySearch.js");
  assert.equal(cleanSiteUrl("https://canyoncoffee.co/?ref=land-book.com"), "https://canyoncoffee.co/");
  const links = [
    { href: "https://land-book.com/websites/89179-canyon-coffee", text: "Canyon Coffee | Organic Coffee Roasted in LA - Ecommerce design inspiration" },
    { href: "https://canyoncoffee.co/?ref=land-book.com", text: "" },
    { href: "https://land-book.com/websites/90935-yucca", text: "Yucca Packaging: Innovative Packaging Solutions" },
    { href: "https://yucca.co.za/?ref=land-book.com", text: "" },
    { href: "https://land-book.com/websites/63122-escape", text: "Escape Coffee Company" },
    { href: "https://escape.cafe/?ref=land-book.com", text: "" },
    { href: "https://escape.cafe/shop?ref=land-book.com", text: "" },
  ];
  assert.deepEqual(pickGallerySites(links, "landbook", { query: "coffee shop website" }).map((s) => [s.title, s.url, s.source]), [
    ["Canyon Coffee | Organic Coffee Roasted in LA", "https://canyoncoffee.co/", "landbook"],
    ["Escape Coffee Company", "https://escape.cafe/", "landbook"],
  ]);
  const opl = [
    { href: "https://onepagelove.com/genre/e-commerce", text: "E-commerce" },
    { href: "https://onepagelove.com/i-me-coffee", text: "I & Me Coffee" },
    { href: "https://www.iandmecoffee.com/?ref=onepagelove", text: "Launch website" },
  ];
  assert.deepEqual(pickGallerySites(opl, "onepagelove", { query: "coffee" }).map((s) => s.url), ["https://www.iandmecoffee.com/"]);
});

test("Awwwards topic pages: slug, preview size, and only live sites about the topic", async () => {
  const { awwwardsSlugs, awwwardsPreview, pickAwwwardsSites, isAwwwardsSiteUrl } = await import("../src/dribbble/awwwardsSearch.js");
  assert.deepEqual(awwwardsSlugs("a bakery website"), ["bakery", "food", "cake"], "then near categories, only if the first has nothing");
  assert.deepEqual(awwwardsSlugs("coffee shop website"), ["coffee", "cafe", "food"]);
  assert.deepEqual(awwwardsSlugs("real estate agency website"), ["real-estate"]);
  assert.deepEqual(awwwardsSlugs("mobile phone store website"), ["phone", "smartphone", "electronics"], "Awwwards' 'mobile' means phone-friendly sites, not phone shops");
  assert.deepEqual(awwwardsSlugs("fitness coaching app website"), ["fitness-coaching", "fitness", "coaching"]);
  assert.deepEqual(awwwardsSlugs("project management tool website"), ["project-management", "productivity", "saas"], "never 'project' alone");
  const { isAboutTopic } = await import("../src/dribbble/dribbbleSearch.js");
  assert.equal(isAboutTopic("Billion Oyster Project", "project management tool website"), false);
  assert.equal(isAboutTopic("Kestrel: project management for teams", "project management tool website"), true);
  assert.equal(isAboutTopic("Wellspin Design Studio", "interior studio website"), false, "any studio is not an interior studio");
  assert.equal(awwwardsPreview("https://assets.awwwards.com/awards/media/cache/thumb_440_330/submissions/2026/11/a.png 1x"), "https://assets.awwwards.com/awards/media/cache/thumb_880_660/submissions/2026/11/a.png");
  assert.equal(awwwardsPreview("https://assets.awwwards.com/awards/submissions/2026/12/a.png"), "https://assets.awwwards.com/awards/submissions/2026/12/a.png");
  assert.equal(awwwardsPreview("https://evil.example/awards/a.png"), "");
  assert.equal(isAwwwardsSiteUrl("https://www.awwwards.com/sites/baan-tepa"), true);
  assert.equal(isAwwwardsSiteUrl("https://evil.example/sites/baan-tepa"), false);

  const picked = pickAwwwardsSites([
    { slug: "wildwood-bakery", title: "Wildwood Bakery", liveUrl: "http://wildwoodbakery.com.au", image: "https://assets.awwwards.com/awards/media/cache/thumb_440_330/submissions/1.png", tags: ["Food & Drink"] },
    { slug: "wildwood-bakery", title: "Wildwood Bakery again", liveUrl: "http://wildwoodbakery.com.au", image: "x", tags: [] },
    { slug: "adopt-dont-shop", title: "Adopt, don't shop", liveUrl: "https://adopt-dont-shop.org/", image: "https://assets.awwwards.com/awards/media/cache/thumb_440_330/submissions/2.png", tags: [] },
    { slug: "awwwards-self", title: "Bakery Awards", liveUrl: "https://www.awwwards.com/sites/foo", image: "https://assets.awwwards.com/awards/media/cache/thumb_440_330/submissions/3.png", tags: [] },
    { slug: "preview-only", title: "Cake Bakery", liveUrl: "", image: "https://assets.awwwards.com/awards/media/cache/thumb_440_330/submissions/4.png", tags: [] },
    { slug: "junk", title: "Bakery junk", liveUrl: "javascript:alert(1)", image: "https://evil.example/x.png", tags: [] },
  ], { query: "bakery website" });
  assert.deepEqual(picked.map((site) => [site.title, site.source]), [
    ["Wildwood Bakery", "awwwards"],
    ["Bakery Awards", "awwwards"],
    ["Cake Bakery", "awwwards"],
  ]);
  assert.equal(picked[0].liveUrl, "http://wildwoodbakery.com.au/");
  assert.equal(picked[0].url, "http://wildwoodbakery.com.au/");
  assert.equal(picked[0].image, "https://assets.awwwards.com/awards/media/cache/thumb_880_660/submissions/1.png");
  assert.equal(picked[1].liveUrl, "", "an Awwwards-internal link is not the live site");
  assert.equal(picked[1].url, "https://www.awwwards.com/sites/awwwards-self");
  assert.equal(picked[2].url, "https://www.awwwards.com/sites/preview-only");
});

test("Awwwards preview pictures download at the large size and junk is refused", async () => {
  const { downloadAwwwardsPicture } = await import("../src/dribbble/dribbbleCapture.js");
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const asked = [];
  const ok = await downloadAwwwardsPicture("https://assets.awwwards.com/awards/media/cache/thumb_440_330/submissions/1.png", {
    fetchImpl: async (url) => { asked.push(url); return new Response(png, { status: 200, headers: { "content-type": "image/png" } }); },
  });
  assert.equal(asked[0], "https://assets.awwwards.com/awards/media/cache/thumb_880_660/submissions/1.png");
  assert.equal(ok.ext, "png");
  await assert.rejects(downloadAwwwardsPicture("https://evil.example/awards/x.png"), /no picture/);
});

test("Awwwards pages are fetched with an honest name and read offline", async () => {
  const { searchAwwwards, AWWWARDS_USER_AGENT } = await import("../src/dribbble/awwwardsSearch.js");
  const asked = [];
  const html = `<ul><li data-collectable-model-value='{"title":"Dialed Coffee Company","tags":["coffee"]}'>
    <a class="figure-rollover__link" href="/sites/dialed-coffee">x</a>
    <img class="figure-rollover__file" data-srcset="https://assets.awwwards.com/awards/cache/thumb_440_330/a.jpg 1x, https://assets.awwwards.com/awards/cache/thumb_880_660/a.jpg 2x">
    <a class="figure-rollover__bt" href="https://www.dialedcoffee.com/">Visit</a></li></ul>`;
  const fetchImpl = async (url, options) => {
    asked.push([url, options.headers["user-agent"]]);
    return { ok: true, status: 200, text: async () => html };
  };
  const found = await searchAwwwards("coffee shop website", { fetchImpl });
  assert.deepEqual(asked, [["https://www.awwwards.com/websites/coffee/", AWWWARDS_USER_AGENT]]);
  assert.match(AWWWARDS_USER_AGENT, /^Visual2Code-student-project/);
  assert.deepEqual(found.map((d) => [d.title, d.url]), [["Dialed Coffee Company", "https://www.dialedcoffee.com/"]]);
});

test("Made in Webflow: topics, JSON-LD topic pages and ranking", async () => {
  const { webflowTopics, readTopicPage, pickWebflowSites } = await import("../src/dribbble/webflowSearch.js");
  assert.equal(webflowTopics("a bakery website")[0], "restaurant");
  assert.equal(webflowTopics("coffee shop website")[0], "restaurant");
  assert.equal(webflowTopics("fitness website")[0], "fitness");
  assert.equal(webflowTopics("saas landing page")[0], "saas");

  const topicHtml = `<script type="application/ld+json">[{"@context":"https://schema.org","@type":"CollectionPage","mainEntity":{"@type":"ItemList","itemListElement":[
    {"@type":"ListItem","url":"https://webflow.com/made-in-webflow/website/aprils-bakerys","name":"April's Bakery","image":"https://screenshots.webflow.com/sites/1/a.png"},
    {"@type":"ListItem","url":"https://webflow.com/made-in-webflow/website/stadium","name":"Football Stadium","image":"https://screenshots.webflow.com/sites/2/b.png"},
    {"@type":"ListItem","url":"https://webflow.com/made-in-webflow/restaurant","name":"Not an entry","image":"https://screenshots.webflow.com/sites/3/c.png"}
  ]}}]</script>`;
  const entries = readTopicPage(topicHtml);
  assert.deepEqual(entries.map((e) => e.page), [
    "https://webflow.com/made-in-webflow/website/aprils-bakerys",
    "https://webflow.com/made-in-webflow/website/stadium",
  ]);

  const picked = pickWebflowSites([
    ...entries,
    { page: "https://webflow.com/made-in-webflow/website/aprils-bakerys", title: "April's Bakery again", image: "x" },
    { page: "https://webflow.com/made-in-webflow/website/template-x", title: "Bakery Cloneable Template", image: "https://screenshots.webflow.com/sites/4/d.png" },
  ], { max: 3 });
  assert.deepEqual(picked.map((s) => [s.title, s.source]), [
    ["April's Bakery", "webflow"],
    ["Football Stadium", "webflow"],
    ["Bakery Cloneable Template", "webflow"],
  ]);
  assert.equal(picked[0].url, "https://webflow.com/made-in-webflow/website/aprils-bakerys");
});

test("Made in Webflow search reads its topic pages with an honest name", async () => {
  const { searchWebflow, WEBFLOW_USER_AGENT } = await import("../src/dribbble/webflowSearch.js");
  const asked = [];
  const html = `<script type="application/ld+json">{"@type":"ItemList","itemListElement":[{"url":"https://webflow.com/made-in-webflow/website/mulberry-street-restaurant","name":"Restaurant Mulberry Street","image":"https://screenshots.webflow.com/sites/1/a.png"}]}</script>`;
  const fetchImpl = async (url, options) => {
    asked.push([url, options.headers["user-agent"]]);
    return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
  };
  const found = await searchWebflow("bakery website", { max: 2, fetchImpl });
  assert.deepEqual(asked, [["https://webflow.com/made-in-webflow/restaurant", WEBFLOW_USER_AGENT]]);
  assert.equal(found.length, 1);
  assert.equal(found[0].title, "Restaurant Mulberry Street");
});

test("Made in Webflow entry page and capture fallback", async () => {
  const { readEntryPage, webflowSiteInfo } = await import("../src/dribbble/webflowSearch.js");
  const { captureReference } = await import("../src/dribbble/dribbbleCapture.js");
  const pageHtml = `<script>{"siteProfile":{"title":"Restaurant Mulberry Street","site":{"shortName":"mulberry-street"},"thumbImg":"https://screenshots.webflow.com/sites/1/a.png"}} https://mulberry-street.webflow.io/</script>`;
  assert.deepEqual(readEntryPage(pageHtml), {
    title: "Restaurant Mulberry Street",
    liveUrl: "https://mulberry-street.webflow.io/",
    screenshot: "https://screenshots.webflow.com/sites/1/a.png",
  });
  await assert.rejects(webflowSiteInfo("https://evil.example/x", { fetchImpl: async () => new Response("") }), /isn't a Made in Webflow site link/);

  // No live address in the entry: capture falls back to Webflow's screenshot.
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(String(url));
    if (String(url).includes("/website/")) {
      return new Response(`<script>{"siteProfile":{"title":"April's Bakery","site":{},"thumbImg":"https://screenshots.webflow.com/sites/1/a.png"}}</script>`, { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response(jpg, { status: 200, headers: { "content-type": "image/jpeg" } });
  };
  const captured = await captureReference(
    { source: "webflow", page: "https://webflow.com/made-in-webflow/website/aprils-bakerys", title: "April's Bakery", image: "https://screenshots.webflow.com/sites/1/a.png" },
    { fetchImpl },
  );
  assert.equal(captured.url, "https://webflow.com/made-in-webflow/website/aprils-bakerys");
  assert.equal(captured.ext, "jpg");
  assert.equal(captured.title, "April's Bakery");
  assert.ok(asked.some((u) => u.includes("screenshots.webflow.com")));
});

test("Lapa Ninja: search hits, entry page parsing and live link cleaning", async () => {
  const { lapaPostSlug, lapaPicture, lapaImageUrl, pickLapaSites, parseLapaPost, searchLapa, lapaSiteInfo } = await import("../src/dribbble/lapaSearch.js");
  assert.equal(lapaPostSlug("https://www.lapa.ninja/post/carnilove-home/"), "carnilove-home");
  assert.equal(lapaPostSlug("https://evil.example/post/x/"), "");
  assert.equal(lapaPicture("lamannabakery-thumb.webp", "1x"), "https://cdn.lapa.ninja/assets/images/1x/lamannabakery-thumb.webp");
  assert.equal(lapaPicture("../secret.jpg"), "");
  assert.equal(lapaImageUrl("https://evil.example/assets/images/1x/a.jpg"), "");

  const picked = pickLapaSites([
    { slug: "lamannabakery", title: "Lamanna Bakery", categories: ["Food Drinks"], thumbName: "lamannabakery-thumb.webp" },
    { slug: "lamannabakery", title: "Lamanna Bakery again", categories: [], thumbName: "lamannabakery-thumb.webp" },
    { slug: "stadium", title: "Football Stadium", categories: ["Sports"], thumbName: "stadium-thumb.webp" },
    { slug: "fintech-x", title: "Payments app", categories: ["Fintech", "Finance"], thumbName: "fintech-x-thumb.webp" },
  ], { query: "bakery website" });
  assert.deepEqual(picked.map((site) => [site.slug, site.source]), [["lamannabakery", "lapa"]]);
  assert.equal(picked[0].url, "https://www.lapa.ninja/post/lamannabakery/");
  assert.equal(picked[0].image, "https://cdn.lapa.ninja/assets/images/1x/lamannabakery-thumb.webp");
  const niche = pickLapaSites([{ slug: "fintech-x", title: "Payments app", categories: ["Fintech"], thumbName: "fintech-x-thumb.webp" }], { query: "fintech website" });
  assert.equal(niche.length, 1, "a niche category counts as about the topic");

  const html = `<title>Carnilove | Home - Landing Page Design | Lapa Ninja</title>
    <h1><span>Carnilove | Home<!-- --> Website Design</span></h1>
    <a href="https://carnilove.ashfall.studio/?ref=lapaninja" target="_blank">Visit Website</a>
    <img src="https://cdn.lapa.ninja/assets/images/1x/carnilove.jpg" srcSet="https://cdn.lapa.ninja/assets/images/1x/carnilove.jpg 1x, https://cdn.lapa.ninja/assets/images/2x/carnilove.jpg 2x">`;
  const post = parseLapaPost(html, "carnilove-home");
  assert.equal(post.title, "Carnilove | Home");
  assert.equal(post.liveUrl, "https://carnilove.ashfall.studio/");
  assert.equal(post.image, "https://cdn.lapa.ninja/assets/images/2x/carnilove.jpg");

  const asked = [];
  const fetchImpl = async (url, options) => {
    asked.push([String(url), options?.headers?.Accept]);
    if (String(url).includes("/api/search/")) {
      return new Response(JSON.stringify({ hits: [{ slug: "lamannabakery", title: "Lamanna Bakery", categories: ["Food Drinks"], thumbName: "lamannabakery-thumb.webp" }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
  };
  const found = await searchLapa("bakery website", { fetchImpl });
  assert.deepEqual(found.map((site) => site.slug), ["lamannabakery"]);
  assert.match(asked[0][0], /\/api\/search\/\?q=bakery&page=1/);
  const info = await lapaSiteInfo("https://www.lapa.ninja/post/carnilove-home/", { fetchImpl });
  assert.equal(info.liveUrl, "https://carnilove.ashfall.studio/");
  assert.equal(info.image, "https://cdn.lapa.ninja/assets/images/2x/carnilove.jpg");
  assert.equal(info.title, "Carnilove | Home");
  await assert.rejects(lapaSiteInfo("https://evil.example/post/x/", { fetchImpl }), /isn't a Lapa Ninja entry link/);
});

test("Aura: public designs from its table, picture normalisation and keyword search", async () => {
  const { auraAssetSlug, auraImageUrl, pickAuraSites, searchAura, auraSiteInfo } = await import("../src/dribbble/auraSearch.js");
  assert.equal(auraAssetSlug("https://aura.build/asset/rkB4w3"), "rkB4w3");
  assert.equal(auraAssetSlug("https://evil.example/asset/rkB4w3"), "");
  assert.equal(
    auraImageUrl("https://hoirqrkdgbmvpwutwuwj-all.supabase.co/storage/v1/object/public/preview-images/auragen.png?t=1"),
    "https://hoirqrkdgbmvpwutwuwj.supabase.co/storage/v1/object/public/preview-images/auragen.png?t=1",
  );
  assert.equal(auraImageUrl("https://evil.example/storage/v1/object/public/preview-images/a.png"), "");
  assert.equal(auraImageUrl("https://hoirqrkdgbmvpwutwuwj.supabase.co/storage/v1/object/public/other/a.png"), "");

  const rows = [
    { slug: "aube-gastronomy", title: "AUBE Gastronomy & Bakery", description: "Landing page", image_url: "https://hoirqrkdgbmvpwutwuwj.supabase.co/storage/v1/object/public/preview-images/aube.jpg", category: "Web", tags: ["Food"], private: false },
    { slug: "aube-gastronomy", title: "AUBE again", description: "", image_url: "https://hoirqrkdgbmvpwutwuwj.supabase.co/storage/v1/object/public/preview-images/aube.jpg", private: false },
    { slug: "private-bakery", title: "Private Bakery", description: "", image_url: "https://hoirqrkdgbmvpwutwuwj.supabase.co/storage/v1/object/public/preview-images/p.jpg", private: true },
    { slug: "no-picture", title: "Bakery with no picture", description: "", image_url: "", private: false },
    { slug: "stadium", title: "Football Stadium", description: "Sports", image_url: "https://hoirqrkdgbmvpwutwuwj.supabase.co/storage/v1/object/public/preview-images/s.jpg", tags: [], private: false },
  ];
  const picked = pickAuraSites(rows, { query: "bakery website" });
  assert.deepEqual(picked.map((site) => [site.slug, site.source]), [["aube-gastronomy", "aura"]]);
  assert.equal(picked[0].url, "https://aura.build/asset/aube-gastronomy");
  assert.equal(picked[0].image, "https://hoirqrkdgbmvpwutwuwj.supabase.co/storage/v1/object/public/preview-images/aube.jpg");

  const asked = [];
  const fetchImpl = async (url, options) => {
    asked.push([String(url), options?.headers?.apikey]);
    if (String(url).includes("slug=eq.")) {
      return new Response(JSON.stringify([rows[0]]), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify([rows[0]]), { status: 200, headers: { "content-type": "application/json" } });
  };
  const found = await searchAura("bakery website", { fetchImpl });
  assert.deepEqual(found.map((site) => site.slug), ["aube-gastronomy"]);
  assert.match(asked[0][0], /shared_code\?select=/);
  assert.match(asked[0][0], /title\.ilike\.\*bakery\*/);
  assert.match(asked[0][0], /private\.is\.null/);
  assert.ok(asked[0][1], "the public anon key is sent");
  const info = await auraSiteInfo("https://aura.build/asset/aube-gastronomy", { fetchImpl });
  assert.equal(info.title, "AUBE Gastronomy & Bakery");
  assert.equal(info.image, "https://hoirqrkdgbmvpwutwuwj.supabase.co/storage/v1/object/public/preview-images/aube.jpg");
  await assert.rejects(auraSiteInfo("https://evil.example/asset/x", { fetchImpl }), /isn't an Aura design link/);
});

test("v0: template payload parsing, topic ranking, live deployments and search", async () => {
  const { v0TemplateId, v0ImageUrl, v0LiveUrl, nextFlightData, extractV0Templates, pickV0Templates, searchV0, v0TemplateInfo } = await import("../src/dribbble/v0Search.js");
  assert.equal(v0TemplateId("https://v0.app/templates/LHv4frpA7Us"), "LHv4frpA7Us");
  assert.equal(v0TemplateId("https://v0.dev/templates/uKrcvCYA32C"), "uKrcvCYA32C");
  assert.equal(v0TemplateId("https://evil.example/templates/abc"), "");
  assert.equal(v0ImageUrl("https://gvsmhepiuiax2e6y.public.blob.vercel-storage.com/templates/a.png"), "https://gvsmhepiuiax2e6y.public.blob.vercel-storage.com/templates/a.png");
  assert.equal(v0ImageUrl("https://evil.example/a.png"), "");
  assert.equal(v0LiveUrl("https://v0-optimus-delta.vercel.app"), "https://v0-optimus-delta.vercel.app/");
  assert.equal(v0LiveUrl("https://evil.example/"), "");

  const templateObj = { blockId: "b_1", title: "Bakery landing page", description: "A bakery site", templateCanonId: "uKrcvCYA32C", imageUrl: "https://gvsmhepiuiax2e6y.public.blob.vercel-storage.com/templates/screenshots/bakery.png", vercelDeploymentUrl: null, category: "landing-pages", tags: ["bakery"] };
  const html = `<script>self.__next_f.push([1,${JSON.stringify(`0:${JSON.stringify({ children: ["$", "div", null, templateObj] })}`)}])</script>`;
  assert.match(nextFlightData(html), /Bakery landing page/);
  const templates = extractV0Templates(html);
  assert.equal(templates.length, 1);
  assert.equal(templates[0].templateCanonId, "uKrcvCYA32C");

  const picked = pickV0Templates([
    templates[0],
    { templateCanonId: "uKrcvCYA32C", title: "Bakery landing page again", imageUrl: templates[0].imageUrl },
    { templateCanonId: "zzz111", title: "Football stadium", imageUrl: templates[0].imageUrl, tags: [] },
    { templateCanonId: "live999", title: "Bakery live", imageUrl: "", vercelDeploymentUrl: "https://bakery.vercel.app" },
    { templateCanonId: "pos111", title: "Bakery POS", imageUrl: templates[0].imageUrl, category: "dashboards", tags: ["bakery"] },
    { templateCanonId: "app222", title: "Bakery inventory app", imageUrl: templates[0].imageUrl, tags: ["bakery"] },
    { templateCanonId: "food333", title: "Foodie wagon", imageUrl: templates[0].imageUrl, category: "landing-pages", tags: ["food"] },
  ], { query: "bakery website" });
  // On topic first (a live site ahead), then related words; never apps or dashboards.
  assert.deepEqual(picked.map((t) => t.id), ["live999", "uKrcvCYA32C", "food333"]);
  assert.equal(picked[1].url, "https://v0.app/templates/uKrcvCYA32C");
  assert.equal(picked[0].liveUrl, "https://bakery.vercel.app/");

  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(String(url));
    if (String(url).includes("q=bakery")) return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
    return new Response("", { status: 404 });
  };
  const found = await searchV0("bakery website", { fetchImpl });
  assert.deepEqual(found.map((t) => t.id), ["uKrcvCYA32C"]);
  assert.match(asked[0], /v0\.app\/templates\?q=bakery/);

  const detailHtml = `<title>Bakery - Landing Pages Templates - v0 by Vercel</title><meta property="og:image" content="https://v0.app/chat/api/og/t/uKrcvCYA32C"><link rel="preconnect" href="https://v0-bakery-live.vercel.app">`;
  const info = await v0TemplateInfo("https://v0.app/templates/uKrcvCYA32C", { fetchImpl: async () => new Response(detailHtml, { status: 200, headers: { "content-type": "text/html" } }) });
  assert.equal(info.title, "Bakery");
  assert.equal(info.liveUrl, "https://v0-bakery-live.vercel.app/");
  assert.equal(info.image, "https://v0.app/chat/api/og/t/uKrcvCYA32C");
});

test("Lovable: template cards, website preference, live site lookup and search", async () => {
  const { lovableTemplatePath, lovableImageUrl, parseLovableCards, pickLovableTemplates, searchLovable, lovableTemplateInfo } = await import("../src/dribbble/lovableSearch.js");
  assert.equal(lovableTemplatePath("https://lovable.dev/templates/websites/ecommerce/bakery-order-page"), "/templates/websites/ecommerce/bakery-order-page");
  assert.equal(lovableTemplatePath("https://evil.example/templates/a/b/c"), "");
  assert.equal(
    lovableImageUrl("https://lovable.dev/cdn-cgi/image/width=3840,f=auto,fit=scale-down/https://storage.googleapis.com/lovable-assets/templates/inspo.jpg"),
    "https://storage.googleapis.com/lovable-assets/templates/inspo.jpg",
  );
  assert.equal(lovableImageUrl("https://evil.example/image.jpg"), "");

  const card = (href, title, desc, cat, img) => `<div data-testid="template-card" class="x"><a href="${href}"><div><img src="${img}"/></div><div><p class="truncate">${cat}</p><div><h3 class="truncate">${title}</h3><p class="truncate">${desc}</p></div></div></a></div>`;
  const html = `<ul>${card("/templates/websites/ecommerce/bakery-order-page", "Bakery Order Page", "Pickup time slots with catering form", "Ecommerce", "https://lovable.dev/cdn-cgi/image/width=3840,f=auto,fit=scale-down/https://storage.googleapis.com/lovable-assets/templates/bakery.jpg")}${card("/templates/apps/saas/bakery-pos", "Bakery POS", "Point of sale for bakeries", "SaaS", "https://storage.googleapis.com/lovable-assets/templates/pos.jpg")}${card("/templates/websites/portfolio/other", "Other", "A portfolio", "Portfolio", "https://storage.googleapis.com/lovable-assets/templates/other.jpg")}${card("/templates/websites/services/bakery-cafe", "Bakery &amp; Caf&eacute;", "Coffee and bread", "Services", "https://storage.googleapis.com/lovable-assets/templates/cafe.jpg")}</ul>`;
  const cards = parseLovableCards(html);
  assert.equal(cards.length, 4);
  assert.equal(cards[0].title, "Bakery Order Page");
  assert.equal(cards[0].category, "Ecommerce");
  assert.equal(cards[0].description, "Pickup time slots with catering form");
  assert.equal(cards[0].image, "https://storage.googleapis.com/lovable-assets/templates/bakery.jpg");
  assert.equal(cards[0].url, "https://lovable.dev/templates/websites/ecommerce/bakery-order-page");

  const picked = pickLovableTemplates(cards, { query: "bakery website" });
  assert.deepEqual(picked.map((t) => t.slug), ["bakery-order-page", "bakery-cafe"], "websites only, never app templates");

  const found = await searchLovable("bakery website", { fetchImpl: async () => new Response(html, { status: 200, headers: { "content-type": "text/html" } }) });
  assert.deepEqual(found.map((t) => t.slug), ["bakery-order-page", "bakery-cafe"]);

  const detailHtml = `<title>Caterer Website Template | Lovable</title><link rel="dns-prefetch" href="https://caterer-website-8a43adde.lovable.app"><link rel="preconnect" href="https://caterer-website-8a43adde.lovable.app"><meta property="og:image" content="https://storage.googleapis.com/lovable-assets/templates/caterer.jpg">`;
  const info = await lovableTemplateInfo("https://lovable.dev/templates/websites/services/caterer-website", { fetchImpl: async () => new Response(detailHtml, { status: 200, headers: { "content-type": "text/html" } }) });
  assert.equal(info.title, "Caterer Website Template");
  assert.equal(info.liveUrl, "https://caterer-website-8a43adde.lovable.app");
  assert.equal(info.image, "https://storage.googleapis.com/lovable-assets/templates/caterer.jpg");
  await assert.rejects(lovableTemplateInfo("https://evil.example/x", { fetchImpl: async () => new Response("") }), /isn't a Lovable template link/);
});

test("SaaS Landing Page: entry slugs, pictures and topic ranking", async () => {
  const { slpEntrySlug, isSlpEntryUrl, slpImageUrl, pickSlpSites } = await import("../src/dribbble/saasLandingPageSearch.js");
  assert.equal(slpEntrySlug("https://saaslandingpage.com/humblytics/"), "humblytics");
  assert.equal(slpEntrySlug("https://saaslandingpage.com/pricing/"), "", "navigation pages are not entries");
  assert.equal(slpEntrySlug("https://evil.example/humblytics/"), "");
  assert.equal(isSlpEntryUrl("https://saaslandingpage.com/fathom/"), true);
  assert.equal(slpImageUrl("https://saaslandingpage.com/wp-content/uploads/2026/08/humblytics-3-380x475.png"), "https://saaslandingpage.com/wp-content/uploads/2026/08/humblytics-3-380x475.png");
  assert.equal(slpImageUrl("https://evil.example/wp-content/uploads/a.png"), "");

  const picked = pickSlpSites([
    { page: "https://saaslandingpage.com/humblytics/", title: "Humblytics", image: "https://saaslandingpage.com/wp-content/uploads/2026/08/humblytics-3-380x475.png", liveUrl: "https://humblytics.com/" },
    { page: "https://saaslandingpage.com/humblytics/", title: "Humblytics again", image: "https://saaslandingpage.com/wp-content/uploads/2026/08/humblytics-3-380x475.png", liveUrl: "https://humblytics.com/" },
    { page: "https://saaslandingpage.com/nopic/", title: "No picture", image: "", liveUrl: "" },
    { page: "https://saaslandingpage.com/badpic/", title: "Bad picture", image: "https://evil.example/wp-content/uploads/a.png", liveUrl: "" },
  ]);
  assert.deepEqual(picked.map((site) => [site.slug, site.liveUrl, site.source]), [
    ["humblytics", "https://humblytics.com/", "saaslandingpage"],
  ], "deduped, with a real picture and an outside live link");
  assert.equal(picked[0].url, "https://saaslandingpage.com/humblytics/");
  assert.equal(picked[0].image, "https://saaslandingpage.com/wp-content/uploads/2026/08/humblytics-3-380x475.png");
  const noLive = pickSlpSites([
    { page: "https://saaslandingpage.com/redirecty/", title: "Redirecty", image: "https://saaslandingpage.com/wp-content/uploads/2026/08/redir-760x950.png", liveUrl: "https://saaslandingpage.com/" },
  ]);
  assert.equal(noLive[0].liveUrl, "", "a link back to the gallery is not a live link");
});

test("New sources capture: picture-only Aura design and fallbacks", async () => {
  const { captureReference } = await import("../src/dribbble/dribbbleCapture.js");
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(String(url));
    return new Response(jpg, { status: 200, headers: { "content-type": "image/jpeg" } });
  };
  const aura = await captureReference(
    { url: "https://aura.build/asset/aube-gastronomy", source: "aura", title: "AUBE Gastronomy & Bakery", image: "https://hoirqrkdgbmvpwutwuwj.supabase.co/storage/v1/object/public/preview-images/aube.jpg" },
    { fetchImpl },
  );
  assert.equal(aura.url, "https://aura.build/asset/aube-gastronomy");
  assert.equal(aura.ext, "jpg");
  // The shared code is asked for first (none here), then the preview picture.
  assert.match(asked[0], /shared_code\?select=code/);
  assert.deepEqual(asked.slice(1), ["https://hoirqrkdgbmvpwutwuwj.supabase.co/storage/v1/object/public/preview-images/aube.jpg"]);
  asked.length = 0;

  const v0 = await captureReference(
    { url: "https://v0.app/templates/uKrcvCYA32C", source: "v0", title: "Bakery landing page", image: "https://gvsmhepiuiax2e6y.public.blob.vercel-storage.com/templates/screenshots/bakery.png" },
    { fetchImpl },
  );
  assert.equal(v0.url, "https://v0.app/templates/uKrcvCYA32C");
  assert.equal(v0.ext, "jpg");
});

test("related words widen the small galleries, matching whole words only", async () => {
  const { searchWords, topicList, mentions, isAboutExact, isAboutRelated } = await import("../src/dribbble/relatedWords.js");
  assert.deepEqual(topicList("real estate website"), ["real estate"]);
  assert.deepEqual(searchWords("restaurant website"), ["restaurant", "food", "bistro", "dining", "cafe"]);
  assert.deepEqual(searchWords("bakery website", { max: 3 }), ["bakery", "food", "cake"]);
  assert.equal(mentions("Realtime AI platform", "real estate"), false);
  assert.equal(mentions("Real-estate agent site", "real estate"), true);
  assert.equal(mentions("The best cafes", "cafe"), true);
  assert.equal(isAboutExact("Property listing", "real estate website"), false);
  assert.equal(isAboutRelated("Property listing", "real estate website"), true);
  assert.equal(isAboutRelated("Football stadium", "bakery website"), false);
});

test("a new site from words alone looks for a design first; edits and pictures don't", async () => {
  const { wantsDesignSearch } = await import("../src/jobs/generationProcessor.js");
  const ok = { record: { type: "generation", input: {} }, project: { settings: {} }, provider: { name: "deepseek" }, images: [], base: null, prompt: "Spice Route, a restaurant in Lahore" };
  assert.equal(wantsDesignSearch(ok), true);
  assert.equal(wantsDesignSearch({ ...ok, base: { files: {} } }), false, "an edit of an existing site");
  assert.equal(wantsDesignSearch({ ...ok, images: [{}] }), false, "the user attached pictures");
  assert.equal(wantsDesignSearch({ ...ok, prompt: "  " }), false, "nothing typed");
  assert.equal(wantsDesignSearch({ ...ok, record: { type: "comparison", input: {} } }), false);
  assert.equal(wantsDesignSearch({ ...ok, project: { settings: { autoDesigns: false } } }), false, "turned off for the project");
  assert.equal(wantsDesignSearch({ ...ok, provider: { name: "mock" } }), false, "the demo AI");
});

test("the business's name, town and describing words stay out of the design search", async () => {
  const { deriveQuery } = await import("../src/dribbble/dribbbleSearch.js");
  assert.equal(deriveQuery("Brewly, a specialty coffee shop in F-7 Islamabad. Pour-over, cold brew. Pages: Home, Menu."), "coffee shop website");
  assert.equal(deriveQuery("Spice Route, a Pakistani restaurant in Gulberg, Lahore. BBQ, karahi."), "restaurant website");
  assert.equal(deriveQuery("FitTrack Pro, a fitness coaching app for busy professionals in Islamabad."), "fitness coaching app website");
  assert.equal(deriveQuery("PhoneHub is a mobile phone store in Lahore selling iPhones"), "mobile phone store website");
  assert.equal(deriveQuery("I want a website for my gym called Iron House"), "gym website");
  assert.equal(deriveQuery("website for my dental clinic in Lahore"), "dental clinic website");
});

test("the best design wins: award winners and curated sites before concepts and AI templates", async () => {
  const { mixDesigns, designScore } = await import("../src/dribbble/designSearch.js");
  const d = (source, title, n = 1) => ({ url: `https://${source}.example/${n}`, title, source });
  const lists = [
    [d("v0", "Coffee shop landing page"), d("v0", "Minimalist Event Sign Up Page", 2)],
    [d("awwwards", "Origin Coffee Roasters")],
    [d("dribbble", "Coffee app design")],
    [d("lovable", "Coffee Order Page")],
  ];
  const order = mixDesigns(lists, { max: 5, query: "coffee shop website", random: () => 0 });
  assert.equal(order[0].source, "awwwards", "the award winner first");
  assert.equal(order.at(-1).title, "Minimalist Event Sign Up Page", "off-topic sign-up page last");
  assert.ok(designScore(d("dribbble", "Coffee app design"), { query: "coffee shop website" }) < designScore(d("dribbble", "Coffee shop website"), { query: "coffee shop website" }), "app screens lose");
  // A little variety, never enough for a plain template to beat Awwwards.
  for (const r of [0, 0.5, 0.99]) {
    assert.equal(mixDesigns(lists, { max: 1, query: "coffee shop website", random: () => r })[0].source, "awwwards");
  }
  // Used designs are skipped.
  assert.notEqual(mixDesigns(lists, { max: 1, query: "coffee shop website", used: new Set(["https://awwwards.example/1"]) })[0].source, "awwwards");
});

test("a plain HTML answer whose main page has another name still becomes a site", async () => {
  const { HTML_FILE_RULES } = await import("../src/stacks/html.js");
  const { parseGeneratedFiles } = await import("../src/generation/parseFiles.js");
  const files = parseGeneratedFiles('<file path="home.html">\n<!doctype html><html><head><title>Brewly</title></head><body>Hi</body></html>\n</file>', HTML_FILE_RULES);
  assert.ok(files["index.html"], "home.html became index.html");
  assert.equal(files["home.html"], undefined);
  assert.match(files["src/style.css"], /@import "tailwindcss"/, "a missing stylesheet is added");
  assert.match(files["index.html"], /src\/style\.css/, "and linked");
});

test("screenshots close popups and show what waits for a scroll", async () => {
  const source = (await import("node:fs")).readFileSync(new URL("../src/assets/websiteCapture.js", import.meta.url), "utf8");
  assert.match(source, /tidyForScreenshot\(page\)/, "every capture tidies the page first");
  const { tidyForScreenshot } = await import("../src/assets/websiteCapture.js");
  const calls = [];
  const page = { keyboard: { press: async (k) => calls.push(k) }, evaluate: async () => calls.push("tidy"), waitForTimeout: async () => {} };
  await tidyForScreenshot(page);
  assert.deepEqual(calls, ["Escape", "tidy", "tidy"]);
  await tidyForScreenshot({ keyboard: { press: async () => { throw new Error("x"); } }, evaluate: async () => { throw new Error("x"); }, waitForTimeout: async () => {} });
});

test("the AI reads the description and picks what to search designs for", async () => {
  const { parseDesignTopic, readDesignTopic } = await import("../src/dribbble/designTopic.js");
  assert.deepEqual(parseDesignTopic('```json\n{"topic": "Project Management", "backup": "productivity"}\n```'), { topic: "project management", backup: "productivity" });
  assert.deepEqual(parseDesignTopic('{"topic": "premium coffee shop website", "backup": "cafe"}'), { topic: "coffee shop", backup: "cafe" }, "style words dropped");
  assert.equal(parseDesignTopic("I think it is a cafe"), null);
  assert.equal(parseDesignTopic('{"topic": "a very long topic with far too many words"}'), null);

  const prompt = "Kinetic, a tool for remote teams. Task boards, time tracking and AI meeting summaries.";
  const ai = (text) => ({ name: "fake", generate: async () => ({ text, model: "m", usage: {} }) });
  const calls = [];
  const good = await readDesignTopic({ provider: ai('{"topic":"project management","backup":"productivity"}'), prompt, onCall: async (c) => calls.push(c.purpose) });
  assert.equal(good.by, "ai");
  assert.deepEqual(good.queries.slice(0, 2), ["project management website", "productivity website"]);
  assert.deepEqual(calls, ["design_topic"], "the call is billed");

  // Junk, errors, slowness and the demo AI: the word rules decide, as before.
  for (const provider of [ai("no idea"), { name: "x", generate: async () => { throw new Error("down"); } }, { name: "mock" }]) {
    assert.equal((await readDesignTopic({ provider, prompt })).by, "words");
  }
  const slow = { name: "slow", generate: () => new Promise(() => {}) };
  assert.equal((await readDesignTopic({ provider: slow, prompt, timeoutMs: 20 })).by, "words");
});

test("Aura designs are rendered from their shared code (the whole page), not the small preview", async () => {
  const { auraSiteCode } = await import("../src/dribbble/auraSearch.js");
  const reply = (rows) => async () => ({ ok: true, json: async () => rows });
  const page = "<html><body><h1>Made for agencies</h1></body></html>";
  assert.equal(await auraSiteCode("https://aura.build/asset/baseteam", { fetchImpl: reply([{ code: page, language: "html", share_source_code: true }]) }), page);
  assert.equal(await auraSiteCode("baseteam", { fetchImpl: reply([{ code: page, language: "html", share_source_code: false }]) }), "", "not shared: the picture is used");
  assert.equal(await auraSiteCode("baseteam", { fetchImpl: reply([{ code: "export default () => null", language: "react" }]) }), "");
  assert.equal(await auraSiteCode("not a link!", { fetchImpl: reply([]) }), "");
  const capture = (await import("node:fs")).readFileSync(new URL("../src/dribbble/dribbbleCapture.js", import.meta.url), "utf8");
  assert.match(capture, /auraSiteCode\(/);
  const shots = (await import("node:fs")).readFileSync(new URL("../src/assets/websiteCapture.js", import.meta.url), "utf8");
  assert.match(shots, /freezeCanvases/, "a 3D background that stalls the screenshot is frozen and retried");
  assert.match(shots, /screenByScreen\(page/, "a one-screen site is captured screen by screen");
  assert.match(shots, /loading/, "a loading screen is waited out");
});

test("a design whose screenshot shows too little (one screen, or a blank intro) is skipped for the next", async () => {
  const { weakPicture } = await import("../src/dribbble/autoDesign.js");
  const bytes = (n) => Buffer.alloc(n);
  assert.equal(weakPicture({ width: 1440, height: 900, buffer: bytes(300_000) }), "one screen only");
  assert.equal(weakPicture({ width: 1440, height: 3600, buffer: bytes(60_000) }), "almost blank");
  assert.equal(weakPicture({ width: 1440, height: 3600, buffer: bytes(300_000) }), null);
  assert.equal(weakPicture({ width: 1600, height: null, buffer: bytes(10) }), "preview only", "gallery pictures are a fallback, after full pages");
});

test("picks that are another business, stock themes or repeats lose to the real thing", async () => {
  const { designScore, mixDesigns, otherBusiness } = await import("../src/dribbble/designSearch.js");
  const q = "car dealership website";
  const score = (title, query = q) => designScore({ source: "awwwards", title }, { query });
  assert.ok(score("Spyker Cars") > score("Briskman & Greenberg Personal Injury & Car Accident Law"), "not a law firm");
  assert.ok(score("Spyker Cars") > score("Speeders Car Wash"), "not a car wash");
  assert.ok(score("Spyker Cars") > score("Payana Vintage Car Museum"), "not a museum");
  assert.ok(score("Fenriz Gym", "gym website") > score("Sporty - WordPress Gym Theme", "gym website"), "not a theme for sale");
  assert.equal(otherBusiness("Ario Law Firm", "law firm website"), false, "a law firm search keeps law firms");
  const list = [
    { source: "awwwards", url: "https://a.example", title: "Webflow courses for Ukrainians" },
    { source: "awwwards", url: "https://b.example", title: "Webflow course for Ukrainians" },
    { source: "awwwards", url: "https://c.example", title: "Liftoff Creator Course" },
  ];
  assert.equal(mixDesigns([list], { max: 5, random: () => 0, query: "online course website" }).length, 2, "the same site twice counts once");
});

test("full pages beat small previews; mostly empty pictures are skipped; menus aren't forced open", async () => {
  const { weakPicture } = await import("../src/dribbble/autoDesign.js");
  const bytes = (n) => Buffer.alloc(n);
  assert.equal(weakPicture({ width: 1600, height: null, buffer: bytes(90_000) }), "preview only", "a blocked site's gallery picture is only a fallback");
  assert.equal(weakPicture({ width: 1440, height: 3600, buffer: bytes(300_000), blank: 0.74 }), "mostly empty", "Market Vision: 74% empty");
  assert.equal(weakPicture({ width: 1440, height: 3600, buffer: bytes(300_000), blank: 0.3 }), null, "a normal page with some white space is fine");
  const shots = (await import("node:fs")).readFileSync(new URL("../src/assets/websiteCapture.js", import.meta.url), "utf8");
  assert.match(shots, /isPanel\(el\)/, "menus, search boxes and error popups stay hidden");
  assert.match(shots, /blankShare\(context/, "every desktop picture is measured for empty space");
});

test("a site whose own text is about something else is never used (an investment fund filed under fine dining)", async () => {
  const { textAbout } = await import("../src/dribbble/autoDesign.js");
  const fund = "RETURNS THAT MATTER. The global economy sits on top of a foundation of nature – ecosystems, biodiversity, soil, water. Change Forces puts capital where it's most needed.";
  const restaurant = "About Menu House Tour Garden Knowledge Contact Reservations. Home to culinary creativity: our chef's tasting menu changes with the seasons.";
  assert.equal(textAbout(fund, "fine dining restaurant website"), false);
  assert.equal(textAbout(restaurant, "fine dining restaurant website"), true);
  assert.equal(textAbout("", "fine dining restaurant website"), true, "no text (a gallery picture): not judged");
  assert.equal(textAbout("Hand-finished Swiss timepieces. Explore the chronograph collection and book a boutique visit to see each one up close.", "watch brand website"), true);
});

test("the design judge: reads what each site really is, and never picks one that doesn't fit", async () => {
  const { parseJudge, judgeText, judgeDesigns } = await import("../src/dribbble/designJudge.js");
  const text = judgeText("Saffron & Ember, a Pakistani restaurant", [
    { title: "A Space Beyond", url: "https://www.changeforcescap.com/", source: "Awwwards", text: "RETURNS THAT MATTER. The global economy…" },
    { title: "Baan Tepa", url: "https://baantepabkk.com/", source: "Awwwards", text: "", preview: true },
  ]);
  assert.match(text, /1\. "A Space Beyond" — changeforcescap\.com, from Awwwards \(full page\)\n   Its text: RETURNS THAT MATTER/);
  assert.match(text, /2\. "Baan Tepa" — baantepabkk\.com, from Awwwards \(only a small preview picture\)/);

  const answer = '```json\n{"candidates":[{"n":1,"business":"investment fund","fits":false},{"n":2,"business":"fine dining restaurant","fits":true}],"best":1}\n```';
  assert.deepEqual(parseJudge(answer, 2), { best: 1, fits: [1], businesses: { 0: "investment fund", 1: "fine dining restaurant" } }, "a best that doesn't fit is replaced by one that does");
  assert.equal(parseJudge('{"candidates":[{"n":1,"fits":false}],"best":0}', 1).best, null);
  assert.equal(parseJudge("I think number 2", 2), null);
  assert.equal(await judgeDesigns({ provider: { name: "mock" }, prompt: "x", candidates: [{}] }), null, "the mock AI doesn't judge");
  const slow = { name: "x", generate: () => new Promise(() => {}) };
  assert.equal(await judgeDesigns({ provider: slow, prompt: "x", candidates: [{}], timeoutMs: 10 }), null, "too slow: the word rules decide");
});

test("the judge picks between the visited sites, and an all-wrong batch makes it look at the next ones", async () => {
  const { prisma } = await import("../src/prisma.js");
  const { findDesignsForProject } = await import("../src/dribbble/autoDesign.js");
  const realAsset = prisma.asset;
  const created = [];
  prisma.asset = { findMany: async () => [], create: async ({ data }) => { created.push(data); return { id: `a${created.length}`, ...data }; }, deleteMany: async () => {} };
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200_000, 7)]);
  const site = (n, text) => ({ url: `https://site${n}.com/`, title: `Site ${n}`, source: "awwwards", text });
  const found = [site(1, "Returns that matter: we invest in food systems and restaurant supply chains"), site(2, "Our menu, our chef, reservations"), site(3, "Seasonal tasting menu and private dining"), site(4, "Tasting menu, wine list, book a table"), site(5, "Our restaurant menu and reservations")];
  const capture = async (shot) => ({ buffer: png, width: 1440, height: 3600, ext: "png", url: shot.url, title: shot.title, text: `${shot.text} `.repeat(10) });
  const judged = [];
  const { deleteStoredFile } = await import("../src/storage/assetStorage.js");
  try {
    // Round one: 1 is an investment fund, 3 is the best restaurant.
    const pickThird = async (candidates) => { judged.push(candidates.map((c) => c.url)); return { best: 2, fits: [1, 2], businesses: { 0: "investment fund", 1: "restaurant", 2: "restaurant" } }; };
    let result = await findDesignsForProject({ projectId: "test-judge", userId: "u", prompt: "a restaurant", queries: ["restaurant website"], search: async () => found, capture, judge: pickThird });
    assert.deepEqual(judged[0], ["https://site1.com/", "https://site2.com/", "https://site3.com/"]);
    assert.equal(result.assets[0].details.url, "https://site3.com/");
    assert.equal(result.assets[0].details.business, "restaurant");

    // None fits in the first three: the next ones are visited and judged.
    judged.length = 0;
    const noneThenFirst = async (candidates) => { judged.push(candidates.map((c) => c.url)); return judged.length === 1 ? { best: null, fits: [], businesses: {} } : { best: 0, fits: [0], businesses: {} }; };
    result = await findDesignsForProject({ projectId: "test-judge", userId: "u", prompt: "a restaurant", queries: ["restaurant website"], search: async () => found, capture, judge: noneThenFirst });
    assert.deepEqual(judged[1], ["https://site4.com/", "https://site5.com/"]);
    assert.equal(result.assets[0].details.url, "https://site4.com/");

    // Nothing fits at all: no design rather than a wrong one.
    result = await findDesignsForProject({ projectId: "test-judge", userId: "u", prompt: "a restaurant", queries: ["restaurant website"], search: async () => found, capture, judge: async () => ({ best: null, fits: [], businesses: {} }) });
    assert.deepEqual(result.assets, []);

    // The judge fails: the first good one, as before.
    result = await findDesignsForProject({ projectId: "test-judge", userId: "u", prompt: "a restaurant", queries: ["restaurant website"], search: async () => found.slice(1), capture, judge: async () => null });
    assert.equal(result.assets[0].details.url, "https://site2.com/");
  } finally {
    prisma.asset = realAsset;
    await Promise.all(created.map((data) => deleteStoredFile(data.storageKey).catch(() => {})));
  }
});

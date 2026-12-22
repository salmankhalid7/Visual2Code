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
  assert.equal(deriveQuery("  our family bakery!  "), "family bakery website");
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
  assert.equal(deriveQuery("I want a nice bakery site for my shop"), "bakery shop website");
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

test("designs are mixed from both sites, vary between builds, and skip ones already used", async () => {
  const { mixDesigns, searchDesigns } = await import("../src/dribbble/designSearch.js");
  const d = ["d1", "d2", "d3"].map((url) => ({ url, source: "dribbble" }));
  const b = ["b1", "b2"].map((url) => ({ url, source: "behance" }));
  const mixed = mixDesigns([d, b], { max: 4 });
  assert.equal(mixed.length, 4);
  assert.deepEqual(new Set(mixed.slice(0, 2).map((x) => x.source)), new Set(["dribbble", "behance"]), "one from each site first");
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
  assert.deepEqual(awwwardsSlugs("a bakery website"), ["bakery"]);
  assert.deepEqual(awwwardsSlugs("coffee shop website"), ["coffee"]);
  assert.deepEqual(awwwardsSlugs("real estate agency website"), ["real-estate", "real"]);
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
  assert.deepEqual(asked, ["https://hoirqrkdgbmvpwutwuwj.supabase.co/storage/v1/object/public/preview-images/aube.jpg"]);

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

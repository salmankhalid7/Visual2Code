import assert from "node:assert/strict";
import test from "node:test";
import { clearPhotoCache, photoProvider, searchPhotos } from "../src/photos/photoSearch.js";
import { fillPlaceholderFiles } from "../src/photos/photoService.js";
import { mustCopy } from "../src/photos/photoCopies.js";

const HIT = {
  id: 42,
  largeImageURL: "https://pixabay.com/get/abc_1280.jpg",
  webformatURL: "https://pixabay.com/get/abc_640.jpg",
  imageWidth: 4000,
  imageHeight: 2667,
  tags: "tea, chai, cup",
  user: "Ana",
  pageURL: "https://pixabay.com/photos/tea-42/",
};

test("Pixabay photos are marked to be copied", async () => {
  assert.equal(photoProvider({ pixabayApiKey: "k", pexelsApiKey: "p" }), "pexels+pixabay");
  assert.equal(photoProvider({ pexelsApiKey: "p" }), "pexels");
  clearPhotoCache();
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(new URL(url));
    return new Response(JSON.stringify({ hits: [HIT] }), { status: 200 });
  };
  const photos = await searchPhotos("chai cup", { config: { pixabayApiKey: "k" }, fetchImpl, orientation: "portrait" });
  assert.equal(asked[0].hostname, "pixabay.com");
  assert.equal(asked[0].searchParams.get("orientation"), "vertical");
  assert.equal(asked[0].searchParams.get("image_type"), "photo");
  assert.equal(photos[0].source, "pixabay");
  assert.equal(photos[0].copy, true);
  assert.equal(photos[0].credit.license, "Pixabay Content License");
  clearPhotoCache();
});

test("only photo-service addresses are copied", () => {
  assert.equal(mustCopy("https://pixabay.com/get/abc_1280.jpg"), true);
  assert.equal(mustCopy("https://cdn.pixabay.com/photo/x.jpg"), true);
  assert.equal(mustCopy("https://images.unsplash.com/x"), false);
  assert.equal(mustCopy("http://pixabay.com/get/x.jpg"), false);
  assert.equal(mustCopy("https://evilpixabay.com/x.jpg"), false);
});

test("placeholders get the project's copy of a Pixabay photo, or stay when it can't be copied", async () => {
  const files = { "src/App.jsx": '<img src="https://placehold.co/600x400?text=Karak+chai" alt="Chai" />' };
  const photo = { id: "pixabay:42", source: "pixabay", base: HIT.largeImageURL, thumb: "", width: 1, height: 1, alt: "chai, tea", credit: { name: "Ana" }, copy: true };
  const search = async () => [photo];
  const copied = [];
  const done = await fillPlaceholderFiles(files, { search, copy: async (p, name) => { copied.push([p.url, name]); return "/assets/photo-karak-chai.jpg"; } });
  assert.equal(done.replaced, 1);
  assert.match(done.files["src/App.jsx"], /src="\/assets\/photo-karak-chai\.jpg"/);
  assert.deepEqual(copied, [[HIT.largeImageURL, "Karak chai"]]);

  const noCopier = await fillPlaceholderFiles(files, { search });
  assert.equal(noCopier.replaced, 0);
  assert.equal(noCopier.skipped.length, 1);

  const failing = await fillPlaceholderFiles(files, { search, copy: async () => { throw new Error("full"); } });
  assert.equal(failing.replaced, 0);
  assert.match(failing.files["src/App.jsx"], /placehold\.co/);
});

test("a stock photo about none of the search's words is never used", async () => {
  const { relevantPhotos, subjectWords } = await import("../src/photos/photoService.js");
  assert.deepEqual(subjectWords("cooks at the flat-top"), ["cooks"]);
  const girl = { id: "a", alt: "girl, portrait, model, woman" };
  const cook = { id: "b", alt: "cook, kitchen, grill, chef" };
  assert.deepEqual(relevantPhotos("cooks at the flat-top", [girl, cook]), [cook]);
  assert.deepEqual(relevantPhotos("cooks at the flat-top", [girl]), []);
  const burger = { id: "c", alt: "burger, cheese, fries" };
  assert.deepEqual(relevantPhotos("smash burger with melted cheese", [girl, burger]), [burger]);
});

test("photos must show the site's subject: no barber shop for a watch boutique, no woman in a dress for a dress watch", async () => {
  const { relevantPhotos, siteSubject, fillPlaceholderFiles } = await import("../src/photos/photoService.js");
  const barber = { id: "1", alt: "barber, shop, salon, interior" };
  const woman = { id: "2", alt: "woman, model, dress, gold" };
  const gull = { id: "3", alt: "gull, bird, sea, flying, dive" };
  const watch = { id: "4", alt: "watch, wrist, gold, luxury" };
  const queries = ["watchmaker bench with gold watch", "gold dress watch macro", "steel dive watch on wrist", "chronograph watch dial", "boutique salon interior"];
  assert.equal(siteSubject(queries), "watch");
  assert.equal(siteSubject(["croissant", "sourdough loaf", "baker at oven"]), null, "a varied page has no single subject");
  assert.deepEqual(relevantPhotos("gold dress watch macro", [woman, watch], { must: ["watch"] }), [watch]);
  assert.deepEqual(relevantPhotos("steel dive watch on wrist", [gull], { must: ["watch"] }), []);
  assert.deepEqual(relevantPhotos("watch boutique salon interior", [barber], { must: ["watch"] }), []);

  // The whole fill: the boutique placeholder asks for a watch boutique, never the barber.
  const files = { "index.html": queries.map((q, i) => `<img src="https://placehold.co/600x400?text=${encodeURIComponent(q)}" alt="${q}">`).join("\n") };
  const asked = [];
  const search = async (q) => { asked.push(q); return /watch/.test(q) ? [barber, woman, gull, { ...watch, id: `w${asked.length}` }] : [barber]; };
  const done = await fillPlaceholderFiles(files, { search });
  assert.ok(asked.includes("watch boutique salon interior"), "the subject is added to searches that lack it");
  assert.ok(!done.files["index.html"].includes("barber"), "no barber");
  assert.equal(done.replaced, 5);
});

test("restaurant photos: 'hand' is never the site's subject, props don't count, and every photo must look like food or dining", async () => {
  const { relevantPhotos, siteSubject, topicContext, fillPlaceholderFiles } = await import("../src/photos/photoService.js");
  assert.equal(siteSubject(["Hand pulled kulfi", "Hand pulled kulfi glasses", "Saffron biryani in handi", "Seekh kebabs", "Nihari bowl"]), null);
  const beer = { id: "b", alt: "seafood, beer, dining, glass, hand, dinner" };
  const kulfi = { id: "k", alt: "kulfi, dessert, indian, food, glass" };
  assert.deepEqual(relevantPhotos("Hand pulled kulfi glasses", [beer, kulfi]), [kulfi], "hand and glasses alone don't make a match");
  assert.ok(topicContext("fine dining restaurant").includes("food"));
  const sailboat = { id: "s", alt: "sailboat, boat, captain, sea" };
  const dinner = { id: "d", alt: "dinner, private, restaurant, waiter, serving" };
  const files = { "index.html": '<img src="https://placehold.co/800x600?text=Captain+serving+private+dinner" alt="Captain serving private dinner"><img src="https://placehold.co/800x600?text=Nihari+in+copper+bowl" alt="Nihari in copper bowl">' };
  const search = async (q) => (/captain/i.test(q) ? [sailboat, dinner] : /restaurant/.test(q) ? [{ id: "r", alt: "restaurant, dining, food, table" }] : []);
  const done = await fillPlaceholderFiles(files, { search, topic: "fine dining restaurant", copy: null });
  assert.match(done.files["index.html"], /^<img src="[^"]*"/);
  assert.equal(done.replaced, 2, "nothing found for nihari: a restaurant photo instead of an empty box");
  assert.ok(!done.credits.some((credit) => credit?.id === "s"));
});

test("no branded products (a Nivea tin for a night balm), and 'bottle' is never a site's subject", async () => {
  const { relevantPhotos, siteSubject } = await import("../src/photos/photoService.js");
  const nivea = { id: "n", alt: "nivea, cream, can, skin care, balm" };
  const balm = { id: "b", alt: "balm, cream, skin care, natural" };
  assert.deepEqual(relevantPhotos("sea buckthorn night balm cream", [nivea, balm]), [balm]);
  assert.deepEqual(relevantPhotos("nivea cream tin", [nivea]), [nivea], "unless the search names the brand");
  assert.equal(siteSubject(["rosehip serum glass bottle", "oat cleanser pump bottle", "three bottle skincare set", "face oil dropper"]), null);
});

test("interior studio photos: 'walnut' is the wood (not the site's subject, not the nut), and no cookies or pumpkins", async () => {
  const { relevantPhotos, siteSubject, topicContext } = await import("../src/photos/photoService.js");
  const queries = ["walnut kitchen cabinets", "carved walnut screen", "bedroom walnut headboard", "living room walnut interior", "multani tile bathroom"];
  assert.equal(siteSubject(queries), "walnut", "a word in most searches…");
  const context = topicContext("interior design studio");
  assert.ok(!context.some((want) => "walnut".startsWith(want)), "…but not what an interior studio is about, so not the subject");
  const cookies = { id: "c", alt: "cookies, walnuts, cinnamon sticks, wood, baking, homemade" };
  const pumpkin = { id: "p", alt: "halloween, pumpkin, carved, jack-o-lantern, decoration" };
  const screen = { id: "s", alt: "screen, carved, wood, walnut, interior, pattern" };
  assert.deepEqual(relevantPhotos("carved walnut wood detail", [cookies, pumpkin, screen]), [screen]);
  assert.deepEqual(relevantPhotos("walnut cookies", [cookies]), [cookies], "a bakery asking for them still gets them");
});

test("every library with a key is searched at once, and their photos take turns (best library first)", async () => {
  clearPhotoCache();
  const fetchImpl = async (url) => {
    const host = new URL(url).hostname;
    if (host === "api.unsplash.com") return Response.json({ results: [1, 2].map((n) => ({ id: `u${n}`, width: 10, height: 10, alt_description: "chai cup", urls: { raw: `https://images.unsplash.com/u${n}`, small: "s" }, user: { name: "U" }, links: {} })) });
    if (host === "api.pexels.com") return Response.json({ photos: [{ id: 1, width: 10, height: 10, alt: "chai cup", url: "https://www.pexels.com/photo/1", photographer: "P", src: { original: "https://images.pexels.com/1", medium: "m" } }] });
    if (host === "pixabay.com") return Response.json({ hits: [HIT] });
    throw new Error(host);
  };
  const config = { pixabayApiKey: "k", pexelsApiKey: "p", unsplashAccessKey: "u" };
  assert.equal(photoProvider(config), "unsplash+pexels+pixabay");
  const photos = await searchPhotos("chai cup", { config, fetchImpl });
  assert.deepEqual(photos.map((photo) => photo.source), ["unsplash", "pexels", "pixabay", "unsplash"]);
  clearPhotoCache();
  const oneDown = await searchPhotos("chai cup", { config, fetchImpl: async (url) => (new URL(url).hostname === "api.pexels.com" ? new Response("no", { status: 500 }) : fetchImpl(url)) });
  assert.deepEqual(oneDown.map((photo) => photo.source), ["unsplash", "pixabay", "unsplash"], "a library that fails is simply left out");
});

import test from "node:test";
import assert from "node:assert/strict";
import { findImages, replaceInFiles } from "../src/photos/photoService.js";
import { clearPhotoCache, describes, fallbackQueries, orientationOf, photoProvider, searchPhotos, sizedUrl } from "../src/photos/photoSearch.js";

const APP = `const team = [
  { name: "Head baker", image: "https://placehold.co/400x400?text=Head+baker" },
];
export default function App() {
  return (
    <main>
      <img src="https://placehold.co/1600x900?text=Fresh%20bread%20on%20the%20counter" alt="Bread" />
      <img src="https://placehold.co/600x400" alt="Our cosy cafe interior" />
      <img src="https://placehold.co/600x400" alt="Our cosy cafe interior" />
      <img src={\`https://placehold.co/\${w}x\${h}\`} />
      <img src="https://images.pexels.com/photos/1/a.jpeg?w=600" alt="Coffee" />
      <a href="https://example.com/menu">Menu</a>
      <img src="/assets/logo.png" />
    </main>
  );
}`;

test("finds placeholders with what they should show, and real photos", () => {
  const images = findImages({ "src/App.jsx": APP, "src/index.css": ".hero{background:url(https://picsum.photos/seed/x/1200/500)}", "package.json": "{}" });
  const byUrl = Object.fromEntries(images.map((i) => [i.url, i]));
  assert.deepEqual(images.map((i) => i.placeholder), [true, true, true, true, false], "placeholders first");
  assert.equal(byUrl["https://placehold.co/1600x900?text=Fresh%20bread%20on%20the%20counter"].query, "Fresh bread on the counter");
  assert.equal(byUrl["https://placehold.co/1600x900?text=Fresh%20bread%20on%20the%20counter"].width, 1600);
  assert.equal(byUrl["https://placehold.co/400x400?text=Head+baker"].query, "Head baker");
  const plain = byUrl["https://placehold.co/600x400"];
  assert.equal(plain.query, "Our cosy cafe interior", "no text: the alt text says what it shows");
  assert.equal(plain.count, 2);
  assert.deepEqual([plain.width, plain.height], [600, 400]);
  assert.deepEqual([byUrl["https://picsum.photos/seed/x/1200/500"].width, byUrl["https://picsum.photos/seed/x/1200/500"].height], [1200, 500]);
  assert.equal(byUrl["https://images.pexels.com/photos/1/a.jpeg?w=600"].placeholder, false);
  assert.ok(!images.some((i) => i.url.includes("example.com") || i.url.includes("${")));
});

test("replaces whole addresses only", () => {
  const files = { "src/App.jsx": `a="https://placehold.co/600x400" b="https://placehold.co/600x400?text=X" c='https://placehold.co/600x400'` };
  const { files: next, count } = replaceInFiles(files, "https://placehold.co/600x400", "https://images.pexels.com/p.jpg");
  assert.equal(count, 2);
  assert.equal(next["src/App.jsx"], `a="https://images.pexels.com/p.jpg" b="https://placehold.co/600x400?text=X" c='https://images.pexels.com/p.jpg'`);
});

test("photo services: Pexels or Unsplash with a key, else Openverse; sized addresses", async () => {
  assert.equal(photoProvider({}), "openverse");
  assert.equal(photoProvider({ unsplashAccessKey: "u" }), "unsplash");
  assert.equal(photoProvider({ pexelsApiKey: "p", unsplashAccessKey: "u" }), "unsplash+pexels");
  assert.equal(orientationOf(1600, 900), "landscape");
  assert.equal(orientationOf(400, 600), "portrait");
  assert.equal(orientationOf(400, 400), "square");

  clearPhotoCache();
  const calls = [];
  const reply = (body) => async (url, init) => { calls.push({ url: String(url), headers: init.headers }); return new Response(JSON.stringify(body), { status: 200 }); };
  const pexels = await searchPhotos("bread", { config: { pexelsApiKey: "pk" }, fetchImpl: reply({ photos: [{ id: 7, width: 4000, height: 3000, alt: "Bread", url: "https://www.pexels.com/photo/7", photographer: "Ana", src: { original: "https://images.pexels.com/photos/7/a.jpeg", medium: "https://images.pexels.com/photos/7/m.jpeg" } }] }) });
  assert.match(calls[0].url, /api\.pexels\.com\/v1\/search\?query=bread/);
  assert.equal(calls[0].headers.Authorization, "pk");
  assert.equal(sizedUrl(pexels[0], 600, 400), "https://images.pexels.com/photos/7/a.jpeg?auto=compress&cs=tinysrgb&fit=crop&w=600&h=400");
  assert.equal(pexels[0].credit.name, "Ana");

  const unsplash = await searchPhotos("bread", { orientation: "square", config: { unsplashAccessKey: "uk" }, fetchImpl: reply({ results: [{ id: "u1", width: 10, height: 10, alt_description: "bread", urls: { raw: "https://images.unsplash.com/photo-1?ixid=x", small: "s" }, user: { name: "Bo", links: { html: "https://unsplash.com/@bo" } }, links: { download_location: "https://api.unsplash.com/photos/u1/download" } }] }) });
  assert.match(calls[1].url, /orientation=squarish/);
  assert.equal(calls[1].headers.Authorization, "Client-ID uk");
  assert.equal(sizedUrl(unsplash[0], 800, 800), "https://images.unsplash.com/photo-1?ixid=x&auto=format&fit=crop&q=80&w=800&h=800");

  const openverse = await searchPhotos("bread", { config: {}, fetchImpl: reply({ results: [{ id: "o1", url: "https://live.staticflickr.com/1/b.jpg", thumbnail: "t", width: 1024, height: 768, title: "Bread", creator: "NFS", foreign_landing_url: "https://flickr.com/x", license: "cc0" }, { id: "o2", url: "http://insecure.example/x.jpg" }] }) });
  assert.match(calls[2].url, /api\.openverse\.org\/v1\/images\/\?q=bread&license=cc0%2Cpdm/);
  assert.equal(openverse.length, 1, "only https photos");
  assert.equal(sizedUrl(openverse[0], 600, 400), "https://live.staticflickr.com/1/b.jpg");

  const again = await searchPhotos("bread", { config: {}, fetchImpl: async () => { throw new Error("should be cached"); } });
  assert.equal(again.length, 1);
  assert.deepEqual(await searchPhotos("toast", { config: {}, fetchImpl: async () => new Response("no", { status: 500 }) }), [], "errors become no results");
  assert.deepEqual(await searchPhotos("   ", { config: {} }), []);
});

test("a long description that finds nothing is tried with its key words", async () => {
  assert.deepEqual(fallbackQueries("Fresh bread on the counter"), ["Fresh bread counter", "Fresh bread", "bread counter"]);
  assert.deepEqual(fallbackQueries("Bread"), []);
  assert.deepEqual(fallbackQueries("Head baker"), []);
  clearPhotoCache();
  const asked = [];
  const fetchImpl = async (url) => {
    const q = new URL(url).searchParams.get("q");
    asked.push(q);
    return new Response(JSON.stringify({ results: q === "Fresh bread" ? [{ id: "x", url: "https://live.staticflickr.com/x.jpg", license: "cc0", title: "Fresh breads", tags: [{ name: "bakery" }] }] : [] }), { status: 200 });
  };
  const found = await searchPhotos("Fresh bread on the counter", { config: {}, fetchImpl });
  assert.equal(found.length, 1);
  assert.deepEqual(asked, ["Fresh bread on the counter", "Fresh bread counter", "Fresh bread"]);
});

test("free photos must mention what was searched for", () => {
  const viking = { title: "Viking warrior at Karak castle", tags: [{ name: "costume" }] };
  const chai = { title: "Masala chai in clay cups", tags: [{ name: "tea" }] };
  assert.equal(describes(viking, "karak chai"), false);
  assert.equal(describes(chai, "chai clay cup"), true);
  assert.equal(describes(chai, "chai"), true);
  assert.equal(describes({ title: "" }, "the"), false);
});

test("after Openverse says too many requests, it isn't asked again for a while", async () => {
  clearPhotoCache();
  let asked = 0;
  const fetchImpl = async () => { asked += 1; return new Response("{}", { status: 429 }); };
  assert.deepEqual(await searchPhotos("Fresh bread on the counter", { config: {}, fetchImpl }), []);
  const afterFirst = asked;
  assert.deepEqual(await searchPhotos("Cafe interior wooden tables", { config: {}, fetchImpl }), []);
  assert.equal(asked, afterFirst, "no more requests while resting");
  clearPhotoCache();
});

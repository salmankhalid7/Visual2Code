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

test("Pixabay comes first when its key is set, and its photos are marked to be copied", async () => {
  assert.equal(photoProvider({ pixabayApiKey: "k", pexelsApiKey: "p" }), "pixabay");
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

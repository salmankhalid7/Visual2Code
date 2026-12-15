import test from "node:test";
import assert from "node:assert/strict";
import { readVisit, statsScript, visitorHash } from "../src/stats/statsService.js";

const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140 Safari/537.36";

test("page views are checked; bots and junk are ignored", () => {
  assert.deepEqual(readVisit(JSON.stringify({ p: "/menu?x=1#top", r: "https://www.google.com/search?q=bakery", h: "bloom.example", w: 390, l: "ur-PK" }), { userAgent: UA }),
    { path: "/menu", referrer: "google.com", device: "mobile", language: "ur" });
  assert.equal(readVisit({ p: "/", r: "https://bloom.example/about", h: "bloom.example", w: 1440 }, { userAgent: UA }).referrer, null, "moving within the site isn't a source");
  assert.equal(readVisit({ p: "/", w: 900 }, { userAgent: UA }).device, "tablet");
  assert.equal(readVisit({ p: "/" }, { userAgent: "Googlebot/2.1" }), null);
  assert.equal(readVisit({ p: "/" }, { userAgent: "" }), null);
  assert.equal(readVisit("not json", { userAgent: UA }), null);
  assert.equal(readVisit({ p: "https://evil.example/" }, { userAgent: UA }), null);
});

test("a visitor id is the same all day and different the next day; nothing personal in it", () => {
  const a = visitorHash({ projectId: "p", ip: "1.2.3.4", userAgent: UA, day: "2026-12-15" });
  assert.equal(a, visitorHash({ projectId: "p", ip: "1.2.3.4", userAgent: UA, day: "2026-12-15" }));
  assert.notEqual(a, visitorHash({ projectId: "p", ip: "1.2.3.4", userAgent: UA, day: "2026-12-16" }));
  assert.notEqual(a, visitorHash({ projectId: "q", ip: "1.2.3.4", userAgent: UA, day: "2026-12-15" }), "not linkable across sites");
  assert.doesNotMatch(a, /1\.2\.3\.4/);
  assert.equal(a.length, 24);
});

test("the page script reports to the stats address and is safe to inline", () => {
  const script = statsScript("https://api.example/stats/TOKEN</script>");
  assert.match(script, /^<script>\(function\(\)\{/);
  assert.match(script, /https:\/\/api\.example\/stats\/TOKEN\\u003c\/script>/);
  assert.equal(script.match(/<\/script>/g).length, 1);
  assert.match(script, /doNotTrack/);
  assert.match(script, /sendBeacon/);
});

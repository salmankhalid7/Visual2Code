import test from "node:test";
import assert from "node:assert/strict";
import { BUSINESS_KINDS, businessOptions, businessPrompt, readBusiness } from "../src/projects/businessSite.js";

test("the business details are checked and tidied", () => {
  assert.throws(() => readBusiness({}), /name/);
  const b = readBusiness({ name: "  Bloom   Bakery ", kind: "restaurant", style: "elegant", location: "Lahore", whatsapp: "+92 300 1234567", pages: ["Menu", "Menu", "  ", "About"] });
  assert.equal(b.name, "Bloom Bakery");
  assert.equal(b.kind.id, "restaurant");
  assert.equal(b.style, "elegant");
  assert.deepEqual(b.pages, ["Home", "Menu", "About"], "Home is always there, no duplicates");
  const fallback = readBusiness({ name: "X", kind: "spaceship", style: "weird" });
  assert.equal(fallback.kind.id, "other");
  assert.equal(fallback.style, "modern");
  assert.deepEqual(readBusiness({ name: "X", kind: "salon" }).pages, ["Home", "Services", "About", "Contact"]);
  assert.throws(() => readBusiness({ name: "X", whatsapp: "call me" }), /WhatsApp/);
});

test("the prompt asks for a full site with a working form, map and WhatsApp", () => {
  const b = readBusiness({ name: "Bloom Bakery", kind: "restaurant", location: "Lahore", address: "12 Mall Road, Lahore", hours: "Mon-Sat 8-20", whatsapp: "+92 300 1234567", about: "Sourdough since 1999", language: "Urdu" });
  const prompt = businessPrompt(b, "https://api.example/forms/TOKEN");
  assert.match(prompt, /Name: Bloom Bakery/);
  assert.match(prompt, /Sourdough since 1999/);
  assert.match(prompt, /Pages: Home, Menu, About, Contact/);
  assert.match(prompt, /fetch\("https:\/\/api\.example\/forms\/TOKEN"/);
  assert.match(prompt, /maps\?q=12%20Mall%20Road%2C%20Lahore&output=embed/);
  assert.match(prompt, /wa\.me\/923001234567/);
  assert.match(prompt, /whole site in Urdu/);
  assert.match(prompt, /preferred date/);
  assert.doesNotMatch(businessPrompt(readBusiness({ name: "Plain" }), "x"), /wa\.me|maps\?q=/);
  assert.equal(businessOptions().kinds.length, BUSINESS_KINDS.length);
});

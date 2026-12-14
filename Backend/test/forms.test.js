import test from "node:test";
import assert from "node:assert/strict";
import { readSubmission } from "../src/forms/formService.js";
import { BLOCKS, listBlocks } from "../src/forms/blocks.js";

test("a form post's fields are read, tidied and limited", () => {
  const sent = readSubmission({ form: "Booking", page: "https://bloom.example/contact", fields: { name: " Ana ", "e-mail!": "ana@example.com", empty: "  ", nested: { a: 1 }, _hp: "" } });
  assert.deepEqual(sent, { form: "booking", fields: { name: "Ana", "e-mail": "ana@example.com" }, page: "https://bloom.example/contact", spam: false });
  // A plain HTML form (urlencoded): the fields are the body itself.
  assert.deepEqual(readSubmission({ name: "Bo", message: "Hi" }).fields, { name: "Bo", message: "Hi" });
  assert.equal(readSubmission({ name: "Bo", message: "x".repeat(5000) }).fields.message.length, 2000);
  assert.equal(Object.keys(readSubmission({ fields: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`f${i}`, "v"])) }).fields).length, 20);
  assert.equal(readSubmission({ form: "<script>", page: "javascript:alert(1)", fields: { a: "b" } }).form, "contact");
  assert.equal(readSubmission({ form: "x", page: "javascript:alert(1)", fields: { a: "b" } }).page, null);
  // Bots fill in the hidden field.
  assert.equal(readSubmission({ fields: { name: "Bot", _hp: "http://spam" } }).spam, true);
  assert.throws(() => readSubmission({ fields: { _hp: "" } }), /empty/);
  assert.throws(() => readSubmission(null), /fields/);
});

test("blocks: each has a name and its form ones send to the endpoint", () => {
  assert.ok(listBlocks().length >= 7);
  for (const block of BLOCKS) {
    const options = Object.fromEntries(block.fields.map((f) => [f.id, f.id === "phone" ? "+92 300 1234567" : f.id === "address" ? "12 Mall Road, Lahore" : ""]));
    const prompt = block.prompt(options, "https://api.example/forms/TOKEN");
    assert.ok(prompt.length > 80, block.id);
    if (block.form) assert.match(prompt, /fetch\("https:\/\/api\.example\/forms\/TOKEN"/, block.id);
    if (block.form) assert.match(prompt, new RegExp(`form: "${block.form}"`), block.id);
  }
  const whatsapp = BLOCKS.find((b) => b.id === "whatsapp");
  assert.match(whatsapp.prompt({ phone: "+92 300 1234567", message: "Hi there" }), /https:\/\/wa\.me\/923001234567\?text=Hi%20there/);
  assert.match(whatsapp.validate({ phone: "123" }), /country code/);
  const map = BLOCKS.find((b) => b.id === "map");
  assert.match(map.prompt({ address: "12 Mall Road, Lahore", hours: "" }), /maps\?q=12%20Mall%20Road%2C%20Lahore&output=embed/);
});

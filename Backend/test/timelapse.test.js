import test from "node:test";
import assert from "node:assert/strict";
import { captionOf } from "../src/timelapse/timelapseService.js";

test("time-lapse captions: the label, else the request, else what kind of version", () => {
  assert.equal(captionOf({ number: 4, source: "CHAT_EDIT", prompt: "make it blue", meta: { label: "Applied the brand kit" } }), "Applied the brand kit");
  assert.equal(captionOf({ number: 2, source: "CHAT_EDIT", prompt: "  make the\nheader sticky ", meta: {} }), "make the header sticky");
  assert.equal(captionOf({ number: 3, source: "CHAT_EDIT", prompt: "x".repeat(200), meta: {} }).length, 118);
  assert.equal(captionOf({ number: 1, source: "GENERATION", prompt: null, meta: {} }), "First version");
  assert.equal(captionOf({ number: 5, source: "ROLLBACK", prompt: null, meta: {} }), "Went back to an earlier version");
});

import test from "node:test";
import assert from "node:assert/strict";
import { describeFrame, figmaTextNote, frameText, parseFigmaUrl, pickFrames } from "../src/figma/figmaDesign.js";

test("Figma links: design, file and proto links, with or without a frame", () => {
  assert.deepEqual(parseFigmaUrl("https://www.figma.com/design/AbCdEf1234567890/My-Site?node-id=12-34&t=x"), { fileKey: "AbCdEf1234567890", nodeId: "12:34" });
  assert.deepEqual(parseFigmaUrl("https://figma.com/file/AbCdEf1234567890/Old"), { fileKey: "AbCdEf1234567890", nodeId: null });
  assert.equal(parseFigmaUrl("https://www.figma.com/proto/AbCdEf1234567890/x?node-id=1%3A2").nodeId, "1:2");
  assert.throws(() => parseFigmaUrl("https://example.com/design/AbCdEf1234567890"), /isn't a Figma link/);
  assert.throws(() => parseFigmaUrl("https://www.figma.com/community/plugin/1"), /doesn't point/);
  assert.throws(() => parseFigmaUrl("not a link"), /Paste the link/);
});

const box = (x, y, width, height) => ({ x, y, width, height });
export const FRAME = {
  id: "1:2", type: "FRAME", name: "Home", absoluteBoundingBox: box(0, 0, 1440, 2000),
  fills: [{ type: "SOLID", color: { r: 1, g: 1, b: 1, a: 1 } }],
  children: [
    { id: "1:3", type: "TEXT", characters: "Fresh  bread\ndaily", style: { fontFamily: "Playfair Display", fontSize: 56, fontWeight: 700 }, fills: [{ type: "SOLID", color: { r: 0.11, g: 0.2, b: 0.34, a: 1 } }], absoluteBoundingBox: box(0, 0, 600, 80) },
    { id: "1:4", type: "RECTANGLE", absoluteBoundingBox: box(0, 100, 200, 50), fills: [{ type: "SOLID", color: { r: 0.9, g: 0.22, b: 0.27, a: 1 } }] },
    { id: "1:5", type: "TEXT", characters: "Order now", style: { fontFamily: "Inter", fontSize: 16, fontWeight: 600 }, fills: [{ type: "SOLID", color: { r: 1, g: 1, b: 1, a: 1 } }], absoluteBoundingBox: box(0, 100, 200, 50) },
    { id: "1:6", type: "TEXT", visible: false, characters: "Hidden", style: { fontFamily: "Inter", fontSize: 16 }, absoluteBoundingBox: box(0, 0, 1, 1) },
  ],
};

test("a frame's words, colours and fonts are read for the AI", () => {
  const frame = describeFrame(FRAME);
  assert.equal(frame.viewport, "desktop");
  assert.deepEqual(frame.texts, ["# Fresh bread daily", "Order now"]);
  assert.equal(frame.colors[0], "#ffffff");
  assert.ok(frame.colors.includes("#e63845"));
  assert.ok(frame.colors.includes("#1c3357"));
  assert.deepEqual(frame.fonts.map((f) => f.family), ["Playfair Display", "Inter"]);
  const text = frameText("Bakery", frame);
  assert.match(text, /frame "Home" \(1440×2000px, a desktop layout\)/);
  assert.match(text, /"Playfair Display" \(sizes 56px, weights 700\)/);
  assert.match(figmaTextNote([{ text }]), /word for word/);
  assert.equal(figmaTextNote([]), null);
  assert.equal(describeFrame(FRAME, { maxText: 10 }).truncated, true);
});

test("without a frame in the link, the first page's frames are taken, widest first", () => {
  const doc = { children: [
    { type: "CANVAS", children: [] },
    { type: "CANVAS", children: [
      { id: "2:1", type: "FRAME", name: "Phone", absoluteBoundingBox: box(0, 0, 390, 800) },
      { id: "2:2", type: "FRAME", name: "Desktop", absoluteBoundingBox: box(500, 0, 1440, 900) },
      { id: "2:3", type: "TEXT", name: "Note", absoluteBoundingBox: box(0, 0, 10, 10) },
    ] },
  ] };
  assert.deepEqual(pickFrames(doc).map((f) => f.name), ["Desktop", "Phone"]);
  assert.deepEqual(pickFrames({ children: [] }), []);
});

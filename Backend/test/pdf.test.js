import test from "node:test";
import assert from "node:assert/strict";
import { PdfError, pdfTextNote, renderPdf } from "../src/assets/pdfPages.js";
import { findBrowser, launchBrowser } from "../src/generation/renderPreview.js";
import { runGeneration } from "../src/generation/pipeline.js";
import { createMockProvider } from "../src/ai/providers/mock.js";
import { STACKS } from "../src/stacks/index.js";
import { referencePictureCount } from "../src/assets/assetStore.js";

const browser = findBrowser();

/** A real PDF of `pages` pages, printed by Chromium. */
async function samplePdf(pages) {
  const instance = await launchBrowser(browser);
  try {
    const page = await instance.newPage();
    const body = Array.from({ length: pages }, (_, i) => `<section style="${i ? "break-before:page" : ""}"><h1>Bloom Bakery page ${i + 1}</h1><p>Sourdough loaf £4.50</p></section>`).join("");
    await page.setContent(`<!doctype html><html><body>${body}</body></html>`);
    return await page.pdf({ format: "A4" });
  } finally {
    await instance.close();
  }
}

test("the AI gets a PDF's text with a note on which pages it sees", () => {
  assert.equal(pdfTextNote([]), null);
  assert.equal(pdfTextNote([{ name: "x.pdf", pageCount: 1, shownPages: 1, text: "" }]), null);
  const note = pdfTextNote([{ name: "menu.pdf", pageCount: 12, shownPages: 8, text: "[Page 1]\nSourdough £4.50" }]);
  assert.match(note, /^Text from the PDF "menu.pdf" \(12 pages; pictures of the first 8 are among the reference images\)/);
  assert.match(note, /word for word/);
  assert.match(note, /Sourdough £4.50$/);
  assert.equal(referencePictureCount({ kind: "REFERENCE_PDF", details: { pages: [{}, {}, {}] } }), 3);
  assert.equal(referencePictureCount({ kind: "REFERENCE_IMAGE", details: {} }), 1);
});

test("PDF pages become pictures and their text is read out", { skip: !browser && "no Chromium installed" }, async () => {
  const result = await renderPdf(await samplePdf(3), { executablePath: browser, maxPages: 2, width: 800 });
  assert.equal(result.pageCount, 3);
  assert.deepEqual(result.pages.map((p) => p.number), [1, 2], "only the first maxPages are pictured");
  assert.equal(result.pages[0].width, 800);
  assert.ok(result.pages[0].height > 1000, "A4 keeps its shape");
  assert.deepEqual([...result.pages[0].jpeg.subarray(0, 3)], [0xff, 0xd8, 0xff], "a JPEG");
  assert.match(result.text, /\[Page 1\]\nBloom Bakery page 1\s*\nSourdough loaf £4.50/);
  assert.match(result.text, /\[Page 3\]\nBloom Bakery page 3/, "text comes from every page, pictured or not");
});

test("broken PDFs are refused with a clear message", { skip: !browser && "no Chromium installed" }, async () => {
  await assert.rejects(renderPdf(Buffer.from("%PDF-1.7\nthis is not really a pdf"), { executablePath: browser }), (error) => error instanceof PdfError && /couldn't be read/.test(error.message));
});

test("a generation gets the PDF's pages as pictures and its text before the instructions", async () => {
  const requests = [];
  const provider = createMockProvider();
  const generate = provider.generate;
  provider.generate = (request) => {
    requests.push(request);
    return generate(request);
  };
  const images = [{ mimeType: "image/jpeg", label: "PDF page 1", base64: "AA==" }, { mimeType: "image/jpeg", label: "PDF page 2", base64: "AA==" }];
  const documents = [{ name: "menu.pdf", pageCount: 2, shownPages: 2, text: "[Page 1]\nSourdough £4.50" }];
  const result = await runGeneration({ provider, stack: STACKS.react, base: null, images, documents, prompt: "" });
  const content = requests[0].content;
  assert.deepEqual(content.filter((part) => part.type === "text").slice(0, 2).map((part) => part.text), ["Reference image 1 (PDF page 1):", "Reference image 2 (PDF page 2):"]);
  assert.match(content.at(-2).text, /^Text from the PDF "menu.pdf"/);
  assert.match(content.at(-1).text, /^Instructions from the user:/);
  assert.match(result.files["src/components/Hero.jsx"], /Built from 2 reference images/);
});

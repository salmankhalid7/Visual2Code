import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { launchBrowser } from "../generation/renderPreview.js";

/**
 * A PDF as reference material: each page becomes a picture (so any AI that
 * reads images can see the design) and its text is read out (so menus,
 * prices and copy arrive word for word). Uses pdf.js inside the same
 * locked-down headless Chromium as the previews: the PDF is untrusted, so
 * it is parsed in a sandboxed browser with no network (every request is
 * refused) and with pdf.js's eval-based font code turned off.
 */

const require = createRequire(import.meta.url);
const PDFJS = require.resolve("pdfjs-dist/build/pdf.min.mjs");
const PDFJS_WORKER = require.resolve("pdfjs-dist/build/pdf.worker.min.mjs");

export const MAX_PDF_TEXT_CHARS = 30_000;
const MAX_TEXT_PAGES = 50;

export class PdfError extends Error {}

let sources;
async function pdfjsSources() {
  sources ??= Promise.all([readFile(PDFJS, "utf8"), readFile(PDFJS_WORKER, "utf8")]);
  return sources;
}

/**
 * Renders the first `maxPages` pages as JPEGs about `width` pixels wide
 * (a tall page is scaled down to at most `maxHeight`), and reads the text
 * of the first 50 pages. Returns
 *   { pageCount, pages: [{ number, width, height, jpeg: Buffer }], text }
 * Throws PdfError with a message for the user when the file can't be read.
 */
export async function renderPdf(buffer, { executablePath, maxPages = 8, width = 1280, maxHeight = 4000, timeoutMs = 60_000 }) {
  const [lib, worker] = await pdfjsSources();
  const browser = await launchBrowser(executablePath);
  try {
    const context = await browser.newContext({ serviceWorkers: "block", javaScriptEnabled: true });
    await context.route("**/*", (route) => {
      const url = route.request().url();
      return url.startsWith("data:") || url.startsWith("blob:") || url === "about:blank" ? route.continue() : route.abort("blockedbyclient");
    });
    const page = await context.newPage();
    page.setDefaultTimeout(timeoutMs);
    await page.setContent("<!doctype html><html><body></body></html>");
    const result = await page.evaluate(async ({ lib, worker, pdf, maxPages, width, maxHeight, maxTextPages }) => {
      const blobUrl = (code) => URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
      const pdfjs = await import(blobUrl(lib));
      pdfjs.GlobalWorkerOptions.workerSrc = blobUrl(worker);
      const data = Uint8Array.from(atob(pdf), (c) => c.charCodeAt(0));
      let doc;
      try {
        doc = await pdfjs.getDocument({ data, isEvalSupported: false, enableXfa: false, stopAtErrors: false }).promise;
      } catch (error) {
        return { error: error?.name === "PasswordException" ? "password" : String(error?.message ?? error) };
      }
      const pages = [];
      const text = [];
      for (let number = 1; number <= Math.min(doc.numPages, Math.max(maxPages, maxTextPages)); number += 1) {
        const pdfPage = await doc.getPage(number);
        if (number <= maxTextPages) {
          const content = await pdfPage.getTextContent();
          const words = content.items.map((item) => `${item.str ?? ""}${item.hasEOL ? "\n" : " "}`).join("").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
          if (words) text.push({ page: number, text: words });
        }
        if (number <= maxPages) {
          const base = pdfPage.getViewport({ scale: 1 });
          let scale = Math.min(width / base.width, 4);
          if (base.height * scale > maxHeight) scale = maxHeight / base.height;
          const viewport = pdfPage.getViewport({ scale });
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.floor(viewport.width));
          canvas.height = Math.max(1, Math.floor(viewport.height));
          const ctx = canvas.getContext("2d");
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await pdfPage.render({ canvasContext: ctx, canvas, viewport }).promise;
          pages.push({ number, width: canvas.width, height: canvas.height, jpeg: canvas.toDataURL("image/jpeg", 0.85).split(",")[1] });
        }
        pdfPage.cleanup();
      }
      return { pageCount: doc.numPages, pages, text };
    }, { lib, worker, pdf: buffer.toString("base64"), maxPages, width, maxHeight, maxTextPages: MAX_TEXT_PAGES });

    if (result.error === "password") throw new PdfError("Password-protected PDFs aren't supported. Save a copy without a password and upload that.");
    if (result.error) throw new PdfError("This PDF couldn't be read. Try exporting it again, or upload screenshots of its pages instead.");
    if (result.pageCount === 0 || result.pages.length === 0) throw new PdfError("This PDF has no pages.");

    let budget = MAX_PDF_TEXT_CHARS;
    const textParts = [];
    for (const { page: number, text } of result.text) {
      if (budget <= 0) break;
      const part = text.slice(0, budget);
      budget -= part.length;
      textParts.push(`[Page ${number}]\n${part}`);
    }
    return {
      pageCount: result.pageCount,
      pages: result.pages.map((p) => ({ number: p.number, width: p.width, height: p.height, jpeg: Buffer.from(p.jpeg, "base64") })),
      text: textParts.join("\n\n"),
    };
  } finally {
    await browser.close();
  }
}

/**
 * The note the AI gets with a PDF's text, or null without any. The page
 * pictures are sent as reference images.
 */
export function pdfTextNote(documents) {
  const withText = documents.filter((doc) => doc.text);
  if (withText.length === 0) return null;
  return withText.map((doc) => `Text from the PDF "${doc.name}" (${doc.pageCount} page${doc.pageCount === 1 ? "" : "s"}${doc.shownPages < doc.pageCount ? `; pictures of the first ${doc.shownPages} are among the reference images` : "; its pages are among the reference images"}). Use this text word for word for the page's content where it fits:\n\n${doc.text}`).join("\n\n");
}

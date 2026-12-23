import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";
import {
  addFontsToPage,
  assetReferenceProblems,
  assetsPromptText,
  fontDetails,
  fontFaceCss,
  imageSize,
  siteFileName,
  sniffSiteFile,
  svgProblem,
} from "../src/assets/siteAssets.js";
import { runGeneration } from "../src/generation/pipeline.js";
import { createMockProvider } from "../src/ai/providers/mock.js";
import { STACKS } from "../src/stacks/index.js";
import { findBrowser, withRenderedProject } from "../src/generation/renderPreview.js";

/** A real, tiny PNG of the given size (one colour). */
function png(width, height) {
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x40)]);
  const pixels = deflateSync(Buffer.concat(Array.from({ length: height }, () => row)));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", pixels), chunk("IEND", Buffer.alloc(0))]);
}

const logo = { kind: "IMAGE", fileName: "logo.png", mimeType: "image/png", label: "Company logo", details: { width: 120, height: 40 } };
const font = { kind: "FONT", fileName: "brand-sans-bold.woff2", mimeType: "font/woff2", label: "Brand Sans", details: { weight: 700, style: "normal" } };
const menu = { kind: "FILE", fileName: "menu.pdf", mimeType: "application/pdf", label: "Our menu", details: {} };

test("file types come from the bytes, with sizes and font details", () => {
  assert.deepEqual(sniffSiteFile(png(3, 2)), { kind: "IMAGE", mimeType: "image/png", ext: "png" });
  assert.deepEqual(imageSize(png(120, 40), "image/png"), { width: 120, height: 40 });
  assert.equal(sniffSiteFile(Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 12"></svg>')).mimeType, "image/svg+xml");
  assert.deepEqual(imageSize(Buffer.from('<svg viewBox="0 0 24 12"></svg>'), "image/svg+xml"), { width: 24, height: 12 });
  assert.equal(sniffSiteFile(Buffer.from("wOF2\0\0\0\0")).kind, "FONT");
  assert.equal(sniffSiteFile(Buffer.from("%PDF-1.7\n")).mimeType, "application/pdf");
  assert.equal(sniffSiteFile(Buffer.from("<html><script>alert(1)</script>")), null);
  assert.equal(sniffSiteFile(Buffer.from("MZ\x90\0 an exe")), null);

  assert.match(svgProblem(Buffer.from('<svg><script>alert(1)</script></svg>')), /scripts/);
  assert.match(svgProblem(Buffer.from('<svg onload="alert(1)"></svg>')), /event handlers/);
  assert.match(svgProblem(Buffer.from('<svg><a href="javascript:alert(1)">x</a></svg>')), /javascript/);
  assert.equal(svgProblem(Buffer.from('<svg viewBox="0 0 1 1"><path d="M0 0h1v1z"/></svg>')), null);

  assert.deepEqual(fontDetails("Inter-SemiBoldItalic.woff2"), { family: "Inter", weight: 600, style: "italic" });
  assert.deepEqual(fontDetails("PlayfairDisplay-Regular.ttf"), { family: "Playfair Display", weight: 400, style: "normal" });
  assert.deepEqual(fontDetails("brand_sans_bold.otf"), { family: "brand sans", weight: 700, style: "normal" });

  assert.equal(siteFileName("My Logo (final).PNG", "png"), "my-logo-final.png");
  assert.equal(siteFileName("Café menu.pdf", "pdf"), "cafe-menu.pdf");
  assert.equal(siteFileName("logo.png", "png", new Set(["logo.png", "logo-2.png"])), "logo-3.png");
  assert.equal(siteFileName("../../etc/passwd", "png"), "etc-passwd.png");
  assert.equal(siteFileName(null, "svg"), "file.svg");
});

test("fonts get @font-face rules; pages link to them", () => {
  const css = fontFaceCss([logo, font]);
  assert.match(css, /font-family: "Brand Sans"; src: url\("\/assets\/brand-sans-bold.woff2"\) format\("woff2"\); font-weight: 700/);
  assert.equal(fontFaceCss([logo]), "");
  assert.equal(fontFaceCss([{ ...font, label: 'Evil"; } body { x: "' }]).includes('Evil"'), false, "quotes can't break out");
  assert.match(addFontsToPage("<html><head></head></html>", [font], { inline: false }), /<link rel="stylesheet" href="\/assets\/fonts.css" \/>\n<\/head>/);
  assert.match(addFontsToPage("<head></head>", [font], { inline: true }), /<style data-v2c-fonts>@font-face/);
  assert.equal(addFontsToPage("<head></head>", [logo], { inline: true }), "<head></head>");
});

test("the AI is told about the files; code using missing ones is a problem to fix", () => {
  assert.equal(assetsPromptText([]), null);
  const note = assetsPromptText([logo, font, menu]);
  assert.match(note, /\/assets\/logo.png \(120×40\) – Company logo/);
  assert.match(note, /font-family: "Brand Sans" \(weight 700\)/);
  assert.match(note, /\/assets\/menu.pdf \(application\/pdf\) – Our menu/);

  const files = {
    "src/App.jsx": 'const a = "/assets/logo.png"; const b = "/assets/missing.jpg"; import x from "./assets/local.svg";',
    "src/index.css": ".hero { background: url(/assets/hero.webp); }",
    "public/robots.txt": "/assets/whatever.png",
  };
  const problems = assetReferenceProblems(files, [logo]);
  assert.deepEqual(problems.map((p) => [p.file, p.message.split(" ")[0]]), [["src/App.jsx", "/assets/missing.jpg"], ["src/index.css", "/assets/hero.webp"]]);
  assert.match(problems[0].message, /Use one of the uploaded files \(\/assets\/logo.png\)/);
  assert.match(assetReferenceProblems(files, [])[0].message, /no files were uploaded/);
});

test("generation uses the uploaded files in every stack", async () => {
  for (const id of ["react", "html", "vue", "angular"]) {
    const requests = [];
    const provider = createMockProvider();
    const generate = provider.generate;
    provider.generate = (request) => {
      requests.push(request);
      return generate(request);
    };
    const result = await runGeneration({ provider, stack: STACKS[id], base: null, images: [], prompt: "a bakery website", assets: [logo, font] });
    assert.equal(result.pipeline.repairs, 0, id);
    const code = Object.values(result.files).join("\n");
    assert.match(code, /src="\/assets\/logo.png" alt="Company logo" width="120" height="40"/, id);
    assert.match(code, /Brand Sans/, id);
    const texts = requests[0].content.filter((part) => part.type === "text").map((part) => part.text);
    assert.match(texts.at(-2), /^The user uploaded these files/, `${id}: the note comes just before the instructions`);
  }
});

test("a deleted file is repaired away in the next edit", async () => {
  let calls = 0;
  const provider = {
    name: "fake",
    model: "fake",
    async generate({ content }) {
      calls += 1;
      const last = content.at(-1).text;
      const text = calls === 1
        ? '<file path="src/App.jsx">\nexport default function App() { return <img src="/assets/old-logo.png" alt="Logo" />; }\n</file>'
        : (assert.match(last, /\/assets\/old-logo.png doesn't exist/), '<file path="src/App.jsx">\nexport default function App() { return <img src="https://placehold.co/120x40" alt="Logo" />; }\n</file>');
      return { text, model: "fake", truncated: false, usage: {} };
    },
  };
  const result = await runGeneration({ provider, stack: STACKS.react, base: null, images: [], prompt: "x", assets: [] });
  assert.equal(result.pipeline.repairs, 1);
  assert.match(result.files["src/App.jsx"], /placehold.co/);
});

test("the server's renderer serves /assets/ files and loads uploaded fonts", { skip: !findBrowser() && "no Chromium installed" }, async () => {
  const fontPath = ["/usr/share/fonts/truetype/ubuntu/Ubuntu-Th.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"].find(existsSync);
  const assets = [{ ...logo, buffer: png(120, 40) }];
  if (fontPath) assets.push({ kind: "FONT", fileName: "brand.ttf", mimeType: "font/ttf", label: "Brand Sans", details: { weight: 400, style: "normal" }, buffer: readFileSync(fontPath) });
  for (const id of ["react", "html", "vue", "angular"]) {
    const stack = STACKS[id];
    const result = await runGeneration({ provider: createMockProvider(), stack, base: null, images: [], prompt: "a bakery website", assets });
    const { results, runtimeErrors, blockedHosts } = await withRenderedProject(
      result.files,
      { executablePath: findBrowser(), widths: [{ label: "page", width: 1024 }], html: await stack.previewPage(result.files), assets },
      (page) => page.evaluate(async () => {
        const img = document.querySelector('img[src="/assets/logo.png"]');
        await img?.decode().catch(() => {});
        await document.fonts.ready;
        return { width: img?.naturalWidth ?? 0, font: document.fonts.check('16px "Brand Sans"') && [...document.fonts].some((f) => f.family.includes("Brand Sans") && f.status === "loaded") };
      }),
    );
    assert.equal(results[0].width, 120, `${id}: the image loads`);
    if (fontPath) assert.equal(results[0].font, true, `${id}: the font loads`);
    assert.deepEqual(runtimeErrors, [], id);
    assert.deepEqual(blockedHosts, [], id);
  }
});

test("a saved photo whose file came back empty (a crash while saving) is downloaded again, under the same name", async () => {
  const { copyPhotoToProject } = await import("../src/photos/photoCopies.js");
  const { prisma } = await import("../src/prisma.js");
  const { saveFile, deleteStoredFile } = await import("../src/storage/assetStorage.js");
  const real = prisma.asset;
  const empty = await saveFile({ projectId: "test-empty-photo", buffer: Buffer.alloc(0), ext: "jpg" });
  const rows = [{ id: "old", projectId: "p", kind: "IMAGE", fileName: "photo-woman-applying-serum.jpg", storageKey: empty.storageKey, sizeBytes: 5000, details: { photoId: "px:1" } }];
  const deleted = [];
  const created = [];
  prisma.asset = {
    findFirst: async () => rows[0] ?? null,
    delete: async ({ where }) => { deleted.push(where.id); rows.length = 0; },
    count: async () => 1,
    aggregate: async () => ({ _sum: { sizeBytes: 0 } }),
    findMany: async () => [],
    create: async ({ data }) => { created.push(data); return { id: "new", ...data }; },
  };
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]), Buffer.alloc(64)]);
  try {
    const result = await copyPhotoToProject({ projectId: "test-empty-photo", photo: { id: "px:1", url: "https://pixabay.com/get/x.jpg" }, name: "x", fetchImpl: async () => new Response(png, { status: 200 }) });
    assert.deepEqual(deleted, ["old"]);
    assert.equal(created[0].fileName, "photo-woman-applying-serum.png", "same name, so the pages that use it show the new copy");
    assert.match(result.url, /photo-woman-applying-serum/);
  } finally {
    prisma.asset = real;
    await deleteStoredFile(empty.storageKey).catch(() => {});
    for (const row of created) await deleteStoredFile(row.storageKey).catch(() => {});
  }
});

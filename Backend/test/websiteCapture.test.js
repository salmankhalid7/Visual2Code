import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { CaptureError, captureWebsite, isPublicAddress, normalizeWebsiteUrl, websiteTextNote } from "../src/assets/websiteCapture.js";
import { findBrowser } from "../src/generation/renderPreview.js";
import { runGeneration } from "../src/generation/pipeline.js";
import { createMockProvider } from "../src/ai/providers/mock.js";
import { STACKS } from "../src/stacks/index.js";

const browser = findBrowser();

test("website addresses are tidied, and private ones refused", () => {
  assert.equal(normalizeWebsiteUrl("example.com"), "https://example.com/");
  assert.equal(normalizeWebsiteUrl("  http://Shop.Example.org/menu#top "), "http://shop.example.org/menu");
  for (const bad of ["", "ftp://example.com", "file:///etc/passwd", "javascript:alert(1)", "http://localhost/", "http://127.0.0.1/",
    "http://10.1.2.3/", "http://169.254.169.254/latest/meta-data", "http://[::1]/", "http://intranet/", "http://printer.local/",
    "http://user:pw@example.com/", "http://example.com:8080/", "http://192.168.0.1/", "http://[::ffff:10.0.0.1]/"]) {
    assert.throws(() => normalizeWebsiteUrl(bad), CaptureError, bad);
  }
});

test("only public IP addresses count as public", () => {
  for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700::1111"]) assert.equal(isPublicAddress(ip), true, ip);
  for (const ip of ["127.0.0.1", "10.0.0.5", "172.20.1.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "224.0.0.1", "nope"]) {
    assert.equal(isPublicAddress(ip), false, ip);
  }
});

test("a host that resolves to a private address is refused before opening a browser", async () => {
  await assert.rejects(
    captureWebsite("sneaky.example.org", { executablePath: "/nonexistent", resolve: async () => [{ address: "127.0.0.1" }] }),
    /isn't a public website/,
  );
  await assert.rejects(
    captureWebsite("half.example.org", { executablePath: "/nonexistent", resolve: async () => [{ address: "8.8.8.8" }, { address: "10.0.0.1" }] }),
    /isn't a public website/,
  );
});

test("captured website text reaches the AI", async () => {
  const seen = [];
  const provider = createMockProvider();
  const wrapped = { ...provider, async generate(input) { seen.push(JSON.stringify(input)); return provider.generate(input); } };
  await runGeneration({
    provider: wrapped, stack: STACKS.react, base: null, images: [], prompt: "rebuild it",
    documents: [{ kind: "website", url: "https://bloom.example/", title: "Bloom", text: "Sourdough £4.50" }],
  });
  assert.ok(seen.some((s) => s.includes("Sourdough £4.50") && s.includes("https://bloom.example/")));
  assert.match(websiteTextNote([{ url: "https://a.example/", title: "", text: "Hi" }]), /word for word/);
});

test("captures a page at desktop and phone widths, and blocks private requests it makes", { skip: !browser && "no Chromium" }, async () => {
  const hits = [];
  const server = createServer((req, res) => {
    hits.push(req.url);
    if (req.url === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><title>Bloom Bakery</title><body style="margin:0;background:#faf8f5;color:#1f2937;font-family:Georgia,serif"><h1 style="font-size:56px;font-weight:600">Bloom Bakery</h1><p>Fresh sourdough £4.50</p><button style="border-radius:999px;background:#c2410c;color:#fff;padding:14px 28px">Order</button>
        <div style="height:2000px;background:linear-gradient(#fde,#def)"></div>
        <img src="http://127.0.0.1:${server.address().port}/secret.png"><script>fetch("http://169.254.169.254/latest/").catch(()=>{})</script></body>`);
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  // "localhost" itself is refused outright.
  await assert.rejects(captureWebsite(`http://localhost:${server.address().port}/`, { executablePath: browser }), CaptureError);

  // Through a public-looking name that the browser maps to the test server.
  const name = "bloom-bakery.example.com";
  try {
    const result = await captureWebsite(`http://${name}/`, {
      executablePath: browser,
      resolve: async (h) => (h === name ? [{ address: "93.184.215.14" }] : [{ address: "127.0.0.1" }]),
      browserArgs: [`--host-resolver-rules=MAP ${name} 127.0.0.1:${server.address().port}`],
    });
    assert.equal(result.title, "Bloom Bakery");
    assert.match(result.text, /Fresh sourdough £4\.50/);
    assert.equal(result.styles, undefined, "styles only when asked for");
    assert.deepEqual(result.shots.map((s) => [s.viewport, s.width]), [["desktop", 1440], ["mobile", 390]]);
    assert.ok(result.shots.every((s) => s.height >= 2000 && s.jpeg.subarray(0, 2).toString("hex") === "ffd8"));
    // The page's request to a private address never reached the server.
    assert.ok(!hits.includes("/secret.png"), hits.join(","));

    // "Skill from a website" also reads the exact styles.
    const styled = await captureWebsite(`http://${name}/`, {
      executablePath: browser,
      withStyles: true,
      maxShotHeight: 1200,
      resolve: async (h) => (h === name ? [{ address: "93.184.215.14" }] : [{ address: "127.0.0.1" }]),
      browserArgs: [`--host-resolver-rules=MAP ${name} 127.0.0.1:${server.address().port}`],
    });
    assert.ok(styled.shots.every((shot) => shot.height === 1200 && shot.cut), "a shorter picture when asked for");
    assert.equal(styled.styles.headings.h1.size, "56px");
    assert.equal(styled.styles.headings.h1.font, "Georgia");
    assert.equal(styled.styles.buttons[0].background, "rgb(194, 65, 12)");
    assert.equal(styled.styles.buttons[0].radius, "999px");
    assert.ok(styled.styles.backgrounds.some((b) => b.value === "rgb(250, 248, 245)"), JSON.stringify(styled.styles.backgrounds));
  } finally {
    server.close();
  }
});

// The visual editor's code changes, on real snippets. Run: npm test
import test from "node:test";
import assert from "node:assert/strict";
import {
  analyse, applyEdit, buildLink, colorOfClass, CLASS_GROUPS, dragMap, elementAt, friendlyName, linkProblem, loadEditParser, moveTarget, parentOf, ancestorsOf, parseLink,
} from "./visualEdit.ts";

const byText = (analysis, text) => [...analysis.elements.values()].find((el) => el.text?.value === text);
const byTag = (analysis, tag, n = 0) => [...analysis.elements.values()].filter((el) => el.tag === tag)[n];

const HTML = `<!doctype html>
<html><body>
  <main class="p-4">
    <h1 class="text-3xl">Bloom Bakery</h1>
    <p>Fresh bread every day</p>
    <a href="tel:+15551234567" class="bg-amber-500 px-4">Call us</a>
    <img src="https://placehold.co/600x400" alt="">
  </main>
</body></html>
`;

test("names elements the way a shop owner would", () => {
  const a = analyse({ "index.html": HTML }, "html");
  assert.equal(friendlyName(byTag(a, "h1")), "Main heading");
  assert.equal(friendlyName(byTag(a, "a"), ["bg-amber-500", "px-4"]), "Button");
  assert.equal(friendlyName(byTag(a, "a"), ["underline"]), "Link");
  assert.equal(friendlyName(byTag(a, "img")), "Image");
  assert.equal(friendlyName({ tag: "PriceCard", attrs: [] }), "Price Card");
});

test("moves an element up and down among its neighbours, and keeps it selectable", () => {
  const files = { "index.html": HTML };
  const a = analyse(files, "html");
  const p = byText(a, "Fresh bread every day");
  assert.equal(moveTarget(files, a, byTag(a, "h1").id, "up"), null, "already first");
  assert.equal(moveTarget(files, a, byTag(a, "img").id, "down"), null, "already last");
  const up = applyEdit(files, a, p.id, { type: "move", direction: "up" });
  assert.match(up.content, /<p>Fresh bread every day<\/p>\n    <h1 class="text-3xl">Bloom Bakery<\/h1>/);
  const after = analyse({ "index.html": up.content }, "html");
  assert.equal(elementAt(after, "index.html", up.selectStart).text.value, "Fresh bread every day");

  const down = applyEdit(files, a, p.id, { type: "move", direction: "down" });
  assert.match(down.content, /Call us<\/a>\n    <p>Fresh bread every day<\/p>/);
  const after2 = analyse({ "index.html": down.content }, "html");
  assert.equal(elementAt(after2, "index.html", down.selectStart).text.value, "Fresh bread every day");
});

test("knows what's around an element", () => {
  const a = analyse({ "index.html": HTML }, "html");
  const h1 = byTag(a, "h1");
  assert.equal(parentOf(a, h1.id).tag, "main");
  assert.deepEqual(ancestorsOf(a, h1.id).map((el) => el.tag), ["main"]);
});

test("React: edits text and moves cards, but not across code", async () => {
  await loadEditParser("react");
  const APP = `export default function App({ items }) {
  return (
    <main>
      <section className="py-12">
        <h2>Our menu</h2>
        <p className="text-lg">Baked this morning</p>
      </section>
      {items.map((item) => <li key={item}>{item}</li>)}
      <footer>© Bloom</footer>
    </main>
  );
}
`;
  const files = { "src/App.jsx": APP };
  const a = analyse(files, "react");
  const p = byText(a, "Baked this morning");
  const text = applyEdit(files, a, p.id, { type: "text", value: "Baked {fresh} today" });
  assert.match(text.content, /<p className="text-lg">\{"Baked \{fresh\} today"\}<\/p>/, "braces kept as text");

  const moved = applyEdit(files, a, p.id, { type: "move", direction: "up" });
  assert.match(moved.content, /<p className="text-lg">Baked this morning<\/p>\n        <h2>Our menu<\/h2>/);

  const footer = byTag(a, "footer");
  assert.equal(moveTarget(files, a, footer.id, "up"), null, "the list in between is code");
  assert.equal(moveTarget(files, a, byTag(a, "section").id, "down"), null);

  const colored = applyEdit(files, a, p.id, { type: "classes", value: "text-lg text-[#1d4ed8]" });
  assert.match(colored.content, /className="text-lg text-\[#1d4ed8\]"/);
  assert.ok(CLASS_GROUPS.textColor.pattern.test("text-[#1d4ed8]"));
  assert.ok(!CLASS_GROUPS.textColor.pattern.test("text-[22px]"), "a size isn't a colour");
  assert.equal(colorOfClass("bg-[#1d4ed8]"), "#1d4ed8");
  assert.equal(colorOfClass("bg-blue-600"), "#2563eb");
});

test("links: phone, email, WhatsApp, pages, sections, websites", () => {
  assert.deepEqual(parseLink("tel:+15551234567"), { kind: "phone", value: "+15551234567" });
  assert.deepEqual(parseLink("mailto:hi@bloom.test?subject=x"), { kind: "email", value: "hi@bloom.test" });
  assert.deepEqual(parseLink("https://wa.me/15551234567"), { kind: "whatsapp", value: "+15551234567" });
  assert.deepEqual(parseLink("#contact"), { kind: "section", value: "contact" });
  assert.deepEqual(parseLink("/about"), { kind: "page", value: "/about" });
  assert.deepEqual(parseLink("https://example.com"), { kind: "web", value: "https://example.com" });

  assert.equal(buildLink("phone", "+1 (555) 123-4567"), "tel:+15551234567");
  assert.equal(buildLink("whatsapp", "+1 555 123 4567"), "https://wa.me/15551234567");
  assert.equal(buildLink("web", "example.com"), "https://example.com");
  assert.equal(buildLink("section", "Opening hours"), "#Opening-hours");
  assert.equal(buildLink("page", "about"), "/about");

  assert.equal(linkProblem("email", "not-an-email"), "That doesn't look like an email address.");
  assert.equal(linkProblem("phone", "12"), "Type the full number, with the country code.");
  assert.equal(linkProblem("web", "example.com"), null);
});

test("several attribute changes at once (open in a new tab)", () => {
  const files = { "index.html": HTML };
  const a = analyse(files, "html");
  const link = byTag(a, "a");
  const one = applyEdit(files, a, link.id, { type: "attr", name: "target", value: "_blank" });
  const a2 = analyse({ "index.html": one.content }, "html");
  const two = applyEdit({ "index.html": one.content }, a2, elementAt(a2, "index.html", one.selectStart).id, { type: "attr", name: "rel", value: "noopener noreferrer" });
  assert.match(two.content, /<a target="_blank" rel="noopener noreferrer" href="tel:\+15551234567"|<a rel="noopener noreferrer" target="_blank" href=/);
});

test("drag and drop: before, after or inside another element, and selectable after", () => {
  const PAGE = `<!doctype html>
<html><body>
  <header class="p-4">
    <h1>Bloom Bakery</h1>
  </header>
  <main class="p-4">
    <p>Fresh bread every day</p>
    <a href="#menu" class="bg-amber-500">See the menu</a>
    <img src="https://placehold.co/600x400" alt="">
  </main>
</body></html>
`;
  const files = { "index.html": PAGE };
  const a = analyse(files, "html");
  const button = byTag(a, "a");
  const h1 = byTag(a, "h1");
  const img = byTag(a, "img");

  // Into another section, after the heading.
  const after = applyEdit(files, a, button.id, { type: "moveTo", target: h1.id, position: "after" });
  assert.match(after.content, /<h1>Bloom Bakery<\/h1>\n    <a href="#menu" class="bg-amber-500">See the menu<\/a>\n  <\/header>/);
  assert.doesNotMatch(after.content, /<\/p>\n    <a/);
  assert.equal(elementAt(analyse({ "index.html": after.content }, "html"), "index.html", after.selectStart).tag, "a");

  // Before the photo (later in the same box).
  const before = applyEdit(files, a, byText(a, "Fresh bread every day").id, { type: "moveTo", target: img.id, position: "before" });
  assert.match(before.content, /See the menu<\/a>\n    <p>Fresh bread every day<\/p>\n    <img/);

  // Inside the header, at the end.
  const inside = applyEdit(files, a, img.id, { type: "moveTo", target: byTag(a, "header").id, position: "inside" });
  assert.match(inside.content, /<h1>Bloom Bakery<\/h1>\n    <img src="https:\/\/placehold.co\/600x400" alt="">\n  <\/header>/);
  assert.equal(elementAt(analyse({ "index.html": inside.content }, "html"), "index.html", inside.selectStart).tag, "img");

  assert.throws(() => applyEdit(files, a, byTag(a, "main").id, { type: "moveTo", target: byText(a, "Fresh bread every day").id, position: "before" }), /inside itself/);
  assert.throws(() => applyEdit(files, a, h1.id, { type: "moveTo", target: img.id, position: "inside" }), /Nothing can go inside/);

  const map = dragMap(files, a, () => true);
  assert.ok(map.movable.includes(button.id));
  assert.ok(map.holders.includes(byTag(a, "main").id));
  assert.ok(!map.holders.includes(img.id));
});

test("React drag: code stays in its group, plain markup goes anywhere", async () => {
  await loadEditParser("react");
  const APP = `function Card({ item }) {
  return (
    <div className="card">
      <h3>{item.name}</h3>
      <p>Tasty</p>
    </div>
  );
}

export default function App({ items }) {
  return (
    <main>
      <h1>Menu</h1>
      <p>Fresh daily</p>
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <span>{item.name}</span>
          </li>
        ))}
      </ul>
    </main>
  );
}
`;
  const files = { "src/App.jsx": APP };
  const a = analyse(files, "react");
  const h1 = byText(a, "Menu");
  const fresh = byText(a, "Fresh daily");
  const moved = applyEdit(files, a, fresh.id, { type: "moveTo", target: h1.id, position: "before" });
  assert.match(moved.content, /<main>\n      <p>Fresh daily<\/p>\n      <h1>Menu<\/h1>/);
  const span = byTag(a, "span");
  assert.throws(() => applyEdit(files, a, span.id, { type: "moveTo", target: h1.id, position: "after" }), /out of its group/);
  // Plain markup (no code in it) goes anywhere, even out of a component.
  const tasty = applyEdit(files, a, byText(a, "Tasty").id, { type: "moveTo", target: h1.id, position: "after" });
  assert.match(tasty.content, /<h1>Menu<\/h1>\n      <p>Tasty<\/p>\n      <p>Fresh daily<\/p>/);
  assert.doesNotMatch(tasty.content, /<h3>\{item.name\}<\/h3>\n      <p>Tasty/);
  const map = dragMap(files, a, () => true);
  assert.notEqual(map.room[span.id], map.room[h1.id]);
  assert.equal(map.room[fresh.id], map.room[h1.id]);
});

test("drag between files: a plain button moves from one section's file to another's", async () => {
  await loadEditParser("react");
  const files = {
    "src/Hero.jsx": `export default function Hero() {
  return (
    <section className="hero">
      <h1>Bloom</h1>
      <div className="actions">
        <a href="#menu" className="btn">
          See the menu
        </a>
      </div>
    </section>
  );
}
`,
    "src/Footer.jsx": `export default function Footer({ year }) {
  return (
    <footer>
      <p>Thanks for visiting</p>
      <p>{year}</p>
    </footer>
  );
}
`,
  };
  const a = analyse(files, "react");
  const button = byTag(a, "a");
  const thanks = byText(a, "Thanks for visiting");
  const r = applyEdit(files, a, button.id, { type: "moveTo", target: thanks.id, position: "after" });
  assert.equal(r.file, "src/Footer.jsx");
  assert.equal(r.also.file, "src/Hero.jsx");
  assert.match(r.content, /<p>Thanks for visiting<\/p>\n      <a href="#menu" className="btn">\n        See the menu\n      <\/a>\n      <p>\{year\}<\/p>/);
  assert.match(r.also.content, /<div className="actions">\n      <\/div>/);
  const after = analyse({ ...files, [r.file]: r.content, [r.also.file]: r.also.content }, "react");
  assert.equal(elementAt(after, r.file, r.selectStart).tag, "a");
  // Something showing data ({year}) stays in its own part.
  const year = [...a.elements.values()].find((el) => el.tag === "p" && el.file === "src/Footer.jsx" && !el.text?.value?.startsWith("Thanks"));
  assert.throws(() => applyEdit(files, a, year.id, { type: "moveTo", target: byTag(a, "h1").id, position: "after" }), /another part/);
  assert.ok(dragMap(files, a, () => true).free.includes(button.id));
});

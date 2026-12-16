// The visual editor's code changes, on real snippets. Run: npm test
import test from "node:test";
import assert from "node:assert/strict";
import {
  analyse, applyEdit, applyStyle, applyToMany, buildLink, buildRich, convertMarkup, copyMarkup, mapAddress, mapEmbed, offsetClasses, readGroup, richRange,
  setShownOn, shownOn, sizeClasses, snippet, styleOf, videoEmbed, wrapElements, writeGroup, colorOfClass, CLASS_GROUPS, dragMap, elementAt, friendlyName, linkProblem, loadEditParser, moveTarget, parentOf, ancestorsOf, parseLink,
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
  assert.deepEqual(Object.keys(r.also), ["src/Hero.jsx"]);
  assert.match(r.content, /<p>Thanks for visiting<\/p>\n      <a href="#menu" className="btn">\n        See the menu\n      <\/a>\n      <p>\{year\}<\/p>/);
  assert.match(r.also["src/Hero.jsx"], /<div className="actions">\n      <\/div>/);
  const after = analyse({ ...files, [r.file]: r.content, ...r.also }, "react");
  assert.equal(elementAt(after, r.file, r.selectStart).tag, "a");
  // Something showing data ({year}) stays in its own part.
  const year = [...a.elements.values()].find((el) => el.tag === "p" && el.file === "src/Footer.jsx" && !el.text?.value?.startsWith("Thanks"));
  assert.throws(() => applyEdit(files, a, year.id, { type: "moveTo", target: byTag(a, "h1").id, position: "after" }), /another part/);
  assert.ok(dragMap(files, a, () => true).free.includes(button.id));
});

test("styles per screen: every screen is what you see; phones can differ", () => {
  // A bigger heading on computers: changing it on a computer keeps phones as they were.
  assert.deepEqual(readGroup(["text-4xl", "md:text-6xl"], "fontSize", "all"), { value: "text-6xl", inherited: false });
  assert.deepEqual(writeGroup(["text-4xl", "md:text-6xl", "font-bold"], "fontSize", "text-5xl", "all"), ["font-bold", "text-5xl", "max-md:text-4xl"]);
  assert.deepEqual(writeGroup(["text-4xl"], "fontSize", "text-2xl", "all"), ["text-2xl"]);
  // Phones only.
  assert.deepEqual(readGroup(["text-4xl"], "fontSize", "phone"), { value: "text-4xl", inherited: true });
  assert.deepEqual(writeGroup(["text-4xl"], "fontSize", "text-2xl", "phone"), ["text-4xl", "max-md:text-2xl"]);
  assert.deepEqual(readGroup(["text-4xl", "max-md:text-2xl"], "fontSize", "phone"), { value: "text-2xl", inherited: false });
  assert.deepEqual(writeGroup(["text-4xl", "max-md:text-2xl"], "fontSize", "", "phone"), ["text-4xl"]);
  // Stack a row on phones.
  assert.deepEqual(writeGroup(["flex", "flex-row", "gap-4"], "direction", "flex-col", "phone"), ["flex", "flex-row", "gap-4", "max-md:flex-col"]);
});

test("show or hide on phones and computers", () => {
  assert.deepEqual(shownOn(["flex"]), { phone: true, computer: true });
  assert.deepEqual(setShownOn(["flex"], "phone", false), ["flex", "max-md:hidden"]);
  assert.deepEqual(setShownOn(["flex", "max-md:hidden"], "phone", true), ["flex"]);
  assert.deepEqual(shownOn(["hidden", "md:flex"]), { phone: false, computer: true });
  assert.deepEqual(setShownOn(["hidden", "md:flex"], "phone", true), ["flex"]);
  assert.deepEqual(setShownOn(["flex"], "computer", false), ["flex", "md:hidden"]);
  assert.deepEqual(shownOn(["flex", "md:hidden"]), { phone: true, computer: false });
  assert.deepEqual(setShownOn(["hidden"], "computer", true), ["max-md:hidden"]);
});

test("resize, free placement and copy style", () => {
  assert.deepEqual(sizeClasses(["w-64", "md:w-96", "p-4"], { width: 320 }, "all"), ["p-4", "w-[320px]", "max-w-full"]);
  assert.deepEqual(sizeClasses(["w-64"], { width: "full" }, "all"), ["w-full"]);
  assert.deepEqual(sizeClasses(["h-auto", "w-full"], { height: 240, image: true }, "all"), ["w-full", "h-[240px]", "object-cover"]);
  assert.deepEqual(sizeClasses(["size-10"], { width: 64, current: { width: 40, height: 40 } }, "all"), ["w-[64px]", "max-w-full", "h-[40px]"]);
  assert.deepEqual(sizeClasses(["w-64"], { width: 200 }, "phone"), ["w-64", "max-md:w-[200px]", "max-md:max-w-full"]);
  assert.deepEqual(sizeClasses(["px-4"], { width: 120, inline: true }, "all"), ["px-4", "w-[120px]", "max-w-full", "inline-block"]);
  assert.deepEqual(offsetClasses(["p-4", "md:translate-x-[3px]"], 10, -4, false), ["p-4", "md:translate-x-[10px]", "md:translate-y-[-4px]"]);
  assert.deepEqual(offsetClasses(["p-4", "md:translate-x-[3px]"], 0, 0, false), ["p-4"]);
  assert.equal(offsetClasses(["-translate-x-1/2"], 5, 5, false), null);
  const style = styleOf(["text-xl", "font-bold", "bg-amber-500", "rounded-lg", "mt-4"]);
  assert.deepEqual(applyStyle(["text-sm", "bg-white", "underline"], style), ["underline", "text-xl", "font-bold", "bg-amber-500", "rounded-lg"]);
});

test("add things: snippets per stack, before, after and inside, selected after", async () => {
  await loadEditParser("react");
  const react = snippet("image", "react");
  assert.match(react, /^<img src="[^"]+" alt="" className="[^"]+" \/>$/);
  assert.match(snippet("columns2", "react"), /className="grid gap-6 md:grid-cols-2"/);
  assert.doesNotMatch(snippet("columns2", "html"), /className/);
  const files = { "index.html": HTML };
  const a = analyse(files, "html");
  const h1 = byTag(a, "h1");
  const after = applyEdit(files, a, h1.id, { type: "insert", markup: snippet("card", "html"), position: "after" });
  assert.match(after.content, /Bloom Bakery<\/h1>\n    <div class="rounded-xl border border-zinc-200 p-6 shadow-sm">\n      <h3 class="text-lg font-semibold">Card title<\/h3>\n      <p class="mt-2 text-zinc-600">A short description.<\/p>\n    <\/div>\n    <p>Fresh bread/);
  const a2 = analyse({ "index.html": after.content }, "html");
  assert.equal(elementAt(a2, "index.html", after.selectStart).tag, "div");
  const inside = applyEdit(files, a, byTag(a, "main").id, { type: "insert", markup: snippet("button", "html"), position: "inside" });
  assert.match(inside.content, /alt="">\n    <a href="#" class="inline-block[^"]*">Click here<\/a>\n  <\/main>/);
  const JSX = { "src/App.jsx": "export default function App() {\n  return (\n    <main>\n      <h1>Hi</h1>\n    </main>\n  );\n}\n" };
  const r = analyse(JSX, "react");
  const added = applyEdit(JSX, r, byTag(r, "h1").id, { type: "insert", markup: snippet("divider", "react"), position: "before" });
  assert.match(added.content, /<main>\n      <hr className="my-8 border-zinc-200" \/>\n      <h1>Hi<\/h1>/);
  assert.equal(videoEmbed("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3"), "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
  assert.equal(videoEmbed("https://youtu.be/dQw4w9WgXcQ"), "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
  assert.equal(videoEmbed("https://example.com"), null);
  assert.equal(mapAddress(mapEmbed("10 Downing St, London")), "10 Downing St, London");
});

test("copy and paste between stacks", () => {
  assert.equal(convertMarkup('<label for="e" class="a">Email {x}<input id="e" class="b"></label>', "html", "react"), '<label htmlFor="e" className="a">Email &#123;x&#125;<input id="e" className="b" /></label>');
  assert.equal(convertMarkup('<div className="a"><img src="x.png" alt="" /></div>', "react", "html"), '<div class="a"><img src="x.png" alt="" /></div>');
  assert.equal(convertMarkup('<div style="color:red">x</div>', "html", "react"), null);
  assert.equal(convertMarkup('<p class="made for you" title="class">x</p>', "html", "react"), '<p className="made for you" title="class">x</p>');
  assert.equal(convertMarkup('<p class="x">same</p>', "html", "vue"), '<p class="x">same</p>');
  const files = { "index.html": HTML };
  const a = analyse(files, "html");
  assert.equal(copyMarkup(files, a, [byTag(a, "img").id, byTag(a, "h1").id]), '<h1 class="text-3xl">Bloom Bakery</h1>\n<img src="https://placehold.co/600x400" alt="">');
});

test("formatted text: bold, links and colours, typed on the page, safely", async () => {
  await loadEditParser("react");
  const JSX = { "src/App.jsx": 'export default function App() {\n  return (\n    <main>\n      <h1 className="text-5xl">Fresh <span className="text-amber-500">bread</span>{" "}daily</h1>\n      <p>{title}</p>\n      <ul><li>One</li></ul>\n    </main>\n  );\n}\n' };
  const a = analyse(JSX, "react");
  const h1 = byTag(a, "h1");
  assert.ok(richRange(JSX, a, h1));
  assert.equal(richRange(JSX, a, byTag(a, "p")), null, "code inside");
  assert.equal(richRange(JSX, a, byTag(a, "ul")), null, "a list");
  const r = applyEdit(JSX, a, h1.id, { type: "rich", nodes: ["Fresh ", { tag: "span", cls: "text-amber-500", children: [{ tag: "b", children: ["bread"] }] }, " every {day} ", { tag: "a", href: "https://x.com", children: ["here"] }] });
  assert.match(r.content, /<h1 className="text-5xl">Fresh <span className="text-amber-500"><strong>bread<\/strong><\/span> every &#123;day&#125; <a href="https:\/\/x.com" target="_blank" rel="noopener noreferrer" className="underline">here<\/a><\/h1>/);
  assert.ok(richRange({ "src/App.jsx": r.content }, analyse({ "src/App.jsx": r.content }, "react"), byTag(analyse({ "src/App.jsx": r.content }, "react"), "h1")), "still editable after");
  // Unsafe things are dropped, not written.
  assert.equal(buildRich([{ tag: "a", href: "javascript:alert(1)", children: ["x"] }, { tag: "script", children: ["bad()"] }, { tag: "font", color: "#ff0000", children: ["red"] }], "html"), "xbad()red");
  assert.equal(buildRich([{ tag: "span", color: "#FF0000", children: ["red"] }, { tag: "br", children: [] }, "<b>"], "html"), '<span class="text-[#ff0000]">red</span><br />&lt;b&gt;');
});

test("several at once: style, delete, group into a row, move together", () => {
  const files = { "index.html": HTML };
  const a = analyse(files, "html");
  const ids = [byTag(a, "h1").id, byText(a, "Fresh bread every day").id];
  const styled = applyToMany(files, a, ids.map((id) => ({ id, edit: { type: "classes", value: "text-red-600" } })));
  assert.match(styled["index.html"], /<h1 class="text-red-600">Bloom Bakery<\/h1>\n    <p class="text-red-600">Fresh/);
  const gone = applyToMany(files, a, ids.map((id) => ({ id, edit: { type: "delete" } })));
  assert.match(gone["index.html"], /<main class="p-4">\n    <a href/);
  const row = wrapElements(files, a, [byTag(a, "a").id, ...ids], "row");
  assert.match(row.content, /<main class="p-4">\n    <div class="flex flex-wrap items-center gap-4">\n      <h1 class="text-3xl">Bloom Bakery<\/h1>\n      <p>Fresh bread every day<\/p>\n      <a href="tel:\+15551234567" class="bg-amber-500 px-4">Call us<\/a>\n    <\/div>\n    <img/);
  assert.throws(() => wrapElements(files, a, [byTag(a, "h1").id, byTag(a, "img").id], "row"), /right next to each other/);
  const moved = applyEdit(files, a, byTag(a, "h1").id, { type: "moveTo", target: byTag(a, "img").id, position: "after", others: [byTag(a, "a").id] });
  assert.match(moved.content, /<main class="p-4">\n    <p>Fresh bread every day<\/p>\n    <img src="https:\/\/placehold.co\/600x400" alt="">\n    <h1 class="text-3xl">Bloom Bakery<\/h1>\n    <a href/);
});

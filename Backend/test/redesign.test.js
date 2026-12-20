import assert from "node:assert/strict";
import test from "node:test";
import { REDESIGN_NOTE, editSystemPromptFor, isRedesignRequest, REACT_EDIT_SYSTEM_PROMPT } from "../src/generation/prompt.js";
import { skillsPromptText } from "../src/skills/skillFormat.js";

test("redesign requests are told apart from specific edits", () => {
  for (const prompt of [
    "now use these activated skills and make the ui better please",
    "Redesign it",
    "make the site look more premium",
    "improve the design",
    "it looks like AI slop, fix it",
    "make it look modern",
    "upgrade the UI",
  ]) assert.equal(isRedesignRequest(prompt), true, prompt);
  for (const prompt of [
    "make the button blue",
    "add a contact form",
    "change the phone number to 0300 1234567",
    "make the header sticky",
    "fix the typo in the menu",
    "",
  ]) assert.equal(isRedesignRequest(prompt), false, prompt);
});

test("edits allow a full restyle when the look is the change", () => {
  assert.match(REACT_EDIT_SYSTEM_PROMPT, /restyle every section boldly, following the skills/);
  assert.equal(typeof editSystemPromptFor, "function");
  assert.match(REDESIGN_NOTE, /redesign of the whole look/);
});

test("skills say which wins when they disagree", () => {
  const text = skillsPromptText([{ name: "a", description: "d", instructions: "Use serif type." }]);
  assert.match(text, /Where skills disagree, follow the one listed first/);
});

test("the live view keeps each finished file's code for the preview", async () => {
  const { createLiveTracker } = await import("../src/generation/liveTracker.js");
  const live = createLiveTracker();
  const answer = 'Here.\n<file path="src/App.jsx">\nexport default function App() { return <h1>Hi</h1>; }\n</file>\n<file path="./src/Hero.jsx">\n```jsx\nexport default () => null;\n```\n</file>\n<file path="src/Half.jsx">export';
  for (const piece of answer.match(/[\s\S]{1,7}/g)) live.addText(piece);
  const first = live.takeDraftsIfChanged();
  assert.deepEqual(Object.keys(first.files).sort(), ["src/App.jsx", "src/Hero.jsx"]);
  assert.equal(first.files["src/Hero.jsx"], "export default () => null;\n");
  assert.equal(live.takeDraftsIfChanged(), null, "nothing new");
  assert.equal("drafts" in live.snapshot(), false, "code isn't in the database snapshot");
  live.beginCall();
  live.addText('<file path="src/App.jsx">\nv2\n</file>');
  const second = live.takeDraftsIfChanged();
  assert.ok(second.rev > first.rev);
  assert.equal(second.files["src/App.jsx"], "v2\n");
  assert.ok(second.files["src/Hero.jsx"], "earlier files stay");
});

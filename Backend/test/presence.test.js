import test from "node:test";
import assert from "node:assert/strict";
import { colorFor, initialsOf, livePeople, readHeartbeat, STALE_MS } from "../src/live/presenceService.js";

test("heartbeats are checked; a file only counts while editing", () => {
  assert.deepEqual(readHeartbeat({ sessionId: "tab_12345678", activity: "editing", file: "src/App.jsx", dirty: true }), { sessionId: "tab_12345678", activity: "editing", file: "src/App.jsx", dirty: true });
  assert.equal(readHeartbeat({ sessionId: "tab_12345678", activity: "viewing", file: "x" }).file, null);
  assert.equal(readHeartbeat({ sessionId: "tab_12345678", activity: "dancing" }).activity, "viewing");
  assert.throws(() => readHeartbeat({ sessionId: "../../x" }), /session/);
});

test("live people: one per person (their busiest tab), stale tabs gone, you first", () => {
  const now = 1_000_000;
  const e = (userId, activity, at, since = 0) => JSON.stringify({ userId, activity, at, since, name: `u${userId}` });
  const people = livePeople({
    "1:a": e(1, "viewing", now - 1000, 5),
    "2:a": e(2, "viewing", now - 2000, 1),
    "2:b": e(2, "editing", now - 3000, 2),
    "3:a": e(3, "asking", now - STALE_MS - 1),
    "4:a": "not json",
  }, { now, you: 1 });
  assert.deepEqual(people.map((p) => [p.userId, p.activity, p.you]), [[1, "viewing", true], [2, "editing", false]]);
  assert.equal(initialsOf("Salman Ahmed Khalid", "s@x.com"), "SK");
  assert.equal(initialsOf(null, "sam@x.com"), "S");
  assert.equal(colorFor(3), colorFor(3));
  assert.notEqual(colorFor(1), colorFor(2));
});

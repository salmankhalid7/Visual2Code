import test from "node:test";
import assert from "node:assert/strict";
import { crc32, inflateRawSync } from "node:zlib";
import { createZip } from "../src/projects/zip.js";

/** Reads a ZIP back through its central directory, the way unzip tools do. */
function readZip(buffer) {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0, "end of central directory record");
  const count = buffer.readUInt16LE(end + 10);
  let pointer = buffer.readUInt32LE(end + 16);
  const files = {};

  for (let i = 0; i < count; i += 1) {
    assert.equal(buffer.readUInt32LE(pointer), 0x02014b50, "central directory header");
    const flags = buffer.readUInt16LE(pointer + 8);
    const method = buffer.readUInt16LE(pointer + 10);
    const checksum = buffer.readUInt32LE(pointer + 16);
    const compressedSize = buffer.readUInt32LE(pointer + 20);
    const size = buffer.readUInt32LE(pointer + 24);
    const nameLength = buffer.readUInt16LE(pointer + 28);
    const offset = buffer.readUInt32LE(pointer + 42);
    const name = buffer.toString("utf8", pointer + 46, pointer + 46 + nameLength);
    assert.ok(flags & 0x0800, "names are flagged as UTF-8");

    assert.equal(buffer.readUInt32LE(offset), 0x04034b50, "local file header");
    const localNameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const start = offset + 30 + localNameLength + extraLength;
    const body = buffer.subarray(start, start + compressedSize);
    const data = method === 8 ? inflateRawSync(body) : Buffer.from(body);

    assert.equal(data.length, size, `${name} size`);
    assert.equal(crc32(data), checksum, `${name} checksum`);
    files[name] = data.toString("utf8");
    pointer += 46 + nameLength;
  }
  return files;
}

test("createZip round-trips files, compressing the large ones", () => {
  const big = "export default function App() { return null; }\n".repeat(200);
  const zip = createZip([
    { path: "landing-v3/src/App.jsx", content: big },
    { path: "landing-v3/a.txt", content: "x" },
    { path: "landing-v3/src/ünïcode.css", content: "/* ✓ */\n" },
  ], { modifiedAt: new Date(2026, 10, 28, 12, 30, 10) });

  assert.deepEqual(readZip(zip), {
    "landing-v3/src/App.jsx": big,
    "landing-v3/a.txt": "x",
    "landing-v3/src/ünïcode.css": "/* ✓ */\n",
  });
  assert.ok(zip.length < big.length / 4, "repetitive content is deflated");
});

test("createZip writes a valid empty archive", () => {
  const zip = createZip([]);
  assert.equal(zip.length, 22);
  assert.deepEqual(readZip(zip), {});
});

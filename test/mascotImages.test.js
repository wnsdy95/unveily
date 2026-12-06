// The page badge's pictures, read by the worker from the packaged files and
// handed to the content script as data: URLs, so no file is exposed to sites
// (no web_accessible_resources) and nothing loads where the badge is off.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { MASCOT_IMAGE_STATES, createMascotImageSource, mascotImagePath } from "../src/mascotImages.js";

const EXTENSION_BASE = "chrome-extension://extension-id/";

function packagedFetch({ fail = new Set(), override = {} } = {}) {
  const requests = [];
  const fetchImpl = async (url) => {
    requests.push(url);
    const path = url.slice(EXTENSION_BASE.length);
    if (fail.has(path)) return new Response("", { status: 404 });
    if (Object.hasOwn(override, path)) return new Response(override[path], { status: 200 });
    const bytes = await readFile(new URL(`../${path}`, import.meta.url));
    return new Response(bytes, { status: 200, headers: { "content-type": "image/webp" } });
  };
  return { fetchImpl, requests };
}

const getURL = (path) => `${EXTENSION_BASE}${path}`;

test("five pictures, one per page-badge state, from the packaged page folder", () => {
  assert.deepEqual(MASCOT_IMAGE_STATES, ["analyzing", "low", "medium", "high", "unknown"]);
  for (const state of MASCOT_IMAGE_STATES) assert.equal(mascotImagePath(state), `src/brand/page/${state}.webp`);
  for (const state of ["critical", "../popup/low", "", null, "constructor", "__proto__"]) assert.equal(mascotImagePath(state), "");
});

test("each picture is answered as a data:image/webp URL of the packaged file, read once", async () => {
  const { fetchImpl, requests } = packagedFetch();
  const source = createMascotImageSource({ fetch: fetchImpl, getURL });
  for (const state of MASCOT_IMAGE_STATES) {
    const [first, second] = await Promise.all([source.get(state), source.get(state)]);
    assert.equal(first, second);
    assert.match(first, /^data:image\/webp;base64,[A-Za-z0-9+/]+=*$/);
    const bytes = await readFile(new URL(`../src/brand/page/${state}.webp`, import.meta.url));
    assert.deepEqual(Buffer.from(first.slice("data:image/webp;base64,".length), "base64"), bytes, state);
  }
  assert.deepEqual(requests, MASCOT_IMAGE_STATES.map((state) => `${EXTENSION_BASE}src/brand/page/${state}.webp`), "one read per picture");
  await source.get("low");
  assert.equal(requests.length, MASCOT_IMAGE_STATES.length, "kept in memory");
});

test("an unknown name is refused without reading anything", async () => {
  const { fetchImpl, requests } = packagedFetch();
  const source = createMascotImageSource({ fetch: fetchImpl, getURL });
  for (const state of ["critical", "../popup/low", "", null, undefined, "toString", "__proto__", 3]) {
    assert.equal(await source.get(state), null, String(state));
  }
  assert.deepEqual(requests, []);
});

test("a failed, empty, oversized or non-WebP read gives no picture and is tried again later", async () => {
  const failing = packagedFetch({ fail: new Set(["src/brand/page/high.webp"]) });
  const source = createMascotImageSource({ fetch: failing.fetchImpl, getURL });
  assert.equal(await source.get("high"), null);
  assert.equal(await source.get("high"), null);
  assert.equal(failing.requests.length, 2, "a failure is not kept");

  const broken = createMascotImageSource({
    fetch: async () => {
      throw new TypeError("Failed to fetch");
    },
    getURL
  });
  assert.equal(await broken.get("low"), null);

  const bodies = {
    "src/brand/page/low.webp": new Uint8Array(0),
    "src/brand/page/medium.webp": new Uint8Array(70 * 1024).fill(1),
    "src/brand/page/high.webp": new TextEncoder().encode("<svg onload=alert(1)>"),
    "src/brand/page/unknown.webp": new TextEncoder().encode("RIFF\u0000\u0000\u0000\u0000WEBX")
  };
  const odd = packagedFetch({ override: bodies });
  const oddSource = createMascotImageSource({ fetch: odd.fetchImpl, getURL });
  for (const state of ["low", "medium", "high", "unknown"]) assert.equal(await oddSource.get(state), null, state);
  // The real file still loads through the same source.
  assert.match(await oddSource.get("analyzing"), /^data:image\/webp;base64,/);
});

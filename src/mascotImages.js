// The page badge's mascot pictures, for the worker. A content script can't
// load the extension's files without exposing them to every site
// (web_accessible_resources), and inlining them would load them on every page.
// Instead the badge asks the worker (GET_MASCOT_IMAGE) for one picture by
// name; the worker reads the packaged file once and answers with a data: URL.
import { MASCOT_IMAGE_STATES } from "./backgroundSecurity.js";

export { MASCOT_IMAGE_STATES };

const STATES = new Set(MASCOT_IMAGE_STATES);
// The page pictures are about 3 KB; anything far larger is not one of them.
const MAX_MASCOT_IMAGE_BYTES = 64 * 1024;
const CHUNK = 0x8000;

export function mascotImagePath(state) {
  return typeof state === "string" && STATES.has(state) ? `src/brand/page/${state}.webp` : "";
}

function isWebp(bytes) {
  const tag = (offset) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  return bytes.length >= 12 && tag(0) === "RIFF" && tag(8) === "WEBP";
}

function toBase64(bytes) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + CHUNK));
  }
  return btoa(binary);
}

export function createMascotImageSource({
  fetch: fetchImpl = globalThis.fetch,
  getURL,
  maxBytes = MAX_MASCOT_IMAGE_BYTES
}) {
  const cache = new Map();

  async function load(path) {
    const response = await fetchImpl(getURL(path));
    if (!response?.ok) throw new Error("Mascot image unavailable");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length === 0 || bytes.length > maxBytes || !isWebp(bytes)) {
      throw new Error("Mascot image is not a page picture");
    }
    return `data:image/webp;base64,${toBase64(bytes)}`;
  }

  // A data: URL, or null for an unknown name or a failed read (not kept, so
  // the next request reads again).
  function get(state) {
    const path = mascotImagePath(state);
    if (!path) return Promise.resolve(null);
    if (!cache.has(state)) {
      const pending = load(path).catch(() => {
        cache.delete(state);
        return null;
      });
      cache.set(state, pending);
    }
    return cache.get(state);
  }

  return Object.freeze({ get });
}

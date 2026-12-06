import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));

test("uses the toolbar action popup instead of tab navigation", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.minimum_chrome_version, "140");
  assert.equal(manifest.default_locale, "ko");
  assert.equal(manifest.name, "__MSG_appName__");
  assert.equal(manifest.description, "__MSG_appDescription__");
  assert.equal(manifest.action.default_popup, "src/popup.html");
  assert.equal(manifest.action.default_title, "__MSG_actionTitle__");
  const icons = { "16": "icons/icon-16.png", "32": "icons/icon-32.png", "48": "icons/icon-48.png", "128": "icons/icon.png" };
  assert.deepEqual(manifest.action.default_icon, icons);
  assert.deepEqual(manifest.icons, icons);
});

test("ships real-size icons with a transparent background", async () => {
  const { readFileSync } = await import("node:fs");
  for (const [size, file] of Object.entries(manifest.icons)) {
    const png = readFileSync(new URL(`../${file}`, import.meta.url));
    assert.equal(png.toString("latin1", 1, 4), "PNG", file);
    // IHDR: width and height at bytes 16-23, colour type at byte 25.
    assert.equal(png.readUInt32BE(16), Number(size), `${file} width`);
    assert.equal(png.readUInt32BE(20), Number(size), `${file} height`);
    assert.equal(png[25], 6, `${file} must be RGBA so the corners are transparent`);
  }
});

test("keeps always-on observation explicit while disabling incognito access", () => {
  assert.equal(manifest.incognito, "not_allowed");
  assert.ok(manifest.host_permissions.includes("http://*/*"));
  assert.ok(manifest.host_permissions.includes("https://*/*"));
  assert.ok(manifest.permissions.includes("webRequest"));
  assert.equal(manifest.content_security_policy.extension_pages, "script-src 'self'; object-src 'none';");
  assert.deepEqual(manifest.content_scripts[0].js, [
    "src/domWorkLimits.js",
    "src/content.js",
    "src/companionOverlay.js"
  ]);
});

test("registers the opt-in companion overlay without retaining side-panel authority", () => {
  assert.equal(manifest.permissions.includes("sidePanel"), false);
  assert.equal(Object.hasOwn(manifest, "side_panel"), false);
  assert.equal(manifest.content_scripts[0].js.at(-1), "src/companionOverlay.js");
  assert.equal(manifest.action.default_popup, "src/popup.html");
});

// Spec §4: blocking ad cookies needs Chrome's content settings, asked for at
// the click. Existing users update silently: no required permission is new.
test("asks for content settings only as an optional permission and keeps the required ones", () => {
  assert.deepEqual(manifest.optional_permissions, ["contentSettings"]);
  assert.deepEqual(manifest.permissions, ["activeTab", "scripting", "webRequest", "webNavigation", "cookies", "storage", "alarms", "notifications"]);
  assert.deepEqual(manifest.host_permissions, ["http://*/*", "https://*/*"]);
  assert.equal(Object.hasOwn(manifest, "optional_host_permissions"), false);
});

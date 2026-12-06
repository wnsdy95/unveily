import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { MASCOT_IMAGE_STATES, mascotImagePath } from "../src/mascotImages.js";
import { DEFAULT_ICON_PATHS, LOGO_ICON_PATHS, TOOLBAR_ICON_STATES, framePaths, lastFrameIndex } from "../src/toolbarIcon.js";

const repositoryRoot = new URL("../", import.meta.url);
const packageScript = new URL("../scripts/package-extension.mjs", import.meta.url);
const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const packagePath = new URL(`../dist/unveily-${packageJson.version}.zip`, import.meta.url);

function runPackager(...args) {
  return execFileSync(process.execPath, [fileURLToPath(packageScript), ...args], {
    cwd: fileURLToPath(repositoryRoot),
    encoding: "utf8"
  });
}

function archiveEntries(archive) {
  const endOffset = archive.length - 22;
  assert.equal(archive.readUInt32LE(endOffset), 0x06054b50);
  const count = archive.readUInt16LE(endOffset + 10);
  let offset = archive.readUInt32LE(endOffset + 16);
  const entries = new Map();
  for (let index = 0; index < count; index += 1) {
    assert.equal(archive.readUInt32LE(offset), 0x02014b50);
    const size = archive.readUInt32LE(offset + 20);
    const nameLength = archive.readUInt16LE(offset + 28);
    const extraLength = archive.readUInt16LE(offset + 30);
    const commentLength = archive.readUInt16LE(offset + 32);
    const localOffset = archive.readUInt32LE(offset + 42);
    const name = archive.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    const localNameLength = archive.readUInt16LE(localOffset + 26);
    const localExtraLength = archive.readUInt16LE(localOffset + 28);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    entries.set(name, archive.subarray(dataOffset, dataOffset + size));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

test("builds a reproducible allowlisted extension ZIP", () => {
  assert.match(runPackager(), new RegExp(`Created .*unveily-${packageJson.version.replaceAll(".", "\\.")}\\.zip`));
  const first = readFileSync(fileURLToPath(packagePath));
  assert.match(runPackager("--verify"), new RegExp(`Verified .*unveily-${packageJson.version.replaceAll(".", "\\.")}\\.zip`));
  runPackager();
  const second = readFileSync(fileURLToPath(packagePath));
  assert.deepEqual(second, first);

  const entries = archiveEntries(first);
  for (const required of [
    "manifest.json",
    "LICENSE",
    "THIRD_PARTY_NOTICES.md",
    "icons/icon.png",
    "icons/icon-16.png",
    "icons/icon-32.png",
    "icons/icon-48.png",
    "_locales/ko/messages.json",
    "_locales/en/messages.json",
    "src/background.js",
    "src/content.js",
    "src/documentLinks.js",
    "src/popup.html",
    // The welcome page opened on first install (background.js opens it by
    // URL, so the reference check cannot find it).
    "src/welcome.html",
    "src/welcome.css",
    "src/welcome.js"
  ]) {
    assert.ok(entries.has(required), `missing packaged file ${required}`);
  }
  for (const name of entries.keys()) {
    assert.doesNotMatch(name, /(?:^|\/)(?:test|node_modules|scripts|\.git)(?:\/|$)/);
    assert.notEqual(name, "package.json");
    assert.notEqual(name, "package-lock.json");
  }

  const manifest = JSON.parse(entries.get("manifest.json").toString("utf8"));
  assert.equal(manifest.version, packageJson.version);
  assert.equal(manifest.background.service_worker, "src/background.js");
  assert.equal(manifest.action.default_popup, "src/popup.html");
});

function filesUnder(directory) {
  const root = fileURLToPath(new URL(`../${directory}/`, import.meta.url));
  const walk = (relative) =>
    readdirSync(`${root}${relative}`).flatMap((name) => {
      if (name.startsWith(".")) return [];
      const path = relative ? `${relative}/${name}` : name;
      return statSync(`${root}${path}`).isDirectory() ? walk(path) : [`${directory}/${path}`];
    });
  return walk("").sort();
}

// The brand pictures the extension draws: every one on disk is packaged,
// except the bare shield mark, which no extension page uses (the wordmark
// carries the shield).
const SOURCE_ONLY_BRAND_FILES = new Set(["src/brand/logo-mark.svg"]);

test("packages every brand picture the extension draws, and only those", () => {
  runPackager();
  const archive = readFileSync(fileURLToPath(packagePath));
  const entries = archiveEntries(archive);
  const packagedBrand = [...entries.keys()].filter((name) => name.startsWith("src/brand/")).sort();
  const onDisk = filesUnder("src/brand").filter((name) => !SOURCE_ONLY_BRAND_FILES.has(name));
  assert.equal(onDisk.length, 100, "wordmark, logo 16/32, 5 popup + 5 page + 5 legend pictures, 4 x 10 x 2 frames + unknown 16/32");
  assert.deepEqual(packagedBrand, onDisk);
  for (const name of SOURCE_ONLY_BRAND_FILES) {
    assert.equal(entries.has(name), false, name);
    for (const [entry, data] of entries) {
      if (/\.(?:html|css|js)$/.test(entry)) assert.doesNotMatch(data.toString("utf8"), /logo-mark\.svg/, `${entry} uses ${name}`);
    }
  }
  for (const [name, data] of entries) {
    if (name.startsWith("src/brand/")) assert.deepEqual(data, readFileSync(fileURLToPath(new URL(`../${name}`, import.meta.url))), name);
  }

  // Every path the worker hands to chrome.action.setIcon, and every page
  // picture it reads for the page badge, is in the package.
  const iconPaths = [
    ...Object.values(LOGO_ICON_PATHS),
    ...Object.values(DEFAULT_ICON_PATHS),
    ...TOOLBAR_ICON_STATES.flatMap((state) =>
      Array.from({ length: lastFrameIndex(state) + 1 }, (_, index) => Object.values(framePaths(state, index))).flat()
    )
  ];
  for (const path of iconPaths) assert.ok(entries.has(path.replace(/^\//, "")), `missing toolbar icon ${path}`);
  for (const state of MASCOT_IMAGE_STATES) assert.ok(entries.has(mascotImagePath(state)), `missing page picture ${state}`);

  // No extension file is exposed to websites.
  const manifest = JSON.parse(entries.get("manifest.json").toString("utf8"));
  assert.equal(Object.hasOwn(manifest, "web_accessible_resources"), false);
  // The ZIP stays small (stored, not compressed).
  assert.ok(archive.length < 2 * 1024 * 1024, `package is ${archive.length} bytes`);
});

test("the packager follows <img src> and CSS url() references, so a missing picture fails the build", async () => {
  const { BRAND_FILES, EXTENSION_FILES, relativeCodeReferences } = await import("../scripts/package-extension.mjs");
  assert.deepEqual(
    [...relativeCodeReferences("src/popup.css", '.a { background-image: url("./brand/popup/low.webp"); } .b { background: url(./brand/page/high.webp) } .c { background: url(data:image/png;base64,AAAA) } .d { background: url("https://cdn.example/x.png") }')].sort(),
    ["src/brand/page/high.webp", "src/brand/popup/low.webp"]
  );
  assert.deepEqual(
    [...relativeCodeReferences("src/welcome.html", '<img class="brand-logo" src="./brand/logo-wordmark.svg" alt="unveily"><img src="../icons/icon-16.png" alt=""><script type="module" src="./welcome.js"></script>')].sort(),
    ["icons/icon-16.png", "src/brand/logo-wordmark.svg", "src/welcome.js"]
  );
  // The brand pictures are listed explicitly and are part of the package list.
  assert.equal(BRAND_FILES.length, 100);
  for (const name of BRAND_FILES) assert.ok(EXTENSION_FILES.includes(name), name);
  assert.deepEqual([...EXTENSION_FILES].sort(), [...EXTENSION_FILES]);
});

// Run through a symlink (as some npm setups do), the packager must still
// package and verify, not exit quietly as if it had been imported.
test("the packager runs when started through a symlinked path", () => {
  runPackager();
  const directory = mkdtempSync(join(tmpdir(), "unveily-package-link-"));
  try {
    const link = join(directory, "package-extension.mjs");
    symlinkSync(fileURLToPath(packageScript), link);
    const output = execFileSync(process.execPath, [link, "--verify"], {
      cwd: fileURLToPath(repositoryRoot),
      encoding: "utf8"
    });
    assert.match(output, new RegExp(`Verified .*unveily-${packageJson.version.replaceAll(".", "\\.")}\\.zip`));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

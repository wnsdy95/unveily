import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { CONSENT_LABEL_PHRASES } from "../src/behavior.js";

const contentSource = await readFile(new URL("../src/content.js", import.meta.url), "utf8");

// Content scripts cannot import modules, so content.js keeps its own copy of
// the consent wordings behavior.js exports. Both must say the same.
test("content.js and behavior.js read consent labels from the same phrase table", () => {
  const start = contentSource.indexOf("const CONSENT_LABEL_PHRASES = {");
  assert.ok(start >= 0, "content.js should define CONSENT_LABEL_PHRASES");
  const end = contentSource.indexOf("\n  };\n", start);
  assert.ok(end > start);
  const copy = vm.runInNewContext(`(${contentSource.slice(start + "const CONSENT_LABEL_PHRASES = ".length, end + 4)})`);
  assert.deepEqual(JSON.parse(JSON.stringify(copy)), JSON.parse(JSON.stringify(CONSENT_LABEL_PHRASES)));
  assert.ok(Object.isFrozen(CONSENT_LABEL_PHRASES) && Object.isFrozen(CONSENT_LABEL_PHRASES.refuse));
  for (const [name, phrases] of Object.entries(CONSENT_LABEL_PHRASES)) {
    assert.ok(Array.isArray(phrases) && phrases.length > 0, name);
    assert.equal(new Set(phrases).size, phrases.length, `${name} has no duplicates`);
  }
  // "Opt out" stays out of the shared refusals: behavior.js tells a US
  // opt-out apart from an opt-in refusal (ruling R20c).
  assert.ok(!CONSENT_LABEL_PHRASES.refuse.some((phrase) => phrase.startsWith("opt")));
});

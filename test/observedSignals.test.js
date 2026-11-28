import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { buildObservedSignals, inferOverseasTransfer } from "../src/observedSignals.js";

test("buildObservedSignals turns analyzer results into alignment signals", () => {
  const signals = buildObservedSignals(
    {
      thirdPartyHosts: ["www.google-analytics.com"],
      trackerHosts: ["www.google-analytics.com"],
      vendorSummary: [{ vendor: "Google Analytics", host: "www.google-analytics.com" }]
    },
    { categories: [{ id: "payment" }], sensitiveFieldCount: 1 },
    { cookieCount: 2, classifiedStorage: [{ category: "account" }] },
    { trackingRequestCount: 1 },
    {},
    "https://shop.example/"
  );

  assert.equal(signals.hasThirdParty, true);
  assert.equal(signals.hasTracking, true);
  assert.equal(signals.hasSensitiveData, true);
  assert.equal(signals.hasFormData, true);
  assert.equal(signals.hasStorage, true);
  assert.equal(signals.hasAuthStorage, true);
  assert.equal(signals.hasProfiling, true);
  assert.deepEqual(signals.vendorSummary, [{ vendor: "Google Analytics", host: "www.google-analytics.com" }]);
});

test("buildObservedSignals reports nothing for empty analyzer results", () => {
  const signals = buildObservedSignals(null, null, null, null);

  assert.deepEqual(signals, {
    hasThirdParty: false,
    hasTracking: false,
    hasSensitiveData: false,
    hasOverseasTransfer: false,
    overseasTransferStatus: "unknown",
    hasFormData: false,
    hasStorage: false,
    hasAuthStorage: false,
    hasProfiling: false,
    vendorSummary: []
  });
});

test("inferOverseasTransfer only reports a transfer when both countries are known", () => {
  assert.deepEqual(inferOverseasTransfer(["cdn.example.jp"], {}, "https://shop.example.kr/"), {
    detected: true,
    status: "detected"
  });
  assert.deepEqual(inferOverseasTransfer(["cdn.example.kr"], {}, "https://shop.example.kr/"), {
    detected: false,
    status: "not_detected"
  });
  assert.deepEqual(inferOverseasTransfer(["www.google-analytics.com"], {}, "https://shop.example.kr/"), {
    detected: false,
    status: "unknown"
  });
  assert.deepEqual(inferOverseasTransfer(["cdn.example.jp"], {}, "https://shop.example.com/"), {
    detected: false,
    status: "unknown"
  });
});

test("popup imports the observed signal builder instead of defining it", async () => {
  const popupSource = await readFile(new URL("../src/popup.js", import.meta.url), "utf8");

  assert.doesNotMatch(popupSource, /function buildObservedSignals/);
  assert.doesNotMatch(popupSource, /function inferOverseasTransfer/);
  assert.match(popupSource, /from "\.\/observedSignals\.js"/);
});

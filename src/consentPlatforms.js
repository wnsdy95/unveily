// Page-world calls to the big consent platforms (design 2026-12-06 §2). The
// popup passes these functions to chrome.scripting.executeScript({ world:
// "MAIN", func }), and Chrome sends only a function's own source to the page.
// So each one is self-contained (no imports, no names from this module) and
// never throws: a page that defines a fake or broken platform object gets a
// platform-free answer, not an error (Review Focus 4). Whatever a press
// changes is judged afterwards from the requests the page makes, never from
// what the platform object says.
//
// Each call below is the one its vendor documents, at the page named above it.
// Usercentrics: the UC_UI.denyAllConsents() / UC_UI.acceptAllConsents() calls
// could not be confirmed on a Usercentrics documentation page (its current
// docs describe a different object), so the platform is named but nothing is
// applied through it; its banner buttons stay the only path.

// What the page offers: { platform, canReject, canAccept, state }. Reads only.
export function probeConsentPlatforms() {
  const NONE = { platform: null, canReject: false, canAccept: false, state: "unknown" };
  const MAX_PURPOSES = 100;

  function read(owner, key) {
    try {
      return owner !== null && (typeof owner === "object" || typeof owner === "function") ? owner[key] : undefined;
    } catch {
      return undefined;
    }
  }
  function isObject(value) {
    return value !== null && (typeof value === "object" || typeof value === "function");
  }
  function isFunction(owner, key) {
    return typeof read(owner, key) === "function";
  }
  // A state call that throws marks the object as fake, not as a platform.
  function callState(owner, key) {
    const method = read(owner, key);
    if (typeof method !== "function") return { ok: true, value: undefined };
    try {
      return { ok: true, value: method.call(owner) };
    } catch {
      return { ok: false };
    }
  }

  // https://developer.onetrust.com/onetrust/docs/javascript-api
  // OneTrust.RejectAll(), OneTrust.AllowAll(); OneTrust.IsAlertBoxClosed()
  // is false while no valid choice is stored. Which choice it was is not
  // documented, so a stored one is "unknown".
  function oneTrust(page) {
    const api = read(page, "OneTrust");
    if (!isObject(api)) return null;
    const canReject = isFunction(api, "RejectAll");
    const canAccept = isFunction(api, "AllowAll");
    if (!canReject && !canAccept) return null;
    const closed = callState(api, "IsAlertBoxClosed");
    if (!closed.ok) return null;
    return { platform: "onetrust", canReject, canAccept, state: closed.value === false ? "none" : "unknown" };
  }

  // https://www.cookiebot.com/en/developer/
  // Cookiebot.submitCustomConsent(optinPreferences, optinStatistics,
  // optinMarketing); Cookiebot.hasResponse and Cookiebot.consent.preferences /
  // .statistics / .marketing report the stored choice.
  function cookiebot(page) {
    const api = read(page, "Cookiebot");
    if (!isObject(api) || !isFunction(api, "submitCustomConsent")) return null;
    let state = "unknown";
    const consent = read(api, "consent");
    const kinds = ["preferences", "statistics", "marketing"].map((key) => read(consent, key));
    if (read(api, "hasResponse") === false) state = "none";
    else if (read(api, "hasResponse") === true && kinds.every((value) => value === false)) state = "rejected";
    else if (read(api, "hasResponse") === true && kinds.every((value) => value === true)) state = "accepted";
    return { platform: "cookiebot", canReject: true, canAccept: true, state };
  }

  // https://developers.didomi.io/cmp/web-sdk/reference/api
  // window.Didomi: setUserDisagreeToAll(), setUserAgreeToAll();
  // shouldUserStatusBeCollected() is true while no choice is stored, and
  // getCurrentUserStatus().purposes lists each purpose with `enabled`.
  function didomi(page) {
    const api = read(page, "Didomi");
    if (!isObject(api)) return null;
    const canReject = isFunction(api, "setUserDisagreeToAll");
    const canAccept = isFunction(api, "setUserAgreeToAll");
    if (!canReject && !canAccept) return null;
    const collect = callState(api, "shouldUserStatusBeCollected");
    const status = callState(api, "getCurrentUserStatus");
    if (!collect.ok || !status.ok) return null;
    let state = "unknown";
    if (collect.value === true) {
      state = "none";
    } else if (collect.value === false) {
      const purposes = read(status.value, "purposes");
      let keys = [];
      try {
        keys = isObject(purposes) ? Object.keys(purposes).slice(0, MAX_PURPOSES) : [];
      } catch {
        keys = [];
      }
      if (keys.length > 0 && keys.every((key) => read(read(purposes, key), "enabled") === true)) state = "accepted";
    }
    return { platform: "didomi", canReject, canAccept, state };
  }

  // Named only (see the note at the top of this file).
  function usercentrics(page) {
    return isObject(read(page, "UC_UI")) || isObject(read(page, "__ucCmp"))
      ? { platform: "usercentrics", canReject: false, canAccept: false, state: "unknown" }
      : null;
  }

  try {
    const page = globalThis;
    return oneTrust(page) || cookiebot(page) || didomi(page) || usercentrics(page) || NONE;
  } catch {
    return NONE;
  }
}

// Applies "reject_all" or "accept_all" through the platform's own call.
// Answers { ok: true } or { ok: false, code: "UNSUPPORTED"|"NOT_FOUND"|"FAILED" }.
export function applyConsentPlatformChoice(platform, kind) {
  function read(owner, key) {
    try {
      return owner !== null && (typeof owner === "object" || typeof owner === "function") ? owner[key] : undefined;
    } catch {
      return undefined;
    }
  }

  try {
    if (kind !== "reject_all" && kind !== "accept_all") return { ok: false, code: "UNSUPPORTED" };
    const reject = kind === "reject_all";
    let owner;
    let method;
    let args = [];
    if (platform === "onetrust") {
      // https://developer.onetrust.com/onetrust/docs/javascript-api
      // RejectAll: consent off for every category except strictly necessary.
      // AllowAll: consent on for every category, host and vendor.
      owner = read(globalThis, "OneTrust");
      method = reject ? "RejectAll" : "AllowAll";
    } else if (platform === "cookiebot") {
      // https://www.cookiebot.com/en/developer/
      // submitCustomConsent(optinPreferences, optinStatistics, optinMarketing);
      // necessary cookies are not a parameter and stay on.
      owner = read(globalThis, "Cookiebot");
      method = "submitCustomConsent";
      args = [!reject, !reject, !reject];
    } else if (platform === "didomi") {
      // https://developers.didomi.io/cmp/web-sdk/reference/api
      // setUserDisagreeToAll / setUserAgreeToAll: every purpose and vendor
      // off / on; both record the choice and close the notice.
      owner = read(globalThis, "Didomi");
      method = reject ? "setUserDisagreeToAll" : "setUserAgreeToAll";
    } else {
      return { ok: false, code: "UNSUPPORTED" };
    }
    const call = read(owner, method);
    if (typeof call !== "function") return { ok: false, code: "NOT_FOUND" };
    call.apply(owner, args);
    return { ok: true };
  } catch {
    return { ok: false, code: "FAILED" };
  }
}

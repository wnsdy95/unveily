// Rebuilds the logo SVGs from the publisher's original wordmark artwork.
//
//   node scripts/brand/trace-logo.mjs <logo-wordmark.webp> [repoRoot]
//
// The artwork is a transparent webp (shield + "unveily"); it is not committed
// (it lives in the gitignored eval-data/mascot/). Needs Chrome (or set
// E2E_CHROME_PATH) and puppeteer-core; nothing else.
//
// What it does:
// 1. Decodes the webp in Chrome and builds three coverage masks: the text (its
//    alpha, right of the shield), the shield silhouette (its alpha) and the
//    white arrow (how far each shield pixel is from the fitted shield colour
//    towards the arrow colour).
// 2. Traces each mask at 50% with marching squares, smooths the outline a
//    little, splits it at sharp corners and fits cubic Béziers to it
//    (Schneider's algorithm, error under TOLERANCE source pixels).
// 3. Writes src/brand/logo-wordmark.svg (tight viewBox, source pixel scale)
//    and src/brand/logo-mark.svg (the shield and arrow alone, in the 250×270
//    box that compose.mjs draws the toolbar logo from). Colours are fixed:
//    text #1F212C, shield gradient #9478E8 → #664BD5 placed where the
//    artwork's own gradient has those colours, arrow #F8F7FD on top.
// 4. Renders the written wordmark at the source scale, aligned to it, and
//    prints the intersection over union per mask; fails below MIN_IOU.
//
// After changing logo-mark.svg, run `node scripts/brand/compose.mjs --logo .`
// for src/brand/toolbar/logo-{16,32}.png.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import puppeteer from "puppeteer-core";

const TOLERANCE = 0.4; // max curve error, source pixels
const MIN_IOU = 0.97;
const TEXT = "#1F212C", SHIELD_FROM = "#9478E8", SHIELD_TO = "#664BD5", ARROW = "#F8F7FD";

const [, , artwork, repoArg] = process.argv;
if (!artwork) throw new Error("usage: node scripts/brand/trace-logo.mjs <logo-wordmark.webp> [repoRoot]");
const ROOT = resolve(repoArg ?? dirname(dirname(dirname(fileURLToPath(import.meta.url)))));

function chromePath() {
  const candidates = [process.env.E2E_CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium"];
  const found = candidates.find((candidate) => candidate && existsSync(candidate));
  if (!found) throw new Error("Chrome was not found. Set E2E_CHROME_PATH to a Chrome executable.");
  return found;
}

// Draws images onto a W×H canvas in Chrome and returns the RGBA bytes.
async function pixels(page, draws, W, H) {
  const b64 = await page.evaluate(async ({ draws, W, H }) => {
    const c = document.createElement("canvas"); c.width = W; c.height = H; const x = c.getContext("2d");
    for (const { src, box } of draws) { const img = new Image(); img.src = src; await img.decode(); box ? x.drawImage(img, ...box) : x.drawImage(img, 0, 0); }
    const d = x.getImageData(0, 0, W, H).data; let s = "";
    for (let i = 0; i < d.length; i += 0x8000) s += String.fromCharCode.apply(null, d.subarray(i, i + 0x8000));
    return btoa(s);
  }, { draws, W, H });
  return Buffer.from(b64, "base64");
}

// ---------------------------------------------------------------------------
// Masks

function masks(d, W, H) {
  // full coverage is the commonest alpha among opaque pixels (253 in the artwork, not 255)
  const hist = new Array(256).fill(0); for (let i = 3; i < d.length; i += 4) hist[d[i]]++;
  let full = 200; for (let a = 200; a < 256; a++) if (hist[a] > hist[full]) full = a;
  const alpha = new Float32Array(W * H); for (let i = 0; i < W * H; i++) alpha[i] = Math.min(1, d[i * 4 + 3] / full);
  // the shield is the first run of covered columns; split in the middle of the gap after it
  const covered = (x) => { for (let y = 0; y < H; y++) if (alpha[y * W + x] >= 0.5) return true; return false; };
  let x0 = 0; while (!covered(x0)) x0++;
  let x1 = x0; while (covered(x1)) x1++;
  let x2 = x1; while (!covered(x2)) x2++;
  const split = Math.round((x1 + x2) / 2);
  const text = new Float32Array(W * H), shield = new Float32Array(W * H), arrow = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) (x >= split ? text : shield)[y * W + x] = alpha[y * W + x];
  // fit R, G, B of the shield as planes c = a + b·x + c·y over solid shield pixels
  const solid = (x, y) => { for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) if (alpha[(y + dy) * W + x + dx] < 0.97) return false; return true; };
  const fitPlanes = (keep) => {
    const M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], v = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (let y = 3; y < H - 3; y++) for (let x = 3; x < split; x++) {
      const i = y * W + x; if (!keep(i, x, y)) continue; const f = [1, x, y];
      for (let a = 0; a < 3; a++) { for (let b = 0; b < 3; b++) M[a][b] += f[a] * f[b]; for (let ch = 0; ch < 3; ch++) v[ch][a] += f[a] * d[i * 4 + ch]; }
    }
    return v.map((b) => {
      const m = M.map((row, k) => [...row, b[k]]);
      for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) if (r !== c) { const f = m[r][c] / m[c][c]; for (let k = c; k < 4; k++) m[r][k] -= f * m[c][k]; }
      return m.map((row, k) => row[3] / m[k][k]);
    });
  };
  let planes = fitPlanes((i, x, y) => d[i * 4 + 1] < 140 && solid(x, y));
  const at = (ch, x, y) => planes[ch][0] + planes[ch][1] * x + planes[ch][2] * y;
  planes = fitPlanes((i, x, y) => Math.abs(d[i * 4 + 1] - at(1, x, y)) < 12 && solid(x, y));
  let white = 0, n = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < split; x++) { const i = y * W + x; if (alpha[i] > 0.97 && d[i * 4] > 240 && d[i * 4 + 1] > 240) { white += (d[i * 4] + d[i * 4 + 1]) / 2; n++; } }
  white /= n;
  for (let y = 0; y < H; y++) for (let x = 0; x < split; x++) {
    const i = y * W + x; if (alpha[i] < 0.9) continue;
    const base = (at(0, x, y) + at(1, x, y)) / 2;
    arrow[i] = Math.max(0, Math.min(1, ((d[i * 4] + d[i * 4 + 1]) / 2 - base) / (white - base)));
  }
  return { text, shield, arrow, split, planes };
}

// ---------------------------------------------------------------------------
// Outlines: marching squares at 50%, linear interpolation along cell edges

function outlines(f, W, H) {
  const val = (x, y) => (x < 0 || y < 0 || x >= W || y >= H ? 0 : f[y * W + x]);
  const pts = new Map(), adj = new Map();
  const point = (key, ax, ay, bx, by) => {
    if (!pts.has(key)) { const a = val(ax, ay), t = (0.5 - a) / (val(bx, by) - a); pts.set(key, [ax + (bx - ax) * t + 0.5, ay + (by - ay) * t + 0.5]); }
    return key;
  };
  const link = (a, b) => { for (const [p, q] of [[a, b], [b, a]]) { if (!adj.has(p)) adj.set(p, []); adj.get(p).push(q); } };
  for (let y = -1; y < H; y++) for (let x = -1; x < W; x++) {
    const c = (val(x, y) >= 0.5 ? 8 : 0) | (val(x + 1, y) >= 0.5 ? 4 : 0) | (val(x + 1, y + 1) >= 0.5 ? 2 : 0) | (val(x, y + 1) >= 0.5 ? 1 : 0);
    if (c === 0 || c === 15) continue;
    const T = () => point(`h${x},${y}`, x, y, x + 1, y), B = () => point(`h${x},${y + 1}`, x, y + 1, x + 1, y + 1);
    const L = () => point(`v${x},${y}`, x, y, x, y + 1), R = () => point(`v${x + 1},${y}`, x + 1, y, x + 1, y + 1);
    const centre = (val(x, y) + val(x + 1, y) + val(x + 1, y + 1) + val(x, y + 1)) / 4 >= 0.5;
    if (c === 1 || c === 14) link(L(), B());
    else if (c === 2 || c === 13) link(B(), R());
    else if (c === 3 || c === 12) link(L(), R());
    else if (c === 4 || c === 11) link(T(), R());
    else if (c === 6 || c === 9) link(T(), B());
    else if (c === 7 || c === 8) link(L(), T());
    else if (c === 5) { if (centre) { link(L(), T()); link(B(), R()); } else { link(L(), B()); link(T(), R()); } }
    else if (centre) { link(T(), R()); link(L(), B()); } else { link(L(), T()); link(B(), R()); } // c === 10
  }
  const seen = new Set(), loops = [];
  for (const start of adj.keys()) {
    if (seen.has(start)) continue;
    const loop = []; let cur = start;
    while (cur !== undefined) { seen.add(cur); loop.push(pts.get(cur)); cur = adj.get(cur).find((k) => !seen.has(k)); }
    loops.push(loop);
  }
  return loops;
}

// ---------------------------------------------------------------------------
// Curve fitting (P. J. Schneider, "An Algorithm for Automatically Fitting
// Digitized Curves", Graphics Gems, 1990)

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]], add = (a, b) => [a[0] + b[0], a[1] + b[1]], mul = (a, s) => [a[0] * s, a[1] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1], len = (a) => Math.hypot(a[0], a[1]), unit = (a) => mul(a, 1 / (len(a) || 1));
const bez = (b, t) => { const s = 1 - t; return [0, 1].map((k) => s * s * s * b[0][k] + 3 * s * s * t * b[1][k] + 3 * s * t * t * b[2][k] + t * t * t * b[3][k]); };
const bez1 = (b, t) => { const s = 1 - t; return [0, 1].map((k) => 3 * s * s * (b[1][k] - b[0][k]) + 6 * s * t * (b[2][k] - b[1][k]) + 3 * t * t * (b[3][k] - b[2][k])); };
const bez2 = (b, t) => [0, 1].map((k) => 6 * (1 - t) * (b[2][k] - 2 * b[1][k] + b[0][k]) + 6 * t * (b[3][k] - 2 * b[2][k] + b[1][k]));
const area = (p) => p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]; return s + (a[0] * b[1] - b[0] * a[1]) / 2; }, 0);

function generate(P, u, t1, t2) {
  const p0 = P[0], p3 = P[P.length - 1];
  let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
  P.forEach((p, i) => {
    const t = u[i], s = 1 - t, b0 = s * s * s, b1 = 3 * s * s * t, b2 = 3 * s * t * t, b3 = t * t * t;
    const a1 = mul(t1, b1), a2 = mul(t2, b2), r = sub(p, add(mul(p0, b0 + b1), mul(p3, b2 + b3)));
    c00 += dot(a1, a1); c01 += dot(a1, a2); c11 += dot(a2, a2); x0 += dot(a1, r); x1 += dot(a2, r);
  });
  const det = c00 * c11 - c01 * c01, seg = len(sub(p3, p0));
  let al = det ? (x0 * c11 - x1 * c01) / det : 0, ar = det ? (c00 * x1 - c01 * x0) / det : 0;
  if (al < 1e-6 * seg || ar < 1e-6 * seg) al = ar = seg / 3;
  return [p0, add(p0, mul(t1, al)), add(p3, mul(t2, ar)), p3];
}

function fit(P, t1, t2, out) {
  if (P.length === 2) { const k = len(sub(P[1], P[0])) / 3; out.push([P[0], add(P[0], mul(t1, k)), add(P[1], mul(t2, k)), P[1]]); return; }
  const cum = [0]; for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + len(sub(P[i], P[i - 1])));
  let u = cum.map((v) => v / cum[cum.length - 1]), b = generate(P, u, t1, t2);
  const worst = () => { let m = 0, at = P.length >> 1; for (let i = 1; i < P.length - 1; i++) { const e = len(sub(bez(b, u[i]), P[i])); if (e > m) { m = e; at = i; } } return [m, at]; };
  let [err, at] = worst();
  for (let it = 0; err >= TOLERANCE && err < TOLERANCE * 4 && it < 20; it++) {
    u = u.map((t, i) => { const q = sub(bez(b, t), P[i]), q1 = bez1(b, t), q2 = bez2(b, t), den = dot(q1, q1) + dot(q, q2); return den ? Math.min(1, Math.max(0, t - dot(q, q1) / den)) : t; });
    b = generate(P, u, t1, t2); [err, at] = worst();
  }
  if (err < TOLERANCE) { out.push(b); return; }
  at = Math.max(1, Math.min(P.length - 2, at));
  const tc = unit(add(unit(add(unit(sub(P[at - 1], P[at])), unit(sub(P[at], P[at + 1])))), unit(sub(P[Math.max(0, at - 2)], P[Math.min(P.length - 1, at + 2)]))));
  fit(P.slice(0, at + 1), t1, tc, out);
  fit(P.slice(at), mul(tc, -1), t2, out);
}

const dedupe = (loop) => { const out = [loop[0]]; for (const p of loop.slice(1)) if (len(sub(p, out[out.length - 1])) >= 0.35) out.push(p); if (len(sub(out[0], out[out.length - 1])) < 0.35) out.pop(); return out; };
const smooth = (loop) => { let p = loop; for (let k = 0; k < 2; k++) p = p.map((q, i) => { const a = p[(i - 1 + p.length) % p.length], c = p[(i + 1) % p.length]; return [(a[0] + 2 * q[0] + c[0]) / 4, (a[1] + 2 * q[1] + c[1]) / 4]; }); return p; };

// indices where the outline turns more than 50° within ±4 px (joins such as
// the inside of the n; round caps turn far less)
function corners(loop) {
  const n = loop.length, wrap = (i) => ((i % n) + n) % n;
  const turn = loop.map((p, i) => {
    let j = i, k = i, sj = 0, sk = 0;
    while (sj < 4 && j > i - n / 2) { sj += len(sub(loop[wrap(j)], loop[wrap(j - 1)])); j--; }
    while (sk < 4 && k < i + n / 2) { sk += len(sub(loop[wrap(k + 1)], loop[wrap(k)])); k++; }
    return Math.acos(Math.max(-1, Math.min(1, dot(unit(sub(p, loop[wrap(j)])), unit(sub(loop[wrap(k)], p)))))) * 180 / Math.PI;
  });
  return turn.flatMap((t, i) => {
    if (t < 50) return [];
    for (let o = -6; o <= 6; o++) if (o && (turn[wrap(i + o)] > t || (turn[wrap(i + o)] === t && o < 0))) return [];
    return [i];
  });
}

const tangent = (P, i, dir) => { let acc = [0, 0]; for (let k = 1; k <= 3 && P[i + dir * k]; k++) acc = add(acc, unit(sub(P[i + dir * k], P[i]))); return unit(acc); };

function curves(mask, W, H, minArea) {
  return outlines(mask, W, H).filter((l) => Math.abs(area(l)) >= minArea).map((raw) => {
    const loop = dedupe(smooth(dedupe(raw))), n = loop.length, cs = corners(loop), segs = [];
    if (!cs.length) { const t = unit(sub(loop[1], loop[n - 1])); fit([...loop, loop[0]], t, mul(t, -1), segs); }
    else cs.forEach((a, c) => {
      const b = cs[(c + 1) % cs.length], P = [];
      for (let i = a; ; i = (i + 1) % n) { P.push(loop[i]); if (i === b && P.length > 1) break; }
      fit(P, tangent(P, 0, 1), tangent(P, P.length - 1, -1), segs);
    });
    return segs;
  });
}

// ---------------------------------------------------------------------------
// SVG output: absolute M, relative c, on a 0.1 grid without drift

const num = (v) => { const s = (v / 10).toFixed(1).replace(/\.0$/, "").replace(/^(-?)0\./, "$1."); return s === "-0" ? "0" : s; };
const nums = (list) => list.map(num).reduce((s, t) => (s && !t.startsWith("-") ? `${s} ${t}` : s + t), "");

function pathData(loops, map) {
  return loops.map((segs) => {
    const q = (p) => map(p).map((v) => Math.round(v * 10));
    const start = q(segs[0][0]); let cur = start; const rel = [];
    segs.forEach((b, k) => { const c = b.slice(1).map(q); if (k === segs.length - 1) c[2] = start; rel.push(...c.flatMap((p) => [p[0] - cur[0], p[1] - cur[1]])); cur = c[2]; });
    return `M${nums(start)}c${nums(rel)}z`;
  }).join("");
}

function bounds(loops) {
  const b = { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity };
  for (const segs of loops) for (const s of segs) for (let i = 0; i <= 32; i++) { const [x, y] = bez(s, i / 32); b.l = Math.min(b.l, x); b.r = Math.max(b.r, x); b.t = Math.min(b.t, y); b.b = Math.max(b.b, y); }
  return b;
}

// gradient endpoints along the direction in which the artwork's red and green
// fall, placed where its fitted colour reaches the two stop colours
function gradientLine(planes, shieldBox) {
  const [R, G] = planes, g = [(R[1] + G[1]) / 2, (R[2] + G[2]) / 2], dir = mul(unit(g), -1);
  const c = [(shieldBox.l + shieldBox.r) / 2, (shieldBox.t + shieldBox.b) / 2];
  const hex = (h, ch) => parseInt(h.slice(1 + ch * 2, 3 + ch * 2), 16);
  const along = (h) => [0, 1].reduce((s, ch) => { const P = planes[ch]; return s + (P[0] + P[1] * c[0] + P[2] * c[1] - hex(h, ch)) / -(P[1] * dir[0] + P[2] * dir[1]); }, 0) / 2;
  return [add(c, mul(dir, along(SHIELD_FROM))), add(c, mul(dir, along(SHIELD_TO)))];
}

function svg(viewBox, id, gradient, map, parts) {
  const [p1, p2] = gradient.map(map);
  const f = (v) => num(Math.round(v * 10));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" role="img" aria-label="unveily">
  <defs>
    <linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${f(p1[0])}" y1="${f(p1[1])}" x2="${f(p2[0])}" y2="${f(p2[1])}">
      <stop offset="0" stop-color="${SHIELD_FROM}"/>
      <stop offset="1" stop-color="${SHIELD_TO}"/>
    </linearGradient>
  </defs>
${parts.map((p) => `  <path ${p}/>`).join("\n")}
</svg>
`;
}

// ---------------------------------------------------------------------------

const browser = await puppeteer.launch({ executablePath: chromePath(), headless: true, args: ["--force-color-profile=srgb"] });
try {
  const page = await browser.newPage();
  await page.setContent("<body></body>");
  const src = "data:image/webp;base64," + readFileSync(artwork).toString("base64");
  const [W, H] = await page.evaluate(async (src) => { const i = new Image(); i.src = src; await i.decode(); return [i.naturalWidth, i.naturalHeight]; }, src);
  const m = masks(await pixels(page, [{ src }], W, H), W, H);
  const traced = { text: curves(m.text, W, H, 30), shield: curves(m.shield, W, H, 500), arrow: curves(m.arrow, W, H, 500) };

  // the wordmark: tight integer viewBox, source pixel scale
  const all = bounds([...traced.text, ...traced.shield]);
  const ox = Math.floor(all.l), oy = Math.floor(all.t), vw = Math.ceil(all.r) - ox, vh = Math.ceil(all.b) - oy;
  const shieldBox = bounds(traced.shield), gradient = gradientLine(m.planes, shieldBox);
  const toWord = (p) => [p[0] - ox, p[1] - oy];
  const wordmark = svg(`0 0 ${vw} ${vh}`, "unveilyShieldW", gradient, toWord, [
    `fill="url(#unveilyShieldW)" d="${pathData(traced.shield, toWord)}"`,
    `fill="${ARROW}" d="${pathData(traced.arrow, toWord)}"`,
    `fill="${TEXT}" fill-rule="evenodd" d="${pathData(traced.text, toWord)}"`
  ]);
  // the bare mark: shield and arrow fitted into 4..246 × 2..270 of a 250×270 box
  const k = Math.min(242 / (shieldBox.r - shieldBox.l), 268 / (shieldBox.b - shieldBox.t));
  const mx = (250 - (shieldBox.r - shieldBox.l) * k) / 2, my = 2 + (268 - (shieldBox.b - shieldBox.t) * k) / 2;
  const toMark = (p) => [(p[0] - shieldBox.l) * k + mx, (p[1] - shieldBox.t) * k + my];
  const mark = svg("0 0 250 270", "unveilyShield", gradient, toMark, [
    `fill="url(#unveilyShield)" d="${pathData(traced.shield, toMark)}"`,
    `fill="${ARROW}" d="${pathData(traced.arrow, toMark)}"`
  ]);
  writeFileSync(join(ROOT, "src/brand/logo-wordmark.svg"), wordmark);
  writeFileSync(join(ROOT, "src/brand/logo-mark.svg"), mark);
  console.log(`logo-wordmark.svg ${vw}×${vh} (${Buffer.byteLength(wordmark)} bytes), logo-mark.svg (${Buffer.byteLength(mark)} bytes)`);

  // check: the written wordmark against the artwork, per mask
  const uri = (s) => "data:image/svg+xml;base64," + Buffer.from(s).toString("base64");
  const box = [ox, oy, vw, vh];
  const full = await pixels(page, [{ src: uri(wordmark), box }], W, H);
  const arrowOnly = wordmark.replace(/\n {2}<path fill="url[^\n]*/, "").replace(/\n {2}<path fill="#1F212C"[^\n]*/, "");
  const arrow = await pixels(page, [{ src: uri(arrowOnly), box }], W, H);
  let failed = false;
  for (const [name, mask, cover] of [
    ["text", m.text, (i, x) => (x >= m.split ? full[i * 4 + 3] : 0)],
    ["shield", m.shield, (i, x) => (x < m.split ? full[i * 4 + 3] : 0)],
    ["arrow", m.arrow, (i) => arrow[i * 4 + 3]]
  ]) {
    let inter = 0, union = 0;
    for (let i = 0; i < W * H; i++) { const a = mask[i] >= 0.5, b = cover(i, i % W) >= 128; inter += a && b; union += a || b; }
    const iou = inter / union; console.log(`IoU ${name}: ${iou.toFixed(4)}`);
    if (name !== "arrow" && iou < MIN_IOU) failed = true;
  }
  if (failed) process.exitCode = 1;
} finally {
  await browser.close();
}

// node compose.mjs <framesDir> <toolbarFramesDir> <repoRoot>
// node compose.mjs --logo <repoRoot>   (only src/brand/toolbar/logo-{16,32}.png, from src/brand/logo-mark.svg)
import puppeteer from "puppeteer-core";
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
const logoOnly = process.argv[2] === "--logo";
const [framesDir, toolbarDir, repo] = logoOnly ? [null, null, process.argv[3]] : process.argv.slice(2);
const states = logoOnly ? [] : ["analyzing", "low", "medium", "high", "unknown"];
const frames = Object.fromEntries(states.map((s) => [s, readdirSync(join(framesDir, s)).filter((f) => f.endsWith(".png")).sort().map((f) => "data:image/png;base64," + readFileSync(join(framesDir, s, f)).toString("base64"))]));
const tframes = Object.fromEntries(states.map((s) => [s, readdirSync(join(toolbarDir, s)).filter((f) => f.endsWith(".png")).sort().map((f) => "data:image/png;base64," + readFileSync(join(toolbarDir, s, f)).toString("base64"))]));
const logoSvg = "data:image/svg+xml;base64," + readFileSync(join(repo, "src/brand/logo-mark.svg")).toString("base64");
const browser = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const page = await browser.newPage();
await page.setContent("<body></body>");
const out = logoOnly ? null : await page.evaluate(async ({ frames, tframes }) => {
  const load = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
  const canvas = (w, h) => { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; };
  const alphaBox = (img) => {
    const c = canvas(img.width, img.height); const x = c.getContext("2d"); x.drawImage(img, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data; let l = c.width, t = c.height, r = 0, b = 0;
    for (let y = 0; y < c.height; y++) for (let k = 0; k < c.width; k++) if (d[(y * c.width + k) * 4 + 3] > 8) { l = Math.min(l, k); r = Math.max(r, k); t = Math.min(t, y); b = Math.max(b, y); }
    return { l, t, r, b };
  };
  const union = (bs) => bs.reduce((a, b) => ({ l: Math.min(a.l, b.l), t: Math.min(a.t, b.t), r: Math.max(a.r, b.r), b: Math.max(a.b, b.b) }));
  // step-down resize for crisp small sizes
  const resize = (src, w, h) => { let cur = src; while (cur.width / 2 > w) { const c = canvas(Math.ceil(cur.width / 2), Math.ceil(cur.height / 2)); const x = c.getContext("2d"); x.imageSmoothingQuality = "high"; x.drawImage(cur, 0, 0, c.width, c.height); cur = c; } const c = canvas(w, h); const x = c.getContext("2d"); x.imageSmoothingQuality = "high"; x.drawImage(cur, 0, 0, w, h); return c; };
  const roundRect = (x, X, Y, W, H, R) => { x.beginPath(); x.moveTo(X + R, Y); x.arcTo(X + W, Y, X + W, Y + H, R); x.arcTo(X + W, Y + H, X, Y + H, R); x.arcTo(X, Y + H, X, Y, R); x.arcTo(X, Y, X + W, Y, R); x.closePath(); };
  const tile = (x, S, pad) => { const W = S - pad * 2; const g = x.createLinearGradient(0, pad, 0, pad + W); g.addColorStop(0, "#ECE6FD"); g.addColorStop(1, "#D3C8F6"); roundRect(x, pad, pad, W, W, W * 0.24); x.fillStyle = g; x.fill(); if (S >= 32) { x.lineWidth = Math.max(1, S / 64); x.strokeStyle = "rgba(110,90,200,0.28)"; x.stroke(); } };
  const mark = (x, S, kind) => {
    if (!kind) return;
    const m = Math.round(S * (S <= 16 ? 0.47 : 0.36)); const cx = S - m / 2 - S * 0.01, cy = S - m / 2 - S * 0.01;
    const ring = Math.max(1, S / 24);
    x.save(); x.translate(cx, cy);
    const colors = { low: "#2FA84F", medium: "#F2A516", high: "#E5484D", unknown: "#7A7F8C" };
    x.fillStyle = colors[kind];
    if (kind === "low") {
      const r = m / 2; x.beginPath(); x.moveTo(0, -r); x.quadraticCurveTo(r * 0.95, -r * 0.75, r * 0.9, -r * 0.45); x.lineTo(r * 0.9, r * 0.05); x.quadraticCurveTo(r * 0.85, r * 0.7, 0, r); x.quadraticCurveTo(-r * 0.85, r * 0.7, -r * 0.9, r * 0.05); x.lineTo(-r * 0.9, -r * 0.45); x.quadraticCurveTo(-r * 0.95, -r * 0.75, 0, -r); x.closePath();
      x.lineWidth = ring * 2; x.strokeStyle = "#fff"; x.stroke(); x.fill();
      x.beginPath(); x.moveTo(-r * 0.42, 0); x.lineTo(-r * 0.08, r * 0.32); x.lineTo(r * 0.45, -r * 0.3); x.lineWidth = Math.max(1.2, m * 0.15); x.lineCap = x.lineJoin = "round"; x.strokeStyle = "#fff"; x.stroke();
    } else {
      x.beginPath(); x.arc(0, 0, m / 2, 0, Math.PI * 2); x.lineWidth = ring * 2; x.strokeStyle = "#fff"; x.stroke(); x.fill();
      x.lineCap = "round"; x.strokeStyle = "#fff"; x.lineWidth = Math.max(1.4, m * 0.17);
      if (kind === "unknown") { x.beginPath(); x.arc(0, -m * 0.1, m * 0.17, Math.PI * 1.05, Math.PI * 2.35); x.lineTo(0, m * 0.08); x.stroke(); }
      else { x.beginPath(); x.moveTo(0, -m * 0.24); x.lineTo(0, m * 0.06); x.stroke(); }
      x.beginPath(); x.arc(0, m * 0.25, Math.max(0.7, m * 0.09), 0, Math.PI * 2); x.fillStyle = "#fff"; x.fill();
    }
    x.restore();
  };
  const marks = { analyzing: null, low: "low", medium: "medium", high: "high", unknown: "unknown" };
  const imgs = {}; const boxes = {};
  for (const [s, list] of Object.entries(frames)) { imgs[s] = await Promise.all(list.map(load)); boxes[s] = union(imgs[s].map(alphaBox)); }
  const all = union(Object.values(boxes));
  const timgs = {}; for (const [s, list] of Object.entries(tframes)) timgs[s] = await Promise.all(list.map(load));
  const tall = union(Object.values(timgs).flat().map(alphaBox));
  const tbox = (() => { const w = tall.r - tall.l; return { l: tall.l + w * 0.1, r: tall.r + w * 0.02, t: tall.t, b: tall.b }; })();
  const crop = (img, box, top = false) => { const side = Math.max(box.r - box.l, box.b - box.t) + 8; const c = canvas(side, side); const x = c.getContext("2d"); const cx = (box.l + box.r) / 2, cy = top ? box.t - 4 + side / 2 : (box.t + box.b) / 2; x.drawImage(img, cx - side / 2, cy - side / 2, side, side, 0, 0, side, side); return c; };
  const headBox = (s) => { const b = boxes[s]; const h = b.b - b.t; const w = b.r - b.l; const shift = w * 0.07; const hb = s === "analyzing" || s === "unknown" ? b : { l: b.l, r: b.r, t: b.t, b: b.t + h * 0.63 }; return { l: hb.l + shift + w * 0.06, r: hb.r + shift - w * 0.06, t: hb.t, b: hb.b }; };
  const sharpen = (c, amount) => { const x = c.getContext("2d"); const { width: w, height: h } = c; const src = x.getImageData(0, 0, w, h); const o = x.createImageData(w, h); const d = src.data, e = o.data;
    for (let y = 0; y < h; y++) for (let k = 0; k < w; k++) { const i = (y * w + k) * 4; for (let ch = 0; ch < 4; ch++) { const at = (yy, kk) => d[((Math.min(h - 1, Math.max(0, yy))) * w + Math.min(w - 1, Math.max(0, kk))) * 4 + ch];
      const v = 5 * at(y, k) - at(y - 1, k) - at(y + 1, k) - at(y, k - 1) - at(y, k + 1); e[i + ch] = ch === 3 ? d[i + 3] : Math.max(0, Math.min(255, d[i + ch] + (v - d[i + ch]) * amount)); } }
    x.putImageData(o, 0, 0); return c; };
  const faceBox = (s) => { const b = boxes[s]; const w = b.r - b.l, h = b.b - b.t; const side = h * 0.66; const cx = b.l + w * 0.585, cy = b.t + h * 0.44; return { l: cx - side / 2, r: cx + side / 2, t: cy - side / 2, b: cy + side / 2 }; };
  const fadeBottom = (c) => { const x = c.getContext("2d"); x.globalCompositeOperation = "destination-in"; const g = x.createLinearGradient(0, c.height * 0.72, 0, c.height); g.addColorStop(0, "rgba(0,0,0,1)"); g.addColorStop(1, "rgba(0,0,0,0)"); x.fillStyle = g; x.fillRect(0, 0, c.width, c.height); x.globalCompositeOperation = "source-over"; return c; };
  const iconFrame = (img, S, kind, withTile = true, state = null) => {
    const c = canvas(S, S); const x = c.getContext("2d"); const pad = S <= 16 ? 0 : S <= 48 ? Math.round(S / 32) : Math.round(S * 0.125);
    if (withTile) tile(x, S, pad);
    const inner = S - pad * 2; const art = Math.round(inner * (S <= 16 ? 0.98 : 0.86)); const off = pad + (inner - art) / 2;
    const boosted = (c) => { const o = canvas(c.width, c.height); const ox = o.getContext("2d"); ox.filter = "contrast(1.15) saturate(1.2)"; ox.drawImage(c, 0, 0); return o; };
    const faceState = state === "low" || state === "medium" || state === "high";
    const art2 = state ? sharpen(boosted(faceState ? fadeBottom(resize(crop(img, faceBox(state)), art, art)) : resize(crop(img, tbox), art, art)), S <= 16 ? 0.35 : 0.25) : resize(crop(img, all), art, art);
    x.drawImage(art2, off, off + (S <= 16 ? 0.5 : inner * 0.02));
    mark(x, S, kind); return c.toDataURL("image/png");
  };
  const result = { toolbar: {}, statics: {}, popup: {}, page: {} };
  for (const s of Object.keys(frames)) {
    const src = (s === "low" || s === "medium" || s === "high") ? imgs[s] : timgs[s];
    result.toolbar[s] = src.map((img) => ({ 16: iconFrame(img, 16, marks[s], true, s), 32: iconFrame(img, 32, marks[s], true, s), 64: iconFrame(img, 64, marks[s], true, s) }));
    const P = 192; const strip = canvas(P * imgs[s].length, P); const sx = strip.getContext("2d");
    imgs[s].forEach((img, i) => sx.drawImage(resize(crop(img, all), P, P), i * P, 0));
    result.popup[s] = strip.toDataURL("image/webp", 0.9);
    const last = imgs[s][imgs[s].length - 1]; result.page[s] = resize(crop(last, all), 96, 96).toDataURL("image/webp", 0.9);
  }
  const base = timgs.unknown[0];
  for (const S of [16, 32, 48, 128]) result.statics[S] = iconFrame(base, S, null, true, S <= 48 ? "unknown" : null);
  return result;
}, { frames, tframes });
// The toolbar logo (no verdict yet): the shield mark, drawn at 250:270, centred, full height.
const logo = await page.evaluate(async (logoSvg) => {
  const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = logoSvg; });
  const result = {};
  for (const S of [16, 32]) { const c = document.createElement("canvas"); c.width = S; c.height = S; const x = c.getContext("2d"); const h = S, w = Math.round(S * 250 / 270); x.drawImage(img, (S - w) / 2, 0, w, h); result[S] = c.toDataURL("image/png"); }
  return result;
}, logoSvg);
await browser.close();
const write = (p, dataUrl) => { mkdirSync(join(p, ".."), { recursive: true }); writeFileSync(p, Buffer.from(dataUrl.split(",")[1], "base64")); };
if (out) {
  for (const [s, list] of Object.entries(out.toolbar)) write(join(repo, `src/brand/legend/${s}.png`), list[list.length - 1][64]);
  for (const [s, list] of Object.entries(out.toolbar)) list.forEach((f, i) => { write(join(repo, `src/brand/toolbar/${s}/${String(i).padStart(2, "0")}-16.png`), f[16]); write(join(repo, `src/brand/toolbar/${s}/${String(i).padStart(2, "0")}-32.png`), f[32]); });
  for (const [s, d] of Object.entries(out.popup)) write(join(repo, `src/brand/popup/${s}.webp`), d);
  for (const [s, d] of Object.entries(out.page)) write(join(repo, `src/brand/page/${s}.webp`), d);
  write(join(repo, "icons/icon-16.png"), out.statics[16]); write(join(repo, "icons/icon-32.png"), out.statics[32]); write(join(repo, "icons/icon-48.png"), out.statics[48]); write(join(repo, "icons/icon.png"), out.statics[128]);
}
for (const S of [16, 32]) write(join(repo, `src/brand/toolbar/logo-${S}.png`), logo[S]);
console.log("written");

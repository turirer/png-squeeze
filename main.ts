// png-squeeze entry: rewrite every screenshot as the smallest lossless PNG this program can manage.
// For each image it decodes the stored PNG to RGBA, picks the narrowest colour type the pixels allow
// (palette at 256 colours or fewer, grey or grey+alpha for grey pictures, RGB when opaque, RGB with a
// transparent key when one colour is fully transparent and never opaque, RGBA otherwise), chooses each
// row's filter by the least sum of absolute signed filtered bytes, and deflates at level 9. The winning
// encoding is then retried with fixed Paeth and Sub filters and with the filtered deflate strategy, and
// the smallest file wins. Everything is deterministic: no clock, no randomness, sorted instance order,
// fixed tie-breaks everywhere, so two runs on the same set write byte-identical answers.
import { copyFileSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync, inflateSync, constants as ZC } from 'node:zlib';

// ---------- CRC-32 (PNG's) ----------
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf, start, end) {
  let c = -1;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

// ---------- PNG writing ----------
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  v.setUint32(8 + data.length, crc32(out, 4, 8 + data.length));
  return out;
}
function pngFile(width, height, colourType, extra, idat) {
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colourType;
  const parts = [
    Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
    chunk('IHDR', ihdr),
    ...extra,
    chunk('IDAT', idat),
    chunk('IEND', new Uint8Array(0)),
  ];
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

// ---------- PNG reading (expands every accepted colour type to RGBA) ----------
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}
function decodePng(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0;
  let height = 0;
  let colourType = 6;
  let palette = null;
  let trns = null;
  const idatParts = [];
  let at = 8;
  while (at + 12 <= bytes.length) {
    const len = view.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    const data = bytes.subarray(at + 8, at + 8 + len);
    at += 12 + len;
    if (type === 'IHDR') {
      const dv = new DataView(data.buffer, data.byteOffset, 13);
      width = dv.getUint32(0);
      height = dv.getUint32(4);
      colourType = data[9];
      if (data[8] !== 8 || data[12] !== 0) throw new Error('unsupported PNG');
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idatParts.push(data);
    else if (type === 'IEND') break;
  }
  const bpp = CHANNELS[colourType];
  const stride = width * bpp;
  const raw = inflateSync(idatParts.length === 1 ? idatParts[0] : Buffer.concat(idatParts));
  const samples = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const o = y * stride;
    const p = o - stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? samples[o + i - bpp] : 0;
      const b = y > 0 ? samples[p + i] : 0;
      const c = y > 0 && i >= bpp ? samples[p + i - bpp] : 0;
      const pred = ft === 0 ? 0 : ft === 1 ? a : ft === 2 ? b : ft === 3 ? (a + b) >> 1 : paeth(a, b, c);
      samples[o + i] = raw[src + i] + pred;
    }
  }
  const n = width * height;
  const rgba = new Uint8Array(n * 4);
  if (colourType === 6) rgba.set(samples);
  else if (colourType === 2) {
    const key = trns ? (trns[1] << 16) | (trns[3] << 8) | trns[5] : -1;
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 3, d += 4) {
      rgba[d] = samples[s];
      rgba[d + 1] = samples[s + 1];
      rgba[d + 2] = samples[s + 2];
      rgba[d + 3] = ((samples[s] << 16) | (samples[s + 1] << 8) | samples[s + 2]) === key ? 0 : 255;
    }
  } else if (colourType === 0) {
    const key = trns ? trns[1] : -1;
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const g = samples[i];
      rgba[d] = rgba[d + 1] = rgba[d + 2] = g;
      rgba[d + 3] = g === key ? 0 : 255;
    }
  } else if (colourType === 4) {
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 2, d += 4) {
      rgba[d] = rgba[d + 1] = rgba[d + 2] = samples[s];
      rgba[d + 3] = samples[s + 1];
    }
  } else {
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const e = samples[i];
      rgba[d] = palette[e * 3];
      rgba[d + 1] = palette[e * 3 + 1];
      rgba[d + 2] = palette[e * 3 + 2];
      rgba[d + 3] = trns && e < trns.length ? trns[e] : 255;
    }
  }
  return { width, height, rgba };
}

// ---------- What the pixels allow ----------
function analyse(rgba, n) {
  const colours = new Map(); // RGBA key -> pixel count
  let grey = true;
  let opaque = true;
  let greyKey = -1; // the one grey value that is fully transparent, if any
  let greyKeyOk = true;
  const opaqueGreys = new Set();
  let rgbKey = -1; // the one RGB value that is fully transparent, if any
  let rgbKeyOk = true;
  const opaqueRgbs = new Set();
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    const r = rgba[d];
    const g = rgba[d + 1];
    const b = rgba[d + 2];
    const a = rgba[d + 3];
    const key = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
    colours.set(key, (colours.get(key) || 0) + 1);
    if (r !== g || g !== b) grey = false;
    if (a !== 255) opaque = false;
    const rgb = (r << 16) | (g << 8) | b;
    if (a === 0) {
      if (greyKey === -1) greyKey = g;
      else if (greyKey !== g) greyKeyOk = false;
      if (rgbKey === -1) rgbKey = rgb;
      else if (rgbKey !== rgb) rgbKeyOk = false;
    } else if (a === 255) {
      opaqueGreys.add(g);
      opaqueRgbs.add(rgb);
    } else {
      greyKeyOk = false;
      rgbKeyOk = false;
    }
  }
  if (greyKey !== -1 && opaqueGreys.has(greyKey)) greyKeyOk = false;
  if (rgbKey !== -1 && opaqueRgbs.has(rgbKey)) rgbKeyOk = false;
  return { colours, grey, opaque, greyKey, greyKeyOk, rgbKey, rgbKeyOk };
}

// ---------- Candidate encodings (samples + the chunks they need) ----------
// Palette entries are keyed by the full RGBA colour, so a transparent pixel keeps its colour.
// Non-opaque entries come first (most frequent first), so tRNS stops at the last of them.
function paletteCandidate(rgba, n, colours) {
  const entries = [...colours.entries()].map(([key, count]) => ({ key, count, a: key & 0xff }));
  const byFreq = (x, y) => y.count - x.count || x.key - y.key;
  const nonOpaque = entries.filter((e) => e.a !== 255).sort(byFreq);
  const op = entries.filter((e) => e.a === 255).sort(byFreq);
  const ordered = [...nonOpaque, ...op];
  const indexOf = new Map(ordered.map((e, i) => [e.key, i]));
  const plte = new Uint8Array(ordered.length * 3);
  ordered.forEach((e, i) => {
    plte[i * 3] = (e.key >>> 24) & 0xff;
    plte[i * 3 + 1] = (e.key >>> 16) & 0xff;
    plte[i * 3 + 2] = (e.key >>> 8) & 0xff;
  });
  const extra = [chunk('PLTE', plte)];
  if (nonOpaque.length) extra.push(chunk('tRNS', Uint8Array.from(nonOpaque.map((e) => e.a))));
  const samples = new Uint8Array(n);
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    samples[i] = indexOf.get(((rgba[d] << 24) | (rgba[d + 1] << 16) | (rgba[d + 2] << 8) | rgba[d + 3]) >>> 0);
  }
  return { colourType: 3, bpp: 1, samples, extra };
}
function grey0Candidate(rgba, n, greyKey) {
  const samples = new Uint8Array(n);
  for (let i = 0, d = 0; i < n; i++, d += 4) samples[i] = rgba[d];
  const extra = greyKey >= 0 ? [chunk('tRNS', Uint8Array.of(0, greyKey))] : [];
  return { colourType: 0, bpp: 1, samples, extra };
}
function grey4Candidate(rgba, n) {
  const samples = new Uint8Array(n * 2);
  for (let i = 0, s = 0, d = 0; i < n; i++, s += 2, d += 4) {
    samples[s] = rgba[d];
    samples[s + 1] = rgba[d + 3];
  }
  return { colourType: 4, bpp: 2, samples, extra: [] };
}
function rgb2Candidate(rgba, n, rgbKey) {
  const samples = new Uint8Array(n * 3);
  for (let i = 0, s = 0, d = 0; i < n; i++, s += 3, d += 4) {
    samples[s] = rgba[d];
    samples[s + 1] = rgba[d + 1];
    samples[s + 2] = rgba[d + 2];
  }
  const extra =
    rgbKey >= 0
      ? [chunk('tRNS', Uint8Array.of(0, (rgbKey >> 16) & 0xff, 0, (rgbKey >> 8) & 0xff, 0, rgbKey & 0xff))]
      : [];
  return { colourType: 2, bpp: 3, samples, extra };
}

// ---------- Filtering ----------
function filterRowInto(type, cur, prev, bpp, out) {
  const n = cur.length;
  if (type === 0) {
    out.set(cur);
    return;
  }
  if (type === 1) {
    for (let i = 0; i < n; i++) out[i] = cur[i] - (i >= bpp ? cur[i - bpp] : 0);
    return;
  }
  if (type === 2) {
    for (let i = 0; i < n; i++) out[i] = cur[i] - (prev ? prev[i] : 0);
    return;
  }
  if (type === 3) {
    for (let i = 0; i < n; i++) out[i] = cur[i] - (((i >= bpp ? cur[i - bpp] : 0) + (prev ? prev[i] : 0)) >> 1);
    return;
  }
  for (let i = 0; i < n; i++) {
    const a = i >= bpp ? cur[i - bpp] : 0;
    const b = prev ? prev[i] : 0;
    const c = prev && i >= bpp ? prev[i - bpp] : 0;
    out[i] = cur[i] - paeth(a, b, c);
  }
}
// Sum of the row's bytes read as signed (-128..127), absolute; stops early once it cannot win.
function signedSum(row, limit) {
  let s = 0;
  for (let i = 0; i < row.length; i++) {
    const v = row[i];
    s += v < 128 ? v : 256 - v;
    if (s >= limit) return s;
  }
  return s;
}
// choose is a filter type for every row, or 'minsum': each row the type with the least signedSum.
function filterImage(samples, width, height, bpp, choose) {
  const stride = width * bpp;
  const raw = new Uint8Array(height * (stride + 1));
  const trials = [0, 1, 2, 3, 4].map(() => new Uint8Array(stride));
  for (let y = 0; y < height; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    let type = choose;
    if (choose === 'minsum') {
      let best = Infinity;
      for (let t = 0; t < 5; t++) {
        filterRowInto(t, cur, prev, bpp, trials[t]);
        const s = signedSum(trials[t], best);
        if (s < best) {
          best = s;
          type = t;
        }
      }
      raw.set(trials[type], y * (stride + 1) + 1);
    } else {
      filterRowInto(type, cur, prev, bpp, raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    }
    raw[y * (stride + 1)] = type;
  }
  return raw;
}
function buildPng(cand, width, height, filterChoice, zopts) {
  const raw = filterImage(cand.samples, width, height, cand.bpp, filterChoice);
  return pngFile(width, height, cand.colourType, cand.extra, deflateSync(raw, zopts));
}

// ---------- One image, squeezed ----------
function squeeze(rgba, width, height) {
  const n = width * height;
  const a = analyse(rgba, n);
  const cands = [];
  if (a.colours.size <= 256) cands.push(paletteCandidate(rgba, n, a.colours));
  if (a.grey) {
    if (a.greyKeyOk) cands.push(grey0Candidate(rgba, n, a.greyKey));
    cands.push(grey4Candidate(rgba, n));
  } else if (a.opaque) cands.push(rgb2Candidate(rgba, n, -1));
  else if (a.rgbKeyOk) cands.push(rgb2Candidate(rgba, n, a.rgbKey));
  if (cands.length === 0) cands.push({ colourType: 6, bpp: 4, samples: rgba, extra: [] });

  let best = null;
  let bestCand = null;
  for (const cand of cands) {
    const png = buildPng(cand, width, height, 'minsum', { level: 9 });
    if (!best || png.length < best.length) {
      best = png;
      bestCand = cand;
    }
  }
  for (const f of [4, 1]) {
    const png = buildPng(bestCand, width, height, f, { level: 9 });
    if (png.length < best.length) best = png;
  }
  const alt = buildPng(bestCand, width, height, 'minsum', { level: 9, strategy: ZC.Z_FILTERED });
  if (alt.length < best.length) best = alt;
  // A bigger deflate memory sometimes finds a few more matches on the big streams.
  const deep = buildPng(bestCand, width, height, 'minsum', { level: 9, memLevel: 9 });
  if (deep.length < best.length) best = deep;
  return best;
}

// ---------- The set ----------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  if (!statSync(join(I, id)).isDirectory()) continue;
  const inPath = join(I, id, 'image.png');
  const outPath = join(O, id, 'image.png');
  mkdirSync(join(O, id), { recursive: true });
  try {
    const input = new Uint8Array(readFileSync(inPath));
    const { width, height, rgba } = decodePng(input);
    const png = squeeze(rgba, width, height);
    // The stored input is itself a valid answer; never hand back something larger.
    writeFileSync(outPath, png.length < input.length ? png : input);
  } catch {
    copyFileSync(inPath, outPath);
  }
}

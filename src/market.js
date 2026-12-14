// Loads cached bars and builds the market view the engine trades against.
//
// Causality contract (this is what "agents know nothing about the data ahead" rests on):
//   * The simulation clock is an hourly UTC grid. Grid hour g is the instant T_g = start + g hours.
//   * known[a][g]   = index of asset a's latest bar that had fully CLOSED by T_g (or -1).
//   * fillBar[a][g] = index of the bar that OPENS inside [T_g, T_g + 1h) (or -1 if the market is shut).
//   * Every indicator at bar i is computed from bars <= i only.
// A decision taken at T_g reads indicators at known[a][g] and is filled at the open of fillBar[a][g],
// which always lies at or after T_g. Nothing later than the decision instant is ever readable.

import { readFile } from 'node:fs/promises';
import { TOURNAMENT, UNIVERSE, COSTS, PATHS, HOUR } from './config.js';

export const LOOKBACKS = [4, 8, 12, 24, 48, 96, 168, 336];
export const VOL_WINDOWS = [24, 72, 168];
export const RSI_WINDOWS = [6, 14, 28];

/** Feature ids. Each is a Float32Array per asset, indexed by bar. NaN = not enough history yet. */
export const FEAT = (() => {
  const ids = {};
  let n = 0;
  ids.lr1 = n++;
  ids.volRatio = n++;
  for (const L of LOOKBACKS) {
    ids[`mom${L}`] = n++;
    ids[`sma${L}`] = n++; // close / SMA_L - 1
    ids[`z${L}`] = n++; // (close - SMA_L) / stdev_L(close)
    ids[`don${L}`] = n++; // position inside the L-bar high/low channel, 0..1
  }
  for (const L of VOL_WINDOWS) ids[`vol${L}`] = n++; // stdev of 1-bar log returns
  for (const L of RSI_WINDOWS) ids[`rsi${L}`] = n++;
  ids.count = n;
  return ids;
})();

function rollingMean(src, L) {
  const out = new Float32Array(src.length).fill(NaN);
  let sum = 0;
  for (let i = 0; i < src.length; i++) {
    sum += src[i];
    if (i >= L) sum -= src[i - L];
    if (i >= L - 1) out[i] = sum / L;
  }
  return out;
}

function rollingStd(src, L, from = 0) {
  const out = new Float32Array(src.length).fill(NaN);
  let sum = 0;
  let sq = 0;
  for (let i = from; i < src.length; i++) {
    sum += src[i];
    sq += src[i] * src[i];
    if (i - from >= L) {
      sum -= src[i - L];
      sq -= src[i - L] * src[i - L];
    }
    if (i - from >= L - 1) {
      const mean = sum / L;
      out[i] = Math.sqrt(Math.max(0, sq / L - mean * mean));
    }
  }
  return out;
}

/** Rolling max (dir=1) or min (dir=-1) with a monotonic deque. */
function rollingExtreme(src, L, dir) {
  const out = new Float32Array(src.length).fill(NaN);
  const dq = new Int32Array(src.length);
  let head = 0;
  let tail = 0;
  for (let i = 0; i < src.length; i++) {
    while (tail > head && (src[dq[tail - 1]] - src[i]) * dir <= 0) tail--;
    dq[tail++] = i;
    if (dq[head] <= i - L) head++;
    if (i >= L - 1) out[i] = src[dq[head]];
  }
  return out;
}

/** Causal indicator set for one asset. */
export function computeFeatures(bars) {
  const n = bars.c.length;
  const c = Float64Array.from(bars.c);
  const F = new Array(FEAT.count);

  const lr1 = new Float64Array(n);
  for (let i = 1; i < n; i++) lr1[i] = Math.log(c[i] / c[i - 1]);
  F[FEAT.lr1] = Float32Array.from(lr1);
  F[FEAT.lr1][0] = NaN;

  const vMean = rollingMean(Float64Array.from(bars.v), 24);
  const vr = new Float32Array(n).fill(NaN);
  for (let i = 0; i < n; i++) if (vMean[i] > 0) vr[i] = bars.v[i] / vMean[i];
  F[FEAT.volRatio] = vr;

  for (const L of LOOKBACKS) {
    const mom = new Float32Array(n).fill(NaN);
    for (let i = L; i < n; i++) mom[i] = Math.log(c[i] / c[i - L]);
    F[FEAT[`mom${L}`]] = mom;

    const mean = rollingMean(c, L);
    const sd = rollingStd(c, L);
    const sma = new Float32Array(n).fill(NaN);
    const z = new Float32Array(n).fill(NaN);
    for (let i = L - 1; i < n; i++) {
      sma[i] = c[i] / mean[i] - 1;
      z[i] = sd[i] > 0 ? (c[i] - mean[i]) / sd[i] : 0;
    }
    F[FEAT[`sma${L}`]] = sma;
    F[FEAT[`z${L}`]] = z;

    const hi = rollingExtreme(Float64Array.from(bars.h), L, 1);
    const lo = rollingExtreme(Float64Array.from(bars.l), L, -1);
    const don = new Float32Array(n).fill(NaN);
    for (let i = L - 1; i < n; i++) don[i] = hi[i] > lo[i] ? (c[i] - lo[i]) / (hi[i] - lo[i]) : 0.5;
    F[FEAT[`don${L}`]] = don;
  }

  for (const L of VOL_WINDOWS) F[FEAT[`vol${L}`]] = rollingStd(lr1, L, 1);

  for (const L of RSI_WINDOWS) {
    const rsi = new Float32Array(n).fill(NaN);
    let up = 0;
    let dn = 0;
    for (let i = 1; i < n; i++) {
      const d = c[i] - c[i - 1];
      const u = d > 0 ? d : 0;
      const w = d < 0 ? -d : 0;
      if (i <= L) {
        up += u / L;
        dn += w / L;
      } else {
        up = (up * (L - 1) + u) / L;
        dn = (dn * (L - 1) + w) / L;
      }
      if (i >= L) rsi[i] = up + dn > 0 ? (100 * up) / (up + dn) : 50;
    }
    F[FEAT[`rsi${L}`]] = rsi;
  }
  return F;
}

/**
 * Builds the aligned market from raw bar sets.
 * @param {Array<{sym,cls,t,o,h,l,c,v}>} rawAssets
 * @param {{halfSpreadBps?: Record<string, number>}} liveSpreads
 */
export function buildMarket(rawAssets, liveSpreads = {}, opts = {}) {
  const start = opts.startTime ?? TOURNAMENT.startTime;
  let lastClose = 0;
  for (const a of rawAssets) lastClose = Math.max(lastClose, a.t[a.t.length - 1] + HOUR);
  const G = Math.floor((lastClose - start) / HOUR) + 1; // grid hours 0..G-1

  const assets = rawAssets.map((raw, index) => {
    const meta = UNIVERSE.find((u) => u.sym === raw.sym) ?? { name: raw.sym, cls: raw.cls };
    const n = raw.t.length;
    const known = new Int32Array(G).fill(-1);
    const fillBar = new Int32Array(G).fill(-1);
    let k = -1;
    let f = 0;
    for (let g = 0; g < G; g++) {
      const T = start + g * HOUR;
      while (k + 1 < n && raw.t[k + 1] + HOUR <= T) k++;
      known[g] = k;
      while (f < n && raw.t[f] < T) f++;
      if (f < n && raw.t[f] < T + HOUR) fillBar[g] = f;
    }
    const costs = COSTS[raw.cls];
    const live = liveSpreads.halfSpreadBps?.[raw.sym];
    // Live quotes can only widen the default half-spread: a single calm snapshot must not make
    // trading cheaper than a conservative floor.
    const halfSpreadBps = Math.max(costs.halfSpreadBps, live ?? 0);
    return {
      index,
      sym: raw.sym,
      name: meta.name,
      cls: raw.cls,
      t: Float64Array.from(raw.t),
      o: Float64Array.from(raw.o),
      h: Float64Array.from(raw.h),
      l: Float64Array.from(raw.l),
      c: Float64Array.from(raw.c),
      v: Float64Array.from(raw.v),
      F: computeFeatures(raw),
      known,
      fillBar,
      barsPerYear: raw.cls === 'crypto' ? 8760 : 252 * 7,
      halfSpread: halfSpreadBps / 1e4,
      fee: costs.feeBps / 1e4,
    };
  });

  return { start, G, assets };
}

/**
 * Grid hours at which rounds end. Returns an ascending Int32Array of up to `rounds` boundaries.
 */
export function roundSchedule(market, cfg) {
  const out = [];
  if (cfg.roundClock === 'fixed') {
    for (let g = cfg.hoursPerRound; g < market.G && out.length < cfg.rounds; g += cfg.hoursPerRound) out.push(g);
    return Int32Array.from(out);
  }
  const ref = market.assets.find((a) => a.sym === cfg.sessionReference) ?? market.assets.find((a) => a.cls !== 'crypto');
  if (!ref) throw new Error("roundClock 'session' needs a session-traded market; use roundClock 'fixed'.");
  let seen = 0;
  for (let g = 1; g < market.G && out.length < cfg.rounds; g++) {
    if (ref.known[g] > ref.known[g - 1]) {
      seen += ref.known[g] - ref.known[g - 1];
      if (seen >= cfg.barsPerRound) {
        out.push(g);
        seen = 0;
      }
    }
  }
  return Int32Array.from(out);
}

/**
 * Reads the on-disk cache written by `src/fetch.js`.
 * @param {string[]} [symbols] restrict to these symbols (default: the whole universe)
 */
export async function loadRawAssets(symbols) {
  const raws = [];
  for (const u of UNIVERSE) {
    if (symbols && !symbols.includes(u.sym)) continue;
    const file = new URL(`${u.sym}.json`, PATHS.cache);
    try {
      raws.push(JSON.parse(await readFile(file, 'utf8')));
    } catch {
      throw new Error(`No cached bars for ${u.sym}. Run \`npm run fetch\` first.`);
    }
  }
  let spreads = {};
  try {
    spreads = JSON.parse(await readFile(new URL('_spreads.json', PATHS.cache), 'utf8'));
  } catch {
    /* defaults apply */
  }
  return { raws, spreads };
}

export async function loadMarket(symbols) {
  const { raws, spreads } = await loadRawAssets(symbols);
  return buildMarket(raws, spreads);
}

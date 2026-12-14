// Turns an agent's genome into target portfolio weights at one decision instant.
//
// The only market inputs are (a) indicator values at each asset's latest CLOSED bar and
// (b) current mark prices, both supplied by the engine for the decision time. See market.js.

import { FEAT } from './market.js';
import { hash01 } from './rng.js';
import { HOUR, RISK } from './config.js';

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const num = (x, fallback = 0) => (Number.isFinite(x) ? x : fallback);

/** Per-agent mutable state the strategy needs between decisions. */
export function initStrategyState(agent) {
  const n = agent.universe.length;
  const g = agent.genes.length;
  return {
    geneState: new Float32Array(g * n), // breakout / shock latches
    prevScore: new Float32Array(g * n),
    prevPrice: new Float64Array(n),
    perf: new Float64Array(g), // running skill estimate per rule (for adaptive agents)
    hasPrev: false,
  };
}

/** Hourly sigma used to normalise signals and size positions. */
function sigmaOf(F, bar) {
  let s = F[FEAT.vol72][bar];
  if (!(s > 0)) s = F[FEAT.vol24][bar];
  return s > 0 ? s : 0.01;
}

/** Score in [-1, 1] for one rule on one asset. Missing history → 0 (no opinion). */
function geneScore(gene, agent, slot, stateIdx, st, F, bar, sigma, g, time) {
  switch (gene.type) {
    case 'trend': {
      const fast = F[FEAT[`sma${gene.fast}`]][bar];
      const slow = F[FEAT[`sma${gene.slow}`]][bar];
      if (!Number.isFinite(fast) || !Number.isFinite(slow)) return 0;
      const x = (1 + slow) / (1 + fast) - 1; // SMA_fast / SMA_slow - 1
      return Math.tanh((3 * x) / (sigma * Math.sqrt(gene.slow)));
    }
    case 'momentum': {
      const m = F[FEAT[`mom${gene.L}`]][bar];
      return Number.isFinite(m) ? Math.tanh(m / (sigma * Math.sqrt(gene.L))) : 0;
    }
    case 'reversion': {
      const z = F[FEAT[`z${gene.L}`]][bar];
      if (!Number.isFinite(z)) return 0;
      const a = Math.abs(z);
      if (a < gene.dead) return 0;
      return -Math.sign(z) * Math.min(1, (a - gene.dead) / (gene.full - gene.dead));
    }
    case 'rsi': {
      const r = F[FEAT[`rsi${gene.L}`]][bar];
      if (!Number.isFinite(r)) return 0;
      const hi = 100 - gene.lo;
      if (r < gene.lo) return gene.dir * Math.min(1, (gene.lo - r) / 15);
      if (r > hi) return -gene.dir * Math.min(1, (r - hi) / 15);
      return 0;
    }
    case 'breakout': {
      const d = F[FEAT[`don${gene.L}`]][bar];
      if (!Number.isFinite(d)) return 0;
      let s = st.geneState[stateIdx];
      if (d >= 1 - gene.band) s = 1;
      else if (d <= gene.band) s = -1;
      else if (gene.exitMid && ((s > 0 && d < 0.5) || (s < 0 && d > 0.5))) s = 0;
      st.geneState[stateIdx] = s;
      return s;
    }
    case 'shock': {
      let s = st.geneState[stateIdx] * Math.pow(gene.decay, agent.cadence);
      const r = F[FEAT.lr1][bar];
      if (Number.isFinite(r) && Math.abs(r) > gene.k * sigma) s = Math.sign(r) * gene.follow;
      if (Math.abs(s) < 0.05) s = 0;
      st.geneState[stateIdx] = s;
      return s;
    }
    case 'volume': {
      let s = st.geneState[stateIdx] * Math.pow(gene.decay, agent.cadence);
      const vr = F[FEAT.volRatio][bar];
      const m = F[FEAT[`mom${gene.L}`]][bar];
      if (vr > gene.k && Number.isFinite(m) && m !== 0) s = Math.sign(m) * gene.follow;
      if (Math.abs(s) < 0.05) s = 0;
      st.geneState[stateIdx] = s;
      return s;
    }
    case 'clock': {
      const hour = Math.floor(time / HOUR) % 24;
      const dow = (Math.floor(time / 86400) + 4) % 7; // 0 = Sunday
      const weekend = dow === 0 || dow === 6;
      if ((gene.days === 'weekdays' && weekend) || (gene.days === 'weekend' && !weekend)) return gene.off * gene.dir;
      const inWindow = (hour - gene.startHour + 24) % 24 < gene.len;
      return inWindow ? gene.dir : gene.off * gene.dir;
    }
    case 'noise':
      return hash01(agent.id * 131 + slot, Math.floor((g + agent.phase) / gene.flip)) < 0.5 ? -1 : 1;
    default:
      return 0;
  }
}

/**
 * Computes target weights (fractions of equity, signed) for every market the agent trades.
 * @returns {number} gross target exposure (sum of |weights|)
 */
export function decide(agent, st, market, g, marks, roundReturn, out) {
  const { assets } = market;
  const uni = agent.universe;
  const n = uni.length;
  const nG = agent.genes.length;
  const time = market.start + g * HOUR;

  const sig = new Array(n);
  const bars = new Array(n);
  for (let k = 0; k < n; k++) {
    const a = assets[uni[k]];
    bars[k] = a.known[g];
    sig[k] = bars[k] >= 0 ? sigmaOf(a.F, bars[k]) : 0.01;
  }

  // Adaptive agents grade each rule on what its last call earned, using only prices seen so far.
  if (agent.eta > 0 && st.hasPrev) {
    for (let gi = 0; gi < nG; gi++) {
      let acc = 0;
      for (let k = 0; k < n; k++) {
        const p0 = st.prevPrice[k];
        const p1 = marks[uni[k]];
        if (p0 > 0 && p1 > 0) acc += (st.prevScore[gi * n + k] * (p1 / p0 - 1)) / (sig[k] * Math.sqrt(agent.cadence));
      }
      st.perf[gi] = 0.9 * st.perf[gi] + 0.1 * clamp(acc / n, -3, 3);
    }
  }

  let wSum = 0;
  const gw = new Array(nG);
  for (let gi = 0; gi < nG; gi++) {
    gw[gi] = agent.genes[gi].w * (agent.eta > 0 ? Math.exp(agent.eta * st.perf[gi]) : 1);
    wSum += gw[gi];
  }

  const raw = new Float64Array(n);
  for (let gi = 0; gi < nG; gi++) {
    const gene = agent.genes[gi];
    const w = gw[gi] / wSum;
    if (gene.type === 'xs') {
      // Cross-sectional rank of volatility-adjusted momentum inside the agent's own universe.
      const vals = [];
      for (let k = 0; k < n; k++) {
        const m = bars[k] >= 0 ? assets[uni[k]].F[FEAT[`mom${gene.L}`]][bars[k]] : NaN;
        if (Number.isFinite(m)) vals.push([m / (sig[k] * Math.sqrt(gene.L)), k]);
      }
      const scores = new Float32Array(n);
      if (vals.length >= 2) {
        vals.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
        for (let r = 0; r < vals.length; r++) scores[vals[r][1]] = gene.dir * ((2 * r) / (vals.length - 1) - 1);
      }
      for (let k = 0; k < n; k++) {
        st.prevScore[gi * n + k] = scores[k];
        raw[k] += w * scores[k];
      }
    } else {
      for (let k = 0; k < n; k++) {
        const s = bars[k] >= 0 ? geneScore(gene, agent, k, gi * n + k, st, assets[uni[k]].F, bars[k], sig[k], g, time) : 0;
        st.prevScore[gi * n + k] = s;
        raw[k] += w * s;
      }
    }
  }
  for (let k = 0; k < n; k++) st.prevPrice[k] = marks[uni[k]];
  st.hasPrev = true;

  let absSum = 0;
  for (let k = 0; k < n; k++) {
    let r = agent.bias + raw[k];
    if (agent.longOnly && r < 0) r = 0;
    raw[k] = clamp(r, -1, 1);
    absSum += Math.abs(raw[k]);
  }
  // Mandate: no hiding in cash. With no opinion, hold the basket in the agent's resting stance.
  if (absSum < 0.08 * n) {
    for (let k = 0; k < n; k++) raw[k] = 0.5 * agent.rest;
    absSum = 0.5 * n;
  }

  // Volatility-target sizing: inverse-vol weights, assumed 0.5 pairwise correlation.
  let sum = 0;
  let sumSq = 0;
  for (let k = 0; k < n; k++) {
    sum += raw[k];
    sumSq += raw[k] * raw[k];
  }
  const portVol = Math.sqrt(0.5 * sumSq + 0.5 * sum * sum) || 1e-9;
  let liveVol = agent.riskTarget * clamp(absSum / n, 0.4, 1);

  if (agent.regime !== 'none') {
    let ratio = 0;
    let cnt = 0;
    for (let k = 0; k < n; k++) {
      if (bars[k] < 0) continue;
      const F = assets[uni[k]].F;
      const short = F[FEAT.vol24][bars[k]];
      const long = F[FEAT.vol168][bars[k]];
      if (short > 0 && long > 0) {
        ratio += short / long;
        cnt++;
      }
    }
    if (cnt) {
      ratio /= cnt;
      if (agent.regime === 'calm' && ratio > 1.3) liveVol *= 0.5;
      if (agent.regime === 'storm' && ratio < 0.8) liveVol *= 0.5;
    }
  }
  // Survival instinct: the agent knows the round's biggest loser dies.
  if (agent.brake && roundReturn < -agent.brake.thr) liveVol *= agent.brake.cut;
  const scale = Math.max(liveVol, RISK.floorVol) / portVol;

  let gross = 0;
  for (let k = 0; k < n; k++) {
    const a = assets[uni[k]];
    const annVol = sig[k] * Math.sqrt(a.barsPerYear);
    out[k] = num((raw[k] / annVol) * scale);
    gross += Math.abs(out[k]);
  }
  if (gross > agent.maxLev) {
    const f = agent.maxLev / gross;
    for (let k = 0; k < n; k++) out[k] *= f;
    gross = agent.maxLev;
  }
  return gross;
}

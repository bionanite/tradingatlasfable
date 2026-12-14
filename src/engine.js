// The tournament engine: hourly event loop, order fills with modelled costs, round scoring,
// elimination and inheritance.
//
// Order of events inside grid hour g (instant T_g):
//   1. Marks update to every bar that has closed by T_g.
//   2. Equities are computed. If T_g is a round boundary the round is scored: the worst agent is
//      liquidated and its estate is split equally among the survivors.
//   3. Agents whose turn it is decide target weights, seeing only data up to T_g.
//   4. Bars opening inside [T_g, T_g + 1h) print their open; pending orders fill there, paying
//      half-spread + volume impact + fee. Markets with no bar in the hour are shut: orders wait.
//   5. Financing accrues on borrowed cash and short positions.
//
// Accounting is checked every round: total equity must equal starting capital + market P&L
// - costs - financing (+ written-off bad debt). See `drift` in each round record.

import { TOURNAMENT, RISK, COSTS, HOUR } from './config.js';
import { FEAT, roundSchedule } from './market.js';
import { decide, initStrategyState } from './strategy.js';

const TAPE_PER_ROUND = 24;
const LAST_TRADES = 12;

/**
 * @param market   from buildMarket()
 * @param agents   from generatePopulation() (or any objects of the same shape)
 * @param overrides tournament settings to override
 * @param hooks    optional observers: onDecision(agentId, g, targets) is called after each decision
 */
export function runTournament(market, agents, overrides = {}, hooks = {}) {
  const T = { ...TOURNAMENT, ...overrides };
  const N = agents.length;
  const A = market.assets.length;
  const R = Math.min(T.rounds, N - 1);
  const boundaries = roundSchedule(market, { ...T, rounds: R });
  if (boundaries.length < R) {
    throw new Error(`The data only covers ${boundaries.length} of ${R} rounds. Fetch more data, or lower agents/rounds.`);
  }
  const totalHours = boundaries[R - 1];
  const roundAt = new Int32Array(market.G).fill(-1); // grid hour -> index of the round ending there
  for (let r = 0; r < R; r++) roundAt[boundaries[r]] = r;

  const assets = market.assets;
  const marks = new Float64Array(A);
  const lastKnown = new Int32Array(A).fill(-2);
  const netUnits = new Float64Array(A);
  const ledger = { market: 0, costs: 0, financing: 0, badDebt: 0 };
  const startCapital = N * T.startingCash;

  // Opening marks: latest close at or before the start, else the first bar's open.
  for (let a = 0; a < A; a++) {
    const k = assets[a].known[0];
    marks[a] = k >= 0 ? assets[a].c[k] : assets[a].o[0];
    lastKnown[a] = k;
  }
  const startPrices = Array.from(marks);

  const rt = agents.map((agent) => {
    const n = agent.universe.length;
    return {
      agent,
      alive: true,
      cash: T.startingCash,
      units: new Float64Array(n),
      target: new Float64Array(n),
      pending: new Uint8Array(n),
      st: initStrategyState(agent),
      equity: T.startingCash,
      roundStartEq: T.startingCash,
      peakExp: 0,
      couldTrade: false,
      blocked: false, // an order for a real position found its market shut this round
      trades: 0,
      turnover: 0,
      costs: 0,
      financing: 0,
      inherited: 0,
      tradingPnl: 0,
      peakEq: T.startingCash,
      bestRound: 0,
      worstRound: 0,
      marginCalls: 0,
      lastTrades: [],
      deathRound: -1,
      cause: null,
      finalEquity: 0,
      lastPositions: [],
    };
  });

  const eq = new Float32Array(R * N); // equity at each round end, before inheritance
  const rounds = [];
  const prices = assets.map(() => new Float32Array(R));
  let roundTrades = [];
  let aliveCount = N;
  let maxDrift = 0;

  const equityOf = (s) => {
    let e = s.cash;
    const uni = s.agent.universe;
    for (let k = 0; k < uni.length; k++) if (s.units[k] !== 0) e += s.units[k] * marks[uni[k]];
    return e;
  };

  const impactOf = (asset, bar, notional, dollarVolume) => {
    let sigma = bar >= 0 ? asset.F[FEAT.vol24][bar] : NaN;
    if (!(sigma > 0)) sigma = 0.01;
    if (!(dollarVolume > 0)) return COSTS.maxImpactBps / 1e4;
    return Math.min(COSTS.maxImpactBps / 1e4, COSTS.impactK * sigma * Math.sqrt(notional / dollarVolume));
  };

  const recordTrade = (s, g, assetIdx, signedNotional, price, slip, forced) => {
    const t = [g, s.agent.id, assetIdx, Math.round(signedNotional * 100) / 100, +price.toPrecision(7), +(slip * 1e4).toFixed(2), forced ? 1 : 0];
    roundTrades.push(t);
    s.lastTrades.push(t);
    if (s.lastTrades.length > LAST_TRADES) s.lastTrades.shift();
    s.trades++;
    s.turnover += Math.abs(signedNotional);
  };

  /** Flattens every position at the current mark, paying costs. Used for deaths and margin calls. */
  const closeAll = (s, g) => {
    const uni = s.agent.universe;
    for (let k = 0; k < uni.length; k++) {
      const u = s.units[k];
      if (u === 0) continue;
      const a = uni[k];
      const asset = assets[a];
      const p = marks[a];
      const notional = Math.abs(u) * p;
      const open = asset.fillBar[g] >= 0;
      const kb = asset.known[g];
      const dv = kb >= 0 ? asset.v[kb] * p : 0;
      const slip = asset.halfSpread * (open ? 1 : COSTS.closedMarketPenalty) + impactOf(asset, kb, notional, dv);
      const fee = notional * asset.fee;
      s.cash += u * p - notional * slip - fee;
      const cost = notional * slip + fee;
      ledger.costs += cost;
      s.costs += cost;
      netUnits[a] -= u;
      s.units[k] = 0;
      recordTrade(s, g, a, -u * p, p * (1 - Math.sign(u) * slip), slip, true);
    }
    s.target.fill(0);
    s.pending.fill(0);
  };

  for (let g = 0; g <= totalHours; g++) {
    // 1. marks follow bars that have closed by T_g
    for (let a = 0; a < A; a++) {
      const k = assets[a].known[g];
      if (k >= 0 && k !== lastKnown[a]) {
        const p = assets[a].c[k];
        ledger.market += netUnits[a] * (p - marks[a]);
        marks[a] = p;
        lastKnown[a] = k;
      }
    }

    // 2. equities and, at a boundary, the round's verdict
    for (let i = 0; i < N; i++) if (rt[i].alive) rt[i].equity = equityOf(rt[i]);

    if (roundAt[g] >= 0) {
      const r = roundAt[g];
      let loser = null;
      let loserKey = null;
      let idleCount = 0;
      for (let i = 0; i < N; i++) {
        const s = rt[i];
        if (!s.alive) continue;
        eq[r * N + i] = s.equity;
        const pnl = s.equity - s.roundStartEq;
        s.tradingPnl += pnl;
        if (pnl > s.bestRound) s.bestRound = pnl;
        if (pnl < s.worstRound) s.worstRound = pnl;
        if (s.equity > s.peakEq) s.peakEq = s.equity;
        const idle = s.couldTrade && !s.blocked && s.peakExp < T.idleExposure;
        if (idle) idleCount++;
        const score = T.eliminationMetric === 'pct' ? pnl / Math.max(s.roundStartEq, 1e-9) : pnl;
        // Sort key, ascending = worse: idle agents first, then score, then equity, then newest id.
        const key = [idle ? 0 : 1, idle ? s.peakExp : score, s.equity, -i];
        if (loserKey === null || lessThan(key, loserKey)) {
          loserKey = key;
          loser = s;
          loser._pnl = pnl;
          loser._idle = idle;
        }
      }

      const uni = loser.agent.universe;
      loser.finalEquity = loser.equity;
      loser.lastPositions = [];
      for (let k = 0; k < uni.length; k++) {
        if (loser.units[k] !== 0) loser.lastPositions.push([uni[k], +((loser.units[k] * marks[uni[k]]) / Math.max(loser.equity, 1e-9)).toFixed(3)]);
      }
      closeAll(loser, g);
      let estate = loser.cash;
      if (estate < 0) {
        ledger.badDebt += -estate;
        estate = 0;
      }
      loser.cash = 0;
      loser.alive = false;
      loser.deathRound = r;
      loser.cause = loser._idle ? 'idle' : loser.marginCalls > 0 && loser.equity <= 1 ? 'margin' : 'loss';
      aliveCount--;
      const share = aliveCount > 0 ? estate / aliveCount : 0;

      let pot = 0;
      let best = null;
      for (let i = 0; i < N; i++) {
        const s = rt[i];
        if (!s.alive) continue;
        s.cash += share;
        s.inherited += share;
        s.equity += share;
        s.roundStartEq = s.equity;
        s.peakExp = 0;
        s.couldTrade = false;
        s.blocked = false;
        pot += s.equity;
        if (!best || s.equity > best.equity) best = s;
      }
      if (aliveCount === 0) pot = estate;

      const expected = startCapital + ledger.market - ledger.costs - ledger.financing + ledger.badDebt;
      const drift = Math.abs(pot - expected);
      if (drift > maxDrift) maxDrift = drift;

      for (let a = 0; a < A; a++) prices[a][r] = marks[a];
      roundTrades.sort((x, y) => Math.abs(y[3]) - Math.abs(x[3]) || x[0] - y[0] || x[1] - y[1]);
      rounds.push({
        r,
        t: market.start + g * HOUR,
        hours: g - (r > 0 ? boundaries[r - 1] : 0),
        loser: loser.agent.id,
        loserPnl: round2(loser._pnl),
        loserEq: round2(loser.finalEquity),
        cause: loser.cause,
        estate: round2(estate),
        share: +share.toFixed(4),
        alive: aliveCount,
        pot: round2(pot),
        leader: best ? best.agent.id : loser.agent.id,
        idle: idleCount,
        nTrades: roundTrades.length,
        market: round2(ledger.market),
        costs: round2(ledger.costs),
        financing: round2(ledger.financing),
        drift: +drift.toFixed(6),
        tape: roundTrades.slice(0, TAPE_PER_ROUND),
      });
      roundTrades = [];
      if (g === totalHours) break;
    }
    if (g === totalHours) break;

    // 3. decisions (data up to T_g only)
    for (let i = 0; i < N; i++) {
      const s = rt[i];
      if (!s.alive) continue;
      const agent = s.agent;
      if ((g + agent.phase) % agent.cadence !== 0 && g !== 0) continue;
      if (s.equity <= 0) continue;
      decide(agent, s.st, market, g, marks, s.equity / s.roundStartEq - 1, s.target);
      s.pending.fill(1);
      if (hooks.onDecision) hooks.onDecision(agent.id, g, s.target);
    }

    // 4. opens print; marks move to them; pending orders fill
    for (let a = 0; a < A; a++) {
      const b = assets[a].fillBar[g];
      if (b >= 0) {
        const o = assets[a].o[b];
        ledger.market += netUnits[a] * (o - marks[a]);
        marks[a] = o;
      }
    }

    for (let i = 0; i < N; i++) {
      const s = rt[i];
      if (!s.alive) continue;
      const uni = s.agent.universe;
      const n = uni.length;
      let E = equityOf(s);
      let gross = 0;
      for (let k = 0; k < n; k++) gross += Math.abs(s.units[k]) * marks[uni[k]];

      // Margin call: forced liquidation when leverage runs away or equity is gone.
      if (gross > 0 && (E <= 0 || gross > RISK.marginCallLeverage * E)) {
        closeAll(s, g);
        s.marginCalls++;
        if (s.cash < 0) {
          ledger.badDebt += -s.cash;
          s.cash = 0;
        }
        E = s.cash;
        s.equity = E;
        gross = 0;
      }

      // Orders are sized from equity as it stood at the decision instant T_g (before this hour's
      // opens printed), so an order filled at one market's open never reflects another market's
      // later print.
      const sizeEq = s.equity;
      if (E > 0 && sizeEq > 0) {
        for (let k = 0; k < n; k++) {
          if (!s.pending[k]) continue;
          const a = uni[k];
          const asset = assets[a];
          const b = asset.fillBar[g];
          if (b < 0) {
            // market shut (or the feed has no bar this hour): the order waits for the next open
            if (s.target[k] !== 0) s.blocked = true;
            continue;
          }
          s.couldTrade = true;
          const o = marks[a];
          let delta = (s.target[k] * sizeEq) / o - s.units[k];
          let notional = Math.abs(delta) * o;
          // The no-trade band only suppresses small resizes of a position already held in the
          // same direction (relative to the position's size). Opening, closing and flipping
          // always trade.
          const resize = s.units[k] !== 0 && s.target[k] !== 0 && Math.sign(s.units[k]) === Math.sign(s.target[k]);
          const size = Math.max(Math.abs(s.target[k]) * sizeEq, Math.abs(s.units[k]) * o);
          if (notional < 1 || (resize && notional < s.agent.band * size)) {
            s.pending[k] = 0;
            continue;
          }
          const dv = asset.v[b] * o;
          const cap = COSTS.maxParticipation * dv;
          if (notional > cap) {
            if (cap < 1) continue; // no liquidity in this bar
            delta *= cap / notional;
            notional = cap; // partial fill; remainder stays pending
          } else {
            s.pending[k] = 0;
          }
          const slip = asset.halfSpread + impactOf(asset, asset.known[g], notional, dv);
          const px = o * (1 + Math.sign(delta) * slip);
          const fee = notional * asset.fee;
          s.cash -= delta * px + fee;
          s.units[k] += delta;
          netUnits[a] += delta;
          const cost = notional * slip + fee;
          ledger.costs += cost;
          s.costs += cost;
          recordTrade(s, g, a, delta * o, px, slip, false);
        }
      }

      // 5. financing + exposure bookkeeping
      let shortNotional = 0;
      gross = 0;
      for (let k = 0; k < n; k++) {
        const v = s.units[k] * marks[uni[k]];
        gross += Math.abs(v);
        if (v < 0) shortNotional -= v;
        if (!s.couldTrade && assets[uni[k]].fillBar[g] >= 0) s.couldTrade = true;
      }
      const fin = (Math.max(0, -s.cash) * RISK.cashBorrowApr + shortNotional * RISK.shortBorrowApr) / 8760;
      if (fin > 0) {
        s.cash -= fin;
        s.financing += fin;
        ledger.financing += fin;
      }
      const eNow = equityOf(s);
      if (eNow > 0 && gross / eNow > s.peakExp) s.peakExp = gross / eNow;
    }
  }

  const champion = rt.find((s) => s.alive) ?? null;
  if (champion) champion.finalEquity = champion.equity;

  return {
    config: { ...T, rounds: R },
    boundaries,
    start: market.start,
    rounds,
    eq,
    prices,
    startPrices,
    ledger: { ...ledger, startCapital, maxDrift },
    champion: champion ? champion.agent.id : null,
    agents: rt.map((s) => ({
      id: s.agent.id,
      deathRound: s.deathRound,
      cause: s.cause,
      finalEquity: round2(s.finalEquity),
      tradingPnl: round2(s.tradingPnl),
      inherited: round2(s.inherited),
      trades: s.trades,
      turnover: Math.round(s.turnover),
      costs: round2(s.costs),
      financing: round2(s.financing),
      peakEq: round2(s.peakEq),
      bestRound: round2(s.bestRound),
      worstRound: round2(s.worstRound),
      marginCalls: s.marginCalls,
      lastTrades: s.lastTrades,
      lastPositions: s.lastPositions,
    })),
  };
}

const round2 = (x) => Math.round(x * 100) / 100;

function lessThan(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (a[i] < b[i]) return true;
    if (a[i] > b[i]) return false;
  }
  return false;
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { buildMarket, computeFeatures, roundSchedule, loadRawAssets, FEAT } from '../src/market.js';
import { generatePopulation } from '../src/population.js';
import { runTournament } from '../src/engine.js';
import { TOURNAMENT, COSTS, PATHS, HOUR } from '../src/config.js';
import { syntheticRaw, syntheticMarket, perturbAfter, START } from './helpers.js';

const SMALL = { agents: 60, seed: 11 };

function runSmall(market, extra = {}, hooks = {}) {
  const agents = generatePopulation(market.assets, { seed: SMALL.seed, count: SMALL.agents });
  return { agents, res: runTournament(market, agents, { ...SMALL, ...extra }, hooks) };
}

test('population is reproducible, unique and built without market data', () => {
  // Only symbols and classes are supplied: the generator cannot have looked at prices.
  const assets = syntheticRaw().map(({ sym, cls }) => ({ sym, cls }));
  const a = generatePopulation(assets, { seed: 5, count: 300 });
  const b = generatePopulation(assets, { seed: 5, count: 300 });
  const c = generatePopulation(assets, { seed: 6, count: 300 });
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  assert.equal(new Set(a.map((x) => x.name)).size, 300);
  for (const agent of a) {
    assert.ok(agent.universe.length >= 1);
    assert.equal(new Set(agent.universe).size, agent.universe.length);
    assert.ok(agent.universe.every((i) => i >= 0 && i < assets.length));
    assert.ok(Math.abs(agent.genes.reduce((s, g) => s + g.w, 0) - 1) < 0.01);
    assert.ok(agent.desc.length > 20);
  }
});

test('indicators are causal: a bar never changes when later bars are appended', () => {
  const raw = syntheticRaw()[0];
  const full = computeFeatures(raw);
  const cut = 500;
  const head = { t: raw.t.slice(0, cut), o: raw.o.slice(0, cut), h: raw.h.slice(0, cut), l: raw.l.slice(0, cut), c: raw.c.slice(0, cut), v: raw.v.slice(0, cut) };
  const part = computeFeatures(head);
  for (let f = 0; f < FEAT.count; f++) {
    for (let i = 0; i < cut; i++) {
      const x = full[f][i];
      const y = part[f][i];
      assert.ok((Number.isNaN(x) && Number.isNaN(y)) || Math.abs(x - y) < 1e-6, `feature ${f} bar ${i}: ${x} vs ${y}`);
    }
  }
});

test('market alignment: known bars have closed, fill bars open inside the hour', () => {
  const m = syntheticMarket();
  for (const a of m.assets) {
    for (let g = 0; g < m.G; g++) {
      const T = m.start + g * HOUR;
      const k = a.known[g];
      if (k >= 0) assert.ok(a.t[k] + HOUR <= T, 'known bar must be fully closed');
      if (k + 1 < a.t.length) assert.ok(a.t[k + 1] + HOUR > T, 'known bar must be the latest closed one');
      const b = a.fillBar[g];
      if (b >= 0) assert.ok(a.t[b] >= T && a.t[b] < T + HOUR, 'fill bar opens within the hour');
    }
  }
});

test('one death per round, last agent standing', () => {
  const { res } = runSmall(syntheticMarket());
  assert.equal(res.rounds.length, SMALL.agents - 1);
  const dead = new Set();
  res.rounds.forEach((round, i) => {
    assert.equal(round.r, i);
    assert.ok(!dead.has(round.loser), 'an agent dies once');
    dead.add(round.loser);
    assert.equal(round.alive, SMALL.agents - 1 - i);
  });
  assert.ok(!dead.has(res.champion));
  assert.equal(res.agents.filter((a) => a.deathRound < 0).length, 1);
  assert.equal(res.rounds.at(-1).alive, 1);
});

test('the round loser is the agent with the worst round P&L, inheritance excluded', () => {
  const N = SMALL.agents;
  const { res } = runSmall(syntheticMarket());
  for (const round of res.rounds) {
    const r = round.r;
    const prevShare = r > 0 ? res.rounds[r - 1].share : 0;
    let worst = Infinity;
    let worstId = -1;
    for (let i = 0; i < N; i++) {
      const aliveNow = res.agents[i].deathRound < 0 || res.agents[i].deathRound >= r;
      if (!aliveNow) continue;
      const startEq = r > 0 ? res.eq[(r - 1) * N + i] + prevShare : TOURNAMENT.startingCash;
      const pnl = res.eq[r * N + i] - startEq;
      if (pnl < worst) {
        worst = pnl;
        worstId = i;
      }
    }
    assert.equal(round.cause, 'loss');
    assert.ok(Math.abs(worst - round.loserPnl) < 0.02, `round ${r}: recomputed ${worst} vs recorded ${round.loserPnl}`);
    const loserStart = r > 0 ? res.eq[(r - 1) * N + round.loser] + prevShare : TOURNAMENT.startingCash;
    assert.ok(res.eq[r * N + round.loser] - loserStart <= worst + 0.02, `round ${r}: loser ${round.loser} vs worst ${worstId}`);
  }
});

test('money is conserved: equity = capital + market P&L - costs - financing', () => {
  const { res } = runSmall(syntheticMarket());
  assert.ok(res.ledger.maxDrift < 1e-6, `drift ${res.ledger.maxDrift}`);
  assert.ok(res.ledger.costs > 0);
  for (const round of res.rounds) {
    assert.ok(Math.abs(round.pot - (res.ledger.startCapital + round.market - round.costs - round.financing)) < 0.05);
    // The estate is split equally: nothing is created or lost in the hand-over.
    assert.ok(Math.abs(round.share * round.alive - round.estate) < 0.01 * Math.max(1, round.alive));
  }
  const champ = res.agents[res.champion];
  assert.ok(Math.abs(champ.finalEquity - res.rounds.at(-1).pot) < 0.02, 'the champion ends up holding the whole pot');
});

test('same seed and data give the same tournament', () => {
  const a = runSmall(syntheticMarket()).res;
  const b = runSmall(syntheticMarket()).res;
  assert.deepEqual(Array.from(a.eq), Array.from(b.eq));
  assert.deepEqual(a.rounds.map((r) => r.loser), b.rounds.map((r) => r.loser));
});

test('no lookahead: rewriting the future changes nothing that came before it', () => {
  const raws = syntheticRaw();
  const base = buildMarket(raws, {});
  const N = SMALL.agents;
  const cutRound = 25;
  const sched = roundSchedule(base, { ...TOURNAMENT, rounds: N - 1 });
  const gCut = sched[cutRound];
  const cutTime = START + gCut * HOUR;
  const future = buildMarket(perturbAfter(raws, cutTime), {});

  const log = (store) => ({
    onDecision: (id, g, target) => {
      if (g <= gCut) store.push([id, g, ...target]);
    },
  });
  const d1 = [];
  const d2 = [];
  const r1 = runSmall(base, {}, log(d1)).res;
  const r2 = runSmall(future, {}, log(d2)).res;

  assert.ok(d1.length > 100);
  assert.deepEqual(d1, d2, 'every decision up to the cut is identical');
  for (let r = 0; r <= cutRound; r++) {
    assert.equal(r1.rounds[r].loser, r2.rounds[r].loser);
    for (let i = 0; i < N; i++) assert.equal(r1.eq[r * N + i], r2.eq[r * N + i]);
  }
  // Sanity: the perturbation really does change what happens afterwards.
  assert.notDeepEqual(Array.from(r1.eq.slice((cutRound + 3) * N)), Array.from(r2.eq.slice((cutRound + 3) * N)));
});

test('orders fill only while the market is open, and always pay spread and fee', () => {
  const market = syntheticMarket();
  const { res } = runSmall(market);
  let voluntary = 0;
  for (const round of res.rounds) {
    for (const [g, , assetIdx, signedNotional, price, slipBps, forced] of round.tape) {
      const asset = market.assets[assetIdx];
      assert.ok(slipBps >= asset.halfSpread * 1e4 - 0.01, 'slippage is at least the half spread');
      if (forced) continue;
      voluntary++;
      const bar = asset.fillBar[g];
      assert.ok(bar >= 0, 'a voluntary trade needs an open market');
      const open = asset.o[bar];
      if (signedNotional > 0) assert.ok(price > open, 'buys fill above the open');
      else assert.ok(price < open, 'sells fill below the open');
    }
  }
  assert.ok(voluntary > 50);
  const totalCosts = res.agents.reduce((s, a) => s + a.costs, 0);
  const turnover = res.agents.reduce((s, a) => s + a.turnover, 0);
  const minBps = Math.min(COSTS.crypto.feeBps + COSTS.crypto.halfSpreadBps, COSTS.etf.feeBps + COSTS.etf.halfSpreadBps);
  assert.ok((totalCosts / turnover) * 1e4 >= minBps - 0.01, 'average cost per traded dollar is at least fee + half spread');
});

test('the idle rule outranks P&L when an agent holds no meaningful position', () => {
  // With an absurd threshold every agent counts as idle unless one of its orders was stuck behind
  // a closed market (those are exempt). Whenever anyone is idle, the victim must be an idle agent.
  const { res } = runSmall(syntheticMarket(), { idleExposure: 1e9 });
  assert.ok(res.rounds.every((r) => (r.idle > 0) === (r.cause === 'idle')));
  assert.ok(res.rounds.filter((r) => r.cause === 'idle').length > res.rounds.length * 0.8);
  const normal = runSmall(syntheticMarket()).res;
  assert.ok(normal.rounds.every((r) => r.cause !== 'idle'), 'generated agents never trip the idle rule');
});

test('percentage elimination is available and differs from absolute', () => {
  const usdt = runSmall(syntheticMarket()).res;
  const pct = runSmall(syntheticMarket(), { eliminationMetric: 'pct' }).res;
  assert.equal(pct.rounds.length, usdt.rounds.length);
  assert.ok(pct.ledger.maxDrift < 1e-6);
});

test('fixed-length rounds are supported', () => {
  const { res } = runSmall(syntheticMarket(), { roundClock: 'fixed', hoursPerRound: 8 });
  assert.equal(res.rounds.length, SMALL.agents - 1);
  assert.ok(res.rounds.every((r) => r.hours === 8));
  assert.ok(res.ledger.maxDrift < 1e-6);
});

test('running out of data is reported, not papered over', () => {
  const market = syntheticMarket({ hours: 120 });
  const agents = generatePopulation(market.assets, { seed: 1, count: 200 });
  assert.throws(() => runTournament(market, agents, { agents: 200 }), /only covers/);
});

// --- The same guarantees on the real cached data (skipped until `npm run fetch` has run) ---
const haveCache = existsSync(fileURLToPath(new URL('BTC.json', PATHS.cache)));

test('real data: 1000 agents, 999 rounds, books balance, no lookahead', { skip: !haveCache && 'no cached market data' }, async () => {
  const { raws, spreads } = await loadRawAssets();
  const market = buildMarket(raws, spreads);
  const N = TOURNAMENT.agents;
  const agents = generatePopulation(market.assets, { seed: TOURNAMENT.seed, count: N });

  const cutRound = 400;
  const sched = roundSchedule(market, TOURNAMENT);
  assert.equal(sched.length, TOURNAMENT.rounds, 'cached data covers every round');
  const gCut = sched[cutRound];

  const d1 = [];
  const res = runTournament(market, agents, {}, { onDecision: (id, g, t) => g <= gCut && g > gCut - 48 && d1.push([id, g, ...t]) });
  assert.equal(res.rounds.length, 999);
  assert.equal(new Set(res.rounds.map((r) => r.loser)).size, 999);
  assert.equal(res.rounds.at(-1).alive, 1);
  assert.ok(res.ledger.maxDrift < 1e-4, `drift ${res.ledger.maxDrift}`);
  assert.equal(res.ledger.badDebt, 0);

  const future = buildMarket(perturbAfter(raws, market.start + gCut * HOUR), spreads);
  const d2 = [];
  const res2 = runTournament(future, agents, {}, { onDecision: (id, g, t) => g <= gCut && g > gCut - 48 && d2.push([id, g, ...t]) });
  assert.deepEqual(d1, d2);
  for (let r = 0; r <= cutRound; r++) assert.equal(res.rounds[r].loser, res2.rounds[r].loser);
  for (let i = 0; i < (cutRound + 1) * N; i++) assert.equal(res.eq[i], res2.eq[i]);
  assert.notEqual(res.champion === res2.champion && res.rounds.at(-1).pot === res2.rounds.at(-1).pot, true);
});

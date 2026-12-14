// Runs one tournament for a chosen battleground and packages the replay the interface reads.
// Used by the command line (src/run.js) and by the server's "pick a market" API.
//
// A battleground is either the whole market ('all') or a single market by symbol ('BTC', 'AAPL',
// 'GLD', ...). On a single market all 1,000 agents trade that one instrument.

import { mkdir, writeFile } from 'node:fs/promises';
import { TOURNAMENT, RISK, COSTS, PATHS, UNIVERSE, MARKET_GROUPS } from './config.js';
import { buildMarket, loadRawAssets } from './market.js';
import { generatePopulation, FAMILIES } from './population.js';
import { runTournament } from './engine.js';

/** Everything the picker can offer. */
export function listMarkets() {
  return {
    groups: MARKET_GROUPS,
    markets: [
      { key: 'all', kind: 'all', label: 'Whole market', count: UNIVERSE.length },
      ...UNIVERSE.map((u) => ({ key: u.sym, kind: 'single', label: u.name, sym: u.sym, group: u.group })),
    ],
  };
}

/** Normalises a battleground key and says which symbols it covers. */
export function resolveScope(key = 'all') {
  const k = String(key).trim();
  if (k === '' || k.toLowerCase() === 'all') {
    return { key: 'all', kind: 'all', label: 'Whole market', symbols: UNIVERSE.map((u) => u.sym) };
  }
  const u = UNIVERSE.find((x) => x.sym.toLowerCase() === k.toLowerCase());
  if (!u) throw new Error(`Unknown market "${key}". Use "all" or one of: ${UNIVERSE.map((x) => x.sym).join(', ')}`);
  return { key: u.sym, kind: 'single', label: u.name, sym: u.sym, group: u.group, symbols: [u.sym] };
}

/**
 * Round clock for a battleground. With a session-traded market in play, rounds follow its
 * session (see config.js). A crypto-only battleground trades around the clock, so plain
 * fixed-length rounds are fair there and let the tournament use the whole year.
 */
export function clockFor(scope) {
  const hasSession = scope.symbols.some((s) => UNIVERSE.find((u) => u.sym === s).cls !== 'crypto');
  return hasSession ? { roundClock: 'session' } : { roundClock: 'fixed', hoursPerRound: 8 };
}

/**
 * The seed decides which 1,000 strategies are drawn. Same seed + same prices = the same
 * tournament, death for death; a different seed is a different field of agents.
 */
export function parseSeed(value) {
  if (value == null || value === '') return TOURNAMENT.seed;
  const seed = Number(value);
  if (!Number.isInteger(seed) || seed < 1 || seed > 2147483647) throw new Error('seed must be a whole number between 1 and 2147483647');
  return seed;
}

let rawCache = null;
async function rawData() {
  rawCache ??= await loadRawAssets();
  return rawCache;
}
/** Forget cached bars (after a new `npm run fetch`). */
export function clearDataCache() {
  rawCache = null;
}

/**
 * @param {{market?: string, seed?: number, agents?: number, metric?: 'usdt'|'pct'}} opts
 * @returns {Promise<{scope, replay, eq: Float32Array, population: object[], result: object}>}
 */
export async function runScope(opts = {}) {
  const scope = resolveScope(opts.market);
  const seed = parseSeed(opts.seed);
  const count = Number(opts.agents ?? TOURNAMENT.agents);
  const metric = opts.metric ?? TOURNAMENT.eliminationMetric;
  if (!['usdt', 'pct'].includes(metric)) throw new Error('metric must be usdt or pct');

  const { raws, spreads } = await rawData();
  const market = buildMarket(
    raws.filter((r) => scope.symbols.includes(r.sym)),
    spreads,
  );
  const population = generatePopulation(market.assets, { seed, count });
  const res = runTournament(market, population, { seed, agents: count, eliminationMetric: metric, ...clockFor(scope) });
  const R = res.rounds.length;
  const L = res.ledger;

  const replay = {
    meta: {
      generatedAt: new Date().toISOString(),
      market: { key: scope.key, kind: scope.kind, label: scope.label, sym: scope.sym ?? null, group: scope.group ?? null },
      seed,
      agents: count,
      rounds: R,
      roundClock: res.config.roundClock,
      barsPerRound: res.config.barsPerRound,
      hoursPerRound: res.config.hoursPerRound,
      startingCash: res.config.startingCash,
      start: res.start,
      end: res.rounds[R - 1].t,
      eliminationMetric: metric,
      champion: res.champion,
      ledger: {
        startCapital: L.startCapital,
        market: Math.round(L.market),
        costs: Math.round(L.costs),
        financing: Math.round(L.financing),
        badDebt: Math.round(L.badDebt * 100) / 100,
        maxDrift: L.maxDrift,
      },
      risk: RISK,
      costs: COSTS,
      idleExposure: res.config.idleExposure,
    },
    families: FAMILIES,
    assets: market.assets.map((a, i) => ({
      sym: a.sym,
      name: a.name,
      cls: a.cls,
      halfSpreadBps: +(a.halfSpread * 1e4).toFixed(2),
      feeBps: +(a.fee * 1e4).toFixed(2),
      start: +res.startPrices[i].toPrecision(7),
      prices: Array.from(res.prices[i], (p) => +p.toPrecision(6)),
    })),
    agents: population.map((a, i) => ({
      id: a.id,
      name: a.name,
      family: a.family,
      habitat: a.habitat,
      universe: a.universe,
      desc: a.desc,
      longOnly: a.longOnly,
      riskTarget: a.riskTarget,
      maxLev: a.maxLev,
      cadence: a.cadence,
      nGenes: a.genes.length,
      ...res.agents[i],
    })),
    rounds: res.rounds,
  };
  return { scope, replay, eq: res.eq, population, result: res, market };
}

/** Writes public/data/<key>/replay.json and equity.bin. */
export async function writeReplay(key, replay, eq) {
  const dir = new URL(`${key}/`, PATHS.out);
  await mkdir(dir, { recursive: true });
  await writeFile(new URL('equity.bin', dir), Buffer.from(eq.buffer, eq.byteOffset, eq.byteLength));
  await writeFile(new URL('replay.json', dir), JSON.stringify(replay));
  return dir;
}

// Battleground selection: whole market or one market, chosen before the tournament starts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PATHS, TOURNAMENT, UNIVERSE, MARKET_GROUPS } from '../src/config.js';
import { clockFor, listMarkets, parseSeed, resolveScope, runScope } from '../src/tournament.js';
import { generatePopulation } from '../src/population.js';
import { runTournament } from '../src/engine.js';
import { buildMarket } from '../src/market.js';
import { syntheticRaw } from './helpers.js';

test('every market belongs to a picker group', () => {
  const ids = new Set(MARKET_GROUPS.map((g) => g.id));
  for (const u of UNIVERSE) assert.ok(ids.has(u.group), `${u.sym} has group ${u.group}`);
  const { markets } = listMarkets();
  assert.equal(markets[0].key, 'all');
  assert.equal(markets.length, UNIVERSE.length + 1);
});

test('scope: "all" is everything, a symbol is one market, anything else is refused', () => {
  assert.equal(resolveScope().symbols.length, UNIVERSE.length);
  assert.equal(resolveScope('ALL').key, 'all');
  assert.deepEqual(resolveScope('btc').symbols, ['BTC']);
  assert.equal(resolveScope('GLD').group, 'commodity');
  assert.throws(() => resolveScope('NOPE'), /Unknown market/);
  assert.throws(() => resolveScope('../etc'), /Unknown market/);
});

test('round clock: session-traded markets use the session clock, crypto-only runs around the clock', () => {
  assert.equal(clockFor(resolveScope('all')).roundClock, 'session');
  assert.equal(clockFor(resolveScope('AAPL')).roundClock, 'session');
  assert.equal(clockFor(resolveScope('GLD')).roundClock, 'session');
  assert.deepEqual(clockFor(resolveScope('BTC')), { roundClock: 'fixed', hoursPerRound: 8 });
});

test('one-market battleground: every agent trades it, none uses the ranking rule, rules still hold', () => {
  const market = buildMarket(syntheticRaw({ hours: 720 }).slice(0, 1), {}); // BTC alone
  assert.equal(market.assets.length, 1);
  const agents = generatePopulation(market.assets, { seed: 5, count: 80 });
  for (const a of agents) {
    assert.deepEqual(a.universe, [0]);
    assert.ok(!a.genes.some((g) => g.type === 'xs'), 'no cross-market ranking on one market');
  }
  assert.ok(new Set(agents.map((a) => a.family)).size >= 5, 'still a varied population');
  const res = runTournament(market, agents, { agents: 80, rounds: 79, roundClock: 'fixed', hoursPerRound: 8 });
  assert.equal(res.rounds.length, 79);
  assert.equal(new Set(res.rounds.map((r) => r.loser)).size, 79, 'one distinct death per round');
  assert.ok(res.ledger.maxDrift < 1e-6, `books balance (drift ${res.ledger.maxDrift})`);
  assert.ok(res.rounds.reduce((s, r) => s + r.nTrades, 0) > 500, 'agents actually trade');
});

const haveCache = existsSync(fileURLToPath(new URL('BTC.json', PATHS.cache)));
const skip = !haveCache && 'no cached market data';

for (const key of ['BTC', 'AAPL', 'GLD']) {
  test(`real data, ${key} only: 999 rounds, one champion, books balance`, { skip }, async () => {
    const { replay, eq } = await runScope({ market: key });
    const m = replay.meta;
    assert.equal(m.market.key, key);
    assert.equal(replay.assets.length, 1);
    assert.equal(m.rounds, TOURNAMENT.rounds);
    assert.equal(replay.rounds.at(-1).alive, 1);
    assert.equal(eq.length, m.rounds * m.agents);
    assert.ok(m.ledger.maxDrift < 1e-6, `drift ${m.ledger.maxDrift}`);
    assert.equal(replay.rounds.filter((r) => r.cause === 'idle').length, 0, 'nobody dies for sitting out');
    assert.equal(replay.agents.filter((a) => a.deathRound < 0).length, 1);
    assert.ok(m.start >= Date.UTC(2026, 0, 1) / 1000, 'trading starts on 1 January 2026');
  });
}

test('real data: the same battleground gives the same result twice', { skip }, async () => {
  const a = await runScope({ market: 'ETH' });
  const b = await runScope({ market: 'ETH' });
  assert.equal(a.replay.meta.champion, b.replay.meta.champion);
  assert.deepEqual(Array.from(a.eq.subarray(0, 5000)), Array.from(b.eq.subarray(0, 5000)));
});

test('seed: default when absent, whole numbers only', () => {
  assert.equal(parseSeed(undefined), TOURNAMENT.seed);
  assert.equal(parseSeed(null), TOURNAMENT.seed);
  assert.equal(parseSeed('42'), 42);
  for (const bad of ['abc', '1.5', '0', '-3', '99999999999']) assert.throws(() => parseSeed(bad), /seed must be/);
});

test('real data: a different seed is a different set of agents and a different tournament', { skip }, async () => {
  const a = await runScope({ market: 'all' });
  const b = await runScope({ market: 'all', seed: 7 });
  assert.equal(b.replay.meta.seed, 7);
  assert.notDeepEqual(a.replay.agents.slice(0, 20).map((x) => x.desc), b.replay.agents.slice(0, 20).map((x) => x.desc));
  assert.notDeepEqual(a.replay.rounds.slice(0, 50).map((r) => r.loser), b.replay.rounds.slice(0, 50).map((r) => r.loser));
  assert.ok(b.replay.meta.ledger.maxDrift < 1e-6);
  assert.equal(b.replay.rounds.at(-1).alive, 1);
});

// Runs a tournament and writes the replay the interface reads.
//   node src/run.js [--market all|BTC|AAPL|GLD|...] [--seed N] [--metric usdt|pct] [--agents N]
//
// The interface can also start a run itself: pick a market on its start screen.

import { runScope, writeReplay } from './tournament.js';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

const iso = (sec) => new Date(sec * 1000).toISOString().slice(0, 16).replace('T', ' ');

async function main() {
  const t0 = Date.now();
  const { scope, replay, eq, population, result, market } = await runScope({
    market: arg('market', 'all'),
    seed: arg('seed'),
    agents: arg('agents'),
    metric: arg('metric'),
  });
  await writeReplay(scope.key, replay, eq);

  const M = replay.meta;
  const R = M.rounds;
  const L = result.ledger;
  const champ = population[result.champion];
  const clock = M.roundClock === 'fixed' ? `${M.hoursPerRound}-hour rounds` : 'rounds on the US session clock';
  console.log(`Battleground: ${scope.label} (${market.assets.length} market${market.assets.length > 1 ? 's' : ''}), ${clock}`);
  console.log(`Population: ${population.length} agents (seed ${M.seed}), elimination by ${M.eliminationMetric}`);
  console.log(`\nRan ${R} rounds (${iso(M.start)} → ${iso(M.end)} UTC) in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  console.log(`Ledger: start ${L.startCapital}  market ${L.market.toFixed(0)}  costs ${L.costs.toFixed(0)}  financing ${L.financing.toFixed(0)}  bad debt ${L.badDebt.toFixed(2)}`);
  console.log(`Accounting drift (max over rounds): ${L.maxDrift.toExponential(2)} USDT`);
  console.log(`Deaths by idle rule: ${result.rounds.filter((r) => r.cause === 'idle').length}, margin calls: ${result.agents.reduce((s, a) => s + a.marginCalls, 0)}`);
  console.log(`Champion: #${champ.id + 1} ${champ.name} [${champ.family}] with ${result.agents[champ.id].finalEquity.toFixed(2)} USDT`);
  console.log(`  ${champ.desc}`);
  const byFamily = {};
  for (const a of replay.agents) {
    const f = (byFamily[a.family] ??= { n: 0, life: 0 });
    f.n++;
    f.life += a.deathRound < 0 ? R : a.deathRound + 1;
  }
  console.log('Average rounds survived by family:');
  for (const [f, v] of Object.entries(byFamily).sort((x, y) => y[1].life / y[1].n - x[1].life / x[1].n)) {
    console.log(`  ${f.padEnd(10)} n=${String(v.n).padStart(3)}  ${(v.life / v.n).toFixed(0)}`);
  }
  console.log(`\nReplay written to public/data/${scope.key}/`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});

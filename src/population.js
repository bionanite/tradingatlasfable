// Generates the 1000 competing agents.
//
// Every agent is a unique, self-contained trading strategy: a "genome" drawn from a seeded RNG
// BEFORE the replay starts. Nothing here reads market prices, so no parameter is fitted to 2026.
// To plug in LLM-authored agents later, emit objects of the same shape (see README).

import { makeRng } from './rng.js';
import { RISK } from './config.js';
import { LOOKBACKS, RSI_WINDOWS } from './market.js';

export const FAMILIES = [
  { id: 'trend', label: 'Trend', blurb: 'Rides moving-average crossovers' },
  { id: 'momentum', label: 'Momentum', blurb: 'Buys what has been rising' },
  { id: 'reversion', label: 'Mean reversion', blurb: 'Fades stretched prices' },
  { id: 'breakout', label: 'Breakout', blurb: 'Enters on new highs and lows' },
  { id: 'relative', label: 'Relative value', blurb: 'Ranks its markets against each other' },
  { id: 'event', label: 'Event', blurb: 'Reacts to price and volume shocks' },
  { id: 'clock', label: 'Clockwork', blurb: 'Trades by hour and weekday' },
  { id: 'noise', label: 'Coin flip', blurb: 'Random control group' },
];

const GENE_FAMILY = {
  trend: 'trend',
  momentum: 'momentum',
  reversion: 'reversion',
  rsi: 'reversion',
  breakout: 'breakout',
  xs: 'relative',
  shock: 'event',
  volume: 'event',
  clock: 'clock',
  noise: 'noise',
};

const PRIMARY_GENES = [
  ['trend', 16],
  ['momentum', 15],
  ['reversion', 11],
  ['rsi', 7],
  ['breakout', 13],
  ['xs', 12],
  ['shock', 6],
  ['volume', 5],
  ['clock', 8],
  ['noise', 7],
];
const SECONDARY_GENES = PRIMARY_GENES.filter(([g]) => g !== 'noise');

const ADJ = [
  'Amber', 'Arctic', 'Ashen', 'Bold', 'Brass', 'Bright', 'Calm', 'Cobalt', 'Copper', 'Crimson',
  'Dusk', 'Eager', 'Ember', 'Feral', 'Frost', 'Gilded', 'Glass', 'Grim', 'Hollow', 'Iron',
  'Ivory', 'Jade', 'Keen', 'Lone', 'Lucid', 'Lunar', 'Mellow', 'Mute', 'Nimble', 'Noble',
  'Obsidian', 'Pale', 'Patient', 'Quiet', 'Rapid', 'Restless', 'Rustic', 'Sable', 'Silent', 'Silver',
  'Solar', 'Stark', 'Steady', 'Stoic', 'Swift', 'Tidal', 'Velvet', 'Vivid', 'Wary', 'Wild',
];
const NOUN = [
  'Albatross', 'Anchor', 'Badger', 'Beacon', 'Bison', 'Comet', 'Condor', 'Coyote', 'Crane', 'Dagger',
  'Falcon', 'Ferret', 'Finch', 'Fox', 'Gecko', 'Harbor', 'Hawk', 'Heron', 'Ibis', 'Jackal',
  'Kestrel', 'Lantern', 'Lynx', 'Mantis', 'Marten', 'Moth', 'Needle', 'Orca', 'Osprey', 'Otter',
  'Owl', 'Panther', 'Pike', 'Quill', 'Raven', 'Sparrow', 'Stag', 'Stoat', 'Tern', 'Viper',
  'Walrus', 'Wolf', 'Wren', 'Yak', 'Zephyr', 'Mongoose', 'Marlin', 'Lark', 'Ocelot', 'Puma',
];

const hoursLabel = (h) => (h % 24 === 0 && h >= 48 ? `${h / 24}d` : `${h}h`);
const barsLabel = (L) => `${L}-bar`;

function makeGene(type, rng) {
  switch (type) {
    case 'trend': {
      const fi = rng.int(0, LOOKBACKS.length - 3);
      const si = rng.int(fi + 1, LOOKBACKS.length - 1);
      return { type, fast: LOOKBACKS[fi], slow: LOOKBACKS[si] };
    }
    case 'momentum':
      return { type, L: rng.pick(LOOKBACKS.slice(1)) };
    case 'reversion': {
      const dead = +rng.range(0.4, 1.4).toFixed(2);
      return { type, L: rng.pick(LOOKBACKS.slice(2, 7)), dead, full: +(dead + rng.range(0.8, 1.6)).toFixed(2) };
    }
    case 'rsi':
      return { type, L: rng.pick(RSI_WINDOWS), lo: rng.int(22, 40), dir: rng.chance(0.8) ? 1 : -1 };
    case 'breakout':
      return { type, L: rng.pick(LOOKBACKS.slice(2)), band: +rng.range(0.02, 0.18).toFixed(3), exitMid: rng.chance(0.5) };
    case 'xs':
      return { type, L: rng.pick(LOOKBACKS.slice(1)), dir: rng.chance(0.55) ? 1 : -1 };
    case 'shock':
      return { type, k: +rng.range(1.5, 3.5).toFixed(2), follow: rng.chance(0.5) ? 1 : -1, decay: +rng.range(0.6, 0.95).toFixed(2) };
    case 'volume':
      return { type, k: +rng.range(1.5, 3).toFixed(2), L: rng.pick([4, 8, 12]), follow: rng.chance(0.65) ? 1 : -1, decay: +rng.range(0.6, 0.95).toFixed(2) };
    case 'clock':
      return {
        type,
        startHour: rng.int(0, 23),
        len: rng.int(4, 14),
        days: rng.weighted([['all', 5], ['weekdays', 3], ['weekend', 2]]),
        dir: rng.chance(0.7) ? 1 : -1,
        off: +rng.range(-0.6, 0.1).toFixed(2),
      };
    case 'noise':
      return { type, flip: rng.pick([4, 8, 12, 24, 48, 72]) };
    default:
      throw new Error(`unknown gene ${type}`);
  }
}

function describeGene(g) {
  switch (g.type) {
    case 'trend':
      return `rides the ${barsLabel(g.fast)}/${barsLabel(g.slow)} moving-average cross`;
    case 'momentum':
      return `chases ${barsLabel(g.L)} momentum`;
    case 'reversion':
      return `fades ${barsLabel(g.L)} z-scores beyond ±${g.dead}`;
    case 'rsi':
      return g.dir > 0
        ? `buys RSI-${g.L} below ${g.lo} and sells above ${100 - g.lo}`
        : `follows RSI-${g.L} extremes (long above ${100 - g.lo})`;
    case 'breakout':
      return `enters on ${barsLabel(g.L)} channel breakouts${g.exitMid ? ', exits at mid-channel' : ''}`;
    case 'xs':
      return g.dir > 0
        ? `goes long its strongest and short its weakest markets over ${g.L} bars`
        : `buys its ${g.L}-bar laggards against its leaders`;
    case 'shock':
      return `${g.follow > 0 ? 'follows' : 'fades'} ${g.k}σ hourly price shocks`;
    case 'volume':
      return `${g.follow > 0 ? 'follows' : 'fades'} moves on ${g.k}× volume surges`;
    case 'clock': {
      const end = (g.startHour + g.len) % 24;
      const days = g.days === 'all' ? '' : g.days === 'weekdays' ? ' on weekdays' : ' at weekends';
      const hh = (h) => `${String(h).padStart(2, '0')}:00`;
      return `is ${g.dir > 0 ? 'long' : 'short'} from ${hh(g.startHour)} to ${hh(end)} UTC${days}`;
    }
    case 'noise':
      return `flips a coin every ${hoursLabel(g.flip)}`;
    default:
      return g.type;
  }
}

function describeAgent(a, assets) {
  const syms = a.universe.map((i) => assets[i].sym);
  const where = syms.length > 4 ? `${syms.slice(0, 4).join(', ')} +${syms.length - 4}` : syms.join(', ');
  const parts = a.genes.map(describeGene);
  const core = parts.length > 1 ? `${parts[0]}, blended with a rule that ${parts.slice(1).join(' and one that ')}` : parts[0];
  const s = [];
  s.push(`Trades ${where}. It ${core}.`);
  s.push(
    `${a.longOnly ? 'Long only' : 'Long/short'}, ${Math.round(a.riskTarget * 100)}% volatility target, up to ${a.maxLev}× leverage, re-decides every ${hoursLabel(a.cadence)}.`,
  );
  if (a.brake) s.push(`Cuts risk to ${Math.round(a.brake.cut * 100)}% once it is down ${(a.brake.thr * 100).toFixed(1)}% in a round.`);
  if (a.eta > 0) s.push('Re-weights its rules by how well each has been calling the market.');
  if (a.regime === 'calm') s.push('Halves exposure when volatility expands.');
  if (a.regime === 'storm') s.push('Halves exposure when volatility dries up.');
  return s.join(' ');
}

/**
 * @param {Array<{sym:string, cls:string}>} assets market assets (only symbols/classes are read)
 * @param {{seed:number, count:number}} opts
 */
export function generatePopulation(assets, { seed, count }) {
  const rng = makeRng(seed);
  const crypto = assets.map((a, i) => (a.cls === 'crypto' ? i : -1)).filter((i) => i >= 0);
  const tradfi = assets.map((a, i) => (a.cls !== 'crypto' ? i : -1)).filter((i) => i >= 0);
  const all = assets.map((_, i) => i);

  const names = rng.sample(
    ADJ.flatMap((x) => NOUN.map((y) => `${x} ${y}`)),
    count,
  );

  // Ranking markets against each other needs at least three of them; on a one- or two-market
  // battleground that rule is left out of the draw.
  const few = assets.length < 3;
  const primaryGenes = few ? PRIMARY_GENES.filter(([g]) => g !== 'xs') : PRIMARY_GENES;
  const secondaryGenes = few ? SECONDARY_GENES.filter(([g]) => g !== 'xs') : SECONDARY_GENES;

  const agents = [];
  for (let id = 0; id < count; id++) {
    const primary = rng.weighted(primaryGenes);
    const genes = [makeGene(primary, rng)];
    const extra = primary === 'noise' ? 0 : rng.weighted([[0, 45], [1, 40], [2, 15]]);
    for (let i = 0; i < extra; i++) genes.push(makeGene(rng.weighted(secondaryGenes), rng));
    // Primary rule carries the most weight; weights sum to 1.
    const raw = genes.map((_, i) => (i === 0 ? 1 : rng.range(0.3, 0.9)));
    const total = raw.reduce((s, x) => s + x, 0);
    genes.forEach((g, i) => (g.w = +(raw[i] / total).toFixed(3)));

    const habitat = rng.weighted([['crypto', 38], ['tradfi', 24], ['mixed', 38]]);
    const wanted = habitat === 'crypto' ? crypto : habitat === 'tradfi' ? tradfi : all;
    const pool = wanted.length ? wanted : all; // e.g. a crypto specialist on a stock-only battleground
    let size = rng.weighted([[1, 10], [2, 18], [3, 20], [4, 18], [5, 12], [6, 10], [8, 12]]);
    if (genes.some((g) => g.type === 'xs')) size = Math.max(size, 3);
    size = Math.min(size, pool.length);
    let universe = rng.sample(pool, size);
    if (habitat === 'mixed' && size > 1 && crypto.length && tradfi.length) {
      // A mixed agent holds at least one market from each side.
      if (!universe.some((i) => assets[i].cls === 'crypto')) universe[0] = rng.pick(crypto);
      if (!universe.some((i) => assets[i].cls !== 'crypto')) universe[universe.length - 1] = rng.pick(tradfi);
    }
    universe = [...new Set(universe)].sort((a, b) => a - b);

    const longOnly = rng.chance(0.45);
    const cadence = rng.weighted([[1, 12], [2, 16], [4, 26], [8, 22], [12, 10], [24, 14]]);
    const agent = {
      id,
      name: names[id],
      family: GENE_FAMILY[primary],
      habitat: universe.every((i) => assets[i].cls === 'crypto')
        ? 'crypto'
        : universe.every((i) => assets[i].cls !== 'crypto')
          ? 'tradfi'
          : 'mixed',
      universe,
      genes,
      longOnly,
      bias: +(longOnly ? rng.range(0.15, 0.6) : rng.range(-0.15, 0.35)).toFixed(2),
      rest: longOnly || rng.chance(0.85) ? 1 : -1, // stance when no rule fires
      riskTarget: +rng.range(RISK.minTargetVol, RISK.maxTargetVol).toFixed(2),
      maxLev: rng.pick([1, 1.5, 2, RISK.maxLeverage]),
      cadence,
      phase: rng.int(0, cadence - 1),
      band: +rng.range(0.1, 0.4).toFixed(3), // skip resizes smaller than this share of the position
      brake: rng.chance(0.55) ? { thr: +rng.range(0.005, 0.03).toFixed(4), cut: +rng.range(0.2, 0.6).toFixed(2) } : null,
      eta: genes.length > 1 && rng.chance(0.5) ? +rng.range(2, 8).toFixed(1) : 0,
      regime: rng.weighted([['none', 70], ['calm', 18], ['storm', 12]]),
    };
    agent.desc = describeAgent(agent, assets);
    agents.push(agent);
  }
  return agents;
}

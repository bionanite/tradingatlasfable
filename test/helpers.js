// Synthetic market for tests: seeded random walks, so the suite needs no network or cache.

import { makeRng } from '../src/rng.js';
import { buildMarket } from '../src/market.js';
import { TOURNAMENT, HOUR } from '../src/config.js';

export const START = TOURNAMENT.startTime;

/** Raw bar sets: three 24/7 markets and three session markets (weekdays, 14:30–21:00 UTC). */
export function syntheticRaw({ seed = 7, warmupHours = 240, hours = 720 } = {}) {
  const rng = makeRng(seed);
  const specs = [
    { sym: 'BTC', cls: 'crypto', p: 90000, vol: 0.006 },
    { sym: 'ETH', cls: 'crypto', p: 3000, vol: 0.008 },
    { sym: 'SOL', cls: 'crypto', p: 130, vol: 0.011 },
    { sym: 'SPY', cls: 'etf', p: 680, vol: 0.003 },
    { sym: 'AAPL', cls: 'equity', p: 270, vol: 0.006 },
    { sym: 'GLD', cls: 'etf', p: 400, vol: 0.004 },
  ];
  return specs.map((s) => {
    const bars = { sym: s.sym, cls: s.cls, t: [], o: [], h: [], l: [], c: [], v: [] };
    let price = s.p;
    for (let i = -warmupHours; i < hours; i++) {
      const hourStart = START + i * HOUR;
      let t = hourStart;
      if (s.cls !== 'crypto') {
        const dow = (Math.floor(hourStart / 86400) + 4) % 7;
        const hod = Math.floor(hourStart / HOUR) % 24;
        if (dow === 0 || dow === 6 || hod < 14 || hod > 20) {
          price *= Math.exp(rng.gauss() * s.vol * 0.4); // overnight drift shows up as a gap
          continue;
        }
        t = hourStart + 1800;
      }
      const o = price;
      const c = o * Math.exp(rng.gauss() * s.vol);
      const hi = Math.max(o, c) * (1 + Math.abs(rng.gauss()) * s.vol * 0.3);
      const lo = Math.min(o, c) * (1 - Math.abs(rng.gauss()) * s.vol * 0.3);
      bars.t.push(t);
      bars.o.push(o);
      bars.h.push(hi);
      bars.l.push(lo);
      bars.c.push(c);
      bars.v.push((5e7 / o) * (0.5 + rng.next()));
      price = c;
    }
    return bars;
  });
}

export const syntheticMarket = (opts) => buildMarket(syntheticRaw(opts), {});

/** Copy of `raws` with every bar opening at or after `cutTime` replaced by wildly different data. */
export function perturbAfter(raws, cutTime, seed = 99) {
  const rng = makeRng(seed);
  return raws.map((raw) => {
    const out = { ...raw, o: raw.o.slice(), h: raw.h.slice(), l: raw.l.slice(), c: raw.c.slice(), v: raw.v.slice() };
    for (let i = 0; i < raw.t.length; i++) {
      if (raw.t[i] < cutTime) continue;
      const f = 0.4 + rng.next() * 1.5;
      const g = 0.4 + rng.next() * 1.5;
      out.o[i] = raw.o[i] * f;
      out.c[i] = raw.c[i] * g;
      out.h[i] = Math.max(out.o[i], out.c[i]) * 1.02;
      out.l[i] = Math.min(out.o[i], out.c[i]) * 0.98;
      out.v[i] = raw.v[i] * (0.2 + rng.next() * 3);
    }
    return out;
  });
}

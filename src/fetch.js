// Downloads real hourly bars for the whole universe and caches them on disk.
//   node src/fetch.js            fetch everything (re-downloads to pick up new bars)
//   node src/fetch.js --missing  only fetch symbols that are not cached yet
//
// Sources: Binance public spot klines (crypto) and Yahoo Finance chart API (stocks, ETFs).
// Neither needs an account. Live Binance quotes are sampled once to calibrate crypto spreads.

import { mkdir, writeFile, access } from 'node:fs/promises';
import { TOURNAMENT, UNIVERSE, PATHS, HOUR } from './config.js';

const UA = 'Mozilla/5.0 (compatible; market-data-client)';
const BINANCE = 'https://data-api.binance.vision';
const YAHOO = 'https://query1.finance.yahoo.com';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, tries = 4) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30_000) });
      if (res.ok) return await res.json();
      lastErr = new Error(`HTTP ${res.status} for ${url}`);
      if (res.status === 404 || res.status === 400) break;
    } catch (err) {
      lastErr = err;
    }
    await sleep(800 * (i + 1));
  }
  throw lastErr;
}

/** Binance klines, 1000 per page. Returns bars whose hour has fully closed. */
async function fetchBinance(feed, startSec, endSec) {
  const bars = { t: [], o: [], h: [], l: [], c: [], v: [] };
  let cursor = startSec * 1000;
  const endMs = endSec * 1000;
  while (cursor < endMs) {
    const rows = await getJson(
      `${BINANCE}/api/v3/klines?symbol=${feed}&interval=1h&startTime=${cursor}&limit=1000`,
    );
    if (!rows.length) break;
    for (const r of rows) {
      const closeMs = r[6] + 1;
      if (closeMs > endMs) continue; // still forming
      bars.t.push(r[0] / 1000);
      bars.o.push(+r[1]);
      bars.h.push(+r[2]);
      bars.l.push(+r[3]);
      bars.c.push(+r[4]);
      bars.v.push(+r[5]); // base-asset volume
    }
    cursor = rows[rows.length - 1][0] + HOUR * 1000;
    if (rows.length < 1000) break;
  }
  return bars;
}

/** Yahoo hourly bars for the regular session. Drops empty rows and the closing-auction tick. */
async function fetchYahoo(feed, startSec, endSec) {
  const data = await getJson(
    `${YAHOO}/v8/finance/chart/${encodeURIComponent(feed)}?period1=${startSec}&period2=${endSec}&interval=1h&includePrePost=false`,
  );
  const r = data?.chart?.result?.[0];
  if (!r?.timestamp) throw new Error(`Yahoo returned no bars for ${feed}: ${JSON.stringify(data?.chart?.error)}`);
  const q = r.indicators.quote[0];
  const bars = { t: [], o: [], h: [], l: [], c: [], v: [] };
  for (let i = 0; i < r.timestamp.length; i++) {
    const t = r.timestamp[i];
    const [o, h, l, c, v] = [q.open[i], q.high[i], q.low[i], q.close[i], q.volume[i]];
    if (o == null || h == null || l == null || c == null || !v) continue;
    if (t % 1800 !== 0) continue; // off-grid tick (live quote)
    if (t + HOUR > endSec) continue; // still forming
    bars.t.push(t);
    bars.o.push(+o.toFixed(4));
    bars.h.push(+h.toFixed(4));
    bars.l.push(+l.toFixed(4));
    bars.c.push(+c.toFixed(4));
    bars.v.push(v); // shares
  }
  return bars;
}

/** One live bid/ask sample per crypto pair → half-spread in bps. */
async function fetchLiveSpreads() {
  const out = {};
  try {
    const rows = await getJson(`${BINANCE}/api/v3/ticker/bookTicker`);
    const byFeed = new Map(rows.map((r) => [r.symbol, r]));
    for (const a of UNIVERSE.filter((u) => u.src === 'binance')) {
      const r = byFeed.get(a.feed);
      if (!r) continue;
      const bid = +r.bidPrice;
      const ask = +r.askPrice;
      if (bid > 0 && ask > bid) out[a.sym] = +(((ask - bid) / ((ask + bid) / 2)) * 5000).toFixed(4);
    }
  } catch (err) {
    console.warn(`  live spreads unavailable (${err.message}); using default spreads`);
  }
  return out;
}

async function exists(url) {
  try {
    await access(url);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const onlyMissing = process.argv.includes('--missing');
  await mkdir(PATHS.cache, { recursive: true });
  const start = TOURNAMENT.warmupStart;
  const end = Math.floor(Date.now() / 1000 / HOUR) * HOUR;
  console.log(`Fetching hourly bars ${new Date(start * 1000).toISOString()} → ${new Date(end * 1000).toISOString()}`);

  const failures = [];
  for (const a of UNIVERSE) {
    const file = new URL(`${a.sym}.json`, PATHS.cache);
    if (onlyMissing && (await exists(file))) continue;
    try {
      const bars = a.src === 'binance' ? await fetchBinance(a.feed, start, end) : await fetchYahoo(a.feed, start, end);
      if (bars.t.length < 200) throw new Error(`only ${bars.t.length} bars`);
      await writeFile(file, JSON.stringify({ sym: a.sym, cls: a.cls, src: a.src, fetchedAt: end, ...bars }));
      const first = new Date(bars.t[0] * 1000).toISOString().slice(0, 16);
      const last = new Date(bars.t.at(-1) * 1000).toISOString().slice(0, 16);
      console.log(`  ${a.sym.padEnd(6)} ${String(bars.t.length).padStart(5)} bars  ${first} → ${last}`);
    } catch (err) {
      failures.push(a.sym);
      console.error(`  ${a.sym.padEnd(6)} FAILED: ${err.message}`);
    }
    await sleep(a.src === 'yahoo' ? 350 : 80);
  }

  const spreads = await fetchLiveSpreads();
  await writeFile(
    new URL('_spreads.json', PATHS.cache),
    JSON.stringify({ sampledAt: Math.floor(Date.now() / 1000), halfSpreadBps: spreads }, null, 1),
  );
  console.log(`Live half-spreads (bps): ${JSON.stringify(spreads)}`);

  if (failures.length) {
    console.error(`\n${failures.length} symbol(s) failed: ${failures.join(', ')}. Re-run with --missing to retry.`);
    process.exitCode = 1;
  }
}

main();

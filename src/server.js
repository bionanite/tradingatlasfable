// Local server for the interface.  PORT=4173 node src/server.js
//
//   GET /api/markets                      battlegrounds the picker offers
//   GET /api/replay?market=BTC&seed=7     replay for one battleground and one set of agents
//   GET /api/equity?market=BTC&seed=7     its equity table (binary)
//   everything else                       static files from public/
//
// A tournament is run the first time it is asked for and kept in memory (the last few only).

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listMarkets, parseSeed, resolveScope, runScope } from './tournament.js';

const ROOT = fileURLToPath(new URL('../public/', import.meta.url));
const PORT = Number(process.env.PORT ?? 4173);
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.bin': 'application/octet-stream',
  '.svg': 'image/svg+xml',
};

/** "market|seed" → promise of { json, eq } buffers. Oldest entries are dropped past KEEP. */
const runs = new Map();
const KEEP = 8;

function ensureRun(key, seed) {
  const id = `${key}|${seed}`;
  let job = runs.get(id);
  if (job) runs.delete(id); // re-insert below so it counts as most recently used
  else {
    job = (async () => {
      const t0 = Date.now();
      const { scope, replay, eq } = await runScope({ market: key, seed });
      console.log(`  ran ${scope.label}, seed ${seed}: ${replay.meta.rounds} rounds in ${Date.now() - t0} ms`);
      return { json: Buffer.from(JSON.stringify(replay)), eq: Buffer.from(eq.buffer, eq.byteOffset, eq.byteLength) };
    })();
    job.catch(() => runs.delete(id)); // a failed run can be retried
  }
  runs.set(id, job);
  while (runs.size > KEEP) runs.delete(runs.keys().next().value);
  return job;
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': TYPES['.json'], 'Content-Length': Buffer.byteLength(text), 'Cache-Control': 'no-store' });
  res.end(text);
}

async function api(req, res, url) {
  if (req.method !== 'GET') {
    sendJson(res, 405, { error: 'Use GET' });
    return;
  }
  if (url.pathname === '/api/markets') {
    sendJson(res, 200, listMarkets());
    return;
  }
  if (url.pathname === '/api/replay' || url.pathname === '/api/equity') {
    let key, seed;
    try {
      key = resolveScope(url.searchParams.get('market') ?? 'all').key;
      seed = parseSeed(url.searchParams.get('seed'));
    } catch (err) {
      sendJson(res, 400, { error: err.message });
      return;
    }
    let run;
    try {
      run = await ensureRun(key, seed);
    } catch (err) {
      console.error(`  run failed for ${key}, seed ${seed}: ${err.message}`);
      sendJson(res, 500, { error: err.message });
      return;
    }
    const isJson = url.pathname === '/api/replay';
    const body = isJson ? run.json : run.eq;
    res.writeHead(200, { 'Content-Type': isJson ? TYPES['.json'] : TYPES['.bin'], 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
    return;
  }
  sendJson(res, 404, { error: 'Unknown API route' });
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) {
      await api(req, res, url);
      return;
    }
    const path = decodeURIComponent(url.pathname);
    const file = normalize(join(ROOT, path === '/' ? 'index.html' : path));
    if (!file.startsWith(ROOT.endsWith(sep) ? ROOT : ROOT + sep)) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    const info = await stat(file);
    if (!info.isFile()) throw new Error('not a file');
    const body = await readFile(file);
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
      'Content-Length': body.length,
      'Cache-Control': 'no-cache',
    });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Trading Atlas → http://localhost:${PORT}`);
});

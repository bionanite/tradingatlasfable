// Trading Atlas — replay interface. Reads data/replay.json + data/equity.bin (written by
// `npm run tournament`) and renders the tournament at any round. No dependencies.

const $ = (id) => document.getElementById(id);
const nf0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const nf2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (x) => (Math.abs(x) >= 10000 ? nf0.format(x) : nf2.format(x));
const signed = (x, f = money) => (x > 0 ? '+' : x < 0 ? '−' : '') + f(Math.abs(x));
const pct = (x, d = 1) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x * 100).toFixed(d)}%`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = (n) => String(n).padStart(2, '0');
function fmtDate(sec, withYear = false) {
  const d = new Date(sec * 1000);
  return `${DAY[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]}${withYear ? ` ${d.getUTCFullYear()}` : ''}, ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())} UTC`;
}
function fmtPrice(p) {
  if (p >= 1000) return nf2.format(p);
  if (p >= 1) return p.toFixed(2);
  return p.toPrecision(4);
}

// ---------------------------------------------------------------- data
let D; // replay.json
let EQ; // Float32Array, rounds × agents: equity at round end before inheritance
let N = 0;
let R = 0;
let START_CASH = 1000;
let share; // per round: inheritance paid to each survivor
let cumShareBefore; // per round: inheritance received before that round started
let death; // per agent: round index it died in, or -1
let famLabel = {};
let SINGLE = false; // true when all agents trade one market
const HABITAT = { crypto: 'Crypto only', mixed: 'Crypto and stocks', tradfi: 'Stocks and ETFs' };

const state = {
  v: 0, // view: 0 = before round 1, k = after round k
  playing: false,
  speed: 10, // rounds per second
  mode: 'round',
  filter: null, // { kind: 'family' | 'habitat', id }
  selected: null,
  hover: null,
};

const inRound = (i, r) => death[i] < 0 || death[i] >= r;
const aliveAfter = (i, r) => death[i] < 0 || death[i] > r;
const startEq = (i, r) => (r > 0 ? EQ[(r - 1) * N + i] + share[r - 1] : START_CASH);
const roundPnl = (i, r) => EQ[r * N + i] - startEq(i, r);
const cumPnl = (i, r) => EQ[r * N + i] - START_CASH - cumShareBefore[r];
const equityAfter = (i, r) => (r < 0 ? START_CASH : EQ[r * N + i] + share[r]);

async function load(key, seed) {
  const q = `market=${encodeURIComponent(key)}${seed == null ? '' : `&seed=${encodeURIComponent(seed)}`}`;
  const fail = async (r) => {
    const body = await r.json().catch(() => ({}));
    throw new Error(body.error ?? `The server answered ${r.status}.`);
  };
  const [json, bin] = await Promise.all([
    fetch(`api/replay?${q}`).then((r) => (r.ok ? r.json() : fail(r))),
    fetch(`api/equity?${q}`).then((r) => (r.ok ? r.arrayBuffer() : fail(r))),
  ]);
  D = json;
  EQ = new Float32Array(bin);
  N = D.meta.agents;
  R = D.meta.rounds;
  START_CASH = D.meta.startingCash;
  if (EQ.length !== N * R) throw new Error('equity.bin does not match replay.json; re-run the tournament');
  share = Float64Array.from(D.rounds, (r) => r.share);
  cumShareBefore = new Float64Array(R);
  for (let r = 1; r < R; r++) cumShareBefore[r] = cumShareBefore[r - 1] + share[r - 1];
  death = Int16Array.from(D.agents, (a) => a.deathRound);
  famLabel = {};
  for (const f of D.families) famLabel[f.id] = f.label;
  SINGLE = D.meta.market.kind === 'single';
}

// ---------------------------------------------------------------- colours
let C = {};
function hexToRgb(hex) {
  const h = hex.trim().replace('#', '');
  const n = parseInt(h.length === 3 ? h.replace(/./g, '$&$&') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function readColors() {
  const cs = getComputedStyle(document.documentElement);
  const v = (name) => cs.getPropertyValue(name);
  C = {
    gain: hexToRgb(v('--gain')),
    loss: hexToRgb(v('--loss')),
    mid: hexToRgb(v('--mid')),
    dead: v('--dead').trim(),
    danger: v('--danger').trim(),
    accent: v('--accent').trim(),
    text: v('--text').trim(),
    surface: v('--surface').trim(),
  };
}
/** Diverging scale: x in [-1, 1] → loss … neutral … gain. */
function diverge(x) {
  const t = Math.pow(Math.min(1, Math.abs(x)), 0.65);
  const pole = x >= 0 ? C.gain : C.loss;
  const m = C.mid;
  return `rgb(${Math.round(m[0] + (pole[0] - m[0]) * t)},${Math.round(m[1] + (pole[1] - m[1]) * t)},${Math.round(m[2] + (pole[2] - m[2]) * t)})`;
}

// ---------------------------------------------------------------- arena grid
const grid = { cols: 40, rows: 25, cell: 16, gap: 2, w: 0, h: 0, dpr: 1 };
const flashes = new Map(); // agent id → start time of its death ring
let leaderId = -1;

function layoutGrid() {
  const canvas = $('grid');
  const W = $('gridWrap').clientWidth;
  if (!W) return;
  grid.cols = W >= 900 ? 50 : W >= 520 ? 40 : 25;
  grid.gap = W >= 520 ? 3 : 2;
  grid.rows = Math.ceil(N / grid.cols);
  grid.cell = Math.floor((W - (grid.cols - 1) * grid.gap) / grid.cols);
  grid.w = grid.cols * (grid.cell + grid.gap) - grid.gap;
  grid.h = grid.rows * (grid.cell + grid.gap) - grid.gap;
  grid.dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(grid.w * grid.dpr);
  canvas.height = Math.round(grid.h * grid.dpr);
  canvas.style.width = `${grid.w}px`;
  canvas.style.height = `${grid.h}px`;
}

function matchesFilter(a) {
  if (!state.filter) return true;
  return state.filter.kind === 'family' ? a.family === state.filter.id : a.habitat === state.filter.id;
}

function drawGrid(now = performance.now()) {
  const canvas = $('grid');
  const ctx = canvas.getContext('2d');
  const { cols, cell, gap, dpr } = grid;
  const r = state.v - 1;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, grid.w, grid.h);
  const step = cell + gap;
  const rad = Math.min(3, cell / 4);

  for (let i = 0; i < N; i++) {
    const x = (i % cols) * step;
    const y = Math.floor(i / cols) * step;
    const alive = r < 0 || aliveAfter(i, r);
    const dying = r >= 0 && death[i] === r;
    const dim = !matchesFilter(D.agents[i]);
    ctx.globalAlpha = dim ? 0.22 : 1;
    if (alive) {
      let x01 = 0;
      if (r >= 0) x01 = state.mode === 'round' ? roundPnl(i, r) / startEq(i, r) / 0.01 : cumPnl(i, r) / 300;
      ctx.fillStyle = diverge(Math.max(-1, Math.min(1, x01)));
    } else {
      ctx.fillStyle = C.dead;
    }
    ctx.beginPath();
    ctx.roundRect(x, y, cell, cell, rad);
    ctx.fill();
    if (dying) {
      ctx.globalAlpha = 1;
      ctx.strokeStyle = C.danger;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(x + 0.75, y + 0.75, cell - 1.5, cell - 1.5, rad);
      const m = cell * 0.3;
      ctx.moveTo(x + m, y + m);
      ctx.lineTo(x + cell - m, y + cell - m);
      ctx.moveTo(x + cell - m, y + m);
      ctx.lineTo(x + m, y + cell - m);
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;

  const ring = (i, color, width, inset) => {
    const x = (i % cols) * step;
    const y = Math.floor(i / cols) * step;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.roundRect(x - inset, y - inset, cell + inset * 2, cell + inset * 2, rad + inset);
    ctx.stroke();
  };
  if (leaderId >= 0 && r >= 0) ring(leaderId, C.accent, 2, 1);
  if (state.selected != null) ring(state.selected, C.text, 2, 2.5);
  if (state.hover != null && state.hover !== state.selected) ring(state.hover, C.text, 1, 1.5);

  // Death rings: a short pulse where an agent has just been eliminated.
  let active = false;
  for (const [i, t0] of flashes) {
    const p = (now - t0) / 800;
    if (p >= 1) {
      flashes.delete(i);
      continue;
    }
    active = true;
    const cx = (i % cols) * step + cell / 2;
    const cy = Math.floor(i / cols) * step + cell / 2;
    ctx.globalAlpha = 1 - p;
    ctx.strokeStyle = C.danger;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, cell * (0.7 + 2.6 * p), 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  return active;
}

function cellAt(evt) {
  const rect = $('grid').getBoundingClientRect();
  const step = grid.cell + grid.gap;
  const cx = Math.floor((evt.clientX - rect.left) / step);
  const cy = Math.floor((evt.clientY - rect.top) / step);
  if (cx < 0 || cx >= grid.cols || cy < 0) return null;
  const i = cy * grid.cols + cx;
  return i < N ? i : null;
}

function showGridTip(i, evt) {
  const tip = $('gridTip');
  if (i == null) {
    tip.hidden = true;
    return;
  }
  const a = D.agents[i];
  const r = state.v - 1;
  let rows;
  if (r < 0) {
    rows = `<div class="row"><span>Equity</span><span>${money(START_CASH)}</span></div>`;
  } else if (aliveAfter(i, r)) {
    rows =
      `<div class="row"><span>Equity</span><span>${money(equityAfter(i, r))}</span></div>` +
      `<div class="row"><span>This round</span><span>${signed(roundPnl(i, r))}</span></div>` +
      `<div class="row"><span>Traded since start</span><span>${signed(cumPnl(i, r))}</span></div>`;
  } else {
    const dr = D.rounds[death[i]];
    rows =
      `<div class="row"><span>Eliminated</span><span>round ${death[i] + 1}</span></div>` +
      `<div class="row"><span>Final round</span><span>${signed(dr.loserPnl)}</span></div>`;
  }
  tip.innerHTML = `<b>${esc(a.name)}</b><div class="row"><span>${esc(famLabel[a.family])}</span><span>#${a.id + 1}</span></div>${rows}`;
  tip.hidden = false;
  const wrap = $('gridWrap').getBoundingClientRect();
  const tw = tip.offsetWidth;
  let left = evt.clientX - wrap.left + 14;
  if (left + tw > wrap.width) left = evt.clientX - wrap.left - tw - 14;
  tip.style.left = `${Math.max(0, left)}px`;
  tip.style.top = `${Math.max(0, evt.clientY - wrap.top + 14)}px`;
}

// ---------------------------------------------------------------- line chart
/**
 * Small single-series SVG line chart with a hover crosshair and an optional cursor.
 * points: [{x, y}] with x on a shared numeric axis; xTicks: [{x, label}].
 */
function lineChart(el, opts) {
  let cursorX = null;
  let hoverIdx = null;
  const tip = document.createElement('div');
  tip.className = 'tip';
  tip.hidden = true;
  let geom = null;

  function niceTicks(lo, hi, count = 4) {
    const span = hi - lo || 1;
    const raw = span / count;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const stepSize = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
    const out = [];
    for (let v = Math.ceil(lo / stepSize) * stepSize; v <= hi + 1e-9; v += stepSize) out.push(+v.toFixed(10));
    return out;
  }

  function render() {
    const W = el.clientWidth;
    const H = el.clientHeight;
    const pts = opts.points;
    if (!W || !H || pts.length === 0) return;
    const m = { l: 8, r: 12, t: 10, b: 22 };
    let yLo = Infinity;
    let yHi = -Infinity;
    for (const p of pts) {
      if (p.y < yLo) yLo = p.y;
      if (p.y > yHi) yHi = p.y;
    }
    if (opts.zero) {
      yLo = Math.min(yLo, 0);
      yHi = Math.max(yHi, 0);
    }
    if (yHi === yLo) yHi = yLo + 1;
    const padY = (yHi - yLo) * 0.08;
    yLo -= padY;
    yHi += padY;
    const ticks = niceTicks(yLo, yHi, 4);
    const labels = ticks.map((t) => opts.yFmt(t));
    m.l = 12 + Math.max(...labels.map((s) => s.length)) * 6.4;
    const xLo = opts.xDomain[0];
    const xHi = Math.max(opts.xDomain[1], xLo + 1);
    const sx = (x) => m.l + ((x - xLo) / (xHi - xLo)) * (W - m.l - m.r);
    const sy = (y) => m.t + (1 - (y - yLo) / (yHi - yLo)) * (H - m.t - m.b);
    geom = { W, H, m, sx, sy, xLo, xHi };

    let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(opts.label)}">`;
    ticks.forEach((t, k) => {
      s += `<line class="grid-line" x1="${m.l}" x2="${W - m.r}" y1="${sy(t)}" y2="${sy(t)}"/>`;
      s += `<text class="axis-text" x="${m.l - 8}" y="${sy(t) + 4}" text-anchor="end">${labels[k]}</text>`;
    });
    if (opts.zero) s += `<line class="zero" x1="${m.l}" x2="${W - m.r}" y1="${sy(0)}" y2="${sy(0)}"/>`;
    let lastLabelX = -1e9;
    for (const t of opts.xTicks ?? []) {
      if (t.x < xLo || t.x > xHi) continue;
      const x = sx(t.x);
      if (x - lastLabelX < 44) continue;
      lastLabelX = x;
      s += `<text class="axis-text" x="${x}" y="${H - 6}" text-anchor="middle">${t.label}</text>`;
    }
    let dpath = '';
    for (let k = 0; k < pts.length; k++) dpath += `${k ? 'L' : 'M'}${sx(pts[k].x).toFixed(1)},${sy(pts[k].y).toFixed(1)}`;
    s += `<path class="series" d="${dpath}"/>`;
    if (opts.endMark) {
      const last = pts[pts.length - 1];
      const x = sx(last.x);
      const y = sy(last.y);
      s += `<path class="death-mark" d="M${x - 4},${y - 4}L${x + 4},${y + 4}M${x + 4},${y - 4}L${x - 4},${y + 4}"/>`;
    }
    if (cursorX != null && cursorX >= xLo && cursorX <= xHi) {
      const p = nearest(cursorX);
      s += `<line class="cursor" x1="${sx(cursorX)}" x2="${sx(cursorX)}" y1="${m.t}" y2="${H - m.b}"/>`;
      if (p) s += `<circle class="cursor-dot" cx="${sx(p.x)}" cy="${sy(p.y)}" r="4.5"/>`;
    }
    if (hoverIdx != null) {
      const p = pts[hoverIdx];
      s += `<line class="hover-line" x1="${sx(p.x)}" x2="${sx(p.x)}" y1="${m.t}" y2="${H - m.b}"/>`;
      s += `<circle class="hover-dot" cx="${sx(p.x)}" cy="${sy(p.y)}" r="4"/>`;
    }
    s += '</svg>';
    el.innerHTML = s;
    el.appendChild(tip);
  }

  function nearest(x) {
    const pts = opts.points;
    let lo = 0;
    let hi = pts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pts[mid].x < x) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && Math.abs(pts[lo - 1].x - x) <= Math.abs(pts[lo].x - x)) lo--;
    return pts[lo] ? { ...pts[lo], idx: lo } : null;
  }

  function fromEvent(evt) {
    if (!geom) return null;
    const rect = el.getBoundingClientRect();
    const px = evt.clientX - rect.left;
    const x = geom.xLo + ((px - geom.m.l) / (geom.W - geom.m.l - geom.m.r)) * (geom.xHi - geom.xLo);
    return nearest(Math.max(geom.xLo, Math.min(geom.xHi, x)));
  }

  const ac = new AbortController();
  const on = { signal: ac.signal };
  el.addEventListener('pointermove', (evt) => {
    const p = fromEvent(evt);
    if (!p) return;
    hoverIdx = p.idx;
    render();
    tip.innerHTML = opts.tooltip(p);
    tip.hidden = false;
    const px = geom.sx(p.x);
    const tw = tip.offsetWidth;
    tip.style.left = `${px + 12 + tw > geom.W ? px - tw - 12 : px + 12}px`;
    tip.style.top = `${geom.m.t}px`;
  }, on);
  el.addEventListener('pointerleave', () => {
    hoverIdx = null;
    tip.hidden = true;
    render();
  }, on);
  el.style.cursor = opts.onPick ? 'pointer' : '';
  if (opts.onPick) {
    el.addEventListener('click', (evt) => {
      const p = fromEvent(evt);
      if (p) opts.onPick(p);
    }, on);
  }
  const ro = new ResizeObserver(render);
  ro.observe(el);
  render();
  return {
    setCursor(x) {
      if (x === cursorX) return;
      cursorX = x;
      render();
    },
    destroy() {
      ro.disconnect();
      ac.abort();
      el.innerHTML = '';
    },
  };
}

// ---------------------------------------------------------------- static pieces
let potChart = null;
let priceChart = null;
let agentChart = null;
let monthTicks = [];

function buildStatic() {
  $('scrub').max = R;
  $('roundOf').textContent = `of ${nf0.format(R)}`;

  // Month ticks along the scrubber and charts (x = view index).
  let lastMonth = -1;
  monthTicks = [];
  D.rounds.forEach((rd, r) => {
    const mth = new Date(rd.t * 1000).getUTCMonth();
    if (mth !== lastMonth) {
      monthTicks.push({ x: r + 1, label: MON[mth] });
      lastMonth = mth;
    }
  });
  $('months').innerHTML = monthTicks.map((t) => `<span style="left:${((t.x / R) * 100).toFixed(2)}%">${t.label}</span>`).join('');

  // Header and single-market pieces.
  const mk = D.meta.market;
  $('marketName').textContent = SINGLE ? `${mk.label} (${mk.sym})` : mk.label;
  $('marketBtn').hidden = false;
  $('shuffleBtn').hidden = false;
  $('rulesBtn').hidden = false;
  $('tickerBar').hidden = SINGLE;
  $('pricePanel').hidden = !SINGLE;
  priceChart?.destroy();
  priceChart = null;
  if (SINGLE) {
    const a = D.assets[0];
    $('priceTitle').textContent = `${a.name} price`;
    priceChart = lineChart($('priceChart'), {
      label: `${a.name} price at each round end`,
      points: [{ x: 0, y: a.start }, ...a.prices.map((y, r) => ({ x: r + 1, y, r }))],
      xDomain: [0, R],
      xTicks: monthTicks,
      yFmt: (v) => (v >= 1000 ? nf0.format(v) : v >= 10 ? v.toFixed(0) : v.toPrecision(3)),
      tooltip: (p) =>
        `<b>${p.r == null ? 'Start' : `Round ${p.r + 1}`}</b>` +
        (p.r == null ? '' : `<div class="row"><span>${fmtDate(D.rounds[p.r].t)}</span></div>`) +
        `<div class="row"><span>${a.sym}</span><span>${fmtPrice(p.y)}</span></div>` +
        `<div class="row"><span>Since start</span><span>${pct(p.y / a.start - 1)}</span></div>`,
      onPick: (p) => seek(p.x),
    });
  }

  const potPoints = [{ x: 0, y: D.meta.ledger.startCapital }, ...D.rounds.map((rd, r) => ({ x: r + 1, y: rd.pot, r }))];
  potChart?.destroy();
  potChart = lineChart($('potChart'), {
    label: 'Prize pool by round',
    points: potPoints,
    xDomain: [0, R],
    xTicks: monthTicks,
    yFmt: (v) => (v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : `${nf0.format(v / 1000)}k`),
    tooltip: (p) => {
      if (p.r == null) return `<b>Start</b><div class="row"><span>Prize pool</span><span>${nf0.format(p.y)}</span></div>`;
      const rd = D.rounds[p.r];
      return (
        `<b>Round ${p.r + 1}</b><div class="row"><span>${fmtDate(rd.t)}</span></div>` +
        `<div class="row"><span>Prize pool</span><span>${nf0.format(rd.pot)}</span></div>` +
        `<div class="row"><span>Costs so far</span><span>${nf0.format(rd.costs + rd.financing)}</span></div>` +
        `<div class="row"><span>Market so far</span><span>${signed(rd.market, nf0.format)}</span></div>`
      );
    },
    onPick: (p) => seek(p.x),
  });

  const L = D.meta;
  const c = L.costs;
  const ends = fmtDate(L.end, true);
  const ground = SINGLE
    ? `Battleground: <b>${esc(mk.label)} (${mk.sym})</b>. Every agent trades this one market; they differ in signals, direction, risk and timing.`
    : `Battleground: <b>the whole market</b>, ${D.assets.length} markets across crypto, stocks, commodities and indices. Each agent trades its own selection.`;
  const clockRule =
    L.roundClock === 'fixed'
      ? `<li>A round lasts ${L.hoursPerRound} hours, around the clock, because this market never closes.</li>`
      : `<li>A round ends each time a new hourly bar of the US stock session closes. Nights and weekends fold into the next morning's round, so every market has fresh prices in every round and no agent is safe just because its market is shut.</li>`;
  // Average rounds survived by the markets an agent trades, measured on this run.
  const life = {};
  for (const a of D.agents) {
    const h = (life[a.habitat] ??= { n: 0, sum: 0 });
    h.n++;
    h.sum += a.deathRound < 0 ? R : a.deathRound + 1;
  }
  const avgLife = (h) => Math.round(life[h].sum / life[h].n);
  const tiltNote =
    !SINGLE && life.crypto && life.tradfi
      ? `<p>The round clock is not neutral between market types. In this game crypto-only agents lasted ${avgLife('crypto')} rounds on average and stock-and-ETF-only agents ${avgLife('tradfi')}; "Who is surviving" shows the split at any round.</p>`
      : '';
  $('rulesBody').innerHTML = `
    <h3>What this is</h3>
    <p>A paper tournament. ${nf0.format(N)} rule-based trading agents each start with ${nf0.format(START_CASH)} USDT and trade real hourly prices from 1 January 2026. No real orders are placed and no real money moves.</p>
    <p>${ground}</p>
    <h3>The agents</h3>
    <ul>
      <li>Each agent has its own strategy, generated from a random seed before the replay starts: which markets it trades, which signals it follows, how much risk it runs and how often it re-decides.</li>
      <li>Nothing is fitted to 2026 prices. An agent only sees bars that have already closed, and its orders fill at the next bar's open. December 2025 bars are used only to warm up indicators.</li>
      <li>Nothing is random once the tournament starts. The same agents on the same price history give the same deaths and the same champion every time, so Play is a replay. "New agents" in the header draws a fresh random 1,000 (this set is number ${L.seed}).</li>
      <li>They are deterministic rule sets, not language models. The engine accepts any agent of the same shape, so model-written strategies can be plugged in.</li>
    </ul>
    <h3>Rounds and elimination</h3>
    <ul>
      ${clockRule}
      <li>The agent that loses the most USDT in a round is liquidated. What it has left is split equally among the survivors.</li>
      <li>Inherited money does not count towards a round's result: profit and loss is measured from each agent's equity after the hand-out.</li>
      <li>${nf0.format(N)} agents and one death per round leave one champion after ${nf0.format(R)} rounds (ending ${ends}).</li>
    </ul>
    <h3>Trading costs (modelled)</h3>
    <p>Hourly bars carry no historical order book, so spread and slippage are modelled rather than replayed:</p>
    <ul>
      <li>Fee: ${c.crypto.feeBps} basis points on crypto, ${c.equity.feeBps} on stocks and ETFs.</li>
      <li>Half-spread: at least ${c.crypto.halfSpreadBps} basis points on crypto (widened by a live bid/ask sample per coin), ${c.equity.halfSpreadBps} on stocks, ${c.etf.halfSpreadBps} on ETFs.</li>
      <li>Market impact grows with order size relative to the bar's traded volume; an order can take at most ${Math.round(c.maxParticipation * 100)}% of that volume.</li>
      <li>Borrowed cash costs ${Math.round(L.risk.cashBorrowApr * 100)}% a year and short positions ${Math.round(L.risk.shortBorrowApr * 100)}% a year.</li>
      <li>Stocks and ETFs only trade during the regular US session. Orders placed while a market is shut wait for the open.</li>
    </ul>
    <h3>Risk rules</h3>
    <ul>
      <li>Every agent runs a volatility target between ${Math.round(L.risk.minTargetVol * 100)}% and ${Math.round(L.risk.maxTargetVol * 100)}% a year, with at most ${L.risk.maxLeverage}× leverage.</li>
      <li>No hiding in cash: an agent with no opinion holds its basket, and one that sits out a round is ranked below every active agent.</li>
    </ul>
    <h3>Reading the result</h3>
    <p>"Biggest loss dies" rewards caution: low-risk agents tend to outlast bold ones, whatever their skill. The champion is the best survivor, not necessarily the best trader. The leaderboard's "Traded" column shows who actually made money.</p>
    ${tiltNote}
    <p>Prices exclude dividends: holders are not credited and short sellers are not charged.</p>
    <p class="note">Data: Binance spot klines (crypto) and Yahoo Finance hourly bars (stocks, ETFs). Seed ${L.seed}. Simulation only, not financial advice.</p>`;

  $('footMeta').textContent = `${mk.label} · seed ${L.seed} · ${nf0.format(N)} agents · ${D.assets.length} market${D.assets.length > 1 ? 's' : ''} · replay generated ${L.generatedAt.slice(0, 10)}`;
}

// ---------------------------------------------------------------- per-view rendering
function renderFast() {
  const v = state.v;
  const r = v - 1;
  const rd = r >= 0 ? D.rounds[r] : null;
  const scrub = $('scrub');
  scrub.value = v;
  scrub.style.setProperty('--fill', `${(v / R) * 100}%`);
  $('roundNow').textContent = r < 0 ? 'Before round 1' : `Round ${nf0.format(v)}`;
  $('roundOf').hidden = r < 0;
  $('roundDate').textContent = r < 0 ? fmtDate(D.meta.start, true) : fmtDate(rd.t, true);

  const alive = rd ? rd.alive : N;
  const pot = rd ? rd.pot : D.meta.ledger.startCapital;
  $('tAlive').textContent = nf0.format(alive);
  $('tAliveSub').textContent = `of ${nf0.format(N)} · ${nf0.format(N - alive)} eliminated`;
  $('tPot').textContent = nf0.format(pot);
  $('tPotSub').textContent = rd ? `${pct(pot / D.meta.ledger.startCapital - 1)} against the ${nf0.format(D.meta.ledger.startCapital)} paid in` : 'All money still in the game';
  $('tCosts').textContent = nf0.format(rd ? rd.costs + rd.financing : 0);
  $('tMarket').textContent = signed(rd ? rd.market : 0, nf0.format);

  leaderId = rd ? rd.leader : -1;
  potChart?.setCursor(v);
  priceChart?.setCursor(v);
}

function renderSlow() {
  const v = state.v;
  const r = v - 1;
  const rd = r >= 0 ? D.rounds[r] : null;

  // single-market price line under the chart title
  if (SINGLE) {
    const a = D.assets[0];
    const now = r < 0 ? a.start : a.prices[r];
    $('priceHint').textContent = `${a.sym} at the end of each round. Now ${fmtPrice(now)}, ${pct(now / a.start - 1)} since the start.`;
  }

  // ticker
  if (!SINGLE) $('ticker').innerHTML = D.assets
    .map((a) => {
      const chg = r < 0 ? 0 : a.prices[r] / a.start - 1;
      const cls = chg > 0.0005 ? 'up' : chg < -0.0005 ? 'down' : 'flat';
      const word = cls === 'up' ? 'up' : cls === 'down' ? 'down' : 'unchanged';
      return `<span class="tick ${cls}" title="${esc(a.name)}"><b>${a.sym}</b><i aria-hidden="true"></i><span class="chg">${pct(chg)}<span class="sr-only"> ${word}</span></span></span>`;
    })
    .join('');

  // deaths
  const feed = [];
  for (let k = r; k >= 0 && feed.length < 6; k--) feed.push(D.rounds[k]);
  $('deathCount').textContent = r >= 0 ? `${nf0.format(v)} so far` : '';
  $('feed').innerHTML = feed.length
    ? feed
        .map((x) => {
          const a = D.agents[x.loser];
          const detail = SINGLE ? (a.longOnly ? 'long only' : 'long/short') : `${a.universe.length} market${a.universe.length > 1 ? 's' : ''}`;
          const why = x.cause === 'idle' ? 'sat out the round' : `${famLabel[a.family]} · ${detail}`;
          return `<li class="${x.r === r ? 'fresh' : ''}"><button type="button" data-agent="${a.id}">
            <span class="rn">R${x.r + 1}</span>
            <span class="who"><b>${esc(a.name)}</b><span>${esc(why)}</span></span>
            <span class="amt"><b>${signed(x.loserPnl)}</b><span>left ${money(x.estate)}</span></span>
          </button></li>`;
        })
        .join('')
    : '<li class="empty">Nobody has died yet. Press Play.</li>';

  // leaderboard
  const rows = [];
  if (r >= 0) {
    for (let i = 0; i < N; i++) if (aliveAfter(i, r)) rows.push(i);
    rows.sort((a, b) => EQ[r * N + b] - EQ[r * N + a] || a - b);
  } else {
    for (let i = 0; i < 8; i++) rows.push(i);
  }
  $('board').tBodies[0].innerHTML = rows
    .slice(0, 8)
    .map((i, k) => {
      const a = D.agents[i];
      return `<tr class="click" data-agent="${i}" tabindex="0">
        <td class="num">${k + 1}</td>
        <td class="name">${esc(a.name)}<span class="sub">${esc(famLabel[a.family])}</span></td>
        <td class="num">${r < 0 ? '0.00' : signed(cumPnl(i, r))}</td>
        <td class="num">${money(equityAfter(i, r))}</td></tr>`;
    })
    .join('');

  // survival bars
  const fam = {};
  const hab = {};
  for (let i = 0; i < N; i++) {
    const a = D.agents[i];
    const alive = r < 0 || aliveAfter(i, r) ? 1 : 0;
    (fam[a.family] ??= [0, 0])[0] += alive;
    fam[a.family][1]++;
    (hab[a.habitat] ??= [0, 0])[0] += alive;
    hab[a.habitat][1]++;
  }
  const row = (kind, id, label, [al, tot]) => {
    const on = state.filter && state.filter.kind === kind && state.filter.id === id;
    return `<button type="button" class="bar-row${on ? ' is-on' : ''}" data-kind="${kind}" data-id="${id}" aria-pressed="${on}">
      <span class="lab">${esc(label)}</span>
      <span class="track"><span class="fill" style="width:${((al / tot) * 100).toFixed(1)}%"></span></span>
      <span class="val"><b>${Math.round((al / tot) * 100)}%</b><span class="cnt"> · ${al} of ${tot}</span></span></button>`;
  };
  const habs = Object.keys(HABITAT).filter((h) => hab[h]);
  $('bars').innerHTML =
    '<h4>By strategy</h4>' +
    D.families.filter((f) => fam[f.id]).map((f) => row('family', f.id, f.label, fam[f.id])).join('') +
    (habs.length > 1 ? '<h4>By markets traded</h4>' + habs.map((h) => row('habitat', h, HABITAT[h], hab[h])).join('') : '');
  $('clearFilter').hidden = !state.filter;

  // trade tape
  const tape = rd ? rd.tape.slice(0, 12) : [];
  $('tape').tBodies[0].innerHTML = tape
    .map(([g, id, asset, notional, price, slip, forced]) => {
      const a = D.agents[id];
      const side = forced ? ['liq', 'Liquidated'] : notional > 0 ? ['buy', 'Buy'] : ['sell', 'Sell'];
      return `<tr class="click" data-agent="${id}" tabindex="0">
        <td>${fmtDate(D.meta.start + g * 3600)}</td>
        <td>${esc(a.name)}<span class="sub">${esc(famLabel[a.family])}</span></td>
        <td><span class="side-tag ${side[0]}"><i aria-hidden="true"></i>${side[1]}</span></td>
        <td>${D.assets[asset].sym}<span class="sub">${esc(D.assets[asset].name)}</span></td>
        <td class="num">${money(Math.abs(notional))}</td>
        <td class="num">${fmtPrice(price)}</td>
        <td class="num">${slip.toFixed(1)} bps</td></tr>`;
    })
    .join('');
  $('tapeEmpty').hidden = !!rd;
  $('tape').hidden = !rd;
  $('tapeHint').textContent = rd
    ? `${nf0.format(rd.nTrades)} trades over ${rd.hours} hour${rd.hours > 1 ? 's' : ''}; the ${tape.length} largest are shown.`
    : '';

  // champion banner
  const done = v === R;
  $('champion').hidden = !done;
  if (done) {
    const a = D.agents[D.meta.champion];
    $('championName').textContent = a.name;
    $('championName').dataset.agent = a.id;
    $('championSub').textContent = `${famLabel[a.family]} strategy · finished with ${nf0.format(a.finalEquity)} USDT, of which ${signed(a.tradingPnl)} came from its own trading.`;
  }

  if (state.selected != null) renderDrawer();
}

// ---------------------------------------------------------------- agent drawer
function openAgent(id) {
  state.selected = id;
  $('drawer').hidden = false;
  buildDrawer();
  renderDrawer();
  drawGrid();
}
function closeAgent() {
  state.selected = null;
  $('drawer').hidden = true;
  agentChart?.destroy();
  agentChart = null;
  drawGrid();
}

function buildDrawer() {
  const a = D.agents[state.selected];
  const last = a.deathRound < 0 ? R - 1 : a.deathRound;
  $('dKicker').textContent = `Agent ${a.id + 1} of ${nf0.format(N)} · ${famLabel[a.family]}`;
  $('dName').textContent = a.name;
  $('dDesc').textContent = a.desc;
  $('dChips').innerHTML = [
    ['Markets', SINGLE ? D.assets[0].sym : HABITAT[a.habitat]],
    ['Risk target', `${Math.round(a.riskTarget * 100)}%`],
    ['Leverage', `up to ${a.maxLev}×`],
    ['Re-decides', `every ${a.cadence}h`],
    ['Direction', a.longOnly ? 'long only' : 'long/short'],
  ]
    .map(([k, v]) => `<span class="chip">${k} <b>${esc(v)}</b></span>`)
    .join('');
  $('dStats').innerHTML = [
    ['Rounds survived', nf0.format(a.deathRound < 0 ? R : a.deathRound + 1)],
    ['Trading profit', signed(a.tradingPnl)],
    ['Inherited', money(a.inherited)],
    ['Costs paid', money(a.costs + a.financing)],
    ['Trades', nf0.format(a.trades)],
    ['Volume traded', nf0.format(a.turnover)],
    ['Best round', signed(a.bestRound)],
    ['Worst round', signed(a.worstRound)],
  ]
    .map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`)
    .join('');

  const pts = [{ x: 0, y: 0 }];
  for (let r = 0; r <= last; r++) pts.push({ x: r + 1, y: cumPnl(a.id, r), r });
  agentChart?.destroy();
  agentChart = lineChart($('dChart'), {
    label: `Cumulative trading profit of ${a.name}`,
    points: pts,
    xDomain: [0, Math.max(last + 1, 10)],
    xTicks: monthTicks,
    zero: true,
    endMark: a.deathRound >= 0,
    yFmt: (v) => nf0.format(v),
    tooltip: (p) =>
      p.r == null
        ? '<b>Start</b>'
        : `<b>Round ${p.r + 1}</b><div class="row"><span>Traded so far</span><span>${signed(p.y)}</span></div><div class="row"><span>This round</span><span>${signed(roundPnl(a.id, p.r))}</span></div>`,
    onPick: (p) => seek(p.x),
  });

  const hasPos = a.deathRound >= 0;
  $('dPosTitle').hidden = !hasPos;
  $('dPos').hidden = !hasPos;
  if (hasPos) {
    $('dPos').innerHTML = a.lastPositions.length
      ? a.lastPositions.map(([ai, w]) => `<span class="chip"><b>${D.assets[ai].sym}</b> ${Math.abs(w * 100).toFixed(0)}% ${w > 0 ? 'long' : 'short'}</span>`).join('')
      : '<span class="chip">Flat: no open positions</span>';
  }
  $('dTrades').tBodies[0].innerHTML = a.lastTrades.length
    ? a.lastTrades
        .slice()
        .reverse()
        .map(([g, , asset, notional, , , forced]) => {
          const side = forced ? ['liq', 'Liquidated'] : notional > 0 ? ['buy', 'Buy'] : ['sell', 'Sell'];
          return `<tr><td>${fmtDate(D.meta.start + g * 3600)}</td><td><span class="side-tag ${side[0]}"><i aria-hidden="true"></i>${side[1]}</span></td><td>${D.assets[asset].sym}</td><td class="num">${money(Math.abs(notional))}</td></tr>`;
        })
        .join('')
    : '<tr><td colspan="4">No trades recorded.</td></tr>';
}

function renderDrawer() {
  const a = D.agents[state.selected];
  const r = state.v - 1;
  const el = $('dStatus');
  if (a.deathRound >= 0 && a.deathRound <= r) {
    const rd = D.rounds[a.deathRound];
    el.className = 'status dead';
    el.innerHTML = `<i></i>Eliminated in round ${a.deathRound + 1} · ${signed(rd.loserPnl)} USDT that round`;
  } else if (a.deathRound < 0 && state.v === R) {
    el.className = 'status champ';
    el.innerHTML = '<i></i>Champion';
  } else {
    let rank = 1;
    let alive = 0;
    if (r >= 0) {
      const mine = EQ[r * N + a.id];
      for (let i = 0; i < N; i++) {
        if (!aliveAfter(i, r)) continue;
        alive++;
        if (EQ[r * N + i] > mine) rank++;
      }
    }
    el.className = 'status';
    el.innerHTML = r < 0 ? '<i></i>Alive · waiting for round 1' : `<i></i>Alive · rank ${nf0.format(rank)} of ${nf0.format(alive)}`;
  }
  const last = a.deathRound < 0 ? R : a.deathRound + 1;
  agentChart?.setCursor(state.v <= last ? state.v : null);
}

// ---------------------------------------------------------------- playback
let lastSlow = 0;
let lastFrame = 0;
let acc = 0;
let rafId = 0;

function seek(v, { fromPlay = false } = {}) {
  v = Math.max(0, Math.min(R, Math.round(v)));
  if (v === state.v) return;
  const prev = state.v;
  state.v = v;
  if (v > prev && v - prev <= 12) {
    const now = performance.now();
    for (let k = prev; k < v; k++) flashes.set(D.rounds[k].loser, now);
  } else {
    flashes.clear();
  }
  renderFast();
  const now = performance.now();
  if (!fromPlay || now - lastSlow > 60 || v === R) {
    renderSlow();
    lastSlow = now;
  }
  requestFrame();
}

function setPlaying(on) {
  if (on && state.v >= R) seek(0);
  state.playing = on;
  $('playLabel').textContent = on ? 'Pause' : state.v >= R ? 'Replay' : 'Play';
  $('playIcon').innerHTML = on ? '<path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/>' : '<path d="M7 4.5v15l12-7.5z"/>';
  lastFrame = 0;
  acc = 0;
  if (!on) {
    renderSlow();
  }
  requestFrame();
}

function requestFrame() {
  if (!rafId) rafId = requestAnimationFrame(frame);
}

function frame(ts) {
  rafId = 0;
  if (state.playing) {
    if (lastFrame) acc += ((ts - lastFrame) / 1000) * state.speed;
    lastFrame = ts;
    if (acc >= 1) {
      const stepN = Math.floor(acc);
      acc -= stepN;
      seek(state.v + stepN, { fromPlay: true });
      if (state.v >= R) setPlaying(false);
    }
  }
  const animating = drawGrid(ts);
  if (state.playing || animating) requestFrame();
}

// ---------------------------------------------------------------- wiring
function wire() {
  $('playBtn').addEventListener('click', () => setPlaying(!state.playing));
  $('prevBtn').addEventListener('click', () => {
    setPlaying(false);
    seek(state.v - 1);
  });
  $('nextBtn').addEventListener('click', () => {
    setPlaying(false);
    seek(state.v + 1);
  });
  $('speed').addEventListener('change', (e) => (state.speed = Number(e.target.value)));
  $('scrub').addEventListener('input', (e) => {
    if (state.playing) setPlaying(false);
    seek(Number(e.target.value));
  });

  document.querySelectorAll('.seg-btn[data-mode]').forEach((btn) =>
    btn.addEventListener('click', () => {
      state.mode = btn.dataset.mode;
      document.querySelectorAll('.seg-btn[data-mode]').forEach((b) => {
        const on = b === btn;
        b.classList.toggle('is-on', on);
        b.setAttribute('aria-pressed', on);
      });
      const round = state.mode === 'round';
      $('legLo').textContent = round ? '−1%' : '−300';
      $('legHi').textContent = round ? '+1%' : '+300';
      $('legNote').textContent = round ? 'return this round' : 'USDT traded since start';
      drawGrid();
    }),
  );

  const canvas = $('grid');
  canvas.addEventListener('pointermove', (e) => {
    const i = cellAt(e);
    if (i !== state.hover) {
      state.hover = i;
      drawGrid();
    }
    showGridTip(i, e);
  });
  canvas.addEventListener('pointerleave', () => {
    state.hover = null;
    showGridTip(null);
    drawGrid();
  });
  canvas.addEventListener('click', (e) => {
    const i = cellAt(e);
    if (i != null) openAgent(i);
  });

  // Rows that open an agent (feed, leaderboard, tape, champion link).
  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-agent]');
    if (t) openAgent(Number(t.dataset.agent));
  });
  document.addEventListener('keydown', (e) => {
    if (!D || $('app').hidden) return; // start screen: nothing to drive
    const tag = e.target.tagName;
    if (e.key === 'Enter' && e.target.matches('tr[data-agent]')) {
      openAgent(Number(e.target.dataset.agent));
      return;
    }
    if (e.key === 'Escape' && state.selected != null && !$('rules').open) {
      closeAgent();
      return;
    }
    if (tag === 'INPUT' || tag === 'SELECT' || $('rules').open) return;
    if (e.key === ' ') {
      if (tag === 'BUTTON') return; // space activates the focused button instead
      e.preventDefault();
      setPlaying(!state.playing);
    } else if (e.key === 'ArrowRight') {
      setPlaying(false);
      seek(state.v + 1);
    } else if (e.key === 'ArrowLeft') {
      setPlaying(false);
      seek(state.v - 1);
    }
  });

  $('bars').addEventListener('click', (e) => {
    const b = e.target.closest('.bar-row');
    if (!b) return;
    const same = state.filter && state.filter.kind === b.dataset.kind && state.filter.id === b.dataset.id;
    state.filter = same ? null : { kind: b.dataset.kind, id: b.dataset.id };
    renderSlow();
    drawGrid();
  });
  $('clearFilter').addEventListener('click', () => {
    state.filter = null;
    renderSlow();
    drawGrid();
  });

  $('drawerClose').addEventListener('click', closeAgent);
  $('rulesBtn').addEventListener('click', () => $('rules').showModal());
  $('rulesClose').addEventListener('click', () => $('rules').close());
  $('rules').addEventListener('click', (e) => {
    if (e.target === $('rules')) $('rules').close();
  });

  $('themeBtn').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    setTheme(next);
    try {
      localStorage.setItem('atlas-theme', next);
    } catch {
      /* private mode */
    }
  });

  new ResizeObserver(() => {
    if (!D) return;
    layoutGrid();
    drawGrid();
  }).observe($('gridWrap'));

  $('marketBtn').addEventListener('click', () => {
    history.pushState(null, '', location.pathname);
    route();
  });
  $('shuffleBtn').addEventListener('click', () => {
    if (loadedKey) startMarket(loadedKey, { seed: randomSeed(), autoplay: true, push: true });
  });
  $('picker').addEventListener('click', (e) => {
    if ($('picker').classList.contains('is-busy')) return;
    const a = e.target.closest('[data-agents]');
    if (a) {
      setAgentChoice(a.dataset.agents);
      return;
    }
    const b = e.target.closest('[data-market]');
    if (!b) return;
    b.classList.add('is-chosen');
    startMarket(b.dataset.market, { seed: agentChoice === 'fresh' ? randomSeed() : null, autoplay: true, push: true });
  });
  window.addEventListener('popstate', route);
}

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  readColors();
  if (D) drawGrid();
}

// ---------------------------------------------------------------- battleground picker
let marketList = null;
let loadedKey = null;
let loadedSeed = null;
let loadedSeedParam = null; // the seed as it appears in the URL; null = the original set
let agentChoice = 'fresh'; // start screen: a 'fresh' random set of agents each game, or the 'original' one

const randomSeed = () => 1 + Math.floor(Math.random() * 999999);

function setAgentChoice(choice) {
  agentChoice = choice;
  document.querySelectorAll('.seg-btn[data-agents]').forEach((b) => {
    const on = b.dataset.agents === choice;
    b.classList.toggle('is-on', on);
    b.setAttribute('aria-pressed', String(on));
  });
  $('agentsHint').textContent =
    choice === 'fresh'
      ? 'A new random set of strategies each game, so the outcome changes.'
      : 'The same strategies every game, so the outcome is always the same.';
}

async function showPicker() {
  if (state.playing) setPlaying(false);
  if (state.selected != null) closeAgent();
  $('app').hidden = true;
  $('loading').hidden = true;
  $('error').hidden = true;
  $('marketBtn').hidden = true;
  $('shuffleBtn').hidden = true;
  $('rulesBtn').hidden = true;
  const picker = $('picker');
  picker.hidden = false;
  picker.classList.remove('is-busy');
  picker.querySelectorAll('.is-chosen').forEach((el) => el.classList.remove('is-chosen'));
  const status = $('pickStatus');
  status.className = 'picker-status';
  status.textContent = '';
  setAgentChoice(agentChoice);
  if (marketList) return;
  try {
    const res = await fetch('api/markets');
    if (!res.ok) throw new Error();
    marketList = await res.json();
  } catch {
    status.className = 'picker-status error';
    status.innerHTML = 'The tournament server is not answering. Start it with <code>npm start</code> and reload.';
    return;
  }
  const singles = marketList.markets.filter((m) => m.kind === 'single');
  $('pickAllSub').textContent = `All ${singles.length} markets at once. Each agent chooses its own mix of crypto, stocks, commodities and indices.`;
  $('pickGroups').innerHTML = marketList.groups
    .map((g) => {
      const items = singles.filter((m) => m.group === g.id);
      if (!items.length) return '';
      return `<div class="pick-group"><h3>${esc(g.label)}</h3><div class="pick-grid">${items
        .map((m) => `<button type="button" class="pick" data-market="${esc(m.key)}"><b>${esc(m.sym)}</b><span>${esc(m.label)}</span></button>`)
        .join('')}</div></div>`;
    })
    .join('');
}

/** Runs (or reuses) the tournament for one battleground, then shows it. */
async function startMarket(key, { seed = null, autoplay = false, push = false, round = 0, agent = null } = {}) {
  const picker = $('picker');
  const fromPicker = !picker.hidden;
  const status = $('pickStatus');
  const name = marketList?.markets.find((m) => m.key === key)?.label ?? key;
  const busyText = `Running 999 rounds on ${key.toLowerCase() === 'all' ? 'the whole market' : name}…`;
  if (state.playing) setPlaying(false);
  if (fromPicker) {
    picker.classList.add('is-busy');
    status.className = 'picker-status';
    status.textContent = busyText;
  } else {
    $('app').hidden = true;
    $('error').hidden = true;
    $('loading').hidden = false;
    $('loading').textContent = busyText;
  }
  try {
    await load(key, seed);
    loadedKey = D.meta.market.key;
    loadedSeed = D.meta.seed;
    loadedSeedParam = seed == null ? null : String(loadedSeed);
  } catch (err) {
    const msg = err instanceof TypeError ? 'The tournament server is not answering. Start it with npm start and reload.' : err.message;
    if (fromPicker) {
      picker.classList.remove('is-busy');
      picker.querySelectorAll('.is-chosen').forEach((el) => el.classList.remove('is-chosen'));
      status.className = 'picker-status error';
      status.textContent = msg;
    } else {
      $('loading').hidden = true;
      $('error').hidden = false;
      $('error').innerHTML = `${esc(msg)}<br /><a href="./">Choose a battleground</a>`;
    }
    return;
  }
  if (push) history.pushState(null, '', `?market=${encodeURIComponent(loadedKey)}${seed == null ? '' : `&seed=${loadedSeed}`}`);
  picker.hidden = true;
  $('loading').hidden = true;
  $('app').hidden = false;
  Object.assign(state, { v: Math.max(0, Math.min(R, Math.round(round) || 0)), playing: false, filter: null, selected: null, hover: null });
  flashes.clear();
  $('drawer').hidden = true;
  buildStatic();
  layoutGrid();
  setPlaying(false);
  renderFast();
  renderSlow();
  drawGrid();
  window.scrollTo(0, 0);
  if (agent != null && D.agents[agent - 1]) openAgent(agent - 1);
  if (autoplay) setPlaying(true);
}

/** Decides what to show from the URL: the picker, or a battleground (?market=BTC&round=40). */
function route() {
  const q = new URLSearchParams(location.search);
  const key = q.get('market');
  if (!key) {
    showPicker();
    return;
  }
  const seed = q.get('seed');
  if (key === loadedKey && seed === loadedSeedParam && !$('app').hidden) return;
  $('picker').hidden = true;
  startMarket(key, { seed, round: Number(q.get('round')) || 0, agent: q.get('agent') != null ? Number(q.get('agent')) : null });
}

function main() {
  let stored = null;
  try {
    stored = localStorage.getItem('atlas-theme');
  } catch {
    /* ignore */
  }
  setTheme(stored ?? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'));
  wire();
  route();
}

main();

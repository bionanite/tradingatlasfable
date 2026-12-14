# Trading Atlas

A last-trader-standing tournament: **1,000 trading agents, 1,000 USDT each, real 2026 market
prices, one death per round.** After every round the agent that lost the most money is
liquidated and whatever it has left is split equally among the survivors. 999 rounds later one
agent holds the whole pot.

This is a **paper tournament**. Prices are real; no orders are sent anywhere and no money moves.

```bash
npm run fetch        # download hourly bars for 32 markets (Binance + Yahoo, no account needed)
npm start            # open http://localhost:4173 and choose a battleground
npm test             # accounting, elimination, no-lookahead, costs, battleground selection
```

Requires Node 22 or newer. There are no dependencies.

## Choosing the battleground

The start screen asks what the agents fight over:

- **Whole market**: all 32 markets at once. Each agent picks its own mix of crypto, stocks,
  commodities and indices.
- **A single market**: one coin, stock, commodity ETF or index ETF. All 1,000 agents trade that
  one instrument and differ only in signals, direction, risk and timing.

Picking one runs the tournament on the spot (one to two seconds) and starts the replay. The
button with the market's name in the header goes back to the start screen. `?market=BTC` (or
`all`) in the URL opens a battleground directly.

**Why a game always ends the same way, and how to change that.** Nothing is random once a
tournament starts. The 1,000 strategies are drawn from a seed number and then trade a fixed
price history, so the same agents on the same prices give the same deaths and the same
champion every time; pressing Play is a replay. For a different game, change the agents:

- the start screen's **Agents** choice defaults to "Fresh random 1,000", a new set each game;
  "Original 1,000" always replays the same set (seed 20260101);
- **New agents** in the header reruns the current battleground with a new set.

Each set has a number, shown in the footer and in the URL (`?market=all&seed=11608`), so a
game you liked can be opened again or shared.

The same choice from the command line, which prints a summary and writes the replay files:

```bash
npm run tournament                     # whole market
npm run tournament -- --market GLD     # gold only
npm run tournament -- --market BTC --seed 7
```

The interface does not need these files; it asks the server, which runs a tournament the
first time it is requested and keeps the last few in memory.

Two things change on a single market:

- **Round clock.** A crypto-only battleground never closes, so it uses plain 8-hour rounds and
  runs from 1 January to 30 November. Anything with a stock session (stocks, ETFs, the whole
  market) keeps the session clock described below and ends in late July.
- **Strategies.** The rule that ranks markets against each other needs at least three markets,
  so it is left out of the draw. Everything else is unchanged, including the starting seed.

After `npm run fetch` brings new prices, restart `npm start`: the server keeps results in
memory for as long as it runs.

## What you see

- **The arena**: one square per agent, coloured by profit or loss this round (or since the
  start). Dead agents go dark; the round's victim is crossed out; the leader is ringed.
- **Playback**: play, pause, step and scrub through all 999 rounds. Space plays, arrow keys step.
- **Latest deaths, leaderboard, biggest trades** for the round on screen.
- **Who is surviving** by strategy family and by markets traded. Click a row to highlight that
  group in the arena.
- **Agent panel**: click any agent for its strategy in plain English, its profit curve, costs,
  last trades and the positions it died holding.
- **Price chart** of the chosen market, when the battleground is a single market.
- `?market=all&round=412&agent=113` in the URL opens a given battleground, round and agent.

## The rules

The table and the numbers below describe the whole-market battleground with the original set
of agents (seed 20260101). Other sets give other numbers; the "How it works" panel reports the
survival split for whichever game is on screen.

| | |
|---|---|
| Start | 1 January 2026 00:00 UTC, 1,000 USDT per agent |
| Markets | 12 crypto pairs (24/7), 13 US stocks, 7 ETFs (indices, gold, silver, oil, bonds) |
| Round | Ends each time a new hourly bar of the US stock session closes. Nights and weekends fold into the next morning's round. A crypto-only battleground uses 8-hour rounds instead |
| Elimination | Biggest USDT loss in the round dies. Inherited money does not count as profit |
| Inheritance | The victim is liquidated (paying costs) and its cash is split equally among survivors |
| End | 999 rounds leave one champion. With the default clock that is 29 July 2026 |

**Why rounds follow the stock session, and what that does not fix.** With plain 8-hour rounds a
stock-only agent cannot lose money on nights and weekends because its market is shut, so it is
immune in more than half the rounds. In a test run the last ten survivors were all stock-only
and the final was decided by 0.00 ties. Ending a round only when stocks have printed a new bar
gives every market fresh prices in every round.

It does not make the contest neutral between market types. On the session clock the tilt runs
the other way: stock-and-ETF-only agents lasted 410 rounds on average against 541 for
crypto-only ones, and the champion trades crypto. Per-round volatility at matched risk targets
is close (0.32% for stocks against 0.35% for crypto in one-hour rounds), so the gap is not
explained by one group simply running hotter; treat it as a property of this round clock.
856 of the 999 rounds are single session hours and 143 span a night or weekend. The other cost
is that 999 rounds end on 29 July rather than running to December. `roundClock: 'fixed'` in
`src/config.js` restores wall-clock rounds.

## The agents

Each agent is a unique rule-based strategy, generated from a seed **before** the replay starts
(`src/population.js`). A genome picks:

- **Markets**: 1 to 8, crypto only, stocks/ETFs only, or mixed.
- **Signals**: 1 to 3 of trend (moving-average cross), momentum, mean reversion (z-score, RSI),
  channel breakout, cross-sectional ranking, price/volume shocks, time-of-day, and a coin-flip
  control group. Parameters are drawn at random.
- **Risk**: a volatility target (30% to 90% a year), a leverage cap (1x to 3x), long-only or
  long/short, how often it re-decides (1h to 24h), and a no-trade band.
- **Behaviour**: some cut risk once they are down in a round (they know the loser dies); some
  re-weight their signals by how well each has been calling the market; some react to
  volatility regimes.

They are deterministic rule sets, **not language models**. Running 1,000 LLM agents for 999
rounds would be about a million model calls. The engine does not care where a strategy comes
from: `runTournament(market, agents)` accepts any array of objects shaped like the ones
`generatePopulation` returns, so model-written genomes can be dropped in.

## What makes the result trustworthy

**No lookahead.** The clock is an hourly grid. At each instant an agent can read indicators only
from bars that have fully closed, and its orders fill at the open of the next bar. Indicators at
bar *i* use bars ≤ *i*. December 2025 bars are used only to warm up indicators. A test rewrites
every price after a cut-off with garbage and checks that all decisions and all equities before
the cut-off are bit-for-bit identical, on synthetic data and on the real cache.

**Nothing is fitted.** The population is generated from the seed alone; the generator never sees
a price (a test passes it symbols only).

**Costs are modelled and disclosed.** Hourly bars carry no historical order book, so:

| Cost | Crypto | Stocks | ETFs |
|---|---|---|---|
| Fee | 5 bps | 1 bp | 1 bp |
| Half-spread (minimum) | 1.5 bps | 1.5 bps | 1.0 bp |

Crypto half-spreads are widened by one live bid/ask sample per pair at fetch time. On top:
market impact `0.6 × hourly σ × sqrt(order / bar dollar volume)`, a cap of 10% of the bar's
volume per order (the rest waits), 8% a year on borrowed cash, 4% a year on shorts. Stocks and
ETFs fill only during the regular session; an order placed while the market is shut waits for
the open. All of it is in `src/config.js`.

**The books balance.** Every round the engine checks that total equity equals starting capital
plus market profit and loss minus costs minus financing. The worst drift in the full run is
about 4e-9 USDT.

## Caveats worth knowing

- **"Biggest loss dies" rewards caution, not skill.** Low-volatility, low-leverage agents
  outlast bold ones. The champion is the best survivor, and may well have lost money trading.
  The leaderboard's "Traded" column shows who actually made money.
- Spread and slippage are estimates. Real fills on thin alt-coins or at the stock open can be
  worse.
- Stock bars come from Yahoo Finance and have occasional missing hours; an order simply waits
  for the next bar.
- Prices are not total-return: dividends are not credited to longs or charged to shorts.
- The round clock tilts the field between market types (see "Why rounds follow the stock
  session"). Crypto-only agents outlasted stock-only ones in this run.
- One seed is one draw. `npm run tournament -- --seed 7` gives a different population and a
  different champion; `--metric pct` eliminates by percentage loss instead of USDT.

## Layout

```
src/config.js      tournament rules, risk limits, cost model, market universe
src/fetch.js       downloads and caches hourly bars            → data/cache/
src/market.js      causal indicators, hourly alignment, round schedule
src/population.js  the 1,000 agent genomes and their plain-English descriptions
src/strategy.js    genome + visible data → target portfolio weights
src/engine.js      event loop: fills, costs, financing, elimination, inheritance, ledger
src/tournament.js  one battleground → one replay (shared by the CLI and the server)
src/run.js         command line: runs a battleground           → public/data/<market>/
src/server.js      serves the interface; /api/replay?market=…&seed=… runs on demand
public/            the interface (plain HTML, CSS and one JS module)
test/              synthetic-market tests plus the same checks on real data
```

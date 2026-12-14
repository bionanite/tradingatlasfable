// Trading Atlas — tournament configuration.
// Everything that shapes the result lives here so a run is reproducible from (config, seed, data).

export const HOUR = 3600;

/** Tournament rules. */
export const TOURNAMENT = {
  seed: 20260101,
  agents: 1000,
  startingCash: 1000, // USDT per agent
  /** First tradable instant. Agents place their first orders at this time. */
  startTime: Date.UTC(2026, 0, 1) / 1000,
  /** Bars before startTime are used only to warm up indicators (no fitting, no trading). */
  warmupStart: Date.UTC(2025, 11, 1) / 1000,
  /**
   * Round clock. 'session' (default): a round ends each time a new hourly bar of the reference
   * market (US equities) has closed, so every market, crypto and stocks alike, has fresh prices
   * in every round. Nights and weekends fall into the next morning's round. 'fixed': a round is
   * `hoursPerRound` wall-clock hours; simpler, but stock-only agents cannot lose money while their
   * market is shut, which hands them an unfair edge.
   */
  roundClock: 'session',
  sessionReference: 'SPY',
  barsPerRound: 1,
  hoursPerRound: 8,
  /** 1000 agents and one death per round leaves a single champion after 999 rounds. */
  rounds: 999,
  /** 'usdt' = biggest absolute loss dies (the literal rule), 'pct' = biggest percentage loss dies. */
  eliminationMetric: 'usdt',
  /**
   * No-hiding rule: an agent that never held more than this fraction of its equity in the market
   * during a round, although its markets were open to it, is ranked below every active agent.
   * Agents whose orders were stuck behind a closed market are exempt.
   */
  idleExposure: 0.05,
};

/** Risk and financing limits applied to every agent. */
export const RISK = {
  maxLeverage: 3, // gross exposure / equity, hard cap at order time
  marginCallLeverage: 6, // forced liquidation above this gross/equity
  minTargetVol: 0.3, // annualised volatility band each agent's risk dial is drawn from
  maxTargetVol: 0.9,
  floorVol: 0.1, // conviction, regime and brake cuts can never take live risk below this
  cashBorrowApr: 0.08, // interest on negative cash (leverage)
  shortBorrowApr: 0.04, // borrow fee on short notional
};

/**
 * Trading-cost model. Hourly bars carry no historical order book, so spread and impact are
 * modelled: fill = next bar open ± (half spread + impact), plus a fee on notional.
 */
export const COSTS = {
  crypto: { feeBps: 5, halfSpreadBps: 1.5 }, // taker fee; half-spread floor (live quotes refine it)
  equity: { feeBps: 1, halfSpreadBps: 1.5 },
  etf: { feeBps: 1, halfSpreadBps: 1.0 },
  impactK: 0.6, // impact = K * hourly sigma * sqrt(order notional / bar dollar volume)
  maxImpactBps: 150,
  maxParticipation: 0.1, // an order may take at most 10% of the fill bar's dollar volume
  closedMarketPenalty: 3, // multiplier on spread when an estate is liquidated while a market is shut
};

/** The tradable universe. `src` picks the data feed; `group` is how the market picker files it. */
export const UNIVERSE = [
  // Crypto, 24/7 (Binance spot klines, USDT quoted)
  { sym: 'BTC', name: 'Bitcoin', cls: 'crypto', group: 'crypto', src: 'binance', feed: 'BTCUSDT' },
  { sym: 'ETH', name: 'Ethereum', cls: 'crypto', group: 'crypto', src: 'binance', feed: 'ETHUSDT' },
  { sym: 'SOL', name: 'Solana', cls: 'crypto', group: 'crypto', src: 'binance', feed: 'SOLUSDT' },
  { sym: 'BNB', name: 'BNB', cls: 'crypto', group: 'crypto', src: 'binance', feed: 'BNBUSDT' },
  { sym: 'XRP', name: 'XRP', cls: 'crypto', group: 'crypto', src: 'binance', feed: 'XRPUSDT' },
  { sym: 'DOGE', name: 'Dogecoin', cls: 'crypto', group: 'crypto', src: 'binance', feed: 'DOGEUSDT' },
  { sym: 'ADA', name: 'Cardano', cls: 'crypto', group: 'crypto', src: 'binance', feed: 'ADAUSDT' },
  { sym: 'AVAX', name: 'Avalanche', cls: 'crypto', group: 'crypto', src: 'binance', feed: 'AVAXUSDT' },
  { sym: 'LINK', name: 'Chainlink', cls: 'crypto', group: 'crypto', src: 'binance', feed: 'LINKUSDT' },
  { sym: 'LTC', name: 'Litecoin', cls: 'crypto', group: 'crypto', src: 'binance', feed: 'LTCUSDT' },
  { sym: 'TRX', name: 'TRON', cls: 'crypto', group: 'crypto', src: 'binance', feed: 'TRXUSDT' },
  { sym: 'SUI', name: 'Sui', cls: 'crypto', group: 'crypto', src: 'binance', feed: 'SUIUSDT' },
  // US equities, regular session only (Yahoo Finance hourly bars)
  { sym: 'AAPL', name: 'Apple', cls: 'equity', group: 'stock', src: 'yahoo', feed: 'AAPL' },
  { sym: 'MSFT', name: 'Microsoft', cls: 'equity', group: 'stock', src: 'yahoo', feed: 'MSFT' },
  { sym: 'NVDA', name: 'Nvidia', cls: 'equity', group: 'stock', src: 'yahoo', feed: 'NVDA' },
  { sym: 'TSLA', name: 'Tesla', cls: 'equity', group: 'stock', src: 'yahoo', feed: 'TSLA' },
  { sym: 'AMZN', name: 'Amazon', cls: 'equity', group: 'stock', src: 'yahoo', feed: 'AMZN' },
  { sym: 'GOOGL', name: 'Alphabet', cls: 'equity', group: 'stock', src: 'yahoo', feed: 'GOOGL' },
  { sym: 'META', name: 'Meta', cls: 'equity', group: 'stock', src: 'yahoo', feed: 'META' },
  { sym: 'AMD', name: 'AMD', cls: 'equity', group: 'stock', src: 'yahoo', feed: 'AMD' },
  { sym: 'NFLX', name: 'Netflix', cls: 'equity', group: 'stock', src: 'yahoo', feed: 'NFLX' },
  { sym: 'COIN', name: 'Coinbase', cls: 'equity', group: 'stock', src: 'yahoo', feed: 'COIN' },
  { sym: 'PLTR', name: 'Palantir', cls: 'equity', group: 'stock', src: 'yahoo', feed: 'PLTR' },
  { sym: 'JPM', name: 'JPMorgan', cls: 'equity', group: 'stock', src: 'yahoo', feed: 'JPM' },
  { sym: 'XOM', name: 'Exxon Mobil', cls: 'equity', group: 'stock', src: 'yahoo', feed: 'XOM' },
  // ETFs: indices, metals, oil, bonds
  { sym: 'SPY', name: 'S&P 500', cls: 'etf', group: 'index', src: 'yahoo', feed: 'SPY' },
  { sym: 'QQQ', name: 'Nasdaq 100', cls: 'etf', group: 'index', src: 'yahoo', feed: 'QQQ' },
  { sym: 'IWM', name: 'Russell 2000', cls: 'etf', group: 'index', src: 'yahoo', feed: 'IWM' },
  { sym: 'GLD', name: 'Gold', cls: 'etf', group: 'commodity', src: 'yahoo', feed: 'GLD' },
  { sym: 'SLV', name: 'Silver', cls: 'etf', group: 'commodity', src: 'yahoo', feed: 'SLV' },
  { sym: 'USO', name: 'Crude oil', cls: 'etf', group: 'commodity', src: 'yahoo', feed: 'USO' },
  { sym: 'TLT', name: '20y Treasuries', cls: 'etf', group: 'index', src: 'yahoo', feed: 'TLT' },
];

/** Groups shown in the market picker, in order. */
export const MARKET_GROUPS = [
  { id: 'crypto', label: 'Crypto' },
  { id: 'stock', label: 'Stocks' },
  { id: 'commodity', label: 'Commodities' },
  { id: 'index', label: 'Indices and bonds' },
];

export const PATHS = {
  cache: new URL('../data/cache/', import.meta.url),
  out: new URL('../public/data/', import.meta.url),
};

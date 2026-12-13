export type Signal = {
  title: string;
  summary: string;
  score: number;
  group: string;
  detail: string;
  context?: boolean;
};

export type Candle = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  /** Volume-base executado por compradores a mercado (campo 10 do kline Binance). */
  takerBuyVolume?: number;
  /** Volume financeiro total em USDT (campo 7 do kline Binance). */
  quoteVolume?: number;
  /** Compras a mercado em USDT (campo 10 do kline Binance). */
  buyQuoteVolume?: number;
  /** Vendas a mercado em USDT (quoteVolume - buyQuoteVolume). */
  sellQuoteVolume?: number;
};

export type MarketData = {
  asset: string;
  assetName?: string;
  pair: string;
  source: string;
  updatedAt: number;
  period: string;
  candles: Candle[];
};

export type BiasItem = {
  asset: string;
  score: number;
  confidence: number;
  change: number;
  rsi?: number;
};

export type StaticSnapshot = {
  source: string;
  updatedAt: number;
  periods: Record<string, Candle[]>;
};

export type RsiRow = {
  label: string;
  value: number;
  previous: number;
};

export type MultiRsi = {
  rows: RsiRow[];
  general: number;
  previousGeneral: number;
  bullCount: number;
  bearCount: number;
  signal: string;
};

export type ExtremeTone = "positive" | "negative" | "warning" | "neutral";

export type ExtremeReading = {
  status: string;
  summary: string;
  detail: string;
  tone: ExtremeTone;
  rsi: number;
  adx: number;
  atrDistance: number;
  divergence: "bullish" | "bearish" | null;
};

export type Analysis = {
  signals: Signal[];
  score: number;
  confidence: number;
  change: number;
  rsi: number;
  extreme: ExtremeReading;
};

export type FlowReading = {
  window: number;
  buyVolume: number;
  sellVolume: number;
  buyShare: number;
  deltaPercent: number;
};

export type ConfluenceRow = {
  metric: string;
  baseScore: number;
  alignment: number;
  status: "aligned" | "conflict" | "neutral";
};

export type ConfluenceReading = {
  score: number;
  confidence: number;
  state: "BUY" | "SELL" | "NEUTRAL";
  rsi: number;
  flow: FlowReading | null;
  rows: ConfluenceRow[];
};
export type NuplZoneKey =
  | "euphoria"
  | "belief"
  | "optimism"
  | "hopeFear"
  | "capitulation";

export type NuplReading = {
  value: number;
  phase: string;
  zone: NuplZoneKey;
  color: string;
  dataDate: string;
  updatedAt: string;
  source: string;
  sourcePage: string;
};
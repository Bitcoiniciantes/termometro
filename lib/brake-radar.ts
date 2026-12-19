// lib/brake-radar.ts — RADAR DE FREIO DA QUEDA (BTCUSDT).
//
// Cálculo puro, em memória, sobre candles públicos da Binance. Não usa banco,
// WebSocket, Firebase nem qualquer backend novo. O componente visual apenas
// consome `fetchBrakeKlines()` + `analyzeBrakeRadar()`.
//
// Regras:
// - somente candles FECHADOS (o candle em formação é descartado);
// - 24 candles de 1h (12h para a queda + blocos de 3h para o freio);
// - 48 candles de 15m (confirmação estrutural e EMA(9));
// - timestamps e ordem cronológica sempre respeitados;
// - nenhum score 0–100 de probabilidade: `brakePct` mede só desaceleração.

export const BRAKE_H1_INTERVAL_MS = 60 * 60_000;
export const BRAKE_M15_INTERVAL_MS = 15 * 60_000;
export const BRAKE_M5_INTERVAL_MS = 5 * 60_000;
export const BRAKE_STALE_MS = 2 * 60_000;
export const BRAKE_DROP_THRESHOLD_PCT = 1.5;
export const BRAKE_MIN_BRAKE_PCT = 25;
export const BRAKE_MIN_RETRACEMENT_PCT = 20;
// Repique em observação: recuperação relevante, ainda sem os cinco critérios.
export const BRAKE_MIN_REBOUND_RETRACEMENT_PCT = 15;
export const BRAKE_MIN_RECENT_REBOUND_PCT = 0.4;
// Recuo máximo (em módulo) que ainda é lido como acomodação dentro de uma
// recuperação, e não como retomada da queda. Só vale quando o fundo segue
// preservado e a retração continua acima de 15%; acima disso o estado é crítico.
export const BRAKE_MAX_MODERATE_PULLBACK_PCT = 0.5;
// Referência visual de fundo preservado e nível de recuperação para DCA.
export const BRAKE_PRESERVED_REFERENCE_MIN = 60;
export const BRAKE_DCA_LEVEL_PCT = 20;
// Modo Rápido (fonte única de verdade para motor, veredito e UI).
export const BRAKE_FAST_MIN_BRAKE_PCT = 10;
export const BRAKE_FAST_PRESERVED_REFERENCE_MIN = 15;
export const BRAKE_FAST_STOP_MAX_PCT = 0.8;
export const BRAKE_FAST_STOP_LOOKBACK_5M = 12;
// Tolerância na virada da hora para evitar flicker em dados 1H válidos.
export const BRAKE_H1_FRESHNESS_TOLERANCE_MS = 90_000;

export type BrakeRadarMode = "fast" | "conservative";

export function brakeRadarOptionsForMode(
  mode: BrakeRadarMode,
): { brakeMinPct: number; preservedReferenceMin: number } | undefined {
  return mode === "fast"
    ? { brakeMinPct: BRAKE_FAST_MIN_BRAKE_PCT, preservedReferenceMin: BRAKE_FAST_PRESERVED_REFERENCE_MIN }
    : undefined;
}
// Abaixo disso a mínima é considerada recente (renovação nas últimas 1–2 velas).
export const BRAKE_RECENT_NEW_LOW_CANDLES = 2;
// Um bloco de 3h abaixo disso não é uma queda relevante a desacelerar. Evita
// que uma recuperação depois de um bloco lateral seja lida como "freio de 100%".
export const BRAKE_MIN_PREVIOUS_DECLINE_PCT = 0.5;
export const BRAKE_H1_COUNT = 24;
export const BRAKE_H1_STRUCTURE_COUNT = 30;
export const BRAKE_M15_COUNT = 48;
// 96 candles fechados de 15m (24h) apenas para exibição (minigráfico e
// complemento da mínima/máxima de 30 dias). Os cálculos seguem usando 48.
export const BRAKE_M15_DISPLAY_COUNT = 96;
export const BRAKE_D1_INTERVAL_MS = 24 * 60 * 60_000;
export const BRAKE_D1_COUNT = 30;
export const BRAKE_D1_REFERENCE_CACHE_MS = 10 * 60_000;

const EPSILON = 1e-9;

export type BrakeKline = {
  openTime: number;
  closeTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

export type BrakeTone = "gray" | "green" | "amber" | "red" | "cyan";

export const BRAKE_ASSETS = [
  { symbol: "BTCUSDT", name: "Bitcoin", ticker: "BTC" },
  { symbol: "ETHUSDT", name: "Ethereum", ticker: "ETH" },
  { symbol: "SOLUSDT", name: "Solana", ticker: "SOL" },
  { symbol: "LINKUSDT", name: "Chainlink", ticker: "LINK" },
  { symbol: "AVAXUSDT", name: "Avalanche", ticker: "AVAX" },
] as const;

export type BrakeBaseAssetSymbol = (typeof BRAKE_ASSETS)[number]["symbol"];

/**
 * Símbolo canônico aceito pelo radar: um dos ativos fixos ou um par Binance
 * Spot `<TICKER>USDT` admitido pelo usuário. O formato não substitui a
 * checagem de candles/cotação feita na inclusão.
 */
export type BrakeAssetSymbol = string;

/** Chave exclusiva do recurso de ativos adicionais do radar do Termômetro. */
export const BRAKE_EXTRA_STORAGE_KEY = "termometro-radar-extra-assets-v1";
/** Teto de ativos adicionais; não afeta a lista principal do Termômetro. */
export const BRAKE_MAX_EXTRA_ASSETS = 3;

const BRAKE_SYMBOL_PATTERN = /^[A-Z0-9]{2,20}USDT$/;

export function isBaseBrakeAssetSymbol(symbol: string): symbol is BrakeBaseAssetSymbol {
  return BRAKE_ASSETS.some((asset) => asset.symbol === symbol);
}

/**
 * Identifica apenas os cinco ativos fixos. A admissão de extras usa
 * `isValidBrakeRadarSymbol`; esta função permanece como contrato do catálogo.
 */
export function isBrakeAssetSymbol(symbol: string): symbol is BrakeBaseAssetSymbol {
  return isBaseBrakeAssetSymbol(symbol);
}

/** Formato canônico de par Binance Spot aceito no radar. */
export function isValidBrakeRadarSymbol(symbol: string): boolean {
  return BRAKE_SYMBOL_PATTERN.test(symbol);
}

/** Normaliza a digitação do usuário: sem acentos, espaços, hífen ou minúsculas. */
export function cleanBrakeTicker(value: string): string {
  return value
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9.-]/g, "");
}

/** Entrada livre → símbolo canônico Spot (`XRP` e `XRPUSDT` convergem). */
export function toBrakeSpotSymbol(ticker: string): string | null {
  const clean = cleanBrakeTicker(ticker);
  if (!clean) return null;
  const symbol = clean.endsWith("USDT") ? clean : `${clean}USDT`;
  return isValidBrakeRadarSymbol(symbol) ? symbol : null;
}

export function brakeAssetName(symbol: string): string {
  const base = BRAKE_ASSETS.find((asset) => asset.symbol === symbol);
  if (base) return base.name;
  return symbol.endsWith("USDT") ? symbol.slice(0, -4) : symbol;
}

export function brakeAssetTicker(symbol: string): string {
  return symbol.endsWith("USDT") ? symbol.slice(0, -4) : symbol;
}

export function brakeAssetMeta(symbol: string): {
  symbol: string;
  name: string;
  ticker: string;
} {
  return { symbol, name: brakeAssetName(symbol), ticker: brakeAssetTicker(symbol) };
}

// ── Admissão e persistência dos ativos adicionais ──────────────────────────
//
// Funções puras (sem `window`): a UI hidrata o `localStorage`, e estes helpers
// validam schema, teto, duplicatas e ativos fixos. A elegibilidade operacional
// (candles fechados 1h/15m + cotação) é confirmada na inclusão pelos mesmos
// mecanismos de `fetchBrakeKlines`/`fetchBrakeSpotQuote`.

/** Canoniza a lista persistida e descarta tudo que não seja adicional válido. */
export function normalizeRadarExtraSymbols(
  input: unknown,
  limit: number = BRAKE_MAX_EXTRA_ASSETS,
): string[] {
  if (!Array.isArray(input)) return [];
  const max = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : BRAKE_MAX_EXTRA_ASSETS;
  if (max === 0) return [];
  const seen = new Set<string>(BRAKE_ASSETS.map((asset) => asset.symbol));
  const out: string[] = [];

  for (const item of input) {
    if (typeof item !== "string") continue;
    const symbol = toBrakeSpotSymbol(item);
    if (!symbol || !isValidBrakeRadarSymbol(symbol) || seen.has(symbol)) continue;
    seen.add(symbol);
    out.push(symbol);
    if (out.length >= max) break;
  }

  return out;
}

/** Lê o JSON persistido sem lançar: storage corrompido devolve lista vazia. */
export function parseRadarExtraAssets(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    return normalizeRadarExtraSymbols(JSON.parse(raw));
  } catch {
    return [];
  }
}

/** Serializa somente identificadores canônicos, já revalidados. */
export function serializeRadarExtraAssets(symbols: string[]): string {
  return JSON.stringify(normalizeRadarExtraSymbols(symbols));
}

/** Duas grafias que resolvem para o mesmo par Spot são a mesma identidade. */
export function isSameRadarAsset(a: string, b: string): boolean {
  return a === b || toBrakeSpotSymbol(a) === toBrakeSpotSymbol(b);
}

export type BrakeState =
  | "UNAVAILABLE"
  | "NO_DROP"
  | "ACCELERATING"
  | "UNSTABLE"
  | "SLOWING"
  | "REBOUND"
  | "REACTION";

export type BrakeBarMetric = "brake" | "recovery" | "none";

export type BrakeCriterionId = "drop" | "brake" | "preserved" | "retracement" | "ema9";

export type BrakeCriterion = {
  id: BrakeCriterionId;
  label: string;
  met: boolean;
  available: boolean;
  detail: string;
};

export type BrakeRadarReading = {
  state: BrakeState;
  label: string;
  tone: BrakeTone;
  badge: string;
  action: string;
  reason: string;
  /** Queda do topo até a mínima válida nas últimas 12h (%). Negativa. */
  dropPct: number | null;
  /** Retorno dos 3h anteriores aos 3h mais recentes (%). */
  previousReturnPct: number | null;
  /** Retorno dos 3h mais recentes (%). */
  recentReturnPct: number | null;
  /** 0–100: desaceleração da queda. null = métrica não aplicável. */
  brakePct: number | null;
  brakeApplicable: boolean;
  maximum12h: number | null;
  minimum12h: number | null;
  minimumAt: number | null;
  candlesWithoutNewLow: number | null;
  retracementPct: number | null;
  ema9: number | null;
  lastClose15m: number | null;
  structure1hAvailable: boolean;
  structure1hApproved: boolean | null;
  structure1hBelowEma20: boolean | null;
  structure1hEma9: number | null;
  structure1hEma20: number | null;
  structure1hClose: number | null;
  structure1hPreviousClose: number | null;
  structure1hPreviousLow: number | null;
  structure1hCloseAboveEma9: boolean | null;
  structure1hLowPreserved: boolean | null;
  structure1hCloseAscending: boolean | null;
  structure1hVetoed: boolean;
  structure1hReasons: string[];
  /** Cinco critérios oficiais do motor, consumidos diretamente pela UI. */
  criteria: BrakeCriterion[];
  /** true quando o fechamento 15M superou a máxima da amplitude de 12h monitorada. */
  aboveDropOrigin: boolean;
  originalCriteriaMet: number;
  updatedAt: number | null;
  accelerating: boolean;
  /** true quando existe recuperação relevante após uma mínima identificada. */
  recovery: boolean;
  /** Existe queda válida de pelo menos 1,5% na janela de 12h. */
  hasDrop: boolean;
  /** Minutos de fundo preservado, contados em candles fechados de 15m. */
  preservedMinutes: number | null;
  /** Referência de recuperação de 20% da amplitude 12h. Não é ordem. */
  targetDcaPrice: number | null;
  /** Métrica que a barra única representa neste estado. */
  barMetric: BrakeBarMetric;
};

type BrakeKlineInput = {
  h1: BrakeKline[];
  m15: BrakeKline[];
  /** Momento da última leitura bem-sucedida (client-side). */
  fetchedAt: number | null;
  now: number;
};

type RawKline = [number, string, string, string, string, string, number, ...unknown[]];

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Converte a resposta bruta de /api/v3/klines em barras numéricas ordenadas. */
export function parseBrakeKlines(rows: unknown, intervalMs = BRAKE_M15_INTERVAL_MS): BrakeKline[] {
  if (!Array.isArray(rows)) return [];
  const out: BrakeKline[] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const raw = row as RawKline;
    const openTime = Number(raw[0]);
    const open = Number(raw[1]);
    const high = Number(raw[2]);
    const low = Number(raw[3]);
    const close = Number(raw[4]);
    const volume = Number(raw[5]);
    // closeTime é o 7º campo (índice 6). Ausente em fixtures antigas: deriva.
    const closeTime = Number(raw[6] ?? openTime + intervalMs - 1);
    if (![openTime, closeTime, open, high, low, close, volume].every(Number.isFinite)) continue;
    if (open <= 0 || high <= 0 || low <= 0 || close <= 0) continue;
    if (high < low - EPSILON) continue;
    if (high < Math.max(open, close) - EPSILON) continue;
    if (low > Math.min(open, close) + EPSILON) continue;
    if (volume < 0) continue;
    out.push({ openTime, closeTime, open, high, low, close, volume });
  }
  out.sort((a, b) => a.openTime - b.openTime);
  // Remove duplicatas (mantém a primeira ocorrência do timestamp).
  return out.filter((bar, index) => index === 0 || bar.openTime !== out[index - 1].openTime);
}

/** Mantém apenas candles já fechados no instante `now`. */
export function closedBrakeKlines(bars: BrakeKline[], now: number): BrakeKline[] {
  return bars.filter((bar) => bar.closeTime <= now);
}

/** EMA clássica, semeada pela SMA dos primeiros `period` valores. */
export function emaLast(values: number[], period: number): number | null {
  if (values.length < period || period <= 0) return null;
  let ema = values.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
  const k = 2 / (period + 1);
  for (let index = period; index < values.length; index++) {
    ema = (values[index] - ema) * k + ema;
  }
  return ema;
}

/**
 * Freio da queda a partir dos retornos de dois blocos consecutivos de 3h.
 * Retorna null quando o bloco anterior não foi de queda (métrica não aplicável).
 */
export function computeBrakePct(previous: number, recent: number): number | null {
  if (!Number.isFinite(previous) || !Number.isFinite(recent)) return null;
  if (previous >= 0) return null;
  if (recent >= 0) return 100;
  if (recent > previous) {
    return clamp((1 - Math.abs(recent) / Math.abs(previous)) * 100, 0, 100);
  }
  return 0;
}

function isValidSeries(bars: BrakeKline[], expected: number, interval: number): boolean {
  if (bars.length < expected) return false;
  const series = bars.slice(-expected);
  for (let index = 0; index < series.length; index++) {
    const bar = series[index];
    if (![bar.openTime, bar.closeTime, bar.open, bar.high, bar.low, bar.close, bar.volume].every(Number.isFinite)) return false;
    if (bar.closeTime < bar.openTime || bar.closeTime - bar.openTime >= interval) return false;
    if (bar.open <= 0 || bar.high <= 0 || bar.low <= 0 || bar.close <= 0 || bar.volume < 0) return false;
    if (bar.high < bar.low - EPSILON) return false;
    if (bar.high < Math.max(bar.open, bar.close) - EPSILON) return false;
    if (bar.low > Math.min(bar.open, bar.close) + EPSILON) return false;
    if (index > 0) {
      const step = bar.openTime - series[index - 1].openTime;
      if (step !== interval) return false;
    }
  }
  return true;
}

type DropWindow = {
  dropPct: number | null;
  maximum12h: number | null;
  minimum12h: number | null;
  minimumAt: number | null;
  maximumAt: number | null;
};

// Maior queda válida (topo antes da mínima) dentro da janela de 12h.
function findDrop12h(h1: BrakeKline[]): DropWindow {
  if (h1.length < 2) {
    return { dropPct: null, maximum12h: null, minimum12h: null, minimumAt: null, maximumAt: null };
  }
  let runningHigh = h1[0].high;
  let runningHighAt = h1[0].openTime;
  let best: DropWindow = {
    dropPct: null,
    maximum12h: null,
    minimum12h: null,
    minimumAt: null,
    maximumAt: null,
  };
  let bestDrop = 0;

  // Só compara mínimas com topos de candles ANTERIORES — evita eleger um
  // "topo" que na verdade veio depois da mínima dentro da janela.
  for (let index = 1; index < h1.length; index++) {
    const bar = h1[index];
    if (runningHigh > 0) {
      const drop = (bar.low / runningHigh - 1) * 100;
      if (drop < bestDrop) {
        bestDrop = drop;
        best = {
          dropPct: drop,
          maximum12h: runningHigh,
          minimum12h: bar.low,
          minimumAt: bar.openTime,
          maximumAt: runningHighAt,
        };
      }
    }
    if (bar.high > runningHigh) {
      runningHigh = bar.high;
      runningHighAt = bar.openTime;
    }
  }
  return best;
}

// Timestamp exato (15m) em que a mínima da hora foi registrada. A queda é
// medida em 1h, mas a contagem estrutural precisa do candle de 15m correto.
function findMinimum15mAt(m15: BrakeKline[], hourStart: number): number {
  const hourEnd = hourStart + BRAKE_H1_INTERVAL_MS;
  let best: BrakeKline | null = null;
  for (const bar of m15) {
    if (bar.openTime < hourStart || bar.openTime >= hourEnd) continue;
    if (!best || bar.low < best.low) best = bar;
  }
  return best ? best.openTime : hourStart;
}

type StructureResult = {
  candlesWithoutNewLow: number | null;
  retracementPct: number | null;
  ema9: number | null;
  lastClose15m: number | null;
};

function measureStructure(
  m15: BrakeKline[],
  minimumAt: number | null,
  minimum12h: number | null,
  maximum12h: number | null,
): StructureResult {
  if (minimumAt === null || minimum12h === null || maximum12h === null) {
    return { candlesWithoutNewLow: null, retracementPct: null, ema9: null, lastClose15m: null };
  }
  const minimum15mAt = findMinimum15mAt(m15, minimumAt);
  let count = 0;
  let runningLow = minimum12h;
  for (const bar of m15) {
    if (bar.openTime <= minimum15mAt) continue;
    if (bar.low < runningLow - EPSILON) {
      // Nova mínima inferior: a contagem reinicia no candle que a registrou.
      runningLow = bar.low;
      count = 0;
    } else {
      count += 1;
    }
  }

  const lastClose15m = m15[m15.length - 1].close;
  const range = maximum12h - minimum12h;
  const retracementPct = range > 0
    ? ((lastClose15m - minimum12h) / range) * 100
    : null;
  const ema9 = emaLast(m15.map((bar) => bar.close), 9);
  return { candlesWithoutNewLow: count, retracementPct, ema9, lastClose15m };
}

type PeriodReturns = {
  previous: number | null;
  recent: number | null;
};

// Retornos entre t−6h↔t−3h e t−3h↔t usando fechamentos de 1h.
function measurePeriodReturns(h1: BrakeKline[]): PeriodReturns {
  if (h1.length < 7) return { previous: null, recent: null };
  const last = h1.length - 1;
  const t3 = h1[last - 3].close;
  const t6 = h1[last - 6].close;
  const t = h1[last].close;
  if (t3 <= 0 || t6 <= 0 || t <= 0) return { previous: null, recent: null };
  return {
    previous: (t3 / t6 - 1) * 100,
    recent: (t / t3 - 1) * 100,
  };
}

const ACTIONS: Record<BrakeState, string> = {
  UNAVAILABLE: "Aguardando atualização. Nenhum sinal disponível.",
  NO_DROP: "AGUARDAR — Sem queda relevante para DCA.",
  ACCELERATING: "NÃO INICIAR DCA — Queda acelerando.",
  UNSTABLE: "NÃO INICIAR DCA — Queda sem estabilização.",
  SLOWING: "AGUARDAR — Queda desacelerando, mas reação ainda não confirmada.",
  REBOUND: "AGUARDAR — Repique em observação. DCA inativo.",
  REACTION: "DCA 1 LIBERADO — Cinco critérios técnicos atendidos.",
};

function defaultUnavailableCriteria(): BrakeCriterion[] {
  return [
    { id: "drop", label: "Queda relevante (mín. 1,5% em 12h)", met: false, available: false, detail: "dados indisponíveis" },
    { id: "brake", label: `Freio da queda (mín. ${BRAKE_MIN_BRAKE_PCT}%)`, met: false, available: false, detail: "dados indisponíveis" },
    { id: "preserved", label: `Fundo preservado (mín. ${BRAKE_PRESERVED_REFERENCE_MIN} min)`, met: false, available: false, detail: "dados indisponíveis" },
    { id: "retracement", label: `Retração da queda (mín. ${BRAKE_MIN_RETRACEMENT_PCT}%)`, met: false, available: false, detail: "dados indisponíveis" },
    { id: "ema9", label: "Fechamento 15M acima da EMA9", met: false, available: false, detail: "dados indisponíveis" },
  ];
}

function unavailable(reason: string, updatedAt: number | null): BrakeRadarReading {
  return {
    state: "UNAVAILABLE",
    label: "DADOS INDISPONÍVEIS",
    tone: "gray",
    badge: "OFFLINE",
    action: ACTIONS.UNAVAILABLE,
    reason,
    dropPct: null,
    previousReturnPct: null,
    recentReturnPct: null,
    brakePct: null,
    brakeApplicable: false,
    maximum12h: null,
    minimum12h: null,
    minimumAt: null,
    candlesWithoutNewLow: null,
    retracementPct: null,
    ema9: null,
    lastClose15m: null,
    structure1hAvailable: false,
    structure1hApproved: null,
    structure1hBelowEma20: null,
    structure1hEma9: null,
    structure1hEma20: null,
    structure1hClose: null,
    structure1hPreviousClose: null,
    structure1hPreviousLow: null,
    structure1hCloseAboveEma9: null,
    structure1hLowPreserved: null,
    structure1hCloseAscending: null,
    structure1hVetoed: false,
    structure1hReasons: [],
    criteria: defaultUnavailableCriteria(),
    aboveDropOrigin: false,
    originalCriteriaMet: 0,
    updatedAt,
    accelerating: false,
    recovery: false,
    hasDrop: false,
    preservedMinutes: null,
    targetDcaPrice: null,
    barMetric: "none",
  };
}

function pctText(value: number, signed = false): string {
  const rounded = Math.round(value * 10) / 10;
  const sign = rounded < 0 ? "−" : signed && rounded > 0 ? "+" : "";
  return `${sign}${Math.abs(rounded).toFixed(1).replace(".", ",")}%`;
}

/** Formata minutos preservados como `30 min`, `1h` ou `1h 15m`. */
export function formatPreservedMinutes(minutes: number | null): string {
  if (minutes === null || !Number.isFinite(minutes)) return "—";
  const total = Math.max(0, Math.round(minutes));
  if (total < 60) return `${total} min`;
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
}

type H1Structure = {
  available: boolean;
  approved: boolean;
  belowEma20: boolean;
  ema9: number | null;
  ema20: number | null;
  reasons: string[];
  close: number | null;
  previousClose: number | null;
  previousLow: number | null;
  closeAboveEma9: boolean | null;
  lowPreserved: boolean | null;
  closeAscending: boolean | null;
};

export function assessH1Structure(
  bars: BrakeKline[],
  now: number,
  toleranceMs = BRAKE_H1_FRESHNESS_TOLERANCE_MS,
): H1Structure {
  if (!isValidSeries(bars, BRAKE_H1_STRUCTURE_COUNT, BRAKE_H1_INTERVAL_MS)) {
    return { available: false, approved: false, belowEma20: false, ema9: null, ema20: null, reasons: [], close: null, previousClose: null, previousLow: null, closeAboveEma9: null, lowPreserved: null, closeAscending: null };
  }
  const h1 = bars.slice(-BRAKE_H1_STRUCTURE_COUNT);
  const last = h1[h1.length - 1];
  const maxAgeMs = BRAKE_H1_INTERVAL_MS + Math.max(0, toleranceMs);
  if (last.closeTime > now || now - last.closeTime > maxAgeMs) {
    return { available: false, approved: false, belowEma20: false, ema9: null, ema20: null, reasons: [], close: null, previousClose: null, previousLow: null, closeAboveEma9: null, lowPreserved: null, closeAscending: null };
  }
  const closes = h1.map((bar) => bar.close);
  const ema9 = emaLast(closes, 9);
  const ema20 = emaLast(closes, 20);
  if (ema9 === null || ema20 === null) {
    return { available: false, approved: false, belowEma20: false, ema9, ema20, reasons: [], close: last.close, previousClose: h1[h1.length - 2]?.close ?? null, previousLow: h1[h1.length - 2]?.low ?? null, closeAboveEma9: null, lowPreserved: null, closeAscending: null };
  }
  const previous = h1[h1.length - 2];
  const closeAboveEma9 = last.close > ema9;
  const lowPreserved = last.low >= previous.low - EPSILON;
  const closeAscending = last.close > previous.close;
  const belowEma20 = last.close < ema20;
  if (!belowEma20) {
    return { available: true, approved: true, belowEma20: false, ema9, ema20, reasons: [], close: last.close, previousClose: previous.close, previousLow: previous.low, closeAboveEma9, lowPreserved, closeAscending };
  }
  const reasons: string[] = [];
  if (!closeAboveEma9) reasons.push("fechamento abaixo ou igual à EMA9");
  if (!lowPreserved) reasons.push("renovação da mínima horária");
  if (!closeAscending) reasons.push("fechamento não ascendente");
  return {
    available: true,
    approved: reasons.length === 0,
    belowEma20: true,
    ema9,
    ema20,
    reasons,
    close: last.close,
    previousClose: previous.close,
    previousLow: previous.low,
    closeAboveEma9,
    lowPreserved,
    closeAscending,
  };
}

export function analyzeBrakeRadar(
  input: BrakeKlineInput,
  opts?: { brakeMinPct?: number; preservedReferenceMin?: number },
): BrakeRadarReading {
  const { fetchedAt, now } = input;
  const brakeMinPct = opts?.brakeMinPct ?? BRAKE_MIN_BRAKE_PCT;
  const preservedReferenceMin = opts?.preservedReferenceMin ?? BRAKE_PRESERVED_REFERENCE_MIN;

  if (fetchedAt === null || !Number.isFinite(fetchedAt)) {
    return unavailable("Sem leitura válida dos candles.", null);
  }
  const age = now - fetchedAt;
  if (!Number.isFinite(age) || age > BRAKE_STALE_MS) {
    return unavailable("Dados sem atualização há mais de 2 minutos.", fetchedAt);
  }
  if (!isValidSeries(input.h1, BRAKE_H1_COUNT, BRAKE_H1_INTERVAL_MS)) {
    return unavailable("Candles de 1h ausentes, incompletos ou fora de ordem.", fetchedAt);
  }
  if (!isValidSeries(input.m15, BRAKE_M15_COUNT, BRAKE_M15_INTERVAL_MS)) {
    return unavailable("Candles de 15m ausentes, incompletos ou fora de ordem.", fetchedAt);
  }

  const h1 = input.h1.slice(-BRAKE_H1_COUNT);
  const m15 = input.m15.slice(-BRAKE_M15_COUNT);
  const lastH1 = h1[h1.length - 1];
  const lastM15 = m15[m15.length - 1];
  if (lastH1.closeTime > now || lastM15.closeTime > now) {
    return unavailable("Candle em formação detectado; aguardando fechamento.", fetchedAt);
  }
  // O último candle de 15m pode ser mais recente que o último de 1h (a hora
  // corrente ainda está aberta), mas não pode estar defasado em relação a ele
  // nem mais de uma hora à frente. Isso garante que as duas séries descrevem o
  // mesmo período.
  if (
    lastM15.closeTime <= lastH1.openTime
    || lastM15.closeTime > lastH1.closeTime + BRAKE_H1_INTERVAL_MS
  ) {
    return unavailable("Candles de 1h e 15m sem alinhamento temporal.", fetchedAt);
  }

  const dropWindow = findDrop12h(h1.slice(-12));
  const { previous, recent } = measurePeriodReturns(h1);
  const rawBrakePct = previous !== null && recent !== null ? computeBrakePct(previous, recent) : null;
  // Quando o bloco anterior está praticamente estável (|previous| < 0,5%), não
  // existe queda relevante para desacelerar — evita freios inflados tanto em
  // recuperação quanto quando o bloco recente também é negativo.
  const nearZeroPrevious = previous !== null && Math.abs(previous) < BRAKE_MIN_PREVIOUS_DECLINE_PCT;
  const brakeApplicable = rawBrakePct !== null && !nearZeroPrevious;
  const brakePct = brakeApplicable ? rawBrakePct : null;
  const structure = measureStructure(m15, dropWindow.minimumAt, dropWindow.minimum12h, dropWindow.maximum12h);
  const preservedMinutes = structure.candlesWithoutNewLow !== null
    ? structure.candlesWithoutNewLow * (BRAKE_M15_INTERVAL_MS / 60_000)
    : null;

  const hasDrop = dropWindow.dropPct !== null && dropWindow.dropPct <= -BRAKE_DROP_THRESHOLD_PCT;
  const aboveDropOrigin = Boolean(
    dropWindow.maximum12h !== null
    && structure.lastClose15m !== null
    && structure.lastClose15m > dropWindow.maximum12h + EPSILON,
  );
  const minPreservedCandles = Math.max(
    1,
    Math.ceil(preservedReferenceMin / (BRAKE_M15_INTERVAL_MS / 60_000)),
  );
  const range = dropWindow.maximum12h !== null && dropWindow.minimum12h !== null
    ? dropWindow.maximum12h - dropWindow.minimum12h
    : null;
  const targetDcaPrice = range !== null && range > 0 && dropWindow.minimum12h !== null
    ? dropWindow.minimum12h + range * (BRAKE_DCA_LEVEL_PCT / 100)
    : null;
  const lastCloseAboveEma = structure.lastClose15m !== null && structure.ema9 !== null
    ? structure.lastClose15m > structure.ema9
    : false;

  const recentNewLow = hasDrop
    && structure.candlesWithoutNewLow !== null
    && structure.candlesWithoutNewLow < BRAKE_RECENT_NEW_LOW_CANDLES;
  const retracementRecovery = structure.retracementPct !== null
    && structure.retracementPct >= BRAKE_MIN_REBOUND_RETRACEMENT_PCT;
  const recentRecovery = recent !== null && recent >= BRAKE_MIN_RECENT_REBOUND_PCT;
  const priceAboveBottom = structure.lastClose15m !== null && dropWindow.minimum12h !== null
    ? structure.lastClose15m > dropWindow.minimum12h + EPSILON
    : false;
  const hasIdentifiedBottom = dropWindow.minimumAt !== null && dropWindow.minimum12h !== null;
  // Com queda relevante, a retração de 15% ou o retorno de 0,4% já caracterizam
  // repique. Sem queda relevante, só o retorno recente >= 0,4% evita que uma
  // oscilação lateral seja lida como oportunidade.
  const recovery = hasIdentifiedBottom && priceAboveBottom
    && (hasDrop
      ? (retracementRecovery || recentRecovery || (!brakeApplicable && recent !== null && recent >= 0))
      : recentRecovery);

  const brakeMet = brakeApplicable && (brakePct ?? 0) >= brakeMinPct;
  const preservedCriterionMet = (structure.candlesWithoutNewLow ?? 0) >= minPreservedCandles;
  const retracementMet = (structure.retracementPct ?? -Infinity) >= BRAKE_MIN_RETRACEMENT_PCT;
  const reactionConfirmed = Boolean(
    hasDrop
      && brakeMet
      && preservedCriterionMet
      && retracementMet
      && lastCloseAboveEma
  );
  const emaDistPct = structure.lastClose15m !== null && structure.ema9 !== null && structure.ema9 > 0
    ? ((structure.lastClose15m / structure.ema9) - 1) * 100
    : null;
  const criteria: BrakeCriterion[] = [
    {
      id: "drop",
      label: "Queda relevante (mín. 1,5% em 12h)",
      met: hasDrop,
      available: dropWindow.dropPct !== null,
      detail: dropWindow.dropPct !== null ? pctText(Math.abs(dropWindow.dropPct)) : "sem dados",
    },
    {
      id: "brake",
      label: `Freio da queda (mín. ${Math.round(brakeMinPct)}%)`,
      met: brakeMet,
      available: brakeApplicable && brakePct !== null,
      detail: brakeApplicable && brakePct !== null ? pctText(brakePct) : "n/d: freio não mensurável",
    },
    {
      id: "preserved",
      label: `Fundo preservado (mín. ${Math.round(preservedReferenceMin)} min)`,
      met: preservedCriterionMet,
      available: preservedMinutes !== null,
      detail: preservedMinutes !== null ? `${preservedMinutes} / ${Math.round(preservedReferenceMin)} min` : "sem dados",
    },
    {
      id: "retracement",
      label: `Retração da queda (mín. ${BRAKE_MIN_RETRACEMENT_PCT}%)`,
      met: retracementMet,
      available: structure.retracementPct !== null,
      detail: structure.retracementPct === null
        ? "sem dados"
        : structure.retracementPct > 100
          ? ">100% (acima do topo)"
          : pctText(structure.retracementPct),
    },
    {
      id: "ema9",
      label: "Fechamento 15M acima da EMA9",
      met: lastCloseAboveEma,
      available: structure.lastClose15m !== null && structure.ema9 !== null,
      detail: emaDistPct !== null ? `${pctText(emaDistPct, true)} (precisa > 0%)` : "sem dados",
    },
  ];
  const originalCriteriaMet = criteria.filter((criterion) => criterion.met).length;
  // O filtro 1H é um veto final: somente é relevante quando os cinco
  // critérios originais já autorizariam DCA, preservando os demais estados.
  const structure1h = assessH1Structure(input.h1, now);
  const structure1hVetoed = reactionConfirmed && (!structure1h.available || !structure1h.approved);
  const structure1hReasons = structure1h.available
    ? structure1h.reasons
    : ["dados 1H insuficientes ou desatualizados"];

  const accelerating = previous !== null && recent !== null && previous < 0 && recent < previous;
  const measurableBrakeBelow = brakeApplicable && (brakePct ?? 0) < brakeMinPct;
  // Recuo moderado dentro de uma recuperação relevante. Sem freio mensurável o
  // bloco anterior foi de alta ou lateral; se o recuo recente é pequeno, o fundo
  // segue preservado e a retração continua acima de 15%, não existe retomada de
  // queda. Vai para REPIQUE EM OBSERVAÇÃO — os cinco critérios seguem bloqueando
  // o DCA, porque reação exige freio aplicável de pelo menos 25%.
  const moderatePullback = hasDrop
    && !brakeApplicable
    && recent !== null
    && recent < 0
    && recent >= -BRAKE_MAX_MODERATE_PULLBACK_PCT
    && !recentNewLow
    && recovery
    && !accelerating;
  // "Sem freio mensurável" significa que o bloco anterior não foi de queda — não
  // é prova de queda em curso. Só vira risco quando o recuo recente é forte, o
  // fundo foi renovado ou não existe recuperação relevante.
  const noBrakeWithNegativeRecent = !brakeApplicable
    && recent !== null
    && recent < 0
    && !moderatePullback;
  const criticalDrop = hasDrop && (measurableBrakeBelow || recentNewLow || noBrakeWithNegativeRecent);

  const dropTxt = dropWindow.dropPct !== null ? pctText(Math.abs(dropWindow.dropPct)) : "—";
  const recentTxt = recent !== null ? pctText(recent, true) : "—";
  const previousTxt = previous !== null ? pctText(previous, true) : "—";
  const preservedTxt = formatPreservedMinutes(preservedMinutes);
  const brakeClause = brakeApplicable && brakePct !== null
    ? `freio de ${pctText(brakePct)}`
    : "sem freio mensurável";
  const brakeText = brakeApplicable && brakePct !== null
    ? `Freio de ${pctText(brakePct)}`
    : "Sem freio mensurável";

  let state: BrakeState;
  let label: string;
  let tone: BrakeTone;
  let badge: string;
  let reason: string;

  if (!hasDrop) {
    if (recovery) {
      // Repique sem queda relevante: leitura contextual, sem gatilho de DCA.
      state = "REBOUND";
      label = "REPIQUE EM OBSERVAÇÃO";
      tone = "cyan";
      badge = "AGUARDAR";
      const bits: string[] = [];
      if (retracementRecovery) {
        bits.push(`recuperou ${pctText(structure.retracementPct ?? 0)} da amplitude recente`);
      }
      if (recentRecovery) bits.push(`retorno recente de ${recentTxt}`);
      reason = `${bits.join(" e ") || "Recuperação observada"}, sem queda relevante de 1,5% nas últimas 12h. Leitura contextual; sem gatilho de DCA.`;
    } else {
      state = "NO_DROP";
      label = "MERCADO LATERAL / SEM QUEDA";
      tone = "gray";
      badge = "AGUARDAR";
      reason = dropWindow.dropPct === null
        ? `Sem queda válida de 1,5% nas últimas 12h. Movimento recente de ${recentTxt} em 3h; DCA de queda inativo.`
        : `Queda de ${dropTxt} nas últimas 12h, abaixo do mínimo de 1,5%. Movimento recente de ${recentTxt} em 3h; DCA de queda inativo.`;
    }
  } else if (reactionConfirmed && (!structure1h.available || !structure1h.approved)) {
    state = "REBOUND";
    label = "REPIQUE EM OBSERVAÇÃO";
    tone = "cyan";
    if (!structure1h.available) {
      badge = "DCA BLOQUEADO — DADOS 1H INSUFICIENTES";
      reason = "Não foi possível validar a estrutura horária com dados fechados e atualizados. DCA permanece bloqueado por segurança.";
    } else {
      badge = "DCA BLOQUEADO — ESTRUTURA 1H";
      const detail = structure1h.reasons.length ? ` Motivo: ${structure1h.reasons.join("; ")}.` : "";
      reason = `Reação de curto prazo identificada, mas a estrutura horária ainda não confirmou estabilização. Aguardar confirmação 1H.${detail}`;
    }
  } else if (reactionConfirmed) {
    state = "REACTION";
    label = "REAÇÃO CONFIRMADA";
    tone = "green";
    badge = "DCA 1 LIBERADO";
    reason = structure1h.belowEma20
      ? "Estabilização inicial confirmada no 1H: fechamento acima da EMA9, mínima preservada e fechamento ascendente. Reação rápida validada; atenção à tendência maior."
      : `Reação inicial identificada; não significa fundo definitivo. Queda de ${dropTxt}, ${brakeClause}, retração de ${pctText(structure.retracementPct ?? 0)} e ${preservedTxt} de fundo preservado, com fechamento acima da EMA(9).`;
  } else if (criticalDrop) {
    // Vermelho: queda relevante ainda perigosa. "Acelerando" só com evidência
    // matemática de aumento de velocidade; caso contrário, sem estabilização.
    tone = "red";
    badge = "NÃO INICIAR";
    if (accelerating) {
      state = "ACCELERATING";
      label = "QUEDA ACELERANDO";
      reason = `Queda de ${dropTxt}; ${brakeClause}; velocidade de queda aumentando (${previousTxt} → ${recentTxt}) e fundo preservado por ${preservedTxt}.`;
    } else {
      state = "UNSTABLE";
      label = "QUEDA SEM ESTABILIZAÇÃO";
      const details: string[] = [];
      if (!brakeApplicable) {
        details.push("sem freio mensurável");
      } else if ((brakePct ?? 0) < brakeMinPct) {
        details.push(`freio de ${pctText(brakePct ?? 0)} abaixo de ${Math.round(brakeMinPct)}%`);
      }
      if (recentNewLow) {
        details.push(`nova mínima recente (fundo preservado por ${preservedTxt})`);
      }
      if (recent !== null && recent < 0) {
        details.push(`movimento recente de ${recentTxt}`);
      }
      if (details.length === 0) details.push("estabilização ainda não confirmada");
      reason = `Queda de ${dropTxt} e ${details.join("; ")}. Nenhum sinal de DCA enquanto a queda não estabilizar.`;
    }
  } else if (recovery) {
    // Repique com queda relevante, ainda sem os cinco critérios de DCA.
    state = "REBOUND";
    label = "REPIQUE EM OBSERVAÇÃO";
    tone = "cyan";
    badge = "AGUARDAR";
    const preservedClause = preservedMinutes !== null
      && preservedMinutes < preservedReferenceMin
      ? `mas preservou a mínima por apenas ${preservedTxt}`
      : `e preservou a mínima por ${preservedTxt}`;
    const missing: string[] = [];
    if (!preservedCriterionMet) {
      missing.push(`pelo menos ${Math.round(preservedReferenceMin)} minutos de fundo preservado`);
    }
    if (!retracementMet) {
      missing.push("retração de pelo menos 20%");
    }
    if (!lastCloseAboveEma) missing.push("fechamento acima da EMA(9)");
    if (!brakeMet) {
      missing.push(`freio aplicável de pelo menos ${Math.round(brakeMinPct)}%`);
    }
    const pullbackClause = moderatePullback
      ? ` O recuo recente de ${recentTxt} é moderado e não caracteriza retomada da queda.`
      : "";
    reason = `Recuperação de ${pctText(structure.retracementPct ?? 0)} da amplitude da queda, ${preservedClause}.${pullbackClause} ${missing.length ? `Confirmação exige ${missing.join(", ")}.` : "Aguardando os demais critérios."}`;
  } else if (brakeMet) {
    state = "SLOWING";
    label = "QUEDA DESACELERANDO";
    tone = "amber";
    badge = "AGUARDAR";
    const missing: string[] = [];
    if ((structure.retracementPct ?? 0) < BRAKE_MIN_REBOUND_RETRACEMENT_PCT) {
      missing.push(`recuperação de ${pctText(structure.retracementPct ?? 0)} (repique exige 15%)`);
    }
    if (!preservedCriterionMet) {
      missing.push(`fundo preservado de ${preservedTxt} (mínimo ${Math.round(preservedReferenceMin)} min)`);
    }
    if (!lastCloseAboveEma) missing.push("fechamento abaixo da EMA(9)");
    reason = `${brakeText}, com mínima preservada por ${preservedTxt}. ${missing.length ? `Ainda falta ${missing.join("; ")} para reação.` : "Aguardando confirmação estrutural."}`;
  } else {
    // Fallback conservador: sem freio mensurável e sem repique significativo.
    state = "UNSTABLE";
    label = "QUEDA SEM ESTABILIZAÇÃO";
    tone = "red";
    badge = "NÃO INICIAR";
    reason = `Queda de ${dropTxt} sem freio mensurável e sem repique significativo. Fundo preservado por ${preservedTxt}; nenhum sinal de DCA.`;
  }

  let barMetric: BrakeBarMetric = "none";
  if ((state === "REACTION" || state === "REBOUND") && structure.retracementPct !== null) {
    barMetric = "recovery";
  } else if (
    (state === "ACCELERATING" || state === "UNSTABLE" || state === "SLOWING")
    && brakeApplicable
    && brakePct !== null
  ) {
    barMetric = "brake";
  }

  return {
    state,
    label,
    tone,
    badge,
    action: ACTIONS[state],
    reason,
    dropPct: dropWindow.dropPct,
    previousReturnPct: previous,
    recentReturnPct: recent,
    brakePct,
    brakeApplicable,
    maximum12h: dropWindow.maximum12h,
    minimum12h: dropWindow.minimum12h,
    minimumAt: dropWindow.minimumAt,
    candlesWithoutNewLow: structure.candlesWithoutNewLow,
    retracementPct: structure.retracementPct,
    ema9: structure.ema9,
    lastClose15m: structure.lastClose15m,
    structure1hAvailable: structure1h.available,
    structure1hApproved: structure1h.available ? structure1h.approved : null,
    structure1hBelowEma20: structure1h.available ? structure1h.belowEma20 : null,
    structure1hEma9: structure1h.ema9,
    structure1hEma20: structure1h.ema20,
    structure1hClose: structure1h.close,
    structure1hPreviousClose: structure1h.previousClose,
    structure1hPreviousLow: structure1h.previousLow,
    structure1hCloseAboveEma9: structure1h.closeAboveEma9,
    structure1hLowPreserved: structure1h.lowPreserved,
    structure1hCloseAscending: structure1h.closeAscending,
    structure1hVetoed,
    structure1hReasons,
    criteria,
    aboveDropOrigin,
    originalCriteriaMet,
    updatedAt: fetchedAt,
    accelerating,
    recovery,
    hasDrop,
    preservedMinutes,
    targetDcaPrice,
    barMetric,
  };
}

// ── Aquisição pública (Binance spot, sem API Key) ──────────────────────────

const BINANCE_BASES = [
  "https://data-api.binance.vision/api/v3/klines",
  "https://api.binance.com/api/v3/klines",
];

async function fetchKlines(
  interval: string,
  limit: number,
  minimum: number,
  symbol: BrakeAssetSymbol,
  signal?: AbortSignal,
): Promise<BrakeKline[]> {  let lastError: unknown = null;
  const intervalMs =
    interval === "1d" ? BRAKE_D1_INTERVAL_MS
      : interval === "1h" ? BRAKE_H1_INTERVAL_MS
        : interval === "5m" ? BRAKE_M5_INTERVAL_MS
          : BRAKE_M15_INTERVAL_MS;
  for (const base of BINANCE_BASES) {
    try {
      const url = `${base}?symbol=${symbol}&interval=${interval}&limit=${limit}`;
      const response = await fetch(url, { cache: "no-store", signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const now = Date.now();
      const bars = closedBrakeKlines(parseBrakeKlines(await response.json(), intervalMs), now);
      if (bars.length < minimum) throw new Error("candles fechados insuficientes");
      return bars;
    } catch (error) {
      if ((error as Error)?.name === "AbortError") throw error;
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("klines indisponíveis");
}

export type BrakeKlinesSnapshot = {
  h1: BrakeKline[];
  m15: BrakeKline[];
  /** Exclusivo do gatilho rápido; não alimenta o gráfico nem o motor 15M/1H. */
  m5?: BrakeKline[];
  fetchedAt: number;
};

/** Candles fechados de 1h e 15m; um extra por série descarta o candle aberto.
 *  São mantidos 96 candles de 15m (24h) para exibição; os analisadores
 *  continuam usando somente os últimos BRAKE_M15_COUNT (48) fechados.
 *  m5 alimenta exclusivamente o gatilho de 5 minutos do modo Rápido. */
export async function fetchBrakeKlines(signal?: AbortSignal, symbol: BrakeAssetSymbol = "BTCUSDT"): Promise<BrakeKlinesSnapshot> {
  if (!isValidBrakeRadarSymbol(symbol)) throw new Error("ativo não permitido");
  const [h1, m15, m5] = await Promise.all([
    fetchKlines("1h", BRAKE_H1_STRUCTURE_COUNT + 1, BRAKE_H1_STRUCTURE_COUNT, symbol, signal),
    fetchKlines("15m", BRAKE_M15_DISPLAY_COUNT + 1, BRAKE_M15_COUNT, symbol, signal),
    fetchKlines("5m", 101, 2, symbol, signal).catch(() => []),
  ]);
  return { h1, m15, m5, fetchedAt: Date.now() };
}

// ── Referência diária de 30 dias (somente exibição) ───────────────────────
// Não participa de nenhum cálculo do radar. Serve apenas para a primeira
// referência da coluna esquerda (Mín./Máx. 30d).

export type BrakeDailyReference = {
  minLow: number | null;
  minLowAt: number | null;
  maxHigh: number | null;
  maxHighAt: number | null;
  fetchedAt: number;
};

type BrakeDailyReferenceCacheEntry = {
  value: BrakeDailyReference;
  expiresAt: number;
  promise: null;
};

type BrakeDailyReferenceInflightEntry = {
  value: null;
  expiresAt: 0;
  promise: Promise<BrakeDailyReference>;
};

const brakeDailyReferenceCache = new Map<
  string,
  BrakeDailyReferenceCacheEntry | BrakeDailyReferenceInflightEntry
>();

function computeBrakeDailyReference(bars: BrakeKline[], fetchedAt: number): BrakeDailyReference {
  const window = bars.slice(-BRAKE_D1_COUNT);
  let minLow: number | null = null;
  let minLowAt: number | null = null;
  let maxHigh: number | null = null;
  let maxHighAt: number | null = null;
  for (const bar of window) {
    const low = Number(bar.low);
    if (Number.isFinite(low) && low > 0 && (minLow === null || low < minLow)) {
      minLow = low;
      minLowAt = bar.openTime;
    }
    const high = Number(bar.high);
    if (Number.isFinite(high) && high > 0 && (maxHigh === null || high > maxHigh)) {
      maxHigh = high;
      maxHighAt = bar.openTime;
    }
  }
  return { minLow, minLowAt, maxHigh, maxHighAt, fetchedAt };
}

const BRAKE_DAILY_REF_LS_PREFIX = "brake-daily-ref:";

export function readBrakeDailyReferenceStorage(symbol: string): BrakeDailyReference | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(BRAKE_DAILY_REF_LS_PREFIX + symbol);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<BrakeDailyReference>;
    const minLow = typeof parsed.minLow === "number" && Number.isFinite(parsed.minLow) && parsed.minLow > 0 ? parsed.minLow : null;
    const minLowAt = typeof parsed.minLowAt === "number" && Number.isFinite(parsed.minLowAt) ? parsed.minLowAt : null;
    const maxHigh = typeof parsed.maxHigh === "number" && Number.isFinite(parsed.maxHigh) && parsed.maxHigh > 0 ? parsed.maxHigh : null;
    const maxHighAt = typeof parsed.maxHighAt === "number" && Number.isFinite(parsed.maxHighAt) ? parsed.maxHighAt : null;
    const fetchedAt = typeof parsed.fetchedAt === "number" && Number.isFinite(parsed.fetchedAt) ? parsed.fetchedAt : 0;
    if (minLow === null && maxHigh === null) return null;
    return { minLow, minLowAt, maxHigh, maxHighAt, fetchedAt };
  } catch {
    return null;
  }
}

export function writeBrakeDailyReferenceStorage(symbol: string, value: BrakeDailyReference): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(BRAKE_DAILY_REF_LS_PREFIX + symbol, JSON.stringify(value));
  } catch { /* quota/indisponível */ }
}

/** Referência diária de 30d (somente exibição). Cacheia por ativo por 10 min.
 *  Falhas nunca entram no cache. */
export async function fetchBrakeDailyReference(
  symbol: BrakeAssetSymbol = "BTCUSDT",
  signal?: AbortSignal,
): Promise<BrakeDailyReference> {
  if (!isValidBrakeRadarSymbol(symbol)) throw new Error("ativo não permitido");
  const now = Date.now();
  const cached = brakeDailyReferenceCache.get(symbol);
  if (cached && cached.value && cached.expiresAt > now) return cached.value;
  if (cached?.promise) return cached.promise;

  const promise = (async () => {
    const bars = await fetchKlines("1d", BRAKE_D1_COUNT + 1, 1, symbol, signal);
    const value = computeBrakeDailyReference(bars, Date.now());
    brakeDailyReferenceCache.set(symbol, {
      value,
      expiresAt: Date.now() + BRAKE_D1_REFERENCE_CACHE_MS,
      promise: null,
    });
    return value;
  })();

  brakeDailyReferenceCache.set(symbol, { value: null, expiresAt: 0, promise });
  try {
    return await promise;
  } catch (error) {
    const current = brakeDailyReferenceCache.get(symbol);
    if (current?.promise === promise) brakeDailyReferenceCache.delete(symbol);
    throw error;
  }
}

// ── Helpers do modo Rápido (Caça-Fundos) ───────────────────────────────────
// Funções puras para testes e UI; não alteram o motor conservador.

export type FastTriggerInput = {
  lastClose: number | null;
  ema9: number | null;
  previousHigh: number | null;
};

export function calcFastTrigger(input: FastTriggerInput): { criteria: [boolean, boolean] | null; count: 0 | 1 | 2; state: "INDISPONÍVEL" | "AGUARDANDO" | "ARMADO" | "DISPARADO" } {
  const { lastClose, ema9, previousHigh } = input;
  if (lastClose === null || ema9 === null || previousHigh === null || ![lastClose, ema9, previousHigh].every(Number.isFinite)) {
    return { criteria: null, count: 0, state: "INDISPONÍVEL" };
  }
  const c0 = lastClose > ema9;
  const c1 = lastClose > previousHigh;
  const criteria: [boolean, boolean] = [c0, c1];
  const count = (Number(c0) + Number(c1)) as 0 | 1 | 2;
  const state = count === 2 ? "DISPARADO" : count === 1 ? "ARMADO" : "AGUARDANDO";
  return { criteria, count, state };
}

export type FastTriggerResult = ReturnType<typeof calcFastTrigger>;

export function calcFastStop(entry: number | null, lows5m: number[], stopMaxPct = BRAKE_FAST_STOP_MAX_PCT, lookback = BRAKE_FAST_STOP_LOOKBACK_5M): number | null {
  if (entry === null || !Number.isFinite(entry) || entry <= 0) return null;
  const recent = lows5m.filter((v) => Number.isFinite(v) && v > 0).slice(-lookback);
  const minLow = recent.length ? Math.min(...recent) : null;
  const pctStop = entry * (1 - stopMaxPct / 100);
  const stop = Math.max(minLow ?? -Infinity, pctStop);
  if (!Number.isFinite(stop) || stop <= 0 || stop >= entry) return null;
  return stop;
}

export function calcFastRR(entry: number | null, stop: number | null, targetPrincipal: number | null): number | null {
  if (entry === null || stop === null || targetPrincipal === null) return null;
  if (![entry, stop, targetPrincipal].every(Number.isFinite)) return null;
  const risk = entry - stop;
  const reward = targetPrincipal - entry;
  if (risk <= 0 || reward <= 0) return null;
  return reward / risk;
}

export type SetupMapSuppressionReason =
  | "NONE"
  | "CLOSED_ABOVE_ORIGIN"
  | "LIVE_ABOVE_ORIGIN"
  | "FAST_TARGET_SURPASSED";

export type SetupMapState = {
  suppressed: boolean;
  reason: SetupMapSuppressionReason;
  message: string | null;
  target50Reached: boolean;
  target50: number | null;
  target100: number | null;
};

/**
 * Resolve se o Mapa do setup deve suprimir alvos/R:R para evitar exibir
 * níveis abaixo ou iguais à entrada exibida (fechada ou ao vivo).
 */
export function resolveSetupMapState(
  reading: BrakeRadarReading,
  mode: BrakeRadarMode,
  entry: number | null,
): SetupMapState {
  const amplitude = reading.maximum12h !== null && reading.minimum12h !== null
    ? reading.maximum12h - reading.minimum12h
    : null;
  const target50 = reading.minimum12h !== null && amplitude !== null
    ? reading.minimum12h + amplitude * 0.5
    : null;
  const target100 = reading.maximum12h;
  const validEntry = entry !== null && Number.isFinite(entry) ? entry : null;
  const target50Reached = validEntry !== null && target50 !== null && validEntry >= target50;

  if (reading.aboveDropOrigin) {
    return {
      suppressed: true,
      reason: "CLOSED_ABOVE_ORIGIN",
      message: "Sem setup de queda: preço já superou o topo da amplitude de 12h.",
      target50Reached,
      target50,
      target100,
    };
  }
  if (validEntry !== null && target100 !== null && validEntry >= target100) {
    return {
      suppressed: true,
      reason: "LIVE_ABOVE_ORIGIN",
      message: "Sem setup de queda: preço ao vivo já superou o topo da amplitude de 12h (aguardando fechamento 15M).",
      target50Reached,
      target50,
      target100,
    };
  }
  if (mode === "fast" && target50Reached) {
    return {
      suppressed: true,
      reason: "FAST_TARGET_SURPASSED",
      message: "Sem setup rápido: preço atual já atingiu ou superou o alvo principal (50%).",
      target50Reached: true,
      target50,
      target100,
    };
  }
  return {
    suppressed: false,
    reason: "NONE",
    message: null,
    target50Reached,
    target50,
    target100,
  };
}

export type BrakeOperationalStatus =
  | "ENTRADA LIBERADA"
  | "GATILHO 5M DISPARADO"
  | "AGUARDAR CONFIRMAÇÃO"
  | "ENTRADA BLOQUEADA";

export type BrakeOperationalVerdict = {
  status: BrakeOperationalStatus;
  title: string;
  direction: string;
  quality: string;
  blockedReason: string | null;
  reason: string;
  engineSummary: string;
  againstTrend: boolean;
};

/**
 * Fonte única de verdade do veredito operacional do Radar de Freio da Queda.
 * Baseia-se exclusivamente em candles fechados (`reading` + gatilho 5M opcional).
 */
export function resolveOperationalVerdict(
  reading: BrakeRadarReading,
  mode: BrakeRadarMode,
  fastTriggerResult?: FastTriggerResult,
): BrakeOperationalVerdict {
  const brakeMinPct = mode === "fast" ? BRAKE_FAST_MIN_BRAKE_PCT : BRAKE_MIN_BRAKE_PCT;
  const preservedRefMin = mode === "fast" ? BRAKE_FAST_PRESERVED_REFERENCE_MIN : BRAKE_PRESERVED_REFERENCE_MIN;

  const direction = reading.state === "UNAVAILABLE"
    ? "INDISPONÍVEL"
    : reading.state === "NO_DROP"
      ? "LATERAL / SEM TENDÊNCIA"
      : reading.state === "ACCELERATING" || reading.state === "UNSTABLE"
        ? "QUEDA EM ANDAMENTO"
        : reading.aboveDropOrigin
          ? "ACIMA DO TOPO DA QUEDA"
          : reading.recovery && reading.recentReturnPct !== null && reading.recentReturnPct >= BRAKE_MIN_RECENT_REBOUND_PCT
            ? "RECUPERAÇÃO GANHANDO FORÇA"
            : reading.recovery && reading.recentReturnPct !== null && reading.recentReturnPct >= 0
              ? "ESTABILIZAÇÃO / LEVE ALTA"
              : reading.recovery
                ? "RECUPERAÇÃO EM OBSERVAÇÃO"
                : reading.state === "SLOWING"
                  ? "QUEDA DESACELERANDO"
                  : "LATERAL / SEM TENDÊNCIA";

  const quality = reading.state === "UNAVAILABLE"
    ? "DADOS INDISPONÍVEIS"
    : reading.state === "NO_DROP"
      ? "SEM QUEDA RELEVANTE"
      : reading.state === "REACTION"
        ? "REVERSÃO CONFIRMADA"
        : reading.state === "ACCELERATING" || reading.state === "UNSTABLE"
          ? "SEM ESTABILIZAÇÃO"
          : reading.brakeApplicable && (reading.brakePct ?? 0) < brakeMinPct
            ? "SEM ESTABILIZAÇÃO"
            : !reading.brakeApplicable
              ? (reading.state === "REBOUND" && (reading.preservedMinutes ?? -1) >= preservedRefMin
                ? "RECUPERAÇÃO EM OBSERVAÇÃO"
                : "FREIO NÃO MENSURÁVEL")
              : (reading.preservedMinutes ?? -1) >= preservedRefMin
                ? "FUNDO PRESERVADO"
                : "TESTANDO O FUNDO";

  const engineSummary = reading.structure1hVetoed
    ? "Motor 15M/1H: BLOQUEADO 1H"
    : reading.aboveDropOrigin
      ? "Motor 15M/1H: QUEDA SUPERADA"
      : `Motor 15M/1H: ${reading.state}`;

  const fastTriggered = Boolean(
    fastTriggerResult && (fastTriggerResult.count === 2 || fastTriggerResult.state === "DISPARADO"),
  );
  const fastCount = fastTriggerResult?.count ?? 0;
  const fastState = fastTriggerResult?.state ?? "INDISPONÍVEL";
  const againstTrend = Boolean(
    mode === "fast"
    && fastTriggered
    && reading.structure1hAvailable
    && reading.structure1hApproved === false,
  );

  // Estados críticos e veto 1H bloqueiam ambos os modos.
  if (reading.state === "UNAVAILABLE") {
    return {
      status: "ENTRADA BLOQUEADA",
      title: "DADOS INDISPONÍVEIS",
      direction,
      quality,
      blockedReason: reading.reason,
      reason: reading.reason,
      engineSummary,
      againstTrend: false,
    };
  }
  if (reading.state === "ACCELERATING" || reading.state === "UNSTABLE") {
    return {
      status: "ENTRADA BLOQUEADA",
      title: reading.label,
      direction,
      quality,
      blockedReason: reading.reason,
      reason: reading.reason,
      engineSummary,
      againstTrend,
    };
  }
  if (reading.structure1hVetoed) {
    const blockedReason = !reading.structure1hAvailable
      ? "Veto 1H: dados 1H insuficientes ou desatualizados."
      : `Veto 1H: ${reading.structure1hReasons.join("; ") || "estrutura horária não aprovada"}.`;
    return {
      status: "ENTRADA BLOQUEADA",
      title: "BLOQUEADO PELA ESTRUTURA 1H",
      direction,
      quality,
      blockedReason,
      reason: `${blockedReason}${mode === "fast" && fastTriggered ? ` Gatilho 5M ${fastCount}/2 ${fastState} ignorado pelo veto 1H.` : ""}`,
      engineSummary,
      againstTrend,
    };
  }

  if (mode === "conservative") {
    if (reading.aboveDropOrigin) {
      const originMsg = "Sem setup de queda: preço já superou o topo da amplitude de 12h.";
      if (reading.state === "REACTION") {
        return {
          status: "ENTRADA BLOQUEADA",
          title: "QUEDA JÁ SUPERADA",
          direction,
          quality,
          blockedReason: originMsg,
          reason: originMsg,
          engineSummary,
          againstTrend: false,
        };
      }
      return {
        status: "AGUARDAR CONFIRMAÇÃO",
        title: "QUEDA JÁ SUPERADA",
        direction,
        quality,
        blockedReason: null,
        reason: originMsg,
        engineSummary,
        againstTrend: false,
      };
    }
    if (reading.state === "REACTION") {
      return {
        status: "ENTRADA LIBERADA",
        title: "REAÇÃO CONFIRMADA",
        direction,
        quality,
        blockedReason: null,
        reason: `${reading.originalCriteriaMet}/5 critérios oficiais atendidos e estrutura 1H aprovada.`,
        engineSummary,
        againstTrend: false,
      };
    }
    return {
      status: "AGUARDAR CONFIRMAÇÃO",
      title: reading.state === "NO_DROP" ? "MERCADO LATERAL / SEM QUEDA" : reading.label,
      direction,
      quality,
      blockedReason: null,
      reason: `${reading.originalCriteriaMet}/5 critérios oficiais atendidos. ${reading.reason}`,
      engineSummary,
      againstTrend: false,
    };
  }

  // Modo RÁPIDO
  if (reading.aboveDropOrigin) {
    const originMsg = "Sem setup de queda: preço já superou o topo da amplitude de 12h.";
    if (reading.state === "REACTION" || fastTriggered) {
      return {
        status: "ENTRADA BLOQUEADA",
        title: "QUEDA JÁ SUPERADA",
        direction,
        quality,
        blockedReason: originMsg,
        reason: originMsg,
        engineSummary,
        againstTrend,
      };
    }
    return {
      status: "AGUARDAR CONFIRMAÇÃO",
      title: "QUEDA JÁ SUPERADA",
      direction,
      quality,
      blockedReason: null,
      reason: originMsg,
      engineSummary,
      againstTrend: false,
    };
  }

  if (reading.state === "REACTION") {
    if (fastTriggered) {
      return {
        status: "ENTRADA LIBERADA",
        title: "REAÇÃO CONFIRMADA",
        direction,
        quality,
        blockedReason: null,
        reason: `Gatilho 5M ${fastCount}/2 ${fastState} alinhado ao motor 15M/1H (REACTION).`,
        engineSummary,
        againstTrend: false,
      };
    }
    return {
      status: "AGUARDAR CONFIRMAÇÃO",
      title: "REAÇÃO 15M/1H · AGUARDANDO 5M",
      direction,
      quality,
      blockedReason: null,
      reason: `Motor 15M/1H em REACTION; gatilho 5M ${fastCount}/2 ${fastState}.`,
      engineSummary,
      againstTrend: false,
    };
  }

  if (fastTriggered) {
    const blockedReason = againstTrend ? "Estrutura 1H ainda não aprovada." : null;
    return {
      status: "GATILHO 5M DISPARADO",
      title: "GATILHO 5M DISPARADO",
      direction,
      quality,
      blockedReason,
      reason: `Gatilho 5M ${fastCount}/2 ${fastState} (${engineSummary})${againstTrend ? "; estrutura 1H contrária." : "."}`,
      engineSummary,
      againstTrend,
    };
  }

  return {
    status: "AGUARDAR CONFIRMAÇÃO",
    title: reading.state === "NO_DROP" ? "MERCADO LATERAL / SEM QUEDA" : reading.label,
    direction,
    quality,
    blockedReason: null,
    reason: `Gatilho 5M ${fastCount}/2 ${fastState} (${engineSummary}).`,
    engineSummary,
    againstTrend: false,
  };
}

export type BrakeSpotQuote = { price: number; changePct24h: number };

export async function fetchBrakeSpotQuote(symbol: BrakeAssetSymbol, signal?: AbortSignal): Promise<BrakeSpotQuote> {
  if (!isValidBrakeRadarSymbol(symbol)) throw new Error("ativo não permitido");
  const response = await fetch(`https://data-api.binance.vision/api/v3/ticker/24hr?symbol=${symbol}`, {
    cache: "no-store",
    signal,
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const payload: unknown = await response.json();
  if (!payload || typeof payload !== "object") throw new Error("ticker inválido");
  const ticker = payload as { symbol?: unknown; lastPrice?: unknown; priceChangePercent?: unknown };
  const price = Number(ticker.lastPrice);
  const changePct24h = Number(ticker.priceChangePercent);
  if (ticker.symbol !== symbol || !Number.isFinite(price) || price <= 0 || !Number.isFinite(changePct24h)) {
    throw new Error("ticker inválido");
  }
  return { price, changePct24h };
}


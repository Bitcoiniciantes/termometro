export type ChartCandle = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
  quoteVolume?: number;
  buyQuoteVolume?: number;
  sellQuoteVolume?: number;
};

export type ChartRayDrawing = {
  id: string;
  type: "ray";
  t1: number;
  p1: number;
  t2: number;
  p2: number;
  color?: string;
};

export type ChartHlineDrawing = {
  id: string;
  type: "hline";
  price: number;
  color?: string;
};

export type ChartDrawing = ChartRayDrawing | ChartHlineDrawing;
export type ChartDrawMode = "ray" | "hline" | null;
export type ChartScaleMode = "auto" | "manual";

export type ChartWindowStats = {
  low: number;
  high: number;
  change: number | null;
  extremes: VisibleExtremes | null;
  step: number;
};

export type VisibleExtremesDirection = "up" | "down" | "flat";

export type VisibleExtremes = {
  maxHigh: number;
  minLow: number;
  maxIdx: number;
  minIdx: number;
  direction: VisibleExtremesDirection;
  pct: number;
};

export type ChartAxisBadge = {
  py: number;
  text: string;
  bg: string;
  color?: string;
};

export type ChartOverlayContext = {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  bottom: number;
  plot: number;
  low: number;
  high: number;
  y: (value: number) => number;
  registerAxisBadge?: (badge: ChartAxisBadge) => void;
};

export type ChartReadout = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  direction: "up" | "down";
  pinned: boolean;
  currency: string;
};

export type ChartEngineOptions = {
  kind?: "crypto" | "stock";
  candles: ChartCandle[];
  currency: string;
  limit?: number;
  axisWidth?: number;
  compact?: boolean;
  compactLandscape?: boolean;
  nonNegative?: boolean;
  showVolumeSubpanel?: boolean;
  volumeStreamPaused?: boolean;
  navigationEnabled?: () => boolean;
  overlay?: (context: ChartOverlayContext) => void;
  onWindowStats?: (stats: ChartWindowStats | null, currency: string) => void;
  onReadoutChange?: (readout: ChartReadout | null) => void;
  onScaleChange?: (scale: ChartScaleMode) => void;
  onDrawingsChange?: (drawings: ChartDrawing[]) => void;
  onDrawModeChange?: (mode: ChartDrawMode) => void;
  onSelectionChange?: (selectedId: string | null) => void;
};

export type ChartUpdatePayload = {
  candles: ChartCandle[];
  currency?: string;
  nonNegative?: boolean;
  compactLandscape?: boolean;
  showVolumeSubpanel?: boolean;
  volumeStreamPaused?: boolean;
};

export type ChartEngineInstance = {
  append: (candle: ChartCandle) => void;
  update: (next: ChartUpdatePayload, reset?: boolean) => void;
  draw: () => void;
  goToNow: () => void;
  setScale: (value: ChartScaleMode) => void;
  getScale: () => ChartScaleMode;
  setDrawings: (nextList: ChartDrawing[]) => void;
  getDrawings: () => ChartDrawing[];
  setDrawMode: (modeName: ChartDrawMode) => void;
  getDrawMode: () => ChartDrawMode;
  getSelectedDrawingId: () => string | null;
  deleteSelectedDrawing: () => boolean;
  clearDrawings: () => void;
  destroy: () => void;
};

const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(n, hi));

const numberFormatter = new Intl.NumberFormat("pt-BR", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const preciseFormatter = new Intl.NumberFormat("pt-BR", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 8,
});

const dateFormatter = new Intl.DateTimeFormat("pt-BR", {
  day: "2-digit",
  month: "short",
  timeZone: "America/Sao_Paulo",
});

const yearFormatter = new Intl.DateTimeFormat("pt-BR", {
  year: "numeric",
  timeZone: "America/Sao_Paulo",
});

const hourFormatter = new Intl.DateTimeFormat("pt-BR", {
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "America/Sao_Paulo",
});

const MONTHS = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
const TOUCH_INSPECT_MS = 180;
const DOUBLE_TAP_MS = 320;
const DOUBLE_TAP_DIST = 28;
const CANDLE_PULSE_MS = 10;
const CANDLE_PULSE_INTERVAL_MS = 55;
const VISUAL_PULSE_MS = 110;
const ALERT_PULSE_GUARD_MS = 250;
const RAY_COLOR = "#2962ff";
const HLINE_COLOR = "#2962ff";
const RAY_ANCHOR_HIT = 10;
const RAY_BODY_HIT = 7;
const HLINE_HIT = 7;

export function formatChartPrice(price: number, currency: string, step = Infinity): string {
  if (!Number.isFinite(price)) return "—";
  const usePrecise = currency === "BTC" || Math.abs(price) < 0.1 || step < 0.01;
  return (usePrecise ? preciseFormatter : numberFormatter).format(price);
}

export const formatPrice = formatChartPrice;

export function summarizeCandles(candles: ChartCandle[]): ChartWindowStats | null {
  if (!candles.length) return null;
  let low = Infinity;
  let high = -Infinity;
  for (const candle of candles) {
    if (candle.low < low) low = candle.low;
    if (candle.high > high) high = candle.high;
  }
  const open = candles[0].open;
  const close = candles[candles.length - 1].close;
  // Mesmo padding de Viewport.range(): step derivado para formatar os
  // extremos no mesmo padrão (preciso/2 casas) dos marcadores do canvas.
  const padding = (high - low || Math.abs(high) * 0.01 || 1) * 0.08;
  return {
    low,
    high,
    change: open !== 0 ? ((close - open) / open) * 100 : null,
    extremes: summarizeVisibleExtremes(candles),
    step: (high - low + padding * 2) / 5,
  };
}

export function summarizeVisibleExtremes(candles: ChartCandle[]): VisibleExtremes | null {
  if (!candles.length) return null;
  let maxHigh = -Infinity;
  let minLow = Infinity;
  let maxIdx = 0;
  let minIdx = 0;
  for (let i = 0; i < candles.length; i += 1) {
    const candle = candles[i];
    // Estrito: em empate vale a primeira ocorrência.
    if (candle.high > maxHigh) {
      maxHigh = candle.high;
      maxIdx = i;
    }
    if (candle.low < minLow) {
      minLow = candle.low;
      minIdx = i;
    }
  }
  if (maxHigh === minLow) {
    return { maxHigh, minLow, maxIdx, minIdx, direction: "flat", pct: 0 };
  }
  const upPct = minLow > 0 ? ((maxHigh - minLow) / minLow) * 100 : 0;
  const downPct = maxHigh > 0 ? ((minLow - maxHigh) / maxHigh) * 100 : 0;
  if (minIdx < maxIdx) {
    return { maxHigh, minLow, maxIdx, minIdx, direction: "up", pct: upPct };
  }
  if (maxIdx < minIdx) {
    return { maxHigh, minLow, maxIdx, minIdx, direction: "down", pct: downPct };
  }
  // Desempate em candle único (minIdx === maxIdx): direção do candle decide.
  const candle = candles[maxIdx];
  return candle.close >= candle.open
    ? { maxHigh, minLow, maxIdx, minIdx, direction: "up", pct: upPct }
    : { maxHigh, minLow, maxIdx, minIdx, direction: "down", pct: downPct };
}

const extremesPctFormatter = new Intl.NumberFormat("pt-BR", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatVisibleExtremesPct(summary: VisibleExtremes): string {
  if (summary.direction === "flat") return "0,00%";
  const formatted = extremesPctFormatter.format(Math.abs(summary.pct));
  return `${summary.direction === "up" ? "+" : "-"}${formatted}%`;
}

export function visibleExtremesLabel(summary: VisibleExtremes): string {
  return summary.direction === "up" ? "Fundo-Topo:" : "Topo-Fundo:";
}

export type ChartPanelLayout = {
  priceTop: number;
  priceBottom: number;
  priceHeight: number;
  volumeGap: number;
  volumeTop: number;
  volumeBottom: number;
  volumeHeight: number;
  xAxisTop: number;
};

/** Parâmetros únicos do subpainel de volume financeiro (C/V) da tela cheia. */
export const VOLUME_PANEL_CONFIG = {
  /** Cobertura mínima de candles com fluxo C/V consistente para ligar o painel. */
  minCoverage: 0.9,
  /** Janela da média móvel de volume financeiro (exclui o candle atual). */
  maPeriod: 20,
  /** Respiro da escala acima da maior barra visível. */
  scaleHeadroom: 1.08,
  /** Fração da altura útil reservada ao subpainel. */
  heightRatio: 0.21,
  /** Altura mínima em telas largas e em telas compactas. */
  minHeightWide: 64,
  minHeightCompact: 44,
  /** Altura útil mínima para reservar o subpainel. */
  minUsableHeight: 140,
  /** Espaço entre painel de preço e subpainel. */
  gap: 8,
  /** Respiro superior interno do subpainel (HUD). */
  topPadding: 16,
  /** Altura reservada ao eixo X abaixo do plot. */
  axisHeight: 30,
  /** Altura mínima do painel de preço. */
  minPriceHeight: 80,
  minPriceBottom: 28,
  /** Parâmetros compactos exclusivos para mobile landscape / baixa altura. */
  heightRatioCompactLandscape: 0.14,
  minHeightCompactLandscape: 38,
  maxHeightCompactLandscape: 56,
  gapCompactLandscape: 4,
  topPaddingCompactLandscape: 13,
  axisHeightCompactLandscape: 30,
  /** Razão volume atual / MA20 a partir da qual o candle é destacado como flush. */
  flushRatio: 2,
} as const;

export function hasCandleQuoteFlow(candle: ChartCandle | null | undefined): boolean {
  if (!candle) return false;
  const { quoteVolume, buyQuoteVolume, sellQuoteVolume } = candle;
  if (
    typeof quoteVolume !== "number" ||
    !Number.isFinite(quoteVolume) ||
    quoteVolume <= 0 ||
    typeof buyQuoteVolume !== "number" ||
    !Number.isFinite(buyQuoteVolume) ||
    buyQuoteVolume < 0 ||
    buyQuoteVolume > quoteVolume ||
    typeof sellQuoteVolume !== "number" ||
    !Number.isFinite(sellQuoteVolume) ||
    sellQuoteVolume < 0
  ) {
    return false;
  }
  return Math.abs(buyQuoteVolume + sellQuoteVolume - quoteVolume) <= quoteVolume * 0.01 + 1e-6;
}

export function hasValidQuoteVolumeFlow(candles: ChartCandle[]): boolean {
  if (!Array.isArray(candles) || candles.length === 0) return false;
  let valid = 0;
  for (const candle of candles) {
    if (hasCandleQuoteFlow(candle)) valid += 1;
  }
  return valid / candles.length >= VOLUME_PANEL_CONFIG.minCoverage;
}

/**
 * Elegibilidade única do subpainel: aplica `sanitizeCandles` antes da cobertura
 * para que UI e motor cheguem exatamente à mesma decisão.
 */
export function hasEligibleVolumeFlow(candles: ChartCandle[]): boolean {
  return hasValidQuoteVolumeFlow(sanitizeCandles(candles));
}

export type QuoteVolumeFlow = {
  quoteVolume: number;
  buyQuoteVolume: number;
  sellQuoteVolume: number;
};

/** Normaliza quote/taker-buy-quote crus (REST campo 7/10 ou stream `kline` `q`/`Q`) num fluxo C/V consistente. */
export function normalizeQuoteVolume(rawQuote: unknown, rawBuyQuote: unknown): QuoteVolumeFlow | null {
  const quoteVolume = typeof rawQuote === "number" ? rawQuote : Number.parseFloat(String(rawQuote));
  const parsedBuy = typeof rawBuyQuote === "number" ? rawBuyQuote : Number.parseFloat(String(rawBuyQuote));
  if (!Number.isFinite(quoteVolume) || !Number.isFinite(parsedBuy) || quoteVolume <= 0 || parsedBuy < 0) {
    return null;
  }
  const buyQuoteVolume = Math.min(quoteVolume, parsedBuy);
  const sellQuoteVolume = Math.max(0, quoteVolume - buyQuoteVolume);
  return { quoteVolume, buyQuoteVolume, sellQuoteVolume };
}

export function applyKlineQuoteVolume(
  candle: ChartCandle,
  rawQuote: unknown,
  rawBuyQuote: unknown,
): ChartCandle {
  const flow = normalizeQuoteVolume(rawQuote, rawBuyQuote);
  return flow ? { ...candle, ...flow } : candle;
}

export type ParsedKlineCandle = ChartCandle & { volume: number; takerBuyVolume?: number };

/** Converte linhas cruas do kline REST da Binance (campos 7/9/10) em candles com fluxo C/V normalizado. */
export function parseCandles(body: unknown): ParsedKlineCandle[] {
  if (!Array.isArray(body)) throw new Error("Resposta de mercado inválida");

  const candles = body.flatMap((row): ParsedKlineCandle[] => {
    if (!Array.isArray(row) || row.length < 6) return [];
    const values = row.slice(0, 6).map(Number);
    if (!values.every(Number.isFinite)) return [];
    const [time, open, high, low, close, volume] = values;
    const takerBuyVolume = Number(row[9]);
    const quoteFlow = normalizeQuoteVolume(row[7], row[10]);
    return [{
      time,
      open,
      high,
      low,
      close,
      volume,
      ...(Number.isFinite(takerBuyVolume) ? { takerBuyVolume } : {}),
      ...(quoteFlow ? quoteFlow : {}),
    }];
  });

  if (candles.length < 55) throw new Error("Histórico de mercado insuficiente");
  return candles;
}

/** Média dos 20 quotes válidos anteriores a `i` (exclui o próprio candle); `null` sem 20 válidos na janela. */
export function computeQuoteVolumeMa20(candles: ChartCandle[]): Array<number | null> {
  const period = VOLUME_PANEL_CONFIG.maPeriod;
  const result: Array<number | null> = new Array(candles.length).fill(null);
  for (let i = period; i < candles.length; i += 1) {
    let sum = 0;
    let count = 0;
    for (let j = i - period; j < i; j += 1) {
      // Mesmo critério do desenho: candle sem fluxo C/V consistente não entra na média.
      if (!hasCandleQuoteFlow(candles[j])) continue;
      sum += candles[j].quoteVolume!;
      count += 1;
    }
    result[i] = count === period ? sum / period : null;
  }
  return result;
}

/** Escala do subpainel: maior barra visível com ~8% de respiro — a MA20 nunca entra no cálculo. */
export function computeVisibleVolumeScaleMax(candles: ChartCandle[]): number {
  let maxQuoteVol = 0;
  for (const candle of candles) {
    if (hasCandleQuoteFlow(candle) && candle.quoteVolume! > maxQuoteVol) {
      maxQuoteVol = candle.quoteVolume!;
    }
  }
  return maxQuoteVol > 0 ? maxQuoteVol * VOLUME_PANEL_CONFIG.scaleHeadroom : 0;
}

const compactUsdFormatter = new Intl.NumberFormat("pt-BR", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatCompactUsd(value: number): string {
  if (!Number.isFinite(value)) return "$—";
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  if (abs >= 1e12) return `${sign}$${compactUsdFormatter.format(abs / 1e12)}T`;
  if (abs >= 1e9) return `${sign}$${compactUsdFormatter.format(abs / 1e9)}B`;
  if (abs >= 1e6) return `${sign}$${compactUsdFormatter.format(abs / 1e6)}M`;
  if (abs >= 1e3) return `${sign}$${compactUsdFormatter.format(abs / 1e3)}k`;
  return `${sign}$${compactUsdFormatter.format(abs)}`;
}

export function computeChartPanelLayout(
  height: number,
  width: number,
  volumeActive: boolean,
  compactLandscape = false,
): ChartPanelLayout {
  const config = VOLUME_PANEL_CONFIG;
  const axisHeight = compactLandscape ? config.axisHeightCompactLandscape : config.axisHeight;
  const usableHeight = Math.max(config.minPriceBottom, height - axisHeight);
  if (!volumeActive || usableHeight < config.minUsableHeight) {
    return {
      priceTop: 0,
      priceBottom: usableHeight,
      priceHeight: usableHeight,
      volumeGap: 0,
      volumeTop: usableHeight,
      volumeBottom: usableHeight,
      volumeHeight: 0,
      xAxisTop: usableHeight,
    };
  }
  const volumeGap = compactLandscape ? config.gapCompactLandscape : config.gap;
  const maxAllowedVol = Math.max(0, usableHeight - config.minPriceHeight - volumeGap);
  let volumeHeight: number;
  if (compactLandscape) {
    const rawVolHeight = Math.round(usableHeight * config.heightRatioCompactLandscape);
    volumeHeight = clamp(
      Math.max(config.minHeightCompactLandscape, rawVolHeight),
      0,
      Math.min(maxAllowedVol, config.maxHeightCompactLandscape),
    );
  } else {
    const rawVolHeight = Math.round(usableHeight * config.heightRatio);
    const minVolHeight = width >= 600 && usableHeight >= 320 ? config.minHeightWide : config.minHeightCompact;
    volumeHeight = clamp(Math.max(minVolHeight, rawVolHeight), 0, maxAllowedVol);
  }
  const priceBottom = Math.max(config.minPriceBottom, usableHeight - volumeHeight - volumeGap);
  return {
    priceTop: 0,
    priceBottom,
    priceHeight: priceBottom,
    volumeGap,
    volumeTop: priceBottom + volumeGap,
    volumeBottom: usableHeight,
    volumeHeight,
    xAxisTop: usableHeight,
  };
}

export type ResolvedAxisBadge = ChartAxisBadge & { drawY: number };

export function resolveAxisBadges(
  badges: ChartAxisBadge[],
  minY: number,
  maxY: number,
  minGap: number,
): ResolvedAxisBadge[] {
  const resolved = badges
    .map((badge) => ({
      ...badge,
      drawY: clamp(badge.py, minY, maxY),
    }))
    .sort((a, b) => a.drawY - b.drawY);

  for (let i = 1; i < resolved.length; i += 1) {
    resolved[i].drawY = Math.max(resolved[i].drawY, resolved[i - 1].drawY + minGap);
  }
  if (resolved.length > 0) {
    const last = resolved.length - 1;
    resolved[last].drawY = Math.min(resolved[last].drawY, maxY);
    for (let i = last - 1; i >= 0; i -= 1) {
      resolved[i].drawY = Math.min(resolved[i].drawY, resolved[i + 1].drawY - minGap);
    }
    if (resolved[0].drawY < minY) {
      resolved[0].drawY = minY;
      for (let i = 1; i < resolved.length; i += 1) {
        resolved[i].drawY = Math.max(resolved[i].drawY, resolved[i - 1].drawY + minGap);
      }
    }
  }
  return resolved;
}

export class Viewport {
  limit: number;
  candles: ChartCandle[];
  count: number;
  start: number;
  follow: boolean;

  constructor(kind: "crypto" | "stock", width: number, candles: ChartCandle[], limit?: number) {
    this.limit = limit ?? (kind === "stock" ? 130 : 300);
    this.candles = candles.slice(-this.limit);
    this.count = width < 600 ? 40 : 80;
    this.start = 0;
    this.follow = true;
    this.now();
  }

  get lastStart(): number {
    return Math.max(0, this.candles.length - this.count);
  }

  get slots(): number {
    return Math.min(this.count, this.candles.length);
  }

  get maxStart(): number {
    const padding = this.slots > 1 ? Math.max(1, Math.floor(this.slots / 3)) : 0;
    return this.lastStart + padding;
  }

  get visible(): ChartCandle[] {
    const start = Math.round(this.start);
    return this.candles.slice(start, start + this.count);
  }

  now(): void {
    this.start = this.lastStart;
    this.follow = true;
  }

  replace(candles: ChartCandle[]): void {
    const rightSpace = Math.max(0, this.start - this.lastStart);
    const start = Math.floor(this.start);
    const anchor = this.candles[start]?.time;
    const offset = this.start - start;
    this.candles = candles.slice(-this.limit);
    if (this.follow || anchor == null) {
      this.pan(this.lastStart + rightSpace);
    } else {
      const index = this.candles.findIndex((c) => c.time >= anchor);
      this.start = clamp(index < 0 ? this.lastStart : index + offset, 0, this.lastStart);
    }
  }

  pan(start: number, allowRightSpace = true): void {
    this.start = clamp(start, 0, allowRightSpace ? this.maxStart : this.lastStart);
    this.follow = this.start >= this.lastStart;
  }

  zoom(count: number, anchor: number, ratio: number): void {
    const hadRightSpace = this.start > this.lastStart;
    this.count = clamp(Math.round(count), 8, Math.max(8, this.candles.length));
    this.pan(anchor - ratio * this.count, hadRightSpace);
  }

  append(candle: ChartCandle): void {
    const rightSpace = Math.max(0, this.start - this.lastStart);
    const last = this.candles[this.candles.length - 1];
    if (last && candle.time < last.time) return;
    if (last && candle.time === last.time) {
      const preservedFlow =
        candle.quoteVolume === undefined && hasCandleQuoteFlow(last)
          ? {
              quoteVolume: last.quoteVolume,
              buyQuoteVolume: last.buyQuoteVolume,
              sellQuoteVolume: last.sellQuoteVolume,
            }
          : {};
      this.candles[this.candles.length - 1] = { ...preservedFlow, ...candle };
    } else {
      this.candles.push(candle);
    }
    const overflow = Math.max(0, this.candles.length - this.limit);
    if (overflow) this.candles.splice(0, overflow);
    if (this.follow) {
      this.pan(this.lastStart + rightSpace);
    } else {
      this.start = clamp(this.start - overflow, 0, this.lastStart);
    }
  }

  range(stats: ChartWindowStats | null = summarizeCandles(this.visible)): [number, number] {
    if (!stats) return [0, 1];
    const { low, high } = stats;
    const padding = (high - low || Math.abs(high) * 0.01 || 1) * 0.08;
    return [low - padding, high + padding];
  }
}

type Point = { x: number; y: number };

type PinchGesture = {
  distance: number;
  count: number;
  anchor: number;
  inspecting?: boolean;
  inspectedTime?: number;
  direction?: null;
  axis?: boolean;
  pricePane?: boolean;
  afterPinch?: boolean;
  p?: Point;
  start?: number;
  range?: [number, number];
};

type SingleGesture = {
  p: Point;
  start: number;
  range: [number, number];
  axis: boolean;
  /** Gestura iniciada na área de preço (acima do subpainel de volume). */
  pricePane: boolean;
  direction: "axis" | "vertical" | "horizontal" | null;
  afterPinch: boolean;
  inspecting?: boolean;
  inspectedTime?: number;
  distance?: number;
  count?: number;
  anchor?: number;
};

type ActiveGesture = PinchGesture | SingleGesture;

type DrawingHit =
  | { id: string; index: number; kind: "ray"; part: "a" | "b" | "body" }
  | { id: string; index: number; kind: "hline"; part: "hline" };

type DrawingDrag =
  | { pointerId: number; index: number; kind: "hline"; part: "hline"; moved: boolean }
  | {
      pointerId: number;
      index: number;
      kind: "ray";
      part: "a" | "b" | "body";
      startBar: number;
      startPrice: number;
      origBar1: number;
      origP1: number;
      origBar2: number;
      origP2: number;
      moved: boolean;
    };

type ProjectedRay = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  endX: number;
  endY: number;
  ux?: number;
  uy?: number;
  degenerate: boolean;
};

function isEditableElement(el: EventTarget | null): boolean {
  if (!el || typeof el !== "object") return false;
  const node = el as { tagName?: string; isContentEditable?: boolean };
  const tag = String(node.tagName || "").toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(node.isContentEditable);
}

function sanitizeCandles(source: ChartCandle[]): ChartCandle[] {
  return source.filter(
    (c) =>
      Number.isFinite(c.time) &&
      Number.isFinite(c.open) &&
      Number.isFinite(c.high) &&
      Number.isFinite(c.low) &&
      Number.isFinite(c.close) &&
      c.high >= Math.max(c.open, c.close) &&
      c.low <= Math.min(c.open, c.close),
  );
}

export function mountChartEngine(panel: HTMLElement, options: ChartEngineOptions): ChartEngineInstance {
  const root = globalThis as typeof globalThis & Window;
  const canvas = panel.querySelector("canvas");
  if (!canvas) {
    throw new Error("mountChartEngine requer um elemento <canvas> dentro do container.");
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Contexto 2D indisponível no canvas.");
  }

  const readoutEl = panel.querySelector<HTMLElement>("[data-ohlc]");
  const statusEl = panel.querySelector<HTMLElement>("[data-status]");
  const selectEl = panel.querySelector<HTMLSelectElement>("[data-scale]");
  const nowBtnEl = panel.querySelector<HTMLButtonElement>("[data-now]");

  let currency = options.currency;
  let nonNegative = options.nonNegative === true;
  let compactLandscape = options.compactLandscape === true;
  let showVolumeSubpanel = options.showVolumeSubpanel === true;
  let volumeStreamPaused = options.volumeStreamPaused === true;
  const compact = options.compact === true;
  const navigationEnabled = options.navigationEnabled ?? (() => true);
  const view = new Viewport(options.kind ?? "crypto", canvas.clientWidth || 800, sanitizeCandles(options.candles), options.limit);

  const points = new Map<number, Point>();
  let width = 0;
  let height = 0;
  let plot = 0;
  let dataWidth = 0;
  let bottom = 0;
  let plotBottom = 0;
  let currentRange: [number, number] | null = null;
  let gesture: ActiveGesture | null = null;
  let hover: Point | null = null;
  let selected: { time: number; price: number } | null = null;
  let manual: [number, number] | null = null;
  let touchProbe: Point | null = null;
  let lastTap: { time: number; x: number; y: number } | null = null;
  let inspectTimer: ReturnType<typeof setTimeout> | null = null;
  let visualPulseTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingFrame: number | null = null;
  let nextHapticAt = 0;
  let destroyed = false;

  let drawings: ChartDrawing[] = [];
  let drawMode: ChartDrawMode = null;
  let rayDraft: { t1: number; p1: number } | null = null;
  let rayPreview: { t2: number; p2: number } | null = null;
  let hlinePreviewPrice: number | null = null;
  let selectedDrawingId: string | null = null;
  let hoveredDrawingId: string | null = null;
  let drawingDrag: DrawingDrag | null = null;
  let drawingSeq = 0;

  let scale: ChartScaleMode = "auto";
  let lastStatsKey: string | undefined;
  let lastReadoutKey = "";

  const mobilePointer = typeof root.matchMedia === "function" ? root.matchMedia("(hover: none) and (pointer: coarse)") : null;

  const protectAlertPulse = () => {
    nextHapticAt = Date.now() + ALERT_PULSE_GUARD_MS;
  };
  root.addEventListener?.("PriceAlertTriggered", protectAlertPulse);

  function setSelectedDrawing(nextId: string | null) {
    if (selectedDrawingId === nextId) return;
    selectedDrawingId = nextId;
    options.onSelectionChange?.(selectedDrawingId);
  }

  function publishStats(stats: ChartWindowStats | null) {
    if (!options.onWindowStats) return;
    // Chave inclui (direction, pct, maxHigh, minLow) dos extremos visíveis:
    // deduplica re-renders durante pan/zoom; o throttle via rAF é o
    // drawOnFrame() do motor, que chama draw() -> publishStats() por frame.
    const extremes = stats?.extremes;
    const key = stats
      ? [
          currency,
          stats.low,
          stats.high,
          stats.change,
          extremes?.direction ?? "",
          extremes?.pct ?? "",
          extremes?.maxHigh ?? "",
          extremes?.minLow ?? "",
        ].join("|")
      : "";
    if (key === lastStatsKey) return;
    lastStatsKey = key;
    options.onWindowStats(stats, currency);
  }

  function medianBarMs(): number {
    const arr = view.candles;
    if (arr.length < 2) return 86_400_000;
    const diffs: number[] = [];
    const limitN = Math.min(arr.length - 1, 60);
    for (let i = arr.length - limitN; i < arr.length; i += 1) {
      const d = arr[i].time - arr[i - 1].time;
      if (d > 0) diffs.push(d);
    }
    if (!diffs.length) return 86_400_000;
    diffs.sort((a, b) => a - b);
    return diffs[Math.floor(diffs.length / 2)];
  }

  function timeToBarIndex(t: number): number {
    const arr = view.candles;
    const n = arr.length;
    if (!n) return 0;
    if (n === 1) return (t - arr[0].time) / 86_400_000;
    const barMs = medianBarMs();
    if (t <= arr[0].time) return (t - arr[0].time) / barMs;
    if (t >= arr[n - 1].time) return n - 1 + (t - arr[n - 1].time) / barMs;
    let lo = 0;
    let hi = n - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid].time <= t) lo = mid;
      else hi = mid;
    }
    const span = arr[lo + 1].time - arr[lo].time;
    return span > 0 ? lo + (t - arr[lo].time) / span : lo;
  }

  function barIndexToTime(barIdx: number): number {
    const arr = view.candles;
    const n = arr.length;
    if (!n) return Date.now();
    const barMs = medianBarMs();
    if (n === 1 || barIdx <= 0) return Math.round(arr[0].time + barIdx * barMs);
    if (barIdx >= n - 1) return Math.round(arr[n - 1].time + (barIdx - (n - 1)) * barMs);
    const lo = Math.floor(barIdx);
    const frac = barIdx - lo;
    return Math.round(arr[lo].time + frac * (arr[lo + 1].time - arr[lo].time));
  }

  function currentStep(): number {
    return view.slots > 0 && dataWidth > 0 ? dataWidth / view.slots : 1;
  }

  function timeToX(t: number): number {
    return (timeToBarIndex(t) - view.start + 0.5) * currentStep();
  }

  function xToBarIndex(px: number): number {
    return view.start + px / currentStep() - 0.5;
  }

  function xToTime(px: number): number {
    return barIndexToTime(xToBarIndex(px));
  }

  function priceToY(p: number): number {
    if (!currentRange || !bottom) return NaN;
    const [low, high] = currentRange;
    return bottom - 8 - ((p - low) / (high - low)) * (bottom - 24);
  }

  function yToPrice(py: number): number {
    if (!currentRange || !bottom) return NaN;
    const [low, high] = currentRange;
    const val = low + ((high - low) * (bottom - 8 - py)) / (bottom - 24);
    return nonNegative ? Math.max(0, val) : val;
  }

  function projectRay(ray: Pick<ChartRayDrawing, "t1" | "p1" | "t2" | "p2">): ProjectedRay | null {
    if (!view.candles.length || !currentRange || !plot || !bottom) return null;
    const x1 = timeToX(ray.t1);
    const y1 = priceToY(ray.p1);
    const x2 = timeToX(ray.t2);
    const y2 = priceToY(ray.p2);
    if (![x1, y1, x2, y2].every(Number.isFinite)) return null;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < 1e-4) return { x1, y1, x2, y2, endX: x2, endY: y2, degenerate: true };
    const reach = Math.max(plot, bottom, Math.abs(x1), Math.abs(y1)) * 4 + 4000;
    const ux = dx / len;
    const uy = dy / len;
    return { x1, y1, x2, y2, endX: x1 + ux * reach, endY: y1 + uy * reach, ux, uy, degenerate: false };
  }

  function distPointToRay(px: number, py: number, x1: number, y1: number, ux: number, uy: number): number {
    const vx = px - x1;
    const vy = py - y1;
    const proj = vx * ux + vy * uy;
    if (proj < 0) return Math.hypot(vx, vy);
    return Math.hypot(vx - proj * ux, vy - proj * uy);
  }

  function isDrawingInteractionBlocked(e?: { pointerType?: string }): boolean {
    if (e?.pointerType === "touch") return true;
    if (mobilePointer?.matches) return true;
    if (typeof root.innerWidth === "number" && root.innerWidth <= 768) return true;
    return false;
  }

  const isInPlot = (p: Point | null): p is Point => Boolean(p && p.x >= 0 && p.x < plot && p.y >= 0 && p.y < bottom);
  const isInChartPlot = (p: Point | null): p is Point =>
    Boolean(p && p.x >= 0 && p.x < plot && p.y >= 0 && p.y < (plotBottom || bottom));
  const withinPlot = (p: Point): Point => ({
    x: clamp(p.x, 0, dataWidth),
    y: clamp(p.y, 0, Math.max(0, (plotBottom || bottom) - 1)),
  });
  const candleOffset = () => Math.round(view.start) - view.start;
  const candleIndex = (px: number, count: number) => clamp(Math.floor((px / dataWidth) * view.slots - candleOffset()), 0, count - 1);

  function priceAt(py: number): number {
    if (!currentRange) return 0;
    const [low, high] = currentRange;
    return low + (high - low) * clamp((bottom - 8 - py) / (bottom - 24), 0, 1);
  }

  function hitTestDrawing(p: Point | null): DrawingHit | null {
    if (!p || !isInPlot(p) || !drawings.length) return null;
    for (let i = drawings.length - 1; i >= 0; i -= 1) {
      const d = drawings[i];
      if (d.type !== "ray") continue;
      const proj = projectRay(d);
      if (!proj) continue;
      if (Math.hypot(p.x - proj.x1, p.y - proj.y1) <= RAY_ANCHOR_HIT) {
        return { id: d.id, index: i, kind: "ray", part: "a" };
      }
      if (Math.hypot(p.x - proj.x2, p.y - proj.y2) <= RAY_ANCHOR_HIT) {
        return { id: d.id, index: i, kind: "ray", part: "b" };
      }
      if (!proj.degenerate && proj.ux !== undefined && proj.uy !== undefined) {
        if (distPointToRay(p.x, p.y, proj.x1, proj.y1, proj.ux, proj.uy) <= RAY_BODY_HIT) {
          return { id: d.id, index: i, kind: "ray", part: "body" };
        }
      }
    }
    for (let i = drawings.length - 1; i >= 0; i -= 1) {
      const d = drawings[i];
      if (d.type !== "hline") continue;
      const py = priceToY(d.price);
      if (Number.isFinite(py) && Math.abs(p.y - py) <= HLINE_HIT) {
        return { id: d.id, index: i, kind: "hline", part: "hline" };
      }
    }
    return null;
  }

  function setCursor(value: string) {
    if (canvas?.style) canvas.style.cursor = value;
  }

  function notifyDrawings() {
    const snapshot = drawings.map((d) => ({ ...d }));
    options.onDrawingsChange?.(snapshot);
  }

  function setDrawMode(modeName: ChartDrawMode) {
    const next: ChartDrawMode =
      (modeName === "ray" || modeName === "hline") && !isDrawingInteractionBlocked() ? modeName : null;
    drawMode = next;
    rayDraft = null;
    rayPreview = null;
    hlinePreviewPrice = null;
    if (next) {
      setSelectedDrawing(null);
      selected = null;
      setCursor("crosshair");
    } else {
      setCursor("");
    }
    options.onDrawModeChange?.(drawMode);
    draw();
  }

  function deleteSelectedDrawing(): boolean {
    if (!selectedDrawingId) return false;
    const idx = drawings.findIndex((d) => d.id === selectedDrawingId);
    if (idx < 0) {
      setSelectedDrawing(null);
      return false;
    }
    drawings.splice(idx, 1);
    setSelectedDrawing(null);
    if (hoveredDrawingId && !drawings.some((d) => d.id === hoveredDrawingId)) hoveredDrawingId = null;
    notifyDrawings();
    draw();
    return true;
  }

  function clearInspect() {
    if (inspectTimer != null) root.clearTimeout(inspectTimer);
    if (visualPulseTimer != null) root.clearTimeout(visualPulseTimer);
    inspectTimer = null;
    visualPulseTimer = null;
    touchProbe = null;
  }

  function probeCandleTime(): number | undefined {
    if (!touchProbe) return undefined;
    const visible = view.visible;
    return visible[candleIndex(touchProbe.x, visible.length)]?.time;
  }

  function inspectAt(p: Point | undefined) {
    if (!p || !gesture) return;
    clearInspect();
    gesture.inspecting = true;
    touchProbe = withinPlot(p);
    gesture.inspectedTime = probeCandleTime();
  }

  function pulseAtCandleChange() {
    if (!gesture) return;
    const time = probeCandleTime();
    if (time == null || time === gesture.inspectedTime) return;
    gesture.inspectedTime = time;
    const now = Date.now();
    if (!mobilePointer?.matches || now < nextHapticAt) return;
    nextHapticAt = now + CANDLE_PULSE_INTERVAL_MS;
    const nav = root.navigator as Navigator & { userActivation?: { hasBeenActive?: boolean } };
    if (nav?.userActivation?.hasBeenActive !== false && typeof nav?.vibrate === "function" && nav.vibrate(CANDLE_PULSE_MS)) {
      return;
    }
    if (visualPulseTimer != null) root.clearTimeout(visualPulseTimer);
    visualPulseTimer = root.setTimeout(() => {
      visualPulseTimer = null;
      drawOnFrame();
    }, VISUAL_PULSE_MS);
  }

  function draw() {
    if (destroyed || !canvas || !ctx) return;
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    if (!width || !height) return;

    const dpr = root.devicePixelRatio || 1;
    const targetW = Math.round(width * dpr);
    const targetH = Math.round(height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    plot = Math.max(
      1,
      width - (options.axisWidth ?? (compactLandscape ? (width < 600 ? 96 : 112) : width < 600 ? 84 : 98)),
    );
    const volumeRequested = showVolumeSubpanel && hasEligibleVolumeFlow(view.candles);
    const layout = computeChartPanelLayout(height, width, volumeRequested, compactLandscape);
    const volumeActive = layout.volumeHeight > 0;
    bottom = layout.priceBottom;
    plotBottom = volumeActive ? layout.volumeBottom : layout.priceBottom;

    const visible = view.visible;
    const stats = summarizeCandles(visible);
    publishStats(stats);

    if (!visible.length) {
      if (readoutEl) readoutEl.textContent = "";
      if (statusEl) statusEl.textContent = "";
      if (lastReadoutKey !== "") {
        lastReadoutKey = "";
        options.onReadoutChange?.(null);
      }
      return;
    }

    const range = scale === "manual" && manual ? manual : view.range(stats);
    currentRange = nonNegative ? [Math.max(0, range[0]), Math.max(Number.EPSILON, range[1])] : range;
    const [low, high] = currentRange;

    const span = visible[visible.length - 1].time - visible[0].time;
    const day = 86_400_000;
    const avgStep = visible.length > 1 ? span / (visible.length - 1) : day;
    const intraday = avgStep < day;
    const weeklyOrMore = avgStep >= 7 * day;
    const multiYear = span >= 3 * 365 * day;
    const dateFmt = multiYear ? yearFormatter : dateFormatter;

    const y = (value: number) => bottom - 8 - ((value - low) / (high - low)) * (bottom - 24);
    dataWidth = plot - Math.min(16, plot * 0.04);
    const step = dataWidth / view.slots;
    const x = (i: number) => (i + 0.5 + candleOffset()) * step;

    const computed = typeof root.getComputedStyle === "function" ? root.getComputedStyle(panel) : null;
    const color = (name: string, fallback: string) => computed?.getPropertyValue("--" + name).trim() || fallback;

    const gridColor = color("grid", "#26312d");
    const mutedColor = color("muted", "#82908a");
    const upColor = color("up", "#2ee8c2");
    const downColor = color("down", "#ff5b67");
    const accentColor = color("accent", "#54b85a");
    const surfaceColor = color("chart-surface", "#0d1512");
    const inkColor = color("chart-ink", "#e9eee8");

    const strokeLine = (x1: number, y1: number, x2: number, y2: number, stroke: string) => {
      ctx.strokeStyle = stroke;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    };

    const strokeGrid = (x1: number, y1: number, x2: number, y2: number) => {
      ctx.globalAlpha = 0.55;
      strokeLine(x1, y1, x2, y2, gridColor);
      ctx.globalAlpha = 1;
    };

    // Grade horizontal (rótulos do eixo Y são desenhados após coletar badges ativos)
    const yTicks: Array<{ py: number; label: string }> = [];
    for (let i = 0; i <= 5; i += 1) {
      const price = low + ((high - low) * i) / 5;
      const py = y(price);
      if (i > 0 && i < 5) {
        ctx.globalAlpha = 0.25;
        strokeLine(0, py, plot, py, gridColor);
        ctx.globalAlpha = 1;
      }
      yTicks.push({
        py,
        label: formatChartPrice(price, currency, (high - low) / 5),
      });
    }

    strokeGrid(plot, 0, plot, layout.xAxisTop);
    strokeGrid(0, layout.xAxisTop, width, layout.xAxisTop);
    if (volumeActive) {
      ctx.globalAlpha = 0.45;
      strokeLine(0, layout.priceBottom, width, layout.priceBottom, gridColor);
      ctx.globalAlpha = 0.65;
      strokeLine(0, layout.volumeTop, width, layout.volumeTop, gridColor);
      ctx.globalAlpha = 1;
    }

    // Eixo X (datas)
    const tickLabels = new Map<number, { label: string; bold: boolean }>();
    const parts = visible.map((c) => {
      const d = new Date(c.time);
      return { y: d.getFullYear(), m: d.getMonth(), d: d.getDate() };
    });
    const isYearBoundary = (i: number) => i > 0 && parts[i - 1].y !== parts[i].y;
    const isMonthBoundary = (i: number) => i > 0 && (parts[i - 1].m !== parts[i].m || parts[i - 1].y !== parts[i].y);
    const isDayBoundary = (i: number) => i > 0 && (parts[i - 1].d !== parts[i].d || isMonthBoundary(i));
    const xTickMinLeft = compactLandscape ? 62 : 18;
    const xTickMinRight = compactLandscape ? 20 : 18;
    const tryAddTick = (index: number, label: string, bold = false, minGap = 54) => {
      const px = x(index);
      if (px < xTickMinLeft || px > dataWidth - xTickMinRight) return false;
      for (const existing of tickLabels.keys()) {
        if (Math.abs(x(existing) - px) < minGap) return false;
      }
      tickLabels.set(index, { label, bold });
      return true;
    };

    for (let i = 1; i < visible.length; i += 1) {
      if (isYearBoundary(i)) tryAddTick(i, String(parts[i].y), true, compactLandscape ? 54 : 48);
    }
    if (!multiYear) {
      for (let i = 1; i < visible.length; i += 1) {
        if (isMonthBoundary(i)) tryAddTick(i, MONTHS[parts[i].m], true, compactLandscape ? 50 : 44);
      }
    }
    if (intraday) {
      for (let i = 1; i < visible.length; i += 1) {
        if (isDayBoundary(i)) tryAddTick(i, String(parts[i].d), true, compactLandscape ? 58 : 52);
      }
    }
    const fillGap = compactLandscape ? (intraday ? 68 : 60) : intraday ? 60 : 54;
    const ticks = Math.max(2, Math.floor((visible.length * step) / fillGap));
    if (!weeklyOrMore || multiYear || tickLabels.size < 2) {
      for (let i = 0; i < ticks; i += 1) {
        const index = Math.floor(((i + 0.5) / ticks) * visible.length);
        const part = parts[index];
        const label = multiYear
          ? String(part.y)
          : weeklyOrMore
            ? MONTHS[part.m]
            : intraday
              ? isDayBoundary(index)
                ? String(part.d)
                : hourFormatter.format(visible[index].time)
              : String(part.d);
        tryAddTick(index, label, false, fillGap);
      }
    }

    ctx.textAlign = "center";
    const xTickMinEdge = compactLandscape ? 24 : 20;
    const xTickOffsetY = compactLandscape ? 20 : 19;
    for (const [index, tick] of tickLabels) {
      ctx.font = compactLandscape
        ? tick.bold
          ? "700 13px system-ui, sans-serif"
          : "600 12.5px system-ui, sans-serif"
        : tick.bold
          ? "600 11.5px system-ui, sans-serif"
          : "11.5px system-ui, sans-serif";
      ctx.fillStyle = tick.bold ? inkColor : mutedColor;
      ctx.fillText(
        tick.label,
        Math.max(xTickMinLeft, Math.min(dataWidth - xTickMinEdge, x(index))),
        layout.xAxisTop + xTickOffsetY,
      );
    }

    ctx.font = "11.5px system-ui, sans-serif";
    ctx.fillStyle = mutedColor;
    ctx.textAlign = "start";

    // Área do plot (Candles + extremos + desenhos + mira)
    const hlineBadges: Array<{ py: number; price: number; color: string }> = [];
    let pointerPrice: number | null = null;
    let priceY: number | null = null;
    let activeIndex = visible.length - 1;
    let isPinned = false;

    ctx.save();
    try {
      ctx.beginPath();
      ctx.rect(0, 0, plot, bottom);
      ctx.clip();

      let validCount = 0;
      let highIdx = -1;
      let lowIdx = -1;
      let maxHigh = -Infinity;
      let minLow = Infinity;

      visible.forEach((c, i) => {
        const cx = x(i);
        const ink = c.close >= c.open ? upColor : downColor;
        strokeLine(cx, y(c.high), cx, y(c.low), ink);
        const body = Math.max(1, Math.min(10, step * 0.68));
        ctx.fillStyle = ink;
        ctx.fillRect(
          cx - body / 2,
          y(Math.max(c.open, c.close)),
          body,
          Math.max(1, Math.abs(y(c.close) - y(c.open))),
        );
        if (cx >= 0 && cx <= plot && Number.isFinite(c.high) && Number.isFinite(c.low)) {
          validCount += 1;
          if (c.high > maxHigh) {
            maxHigh = c.high;
            highIdx = i;
          }
          if (c.low < minLow) {
            minLow = c.low;
            lowIdx = i;
          }
        }
      });

      // Marcadores de máxima/mínima visíveis
      if (validCount >= 2 && highIdx >= 0 && lowIdx >= 0 && maxHigh > minLow) {
        const lineLen = 14;
        const textGap = 3;
        const drawExtreme = (idx: number, price: number, elbowOffset: number) => {
          const tipX = x(idx);
          const tipY = y(price);
          const labelY = clamp(tipY + elbowOffset, 10, bottom - 10);
          const label = formatChartPrice(price, currency, (high - low) / 5);
          const measured = typeof ctx.measureText === "function" ? ctx.measureText(label)?.width : NaN;
          const textWidth = Number.isFinite(measured) ? measured : label.length * 6.5;
          const dir = tipX + lineLen + textGap + textWidth > plot - 6 ? -1 : 1;
          ctx.strokeStyle = inkColor;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(tipX, tipY);
          ctx.lineTo(tipX, labelY);
          ctx.lineTo(tipX + dir * lineLen, labelY);
          ctx.stroke();
          ctx.fillStyle = inkColor;
          ctx.textAlign = dir === 1 ? "left" : "right";
          ctx.textBaseline = "middle";
          ctx.fillText(label, tipX + dir * (lineLen + textGap), labelY);
        };
        ctx.save();
        ctx.font = compactLandscape ? "600 12px system-ui, sans-serif" : "11px system-ui, sans-serif";
        drawExtreme(highIdx, maxHigh, -2);
        drawExtreme(lowIdx, minLow, 2);
        ctx.restore();
      }

      // Desenhos ancorados em dados (Raio e Linha Horizontal)
      if (drawings.length || rayDraft || (drawMode === "hline" && hlinePreviewPrice != null)) {
        const drawAnchor = (ax: number, ay: number, strokeColor: string) => {
          ctx.beginPath();
          ctx.arc(ax, ay, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = surfaceColor;
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = strokeColor;
          ctx.stroke();
        };

        const renderRay = (ray: Pick<ChartRayDrawing, "t1" | "p1" | "t2" | "p2" | "color">, showAnchors: boolean) => {
          const proj = projectRay(ray);
          if (!proj) return;
          const strokeColor = ray.color || RAY_COLOR;
          if (!proj.degenerate) {
            ctx.beginPath();
            ctx.moveTo(proj.x1, proj.y1);
            ctx.lineTo(proj.endX, proj.endY);
            ctx.strokeStyle = strokeColor;
            ctx.lineWidth = 2;
            ctx.setLineDash([]);
            ctx.stroke();
          }
          if (showAnchors) {
            drawAnchor(proj.x1, proj.y1, strokeColor);
            if (!proj.degenerate) drawAnchor(proj.x2, proj.y2, strokeColor);
          }
        };

        const renderHline = (price: number, strokeColor: string, emphasized: boolean, dashed: boolean) => {
          const py = priceToY(price);
          if (!Number.isFinite(py) || py < 0 || py > bottom) return;
          ctx.beginPath();
          ctx.setLineDash(dashed ? [5, 4] : []);
          ctx.moveTo(0, py);
          ctx.lineTo(plot, py);
          ctx.strokeStyle = strokeColor;
          ctx.lineWidth = emphasized ? 2 : 1.5;
          ctx.stroke();
          ctx.setLineDash([]);
          hlineBadges.push({ py, price, color: strokeColor });
        };

        ctx.save();
        for (const d of drawings) {
          const active = d.id === selectedDrawingId || d.id === hoveredDrawingId;
          if (d.type === "hline") renderHline(d.price, d.color || HLINE_COLOR, active, false);
          else renderRay(d, active);
        }
        if (rayDraft) {
          if (rayPreview) {
            renderRay(
              { t1: rayDraft.t1, p1: rayDraft.p1, t2: rayPreview.t2, p2: rayPreview.p2, color: RAY_COLOR },
              true,
            );
          } else {
            const ax = timeToX(rayDraft.t1);
            const ay = priceToY(rayDraft.p1);
            if (Number.isFinite(ax) && Number.isFinite(ay)) drawAnchor(ax, ay, RAY_COLOR);
          }
        }
        if (drawMode === "hline" && hlinePreviewPrice != null) {
          renderHline(hlinePreviewPrice, HLINE_COLOR, false, true);
        }
        ctx.restore();
      }

      // Mira (crosshair)
      const pinnedIndex = selected ? visible.findIndex((candle) => candle.time === selected!.time) : -1;
      const pointer = touchProbe || hover;
      const insidePrice = isInPlot(pointer);
      const insideChart = isInChartPlot(pointer);
      const usePinned = !touchProbe && pinnedIndex >= 0;
      isPinned = usePinned;
      activeIndex = usePinned ? pinnedIndex : insideChart ? candleIndex(pointer.x, visible.length) : visible.length - 1;
      pointerPrice = usePinned ? selected!.price : insidePrice ? priceAt(pointer.y) : null;
      priceY = pointerPrice != null && pointerPrice >= low && pointerPrice <= high ? y(pointerPrice) : null;

      if (usePinned || insideChart) {
        ctx.setLineDash([4, 4]);
        if (touchProbe && visualPulseTimer != null) {
          ctx.setLineDash([]);
          ctx.lineWidth = 2;
          strokeLine(x(activeIndex), 0, x(activeIndex), bottom, accentColor);
          ctx.lineWidth = 1;
          ctx.setLineDash([4, 4]);
        } else {
          strokeLine(x(activeIndex), 0, x(activeIndex), bottom, mutedColor);
        }
        if (priceY != null) strokeLine(0, priceY, plot, priceY, mutedColor);
        ctx.setLineDash([]);
      }
    } finally {
      ctx.restore();
    }

    // Subpainel de Volume Financeiro C/V (USDT) + MA 20 (somente quando elegível e ativo)
    if (volumeActive) {
      const visibleStartIdx = Math.max(0, Math.round(view.start));
      const ma20All = computeQuoteVolumeMa20(view.candles);
      const maxQuoteVol = computeVisibleVolumeScaleMax(visible);

      if (maxQuoteVol > 0) {
        const realMaxQuoteVol = maxQuoteVol / VOLUME_PANEL_CONFIG.scaleHeadroom;
        const volTopPad = compactLandscape
          ? VOLUME_PANEL_CONFIG.topPaddingCompactLandscape
          : VOLUME_PANEL_CONFIG.topPadding;
        const volPlotTop = layout.volumeTop + volTopPad;
        const volPlotBottom = layout.volumeBottom - 2;
        const volPlotH = Math.max(8, volPlotBottom - volPlotTop);
        const volY = (val: number) => volPlotBottom - (val / maxQuoteVol) * volPlotH;

        const pointer = touchProbe || hover;
        const hasActiveFocus = isPinned || isInChartPlot(pointer);
        const isLightTheme = panel.getAttribute?.("data-chart-theme") === "light";
        const barW = Math.max(1.5, Math.min(10, step * 0.68));

        ctx.save();
        try {
          ctx.beginPath();
          ctx.rect(0, layout.volumeTop, plot, layout.volumeHeight);
          ctx.clip();

          // Linha tracejada suave em 50% da maior barra visível
          const halfY = volY(realMaxQuoteVol * 0.5);
          ctx.save();
          ctx.setLineDash([3, 4]);
          ctx.globalAlpha = 0.35;
          strokeLine(0, halfY, plot, halfY, gridColor);
          ctx.setLineDash([]);
          ctx.restore();

          // Barras únicas pelo vencedor do fluxo real (buyQuoteVolume >= sellQuoteVolume)
          for (let i = 0; i < visible.length; i += 1) {
            const c = visible[i];
            if (!hasCandleQuoteFlow(c)) continue;
            const cx = x(i);
            const topY = volY(c.quoteVolume!);
            const barH = Math.max(1, volPlotBottom - topY);
            const isBuyWinner = c.buyQuoteVolume! >= c.sellQuoteVolume!;
            const isFocusedBar = hasActiveFocus && i === activeIndex;
            ctx.globalAlpha = isFocusedBar ? 0.98 : 0.72;
            ctx.fillStyle = isBuyWinner ? upColor : downColor;
            ctx.fillRect(cx - barW / 2, topY, barW, barH);
          }
          ctx.globalAlpha = 1;

          // Linha MA 20 (referência de flush)
          ctx.save();
          ctx.strokeStyle = "rgba(250, 204, 21, 0.78)";
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          let startedMa = false;
          for (let i = 0; i < visible.length; i += 1) {
            const maVal = ma20All[visibleStartIdx + i];
            if (maVal == null || !Number.isFinite(maVal)) {
              startedMa = false;
              continue;
            }
            const mx = x(i);
            const my = clamp(volY(maVal), volPlotTop, volPlotBottom);
            if (!startedMa) {
              ctx.moveTo(mx, my);
              startedMa = true;
            } else {
              ctx.lineTo(mx, my);
            }
          }
          ctx.stroke();
          ctx.restore();

          // Crosshair vertical atravessando o subpainel de volume
          if (hasActiveFocus) {
            ctx.save();
            ctx.setLineDash([4, 4]);
            if (touchProbe && visualPulseTimer != null) {
              ctx.setLineDash([]);
              ctx.lineWidth = 2;
              strokeLine(x(activeIndex), layout.volumeTop, x(activeIndex), layout.volumeBottom, accentColor);
            } else {
              strokeLine(x(activeIndex), layout.volumeTop, x(activeIndex), layout.volumeBottom, mutedColor);
            }
            ctx.setLineDash([]);
            ctx.restore();
          }

          // Régua horizontal com snap no topo da barra de volume
          const activeCandle = visible[activeIndex];
          if (hasActiveFocus && hasCandleQuoteFlow(activeCandle)) {
            const volumeTopY = volY(activeCandle.quoteVolume!);
            ctx.save();
            ctx.setLineDash([2, 3]);
            strokeLine(0, volumeTopY, plot, volumeTopY, "rgba(226, 232, 240, 0.55)");
            ctx.setLineDash([]);
            ctx.fillStyle = isLightTheme ? "#0f172a" : "#f8fafc";
            ctx.beginPath();
            ctx.arc(x(activeIndex), volumeTopY, 2.8, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          } else {
            const lastVisible = visible[visible.length - 1];
            if (hasCandleQuoteFlow(lastVisible)) {
              const lastTopY = volY(lastVisible.quoteVolume!);
              ctx.save();
              ctx.setLineDash([2, 3]);
              strokeLine(0, lastTopY, plot, lastTopY, "rgba(148, 163, 184, 0.22)");
              ctx.setLineDash([]);
              ctx.restore();
            }
          }

          // HUD compacto no topo esquerdo do subpainel
          const hudCandle = hasActiveFocus ? activeCandle : visible[visible.length - 1];
          const hudIdx = hasActiveFocus ? activeIndex : visible.length - 1;
          if (hasCandleQuoteFlow(hudCandle)) {
            const qv = hudCandle.quoteVolume!;
            const bq = hudCandle.buyQuoteVolume!;
            const sq = hudCandle.sellQuoteVolume!;
            const buyPct = qv > 0 ? Math.round((bq / qv) * 100) : 0;
            const delta = bq - sq;
            const deltaSign = delta >= 0 ? "+" : "-";
            const maVal = ma20All[visibleStartIdx + hudIdx];
            const ratio = maVal != null && maVal > 0 ? qv / maVal : null;
            const isPartialCandle = visibleStartIdx + hudIdx === view.candles.length - 1;
            const ratioBase =
              ratio !== null
                ? `${ratio.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}x MA20`
                : "— MA20";
            // Estado discreto no HUD: candle em formação e stream @kline desconectado/stale.
            const ratioText = `${ratioBase}${isPartialCandle ? " (parcial)" : ""}${volumeStreamPaused ? " (pausado)" : ""}`;
            const isFlush = ratio !== null && ratio >= VOLUME_PANEL_CONFIG.flushRatio;

            const buyText = formatCompactUsd(bq);
            const sellText = formatCompactUsd(sq);
            const deltaText = `${deltaSign}${formatCompactUsd(Math.abs(delta))}`;
            // Prefixo completo → compacto (sem "Vol"/Δ) até caber sem cortar o trecho `x MA20`.
            const prefixCandidates = [
              `Vol C: ${buyText} (${buyPct}%) · V: ${sellText} · Δ: ${deltaText} · `,
              `C: ${buyText} (${buyPct}%) · V: ${sellText} · Δ: ${deltaText} · `,
              `C: ${buyText} (${buyPct}%) · V: ${sellText} · `,
            ];
            ctx.save();
            ctx.font = compactLandscape
              ? "600 10px system-ui, sans-serif"
              : width < 600
                ? "600 9.5px system-ui, sans-serif"
                : "600 10.5px system-ui, sans-serif";
            ctx.textAlign = "left";
            ctx.textBaseline = "middle";
            const hudY = layout.volumeTop + (compactLandscape ? 7 : 9);
            const hudAvailW = Math.max(60, plot - 12);
            const measureW = (text: string) =>
              typeof ctx.measureText === "function" ? ctx.measureText(text).width : text.length * 5.2;
            const ratioW = measureW(ratioText);
            let prefixText = prefixCandidates[prefixCandidates.length - 1];
            for (const candidate of prefixCandidates) {
              prefixText = candidate;
              if (measureW(candidate) + ratioW <= hudAvailW) break;
            }
            const prefixW = measureW(prefixText);
            const ratioX = Math.min(6 + prefixW, Math.max(6, 6 + hudAvailW - ratioW));
            ctx.fillStyle = inkColor;
            ctx.fillText(prefixText, 6, hudY, Math.max(10, ratioX - 10));
            ctx.fillStyle = isFlush ? (isLightTheme ? "#b45309" : "#facc15") : mutedColor;
            ctx.fillText(ratioText, ratioX, hudY, Math.max(10, 6 + hudAvailW - ratioX));
            ctx.restore();
          }
        } finally {
          ctx.restore();
        }

        // Eixo Y direito do subpainel (Máximo e 50%) + Badge de snap
        const activeCandleForBadge = visible[activeIndex];
        const showSnapBadge = hasActiveFocus && hasCandleQuoteFlow(activeCandleForBadge);
        const snapBadgeY = showSnapBadge
          ? clamp(volY(activeCandleForBadge.quoteVolume!), layout.volumeTop + 9, layout.volumeBottom - 9)
          : null;

        ctx.save();
        ctx.font = compactLandscape ? "11px system-ui, sans-serif" : "10.5px system-ui, sans-serif";
        ctx.fillStyle = mutedColor;
        ctx.textAlign = "start";
        ctx.textBaseline = "middle";
        const maxTickY = clamp(volY(realMaxQuoteVol), layout.volumeTop + 8, layout.volumeBottom - 8);
        const halfTickY = clamp(volY(realMaxQuoteVol * 0.5), layout.volumeTop + 8, layout.volumeBottom - 8);
        if (snapBadgeY == null || Math.abs(snapBadgeY - maxTickY) >= 14) {
          ctx.fillText(formatCompactUsd(realMaxQuoteVol), plot + 6, maxTickY, width - plot - 10);
        }
        if (Math.abs(halfTickY - maxTickY) >= 14 && (snapBadgeY == null || Math.abs(snapBadgeY - halfTickY) >= 14)) {
          ctx.fillText(formatCompactUsd(realMaxQuoteVol * 0.5), plot + 6, halfTickY, width - plot - 10);
        }
        ctx.restore();

        if (showSnapBadge && snapBadgeY != null) {
          ctx.save();
          const badgeW = width - plot - 1;
          const badgeCenterX = plot + 1 + badgeW / 2;
          const maxTextW = Math.max(12, badgeW - 6);
          const snapBadgeH = compactLandscape ? 18 : 17;
          ctx.font = compactLandscape ? "600 11px system-ui, sans-serif" : "600 10px system-ui, sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillStyle = isLightTheme ? "#1e293b" : "#334155";
          ctx.fillRect(plot + 1, snapBadgeY - snapBadgeH / 2, badgeW, snapBadgeH);
          ctx.fillStyle = "#f8fafc";
          ctx.fillText(formatCompactUsd(activeCandleForBadge.quoteVolume!), badgeCenterX, snapBadgeY, maxTextW);
          ctx.restore();
        }
      }
    }

    // Overlay externo (S/R do Termômetro 2.0 + preço atual)
    const registeredAxisBadges: ChartAxisBadge[] = [];
    options.overlay?.({
      ctx,
      width,
      height,
      bottom,
      plot,
      low,
      high,
      y,
      registerAxisBadge(badge) {
        if (Number.isFinite(badge.py)) {
          registeredAxisBadges.push(badge);
        }
      },
    });

    // Resolução de colisão vertical entre badges do eixo Y
    const badgeHeight = compactLandscape ? 22 : 18;
    const badgeHalfH = badgeHeight / 2;
    const minBadgeGap = compactLandscape ? 24 : 18;
    const tickOmitGap = compactLandscape ? 21 : 16;
    const minBadgeY = badgeHalfH;
    const maxBadgeY = Math.max(minBadgeY, bottom - badgeHalfH);
    const resolvedAxisBadges = resolveAxisBadges(registeredAxisBadges, minBadgeY, maxBadgeY, minBadgeGap);

    // Posições Y de todos os badges ativos para omitir ticks próximos
    const activeBadgeYs: number[] = [
      ...resolvedAxisBadges.map((b) => b.drawY),
      ...hlineBadges.map((b) => clamp(b.py, badgeHalfH, bottom - badgeHalfH)),
    ];
    if (priceY != null && pointerPrice != null) {
      activeBadgeYs.push(clamp(priceY, badgeHalfH, bottom - badgeHalfH));
    }

    // Rótulos numéricos do eixo Y (omitindo ticks próximos de qualquer badge ativo)
    ctx.save();
    ctx.font = compactLandscape ? "600 12.5px system-ui, sans-serif" : "11px system-ui, sans-serif";
    ctx.fillStyle = mutedColor;
    ctx.textAlign = "start";
    ctx.textBaseline = "alphabetic";
    for (const tick of yTicks) {
      if (activeBadgeYs.some((by) => Math.abs(by - tick.py) < tickOmitGap)) continue;
      ctx.fillText(tick.label, plot + 6, tick.py + 4, width - plot - 10);
    }
    ctx.restore();

    // Desenha badges de S/R e Preço Atual resolvidos no eixo Y
    if (resolvedAxisBadges.length) {
      ctx.save();
      ctx.font = compactLandscape ? "700 12px system-ui, sans-serif" : "700 10px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const badgeW = width - plot - 1;
      const badgeCenterX = plot + 1 + badgeW / 2;
      const maxTextW = Math.max(12, badgeW - 6);
      for (const b of resolvedAxisBadges) {
        ctx.fillStyle = b.bg;
        ctx.fillRect(plot + 1, b.drawY - badgeHalfH, badgeW, badgeHeight);
        ctx.fillStyle = b.color ?? "#ffffff";
        ctx.fillText(b.text, badgeCenterX, b.drawY, maxTextW);
      }
      ctx.restore();
    }

    // Badges de hline no eixo Y
    if (hlineBadges.length) {
      ctx.save();
      const hlineBadgeH = compactLandscape ? 20 : 17;
      const hlineBadgeHalfH = hlineBadgeH / 2;
      ctx.font = compactLandscape ? "600 11.5px system-ui, sans-serif" : "600 10px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const badgeW = width - plot - 1;
      const badgeCenterX = plot + 1 + badgeW / 2;
      const maxTextW = Math.max(12, badgeW - 6);
      for (const b of hlineBadges) {
        const by = clamp(b.py, hlineBadgeHalfH, bottom - hlineBadgeHalfH);
        ctx.fillStyle = b.color;
        ctx.fillRect(plot + 1, by - hlineBadgeHalfH, badgeW, hlineBadgeH);
        ctx.fillStyle = "#ffffff";
        ctx.fillText(formatChartPrice(b.price, currency, (high - low) / 5), badgeCenterX, by, maxTextW);
      }
      ctx.restore();
    }

    // Badge do preço da mira no eixo Y
    if (priceY != null && pointerPrice != null) {
      ctx.save();
      const clampedY = clamp(priceY, badgeHalfH, bottom - badgeHalfH);
      const badgeW = width - plot - 1;
      const badgeCenterX = plot + 1 + badgeW / 2;
      const maxTextW = Math.max(12, badgeW - 6);
      ctx.font = compactLandscape ? "700 12px system-ui, sans-serif" : "600 10.5px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = accentColor;
      ctx.fillRect(plot + 1, clampedY - badgeHalfH, badgeW, badgeHeight);
      ctx.fillStyle = surfaceColor;
      ctx.fillText(formatChartPrice(pointerPrice, currency, (high - low) / 5), badgeCenterX, clampedY, maxTextW);
      ctx.restore();
    }

    // Readout OHLC
    const c = visible[activeIndex];
    const nextReadoutKey = `${c.time}|${c.open}|${c.high}|${c.low}|${c.close}|${isPinned}|${currency}`;
    if (nextReadoutKey !== lastReadoutKey) {
      lastReadoutKey = nextReadoutKey;
      options.onReadoutChange?.({
        time: c.time,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        direction: c.close >= c.open ? "up" : "down",
        pinned: isPinned,
        currency,
      });
      if (readoutEl) {
        const ts = intraday ? `${dateFormatter.format(c.time)} ${hourFormatter.format(c.time)}` : dateFmt.format(c.time);
        readoutEl.textContent = `${ts} · A ${formatChartPrice(c.open, currency)} · Máx ${formatChartPrice(c.high, currency)} · Mín ${formatChartPrice(c.low, currency)} · F ${formatChartPrice(c.close, currency)}`;
      }
    }

    if (statusEl) {
      const count = `${visible.length} de ${view.candles.length} candles`;
      statusEl.textContent = compact ? count : `${view.follow ? "No presente" : "Navegando no histórico"} · ${count}`;
    }
  }

  function drawOnFrame() {
    if (destroyed) return;
    if (typeof root.requestAnimationFrame !== "function") {
      draw();
      return;
    }
    if (pendingFrame != null) return;
    pendingFrame = root.requestAnimationFrame(() => {
      pendingFrame = null;
      draw();
    });
  }

  const position = (e: { clientX: number; clientY: number }): Point => {
    const rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const pinchGeometry = () => {
    const iter = points.values();
    const a = iter.next().value as Point;
    const b = iter.next().value as Point;
    return {
      center: (a.x + b.x) / 2,
      distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
    };
  };

  function pinPoint(p: Point) {
    const visible = view.visible;
    if (!visible.length || !isInPlot(p)) return;
    const candle = visible[candleIndex(p.x, visible.length)];
    selected = { time: candle.time, price: priceAt(p.y) };
  }

  function setScaleInternal(value: ChartScaleMode, redrawFn: () => void = draw) {
    if (value === "manual" && !manual && currentRange) {
      manual = [currentRange[0], currentRange[1]];
    }
    const changed = scale !== value;
    scale = value;
    if (selectEl && selectEl.value !== value) selectEl.value = value;
    if (changed) options.onScaleChange?.(scale);
    redrawFn();
  }

  function goToNowInternal() {
    selected = null;
    hover = null;
    lastTap = null;
    view.now();
  }

  function beginGesture(afterPinch = false) {
    clearInspect();
    if (points.size === 2) {
      const { center, distance } = pinchGeometry();
      gesture = {
        distance,
        count: view.count,
        anchor: view.start + clamp(center / dataWidth, 0, 1) * view.count,
      };
    } else if (points.size === 1 && currentRange) {
      const p = points.values().next().value as Point;
      // Escala de preço (eixo Y / arrasto vertical) só dentro do painel de preço:
      // sobre as barras de volume ou sobre o eixo direito do volume nunca altera o range.
      const pricePane = p.y < bottom;
      gesture = {
        p,
        start: view.start,
        range: [currentRange[0], currentRange[1]],
        axis: p.x >= plot && pricePane,
        pricePane,
        direction: null,
        afterPinch,
      };
    } else {
      gesture = null;
    }
  }

  const onWheel = (e: WheelEvent) => {
    if (!navigationEnabled() || !plot || !view.visible.length) return;
    const factor = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? dataWidth : 1;
    const dx = (e.deltaX || 0) * factor;
    const dy = (e.deltaY || 0) * factor;
    if (!dx && !dy) return;
    e.preventDefault();
    if (!e.ctrlKey && Math.abs(dx) > Math.abs(dy)) {
      view.pan(view.start + (dx / dataWidth) * view.slots);
    } else {
      const ratio = clamp(position(e).x / dataWidth, 0, 1);
      const zoomFactor = Math.exp(clamp(dy, -250, 250) * 0.003);
      view.zoom(view.count * zoomFactor, view.start + ratio * view.count, ratio);
    }
    drawOnFrame();
  };

  const onPointerDown = (e: PointerEvent) => {
    canvas.setAttribute?.("data-pointer-focus", "");
    if (!currentRange || !view.visible.length || e.button !== 0) return;
    const p = position(e);
    if (p.y < 0 || p.y >= (plotBottom || bottom)) return;
    const blocked = isDrawingInteractionBlocked(e);

    if (drawMode && !blocked && isInPlot(p)) {
      if (e.pointerType !== "touch") canvas.focus?.({ preventScroll: true });
      if (drawMode === "hline") {
        const price = yToPrice(p.y);
        if (Number.isFinite(price) && price > 0) {
          const created: ChartHlineDrawing = {
            id: `hline_${Date.now()}_${++drawingSeq}`,
            type: "hline",
            price,
            color: HLINE_COLOR,
          };
          drawings.push(created);
          setSelectedDrawing(created.id);
          hlinePreviewPrice = null;
          drawMode = null;
          setCursor("");
          options.onDrawModeChange?.(null);
          notifyDrawings();
          draw();
        }
        return;
      }

      const t = xToTime(p.x);
      const price = yToPrice(p.y);
      if (!rayDraft) {
        if (Number.isFinite(t) && t > 0 && Number.isFinite(price) && price > 0) {
          rayDraft = { t1: t, p1: price };
          rayPreview = { t2: t, p2: price };
          draw();
        }
      } else {
        const ax = timeToX(rayDraft.t1);
        const ay = priceToY(rayDraft.p1);
        if (Math.hypot(p.x - ax, p.y - ay) < 4 || t === rayDraft.t1 || !(price > 0) || !(t > 0)) return;
        const created: ChartRayDrawing = {
          id: `ray_${Date.now()}_${++drawingSeq}`,
          type: "ray",
          t1: rayDraft.t1,
          p1: rayDraft.p1,
          t2: t,
          p2: price,
          color: RAY_COLOR,
        };
        drawings.push(created);
        setSelectedDrawing(created.id);
        rayDraft = null;
        rayPreview = null;
        drawMode = null;
        setCursor("");
        options.onDrawModeChange?.(null);
        notifyDrawings();
        draw();
      }
      return;
    }

    if (!navigationEnabled() || points.size >= 2) return;

    if (points.size === 0 && !blocked && isInPlot(p)) {
      const hit = hitTestDrawing(p);
      if (hit) {
        const item = drawings[hit.index];
        setSelectedDrawing(item.id);
        hoveredDrawingId = item.id;
        if (hit.kind === "hline") {
          drawingDrag = { pointerId: e.pointerId, index: hit.index, kind: "hline", part: "hline", moved: false };
        } else {
          const rayItem = item as ChartRayDrawing;
          drawingDrag = {
            pointerId: e.pointerId,
            index: hit.index,
            kind: "ray",
            part: hit.part,
            startBar: xToBarIndex(p.x),
            startPrice: yToPrice(p.y),
            origBar1: timeToBarIndex(rayItem.t1),
            origP1: rayItem.p1,
            origBar2: timeToBarIndex(rayItem.t2),
            origP2: rayItem.p2,
            moved: false,
          };
        }
        canvas.setPointerCapture?.(e.pointerId);
        if (e.pointerType !== "touch") canvas.focus?.({ preventScroll: true });
        setCursor(hit.kind === "hline" ? "ns-resize" : "grabbing");
        draw();
        return;
      }
      if (selectedDrawingId) {
        setSelectedDrawing(null);
        draw();
      }
    }

    points.set(e.pointerId, p);
    canvas.setPointerCapture?.(e.pointerId);
    if (e.pointerType !== "touch") {
      canvas.focus?.({ preventScroll: true });
      if (isInChartPlot(p)) hover = p;
    }
    beginGesture();
    if (points.size === 1 && e.pointerType === "touch" && isInChartPlot(p)) {
      const pointerId = e.pointerId;
      const started = gesture;
      touchProbe = p;
      inspectTimer = root.setTimeout(() => {
        inspectTimer = null;
        if (gesture !== started || started?.direction || !navigationEnabled()) return;
        inspectAt(points.get(pointerId));
        drawOnFrame();
      }, TOUCH_INSPECT_MS);
    }
    draw();
  };

  const onPointerMove = (e: PointerEvent) => {
    const p = position(e);
    const blocked = isDrawingInteractionBlocked(e);

    if (drawMode && !blocked) {
      hover = null;
      if (drawMode === "hline") {
        hlinePreviewPrice = isInPlot(p) ? yToPrice(p.y) : null;
      } else if (rayDraft && isInPlot(p)) {
        rayPreview = { t2: xToTime(p.x), p2: yToPrice(p.y) };
      }
      setCursor("crosshair");
      drawOnFrame();
      return;
    }

    if (drawingDrag && e.pointerId === drawingDrag.pointerId) {
      hover = null;
      const item = drawings[drawingDrag.index];
      if (item) {
        const clamped = withinPlot(p);
        const curPrice = Math.max(Number.EPSILON, yToPrice(clamped.y));
        if (drawingDrag.kind === "hline" && item.type === "hline") {
          item.price = curPrice;
        } else if (drawingDrag.kind === "ray" && item.type === "ray") {
          const curBar = xToBarIndex(clamped.x);
          if (drawingDrag.part === "a") {
            const nextT1 = barIndexToTime(curBar);
            if (nextT1 > 0 && nextT1 !== item.t2) {
              item.t1 = nextT1;
              item.p1 = curPrice;
            }
          } else if (drawingDrag.part === "b") {
            const nextT2 = barIndexToTime(curBar);
            if (nextT2 > 0 && nextT2 !== item.t1) {
              item.t2 = nextT2;
              item.p2 = curPrice;
            }
          } else {
            const dBar = curBar - drawingDrag.startBar;
            const dPrice = curPrice - drawingDrag.startPrice;
            const nextT1 = barIndexToTime(drawingDrag.origBar1 + dBar);
            const nextT2 = barIndexToTime(drawingDrag.origBar2 + dBar);
            const nextP1 = Math.max(Number.EPSILON, drawingDrag.origP1 + dPrice);
            const nextP2 = Math.max(Number.EPSILON, drawingDrag.origP2 + dPrice);
            if (nextT1 > 0 && nextT2 > 0 && nextT1 !== nextT2) {
              item.t1 = nextT1;
              item.p1 = nextP1;
              item.t2 = nextT2;
              item.p2 = nextP2;
            }
          }
        }
        drawingDrag.moved = true;
        drawOnFrame();
      }
      return;
    }

    hover = e.pointerType === "touch" ? null : p;
    if (!points.size && !blocked && navigationEnabled()) {
      const hit = hitTestDrawing(p);
      const nextHoverId = hit ? hit.id : null;
      if (nextHoverId !== hoveredDrawingId) hoveredDrawingId = nextHoverId;
      setCursor(hit ? (hit.kind === "hline" ? "ns-resize" : hit.part === "body" ? "grab" : "pointer") : "");
    }

    if (points.has(e.pointerId) && navigationEnabled() && gesture) {
      points.set(e.pointerId, p);
      if (points.size === 2 && gesture.distance && gesture.count && gesture.anchor != null) {
        const { center, distance } = pinchGeometry();
        view.zoom((gesture.count * gesture.distance) / distance, gesture.anchor, clamp(center / dataWidth, 0, 1));
      } else if (gesture.inspecting) {
        touchProbe = withinPlot(p);
        if (e.pointerType === "touch") pulseAtCandleChange();
      } else if (gesture.p && gesture.range && gesture.start != null) {
        const dx = p.x - gesture.p.x;
        const dy = p.y - gesture.p.y;
        const threshold = e.pointerType === "touch" ? 10 : gesture.axis ? 2 : 3;
        const vertical = Math.abs(dy) > Math.abs(dx);
        if (touchProbe && scale === "auto" && Math.abs(dy) >= threshold && vertical) {
          inspectAt(p);
          drawOnFrame();
          return;
        }
        if (touchProbe) touchProbe = withinPlot({ x: gesture.p.x, y: p.y });
        if (!gesture.direction) {
          if (gesture.axis && vertical && Math.abs(dy) >= threshold) gesture.direction = "axis";
          else if (!gesture.axis && gesture.pricePane && scale === "manual" && vertical && Math.abs(dy) >= threshold) gesture.direction = "vertical";
          else if (Math.abs(dx) >= threshold) gesture.direction = "horizontal";
          if (gesture.direction) clearInspect();
        }
        if (gesture.direction === "axis") {
          const [low, high] = gesture.range;
          const center = (low + high) / 2;
          const radius = ((high - low) / 2) * Math.exp(clamp((dy / bottom) * 3, -5, 5));
          manual = [center - radius, center + radius];
          setScaleInternal("manual", drawOnFrame);
          return;
        }
        if (gesture.direction === "vertical") {
          const [low, high] = gesture.range;
          const delta = (dy * (high - low)) / (bottom - 24);
          const shift = nonNegative ? Math.max(-low, delta) : delta;
          manual = [low + shift, high + shift];
        } else if (gesture.direction === "horizontal") {
          view.pan(gesture.start - (dx / dataWidth) * view.slots);
        }
      }
    }
    drawOnFrame();
  };

  const endGesture = (e: PointerEvent) => {
    if (drawingDrag && e.pointerId === drawingDrag.pointerId) {
      const moved = drawingDrag.moved;
      drawingDrag = null;
      setCursor(hoveredDrawingId ? "grab" : "");
      if (moved) notifyDrawings();
      draw();
      return;
    }
    if (!points.has(e.pointerId)) return;
    const wasPinching = points.size === 2;
    if (
      e.type === "pointerup" &&
      !wasPinching &&
      gesture &&
      !gesture.afterPinch &&
      !gesture.direction &&
      !gesture.axis &&
      navigationEnabled()
    ) {
      const p = position(e);
      const tolerance = e.pointerType === "touch" ? 10 : 3;
      if (gesture.inspecting) {
        lastTap = null;
      } else if (gesture.p && isInChartPlot(p) && Math.hypot(p.x - gesture.p.x, p.y - gesture.p.y) < tolerance) {
        const target = touchProbe || gesture.p;
        if (selected) {
          selected = null;
          hover = null;
          lastTap = null;
        } else {
          const now = Date.now();
          const isDoubleTap =
            lastTap != null &&
            now - lastTap.time <= DOUBLE_TAP_MS &&
            Math.hypot(target.x - lastTap.x, target.y - lastTap.y) <= DOUBLE_TAP_DIST;
          if (isDoubleTap) {
            pinPoint(target);
            lastTap = null;
          } else {
            hover = null;
            lastTap = { time: now, x: target.x, y: target.y };
          }
        }
      } else {
        lastTap = null;
      }
    } else if (e.type === "pointerup" && (wasPinching || gesture?.direction || gesture?.axis)) {
      lastTap = null;
    }
    points.delete(e.pointerId);
    beginGesture(wasPinching);
    draw();
  };

  const onPointerLeave = () => {
    hover = null;
    draw();
  };

  const onBlur = () => {
    canvas.removeAttribute?.("data-pointer-focus");
  };

  const onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    if (drawMode || rayDraft) setDrawMode(null);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    canvas.removeAttribute?.("data-pointer-focus");
    if (isEditableElement(e.target) || isEditableElement(root.document?.activeElement ?? null)) return;
    if (e.key === "Escape") {
      if (rayDraft) {
        rayDraft = null;
        rayPreview = null;
      } else if (drawMode) {
        setDrawMode(null);
        e.preventDefault();
        return;
      } else {
        setSelectedDrawing(null);
        selected = null;
        hover = null;
        lastTap = null;
      }
    } else if ((e.key === "Delete" || e.key === "Backspace") && selectedDrawingId) {
      deleteSelectedDrawing();
      e.preventDefault();
      return;
    } else if (!navigationEnabled() || !view.visible.length) {
      return;
    } else if (e.key === "Home") {
      goToNowInternal();
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const visible = view.visible;
      const start = Math.round(view.start);
      const pinned = selected ? visible.findIndex((candle) => candle.time === selected!.time) : -1;
      const current =
        pinned >= 0 ? pinned : isInPlot(hover) ? candleIndex(hover.x, visible.length) : visible.length - 1;
      const next = clamp(start + current + (e.key === "ArrowLeft" ? -1 : 1), 0, view.candles.length - 1);
      const candle = view.candles[next];
      if (next < start) view.pan(next);
      else if (next >= start + visible.length) view.pan(next - visible.length + 1);
      selected = { time: candle.time, price: candle.close };
    } else if (e.key === "+" || e.key === "-") {
      view.zoom(view.count * (e.key === "+" ? 0.8 : 1.25), view.start + view.count / 2, 0.5);
    } else {
      return;
    }
    e.preventDefault();
    draw();
  };

  const onSelectChange = () => {
    if (!selectEl) return;
    setScaleInternal(selectEl.value === "manual" ? "manual" : "auto");
  };

  const onNowClick = () => {
    goToNowInternal();
    draw();
  };

  canvas.addEventListener("wheel", onWheel, { passive: false });
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", endGesture);
  canvas.addEventListener("pointercancel", endGesture);
  canvas.addEventListener("lostpointercapture", endGesture);
  canvas.addEventListener("pointerleave", onPointerLeave);
  canvas.addEventListener("blur", onBlur);
  canvas.addEventListener("contextmenu", onContextMenu);
  canvas.addEventListener("keydown", onKeyDown);

  if (selectEl) {
    selectEl.value = scale;
    selectEl.addEventListener("change", onSelectChange);
  }
  if (nowBtnEl) {
    nowBtnEl.addEventListener("click", onNowClick);
  }

  let observer: ResizeObserver | null = null;
  if (typeof root.ResizeObserver === "function") {
    observer = new root.ResizeObserver(() => draw());
    observer.observe(canvas);
  }

  draw();

  return {
    append(candle: ChartCandle) {
      if (destroyed) return;
      if (
        !Number.isFinite(candle.time) ||
        !Number.isFinite(candle.open) ||
        !Number.isFinite(candle.high) ||
        !Number.isFinite(candle.low) ||
        !Number.isFinite(candle.close)
      ) {
        return;
      }
      view.append(candle);
      draw();
    },
    update(next: ChartUpdatePayload, reset = false) {
      if (destroyed) return;
      if (next.currency !== undefined) currency = next.currency;
      if (next.nonNegative !== undefined) nonNegative = next.nonNegative;
      if (next.compactLandscape !== undefined) compactLandscape = next.compactLandscape;
      if (next.showVolumeSubpanel !== undefined) showVolumeSubpanel = next.showVolumeSubpanel;
      if (next.volumeStreamPaused !== undefined) volumeStreamPaused = next.volumeStreamPaused;
      view.replace(sanitizeCandles(next.candles));
      if (reset) {
        clearInspect();
        hover = null;
        selected = null;
        lastTap = null;
        points.clear();
        gesture = null;
        manual = null;
        lastStatsKey = undefined;
        view.count = (canvas.clientWidth || 800) < 600 ? 40 : 80;
        view.now();
        setScaleInternal("auto", () => {});
      }
      draw();
    },
    draw,
    goToNow() {
      if (destroyed) return;
      goToNowInternal();
      draw();
    },
    setScale(value: ChartScaleMode) {
      if (destroyed) return;
      setScaleInternal(value);
    },
    getScale() {
      return scale;
    },
    setDrawings(nextList: ChartDrawing[]) {
      if (destroyed) return;
      drawings = Array.isArray(nextList)
        ? nextList.reduce<ChartDrawing[]>((acc, item) => {
            if (
              item &&
              item.type === "ray" &&
              [item.t1, item.p1, item.t2, item.p2].every(Number.isFinite) &&
              item.t1 > 0 &&
              item.t2 > 0 &&
              item.t1 !== item.t2 &&
              item.p1 > 0 &&
              item.p2 > 0
            ) {
              acc.push({
                id: item.id || `ray_${++drawingSeq}`,
                type: "ray",
                t1: item.t1,
                p1: item.p1,
                t2: item.t2,
                p2: item.p2,
                color: item.color || RAY_COLOR,
              });
            } else if (item && item.type === "hline" && Number.isFinite(item.price) && item.price > 0) {
              acc.push({
                id: item.id || `hline_${++drawingSeq}`,
                type: "hline",
                price: item.price,
                color: item.color || HLINE_COLOR,
              });
            }
            return acc;
          }, [])
        : [];
      if (selectedDrawingId && !drawings.some((d) => d.id === selectedDrawingId)) {
        setSelectedDrawing(null);
      }
      if (hoveredDrawingId && !drawings.some((d) => d.id === hoveredDrawingId)) {
        hoveredDrawingId = null;
      }
      draw();
    },
    getDrawings() {
      return drawings.map((d) => ({ ...d }));
    },
    setDrawMode,
    getDrawMode() {
      return drawMode;
    },
    getSelectedDrawingId() {
      return selectedDrawingId;
    },
    deleteSelectedDrawing,
    clearDrawings() {
      if (destroyed || !drawings.length) return;
      drawings = [];
      setSelectedDrawing(null);
      hoveredDrawingId = null;
      notifyDrawings();
      draw();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clearInspect();
      if (pendingFrame != null) {
        root.cancelAnimationFrame?.(pendingFrame);
        pendingFrame = null;
      }
      root.removeEventListener?.("PriceAlertTriggered", protectAlertPulse);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", endGesture);
      canvas.removeEventListener("pointercancel", endGesture);
      canvas.removeEventListener("lostpointercapture", endGesture);
      canvas.removeEventListener("pointerleave", onPointerLeave);
      canvas.removeEventListener("blur", onBlur);
      canvas.removeEventListener("contextmenu", onContextMenu);
      canvas.removeEventListener("keydown", onKeyDown);
      if (selectEl) selectEl.removeEventListener("change", onSelectChange);
      if (nowBtnEl) nowBtnEl.removeEventListener("click", onNowClick);
      observer?.disconnect();
      observer = null;
    },
  };
}

export const mount = mountChartEngine;

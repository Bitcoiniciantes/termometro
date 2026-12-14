export type LivePriceStatus = "off" | "connecting" | "live" | "reconnecting";

export type LivePriceTick = {
  price: number;
  eventTime: number;
};

export type LiveKlineTick = {
  symbol: string;
  interval: string;
  eventTime: number;
  candleTime: number;
  closeTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  quoteVolume: number;
  buyQuoteVolume: number;
  isClosed: boolean;
};

type LivePriceCallbacks = {
  onPrice: (tick: LivePriceTick) => void;
  onStatus: (status: LivePriceStatus) => void;
};

type LiveKlineCallbacks = {
  onKline: (tick: LiveKlineTick) => void;
  onStatus?: (status: LivePriceStatus) => void;
};

/**
 * Silêncio máximo tolerado antes de forçar reconexão.
 * `@ticker` envia todo segundo; `@kline` só emite quando há negociação — pares menos
 * líquidos ficam dezenas de segundos sem evento e não devem entrar em loop de reconexão.
 */
export const PRICE_STREAM_HEARTBEAT_TIMEOUT_MS = 5_000;
export const KLINE_STREAM_HEARTBEAT_TIMEOUT_MS = 25_000;

function parseStreamPayload(payload: unknown): unknown {
  if (typeof payload !== "string") return payload;
  try {
    return JSON.parse(payload);
  } catch {
    return null;
  }
}

function normalizeStreamSymbol(asset: string): string {
  const symbol = asset.trim().toLowerCase();
  if (!/^[a-z0-9]{2,20}$/.test(symbol)) throw new Error("Símbolo inválido para cotação ao vivo");
  return symbol;
}

export function livePriceStreamUrl(asset: string) {
  return `wss://data-stream.binance.vision/ws/${normalizeStreamSymbol(asset)}usdt@ticker`;
}

export function liveKlineStreamUrl(asset: string, interval: string) {
  if (!/^\d+[smhdwM]$/.test(interval)) throw new Error("Intervalo inválido para kline ao vivo");
  return `wss://data-stream.binance.vision/ws/${normalizeStreamSymbol(asset)}usdt@kline_${interval}`;
}

export function parseLiveTicker(payload: unknown): LivePriceTick | null {
  const body = parseStreamPayload(payload);
  if (!body || typeof body !== "object") return null;
  const ticker = body as { c?: unknown; E?: unknown };
  const price = Number(ticker.c);
  const eventTime = Number(ticker.E);
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(eventTime)) return null;
  return { price, eventTime };
}

export function parseLiveKline(payload: unknown): LiveKlineTick | null {
  const body = parseStreamPayload(payload);
  if (!body || typeof body !== "object") return null;
  const event = body as { e?: unknown; E?: unknown; s?: unknown; k?: unknown };
  if (event.e !== "kline" || !event.k || typeof event.k !== "object") return null;
  const k = event.k as Record<string, unknown>;
  const candleTime = Number(k.t);
  const closeTime = Number(k.T);
  const open = Number(k.o);
  const high = Number(k.h);
  const low = Number(k.l);
  const close = Number(k.c);
  const volume = Number(k.v);
  const quoteVolume = Number(k.q);
  const buyQuoteVolume = Number(k.Q);
  const eventTime = Number(event.E);
  const ohlc = [open, high, low, close];
  if (
    !Number.isFinite(candleTime) ||
    candleTime <= 0 ||
    !Number.isFinite(closeTime) ||
    closeTime <= 0 ||
    !Number.isFinite(eventTime) ||
    ohlc.some((value) => !Number.isFinite(value) || value <= 0) ||
    !Number.isFinite(volume) ||
    volume < 0 ||
    !Number.isFinite(quoteVolume) ||
    quoteVolume < 0 ||
    !Number.isFinite(buyQuoteVolume) ||
    buyQuoteVolume < 0
  ) {
    return null;
  }
  return {
    symbol: typeof k.s === "string" ? k.s : typeof event.s === "string" ? event.s : "",
    interval: typeof k.i === "string" ? k.i : "",
    eventTime,
    candleTime,
    closeTime,
    open,
    high,
    low,
    close,
    volume,
    quoteVolume,
    buyQuoteVolume,
    isClosed: k.x === true,
  };
}

/** Assinatura WebSocket com heartbeat/reconexão exponencial; `handle` retorna true quando a mensagem é válida. */
function subscribeStream(
  url: string,
  handle: (data: unknown) => boolean,
  onStatus?: (status: LivePriceStatus) => void,
  heartbeatTimeoutMs = PRICE_STREAM_HEARTBEAT_TIMEOUT_MS,
) {
  let socket: WebSocket | null = null;
  let reconnectTimer: number | null = null;
  let heartbeatTimer: number | null = null;
  let lastTickAt = 0;
  let stopped = false;
  let retries = 0;

  const connect = () => {
    if (stopped) return;
    onStatus?.(retries ? "reconnecting" : "connecting");
    socket = new WebSocket(url);
    socket.addEventListener("open", () => {
      retries = 0;
      lastTickAt = Date.now();
      heartbeatTimer = window.setInterval(() => {
        if (Date.now() - lastTickAt > heartbeatTimeoutMs) socket?.close();
      }, 1_000);
    });
    socket.addEventListener("message", (event) => {
      if (handle(event.data)) {
        lastTickAt = Date.now();
        onStatus?.("live");
      }
    });
    socket.addEventListener("error", () => socket?.close());
    socket.addEventListener("close", () => {
      if (heartbeatTimer !== null) {
        window.clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      if (stopped) return;
      retries += 1;
      onStatus?.("reconnecting");
      const delay = Math.min(1_000 * 2 ** Math.min(retries - 1, 4), 15_000);
      reconnectTimer = window.setTimeout(connect, delay);
    });
  };

  connect();
  return () => {
    stopped = true;
    if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
    if (heartbeatTimer !== null) window.clearInterval(heartbeatTimer);
    socket?.close();
  };
}

export function subscribeLivePrice(asset: string, callbacks: LivePriceCallbacks) {
  return subscribeStream(
    livePriceStreamUrl(asset),
    (data) => {
      const tick = parseLiveTicker(data);
      if (!tick) return false;
      callbacks.onPrice(tick);
      return true;
    },
    callbacks.onStatus,
    PRICE_STREAM_HEARTBEAT_TIMEOUT_MS,
  );
}

export function subscribeLiveKline(asset: string, interval: string, callbacks: LiveKlineCallbacks) {
  return subscribeStream(
    liveKlineStreamUrl(asset, interval),
    (data) => {
      const tick = parseLiveKline(data);
      if (!tick) return false;
      callbacks.onKline(tick);
      return true;
    },
    callbacks.onStatus,
    KLINE_STREAM_HEARTBEAT_TIMEOUT_MS,
  );
}

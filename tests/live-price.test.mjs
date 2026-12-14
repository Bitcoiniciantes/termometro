import assert from "node:assert/strict";
import test from "node:test";
import {
  KLINE_STREAM_HEARTBEAT_TIMEOUT_MS,
  PRICE_STREAM_HEARTBEAT_TIMEOUT_MS,
  liveKlineStreamUrl,
  livePriceStreamUrl,
  parseLiveKline,
  parseLiveTicker,
  subscribeLiveKline,
  subscribeLivePrice,
} from "../lib/live-price.ts";
import { applyKlineQuoteVolume } from "../lib/chart-engine.ts";

/** Ambiente mínimo de WebSocket + timers para exercitar heartbeat/reconexão sem navegador. */
function installStreamEnv() {
  const intervals = new Map();
  const timeouts = new Map();
  const sockets = [];
  let timerId = 0;
  let now = 1_000_000;

  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.listeners = new Map();
      this.closed = false;
      sockets.push(this);
    }
    addEventListener(name, fn) {
      if (!this.listeners.has(name)) this.listeners.set(name, new Set());
      this.listeners.get(name).add(fn);
    }
    emit(name, event) {
      for (const fn of this.listeners.get(name) ?? []) fn(event);
    }
    close() {
      if (this.closed) return;
      this.closed = true;
      this.emit("close", {});
    }
  }

  const previousWindow = globalThis.window;
  const previousWebSocket = globalThis.WebSocket;
  const previousNow = Date.now;
  globalThis.WebSocket = FakeWebSocket;
  globalThis.window = {
    setInterval(fn) {
      timerId += 1;
      intervals.set(timerId, fn);
      return timerId;
    },
    clearInterval(id) {
      intervals.delete(id);
    },
    setTimeout(fn) {
      timerId += 1;
      timeouts.set(timerId, fn);
      return timerId;
    },
    clearTimeout(id) {
      timeouts.delete(id);
    },
  };
  Date.now = () => now;

  return {
    lastSocket: () => sockets.at(-1),
    advance(ms) {
      now += ms;
    },
    runIntervals() {
      for (const fn of [...intervals.values()]) fn();
    },
    restore() {
      globalThis.window = previousWindow;
      globalThis.WebSocket = previousWebSocket;
      Date.now = previousNow;
    },
  };
}

test("monta o stream público da Binance para a cripto selecionada", () => {
  assert.equal(
    livePriceStreamUrl("BTC"),
    "wss://data-stream.binance.vision/ws/btcusdt@ticker",
  );
  assert.throws(() => livePriceStreamUrl("BTC-BRL"), /Símbolo inválido/);
});

test("aceita apenas cotações ao vivo válidas", () => {
  assert.deepEqual(parseLiveTicker('{"c":"63991.40","E":1785369600000}'), {
    price: 63991.4,
    eventTime: 1785369600000,
  });
  assert.equal(parseLiveTicker('{"c":"erro","E":1785369600000}'), null);
  assert.equal(parseLiveTicker("não é json"), null);
});

test("monta o stream @kline da Binance para ativo e intervalo selecionados", () => {
  assert.equal(
    liveKlineStreamUrl("BTC", "15m"),
    "wss://data-stream.binance.vision/ws/btcusdt@kline_15m",
  );
  assert.equal(
    liveKlineStreamUrl("eth", "1M"),
    "wss://data-stream.binance.vision/ws/ethusdt@kline_1M",
  );
  assert.throws(() => liveKlineStreamUrl("BTC", "1x"), /Intervalo inválido/);
  assert.throws(() => liveKlineStreamUrl("BTC-BRL", "15m"), /Símbolo inválido/);
});

const KLINE_PAYLOAD = JSON.stringify({
  e: "kline",
  E: 1785370499999,
  s: "BTCUSDT",
  k: {
    t: 1785369600000,
    T: 1785370499999,
    s: "BTCUSDT",
    i: "15m",
    o: "100000.00",
    c: "100500.00",
    h: "100800.00",
    l: "99800.00",
    v: "12.500",
    n: 1234,
    x: false,
    q: "1312500.000",
    Q: "800000.000",
  },
});

test("aceita apenas klines ao vivo válidas e expõe q/Q do candle aberto", () => {
  assert.deepEqual(parseLiveKline(KLINE_PAYLOAD), {
    symbol: "BTCUSDT",
    interval: "15m",
    eventTime: 1785370499999,
    candleTime: 1785369600000,
    closeTime: 1785370499999,
    open: 100000,
    high: 100800,
    low: 99800,
    close: 100500,
    volume: 12.5,
    quoteVolume: 1312500,
    buyQuoteVolume: 800000,
    isClosed: false,
  });
  assert.equal(parseLiveKline('{"e":"ticker","c":"1","E":1}'), null);
  assert.equal(parseLiveKline('{"e":"kline","E":1,"k":{"t":"x"}}'), null);
  assert.equal(parseLiveKline("não é json"), null);
});

test("volume ao vivo via @kline compõe sem ser zerado pelo tick de preço @ticker", () => {
  const tick = parseLiveKline(KLINE_PAYLOAD);
  const candle = {
    time: tick.candleTime,
    open: tick.open,
    high: 100600,
    low: 99900,
    close: 100400,
    volume: 10,
    quoteVolume: 1,
    buyQuoteVolume: 1,
    sellQuoteVolume: 0,
  };
  const withKline = applyKlineQuoteVolume(candle, tick.quoteVolume, tick.buyQuoteVolume);
  assert.equal(withKline.quoteVolume, 1312500);
  assert.equal(withKline.buyQuoteVolume, 800000);
  assert.equal(withKline.sellQuoteVolume, 512500);

  // Mesmo desenho de merge usado na página: @ticker mexe só no preço e preserva o fluxo.
  const priceTick = parseLiveTicker('{"c":"100700.00","E":1785370500000}');
  const merged = {
    ...withKline,
    close: priceTick.price,
    high: Math.max(withKline.high, priceTick.price),
    low: Math.min(withKline.low, priceTick.price),
  };
  assert.equal(merged.close, 100700);
  assert.equal(merged.quoteVolume, 1312500);
  assert.equal(merged.buyQuoteVolume, 800000);
  assert.equal(merged.sellQuoteVolume, 512500);
});

test("heartbeat do @kline tolera silêncio longo; @ticker reconecta em 5s", () => {
  // `@kline` só emite com negociação: timeout curto derrubaria pares ilíquidos em loop.
  assert.ok(KLINE_STREAM_HEARTBEAT_TIMEOUT_MS >= 25_000 && KLINE_STREAM_HEARTBEAT_TIMEOUT_MS <= 30_000);
  assert.equal(PRICE_STREAM_HEARTBEAT_TIMEOUT_MS, 5_000);

  const env = installStreamEnv();
  try {
    const klineStatuses = [];
    const stopKline = subscribeLiveKline("BTC", "15m", {
      onKline() {},
      onStatus: (status) => klineStatuses.push(status),
    });
    const klineSocket = env.lastSocket();
    assert.equal(klineSocket.url, "wss://data-stream.binance.vision/ws/btcusdt@kline_15m");
    klineSocket.emit("open");

    env.advance(6_000);
    env.runIntervals();
    assert.equal(klineSocket.closed, false, "6s de silêncio não devem derrubar o @kline");

    env.advance(KLINE_STREAM_HEARTBEAT_TIMEOUT_MS);
    env.runIntervals();
    assert.equal(klineSocket.closed, true);
    assert.equal(klineStatuses.at(-1), "reconnecting");
    stopKline();

    const priceStatuses = [];
    const stopPrice = subscribeLivePrice("BTC", {
      onPrice() {},
      onStatus: (status) => priceStatuses.push(status),
    });
    const priceSocket = env.lastSocket();
    priceSocket.emit("open");

    env.advance(PRICE_STREAM_HEARTBEAT_TIMEOUT_MS + 1_000);
    env.runIntervals();
    assert.equal(priceSocket.closed, true);
    assert.equal(priceStatuses.at(-1), "reconnecting");
    stopPrice();
  } finally {
    env.restore();
  }
});

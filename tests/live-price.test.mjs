import assert from "node:assert/strict";
import test from "node:test";
import { liveKlineStreamUrl, livePriceStreamUrl, parseLiveKline, parseLiveTicker } from "../lib/live-price.ts";
import { applyKlineQuoteVolume } from "../lib/chart-engine.ts";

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

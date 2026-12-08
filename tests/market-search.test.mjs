import assert from "node:assert/strict";
import test from "node:test";
import {
  cleanHeaderAsset,
  currencyForAsset,
  formatAssetFullName,
  formatAssetTitle,
  inferAssetMarket,
  isB3Asset,
  isBinanceStreamTicker,
  normalizeMarketAsset,
  periodsForMarket,
  resolvePeriodForMarket,
} from "../lib/market-search.ts";
import { buildCanonicalMarkerKey, CANONICAL_MARKER_KEY_REGEX } from "../lib/markers-sync.ts";

test("normaliza tickers por mercado (CRIPTO, STOCKS, B3) e aceita ^BVSP no cabeçalho", () => {
  assert.equal(normalizeMarketAsset("btcusdt", "CRIPTO"), "BTC");
  assert.equal(normalizeMarketAsset("BTC/USDT", "CRIPTO"), "BTC");
  assert.equal(normalizeMarketAsset("  eth ", "CRIPTO"), "ETH");

  assert.equal(normalizeMarketAsset("sndk", "STOCKS"), "SNDK");
  assert.equal(normalizeMarketAsset("brk-b", "STOCKS"), "BRK-B");
  assert.equal(normalizeMarketAsset(" nvda ", "STOCKS"), "NVDA");

  assert.equal(normalizeMarketAsset("petr4", "B3"), "PETR4.SA");
  assert.equal(normalizeMarketAsset("PETR4.SA", "B3"), "PETR4.SA");
  assert.equal(normalizeMarketAsset("^bvsp", "B3"), "^BVSP");

  assert.equal(cleanHeaderAsset(" ^bvsp "), "^BVSP");
  assert.equal(cleanHeaderAsset("petr4.sa"), "PETR4.SA");
});

test("resolve moeda correta (USDT / USD / BRL) sem forçar USDT em ações e B3", () => {
  assert.equal(
    currencyForAsset("SNDK", { asset: "SNDK", pair: "SNDK/USD", source: "Yahoo Finance" }, null),
    "USD",
  );
  assert.equal(currencyForAsset("SNDK", null, "STOCKS"), "USD");
  assert.equal(currencyForAsset("MSTR", null, null), "USD");
  assert.equal(currencyForAsset("PETR4.SA", null, null), "BRL");
  assert.equal(currencyForAsset("^BVSP", null, null), "BRL");
  assert.equal(
    currencyForAsset("BTC", { asset: "BTC", pair: "BTC/USDT", source: "Binance Public Market Data" }, null),
    "USDT",
  );
});

test("resolve timeframes por mercado e ajusta 15M para 1D em STOCKS e B3", () => {
  assert.deepEqual(periodsForMarket("CRIPTO"), ["15M", "1H", "4H", "1D", "1S", "1M"]);
  assert.deepEqual(periodsForMarket("STOCKS"), ["1H", "4H", "1D", "1S", "1M"]);
  assert.deepEqual(periodsForMarket("B3"), ["1H", "4H", "1D", "1S", "1M"]);

  assert.equal(resolvePeriodForMarket("15M", "CRIPTO"), "15M");
  assert.equal(resolvePeriodForMarket("15M", "STOCKS"), "1D");
  assert.equal(resolvePeriodForMarket("15M", "B3"), "1D");
  assert.equal(resolvePeriodForMarket("4H", "B3"), "4H");
  assert.equal(resolvePeriodForMarket("1S", "STOCKS"), "1S");
});

test("infere mercado, formata título B3 e protege stream Binance contra símbolos inválidos", () => {
  assert.equal(isB3Asset("PETR4.SA"), true);
  assert.equal(isB3Asset("^BVSP"), true);
  assert.equal(isB3Asset("NVDA"), false);

  assert.equal(inferAssetMarket("PETR4.SA"), "B3");
  assert.equal(inferAssetMarket("MSTR"), "STOCKS");
  assert.equal(inferAssetMarket("SNDK", { asset: "SNDK", source: "Yahoo Finance" }, null), "STOCKS");
  assert.equal(inferAssetMarket("BTC", { asset: "BTC", source: "Binance Public Market Data" }, null), "CRIPTO");

  assert.equal(formatAssetTitle("PETR4.SA"), "PETR4");
  assert.equal(formatAssetTitle("^BVSP"), "^BVSP");
  assert.equal(formatAssetTitle("URANIO"), "URÂNIO");

  assert.equal(formatAssetFullName("ZEC"), "Zcash");
  assert.equal(formatAssetFullName("BTC"), "Bitcoin");
  assert.equal(formatAssetFullName("NVDA", "NVIDIA Corporation"), "NVIDIA Corporation");
  assert.equal(formatAssetFullName("DESCONHECIDO"), "");

  assert.equal(isBinanceStreamTicker("BTC"), true);
  assert.equal(isBinanceStreamTicker("PETR4.SA"), false);
  assert.equal(isBinanceStreamTicker("^BVSP"), false);
  assert.equal(isBinanceStreamTicker("BRK-B"), false);
});

test("markers-sync aceita símbolos dinâmicos de STOCKS e B3 sob termometro:markers:<ATIVO>", () => {
  for (const symbol of ["NVDA", "SNDK", "BRK-B", "PETR4.SA", "^BVSP"]) {
    const key = buildCanonicalMarkerKey(symbol);
    assert.equal(key, `termometro:markers:${symbol}`);
    assert.match(key, CANONICAL_MARKER_KEY_REGEX);
  }
});

import assert from "node:assert/strict";
import test from "node:test";
import {
  formatVisibleExtremesPct,
  summarizeVisibleExtremes,
  visibleExtremesLabel,
} from "../lib/chart-engine.ts";

function candle(i, open, high, low, close) {
  return { time: 1_700_000_000_000 + i * 86_400_000, open, high, low, close };
}

test("visible-extremes: alta (fundo antes do topo) 62535.24 -> 87395.67 = +39,75%", () => {
  const summary = summarizeVisibleExtremes([
    candle(0, 63000, 64000, 62535.24, 63500),
    candle(1, 70000, 72000, 69000, 71000),
    candle(2, 86000, 87395.67, 85000, 87000),
  ]);
  assert.equal(summary.direction, "up");
  assert.equal(summary.minIdx, 0);
  assert.equal(summary.maxIdx, 2);
  assert.equal(summary.minLow, 62535.24);
  assert.equal(summary.maxHigh, 87395.67);
  assert.ok(Math.abs(summary.pct - 39.7543) < 0.001, `pct=${summary.pct}`);
  assert.equal(formatVisibleExtremesPct(summary), "+39,75%");
  assert.equal(visibleExtremesLabel(summary), "Fundo-Topo:");
});

test("visible-extremes: queda (topo antes do fundo) 446.50 -> 404.10 = -9,50% e 61500 -> 40832.87 = -33,61%", () => {
  const summary = summarizeVisibleExtremes([
    candle(0, 430, 446.5, 420, 425),
    candle(1, 420, 430, 410, 415),
    candle(2, 415, 420, 404.1, 410),
  ]);
  assert.equal(summary.direction, "down");
  assert.equal(summary.maxIdx, 0);
  assert.equal(summary.minIdx, 2);
  assert.ok(Math.abs(summary.pct - -9.4961) < 0.001, `pct=${summary.pct}`);
  assert.equal(formatVisibleExtremesPct(summary), "-9,50%");
  assert.equal(visibleExtremesLabel(summary), "Topo-Fundo:");

  const btc = summarizeVisibleExtremes([
    candle(0, 60000, 61500, 59000, 60500),
    candle(1, 50000, 52000, 40832.87, 46000),
  ]);
  assert.equal(btc.direction, "down");
  assert.equal(formatVisibleExtremesPct(btc), "-33,61%");
});

test("visible-extremes: série plana (maxHigh === minLow) = flat 0,00%", () => {
  const summary = summarizeVisibleExtremes([
    candle(0, 100, 100, 100, 100),
    candle(1, 100, 100, 100, 100),
  ]);
  assert.deepEqual(
    { direction: summary.direction, pct: summary.pct },
    { direction: "flat", pct: 0 },
  );
  assert.equal(formatVisibleExtremesPct(summary), "0,00%");
  assert.equal(visibleExtremesLabel(summary), "Topo-Fundo:");
});

test("visible-extremes: desempate em candle único (alta, baixa e doji)", () => {
  const up = summarizeVisibleExtremes([candle(0, 100, 115, 95, 110)]);
  assert.equal(up.direction, "up");
  assert.equal(formatVisibleExtremesPct(up), "+21,05%");

  const down = summarizeVisibleExtremes([candle(0, 110, 115, 95, 100)]);
  assert.equal(down.direction, "down");
  assert.equal(formatVisibleExtremesPct(down), "-17,39%");

  const doji = summarizeVisibleExtremes([candle(0, 100, 110, 90, 100)]);
  assert.equal(doji.direction, "up");
  assert.equal(formatVisibleExtremesPct(doji), "+22,22%");
});

test("visible-extremes: array vazio retorna null e empate de extremo usa primeira ocorrência", () => {
  assert.equal(summarizeVisibleExtremes([]), null);

  const tied = summarizeVisibleExtremes([
    candle(0, 100, 120, 90, 110),
    candle(1, 110, 120, 80, 100),
    candle(2, 100, 110, 80, 95),
  ]);
  assert.equal(tied.maxIdx, 0);
  assert.equal(tied.minIdx, 1);
  assert.equal(tied.direction, "down");
});

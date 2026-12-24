import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (specifier.startsWith(".") && context.parentURL) {
        const candidate = resolve(fileURLToPath(context.parentURL), "..", `${specifier}.ts`);
        if (existsSync(candidate)) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
      throw err;
    }
  },
});

const { fetchMultiRsi } = await import("../lib/api.ts");

function makeCandles(count = 65) {
  const dayMs = 86_400_000;
  const start = Date.now() - (count + 5) * dayMs;
  return Array.from({ length: count }, (_, i) => {
    const base = 100 + i * 0.5;
    return {
      time: start + i * dayMs,
      open: base,
      high: base + 1,
      low: base - 1,
      close: base + 0.25,
      volume: 1_000_000,
    };
  });
}

function makeBinanceKlines(count = 65) {
  const dayMs = 86_400_000;
  const start = Date.now() - (count + 5) * dayMs;
  return Array.from({ length: count }, (_, i) => {
    const base = 100 + i * 0.5;
    const t = start + i * dayMs;
    return [t, String(base), String(base + 1), String(base - 1), String(base + 0.25), "1000", t + dayMs - 1];
  });
}

function installFetchEnv(handler) {
  const calls = [];
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;

  globalThis.window = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    location: { pathname: "/" },
  };
  globalThis.fetch = async (input) => {
    const url = typeof input === "string" ? input : input.url;
    calls.push(url);
    return handler(url);
  };

  return {
    calls,
    restore() {
      globalThis.window = previousWindow;
      globalThis.fetch = previousFetch;
    },
  };
}

test("fetchMultiRsi('NVDA', signal, 'STOCKS') vai direto ao Worker e não chama a Binance", async () => {
  const candles = makeCandles(65);
  const env = installFetchEnv((url) => {
    if (url.includes("bitcoiniciantes-ia.bitcoiniciantes.workers.dev/api/candles?asset=NVDA&period=")) {
      return new Response(JSON.stringify({ candles }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error(`URL inesperada: ${url}`);
  });

  try {
    const result = await fetchMultiRsi("NVDA", undefined, "STOCKS");
    assert.equal(result.rows.length, 6);
    assert.equal(env.calls.length, 6);
    assert.ok(env.calls.every((u) => u.includes("workers.dev/api/candles?asset=NVDA&period=")));
    assert.ok(!env.calls.some((u) => /binance|NVDAUSDT/i.test(u)));
  } finally {
    env.restore();
  }
});

test("fetchMultiRsi('PETR4.SA', signal, 'B3') vai direto ao Worker e não chama a Binance", async () => {
  const candles = makeCandles(65);
  const env = installFetchEnv((url) => {
    if (url.includes("bitcoiniciantes-ia.bitcoiniciantes.workers.dev/api/candles?asset=PETR4.SA&period=")) {
      return new Response(JSON.stringify({ candles }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error(`URL inesperada: ${url}`);
  });

  try {
    const result = await fetchMultiRsi("PETR4.SA", undefined, "B3");
    assert.equal(result.rows.length, 6);
    assert.equal(env.calls.length, 6);
    assert.ok(env.calls.every((u) => u.includes("workers.dev/api/candles?asset=PETR4.SA&period=")));
    assert.ok(!env.calls.some((u) => /binance/i.test(u)));
  } finally {
    env.restore();
  }
});

test("fetchMultiRsi para ativos estáticos (MSTR, PRATA, COBRE, URANIO) continua usando snapshot local", async () => {
  const candles = makeCandles(65);
  const periods = {
    "15M": candles,
    "1H": candles,
    "4H": candles,
    "1D": candles,
    "1S": candles,
    "1M": candles,
  };
  const assets = [
    ["MSTR", "mstr"],
    ["PRATA", "prata"],
    ["COBRE", "cobre"],
    ["URANIO", "uranio"],
  ];

  for (const [asset, file] of assets) {
    const env = installFetchEnv((url) => {
      if (url.startsWith(`/data/${file}.json?v=`)) {
        return new Response(
          JSON.stringify({
            source: "Yahoo Finance • atualização programada",
            updatedAt: Date.now(),
            periods,
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        );
      }
      throw new Error(`URL inesperada para ${asset}: ${url}`);
    });

    try {
      const result = await fetchMultiRsi(asset, undefined, "STOCKS");
      assert.equal(result.rows.length, 6);
      assert.equal(env.calls.length, 1);
      assert.match(env.calls[0], new RegExp(`^/data/${file}\\.json\\?v=`));
      assert.ok(!env.calls.some((u) => /binance|workers\.dev/i.test(u)));
    } finally {
      env.restore();
    }
  }
});

test("fetchMultiRsi('BTC', signal, 'CRIPTO') continua consultando Binance com limit=240", async () => {
  const klines = makeBinanceKlines(65);
  const env = installFetchEnv((url) => {
    if (url.startsWith("https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=") && url.endsWith("&limit=240")) {
      return new Response(JSON.stringify(klines), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error(`URL inesperada: ${url}`);
  });

  try {
    const result = await fetchMultiRsi("BTC", undefined, "CRIPTO");
    assert.equal(result.rows.length, 6);
    assert.equal(env.calls.length, 6);
    assert.ok(env.calls.every((u) => u.includes("data-api.binance.vision/api/v3/klines?symbol=BTCUSDT") && u.endsWith("&limit=240")));
    assert.ok(!env.calls.some((u) => /workers\.dev/i.test(u)));
  } finally {
    env.restore();
  }
});

test("app/page.tsx repassa selectedMarketHint para fetchMultiRsi e loadMarket por período", async () => {
  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(page, /fetchMultiRsi\(ticker,controller\.signal,selectedMarketHint\)/);
  assert.match(page, /loadMarket\(ticker,itemPeriod,controller\.signal,selectedMarketHint\)/);
});

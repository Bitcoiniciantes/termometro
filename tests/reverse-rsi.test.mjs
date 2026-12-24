import assert from "node:assert/strict";
import { existsSync } from "node:fs";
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

const { fetchReverseRsiCandles } = await import("../lib/reverse-rsi.ts");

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

test("NVDA em STOCKS usa o Worker diretamente e não chama a Binance", async () => {
  const candles = makeCandles(65);
  const env = installFetchEnv((url) => {
    if (url.includes("bitcoiniciantes-ia.bitcoiniciantes.workers.dev/api/candles")) {
      return new Response(JSON.stringify({ candles }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error(`URL inesperada: ${url}`);
  });

  try {
    const result = await fetchReverseRsiCandles({
      asset: "NVDA",
      market: "STOCKS",
      timeframe: "1D",
    });

    assert.equal(env.calls.length, 1);
    assert.match(
      env.calls[0],
      /^https:\/\/bitcoiniciantes-ia\.bitcoiniciantes\.workers\.dev\/api\/candles\?asset=NVDA&period=1D$/,
    );
    assert.ok(!env.calls.some((u) => /binance|NVDAUSDT/i.test(u)));
    assert.ok(result.closes.length > 0);
    assert.equal(typeof result.referencePrice, "number");
    assert.ok(Number.isFinite(result.referencePrice));
  } finally {
    env.restore();
  }
});

test("MSTR em STOCKS continua lendo o snapshot local sem chamar Binance nem Worker", async () => {
  const candles = makeCandles(65);
  const env = installFetchEnv((url) => {
    if (url.startsWith("/data/mstr.json?v=")) {
      return new Response(
        JSON.stringify({
          source: "Yahoo Finance • atualização programada",
          updatedAt: Date.now(),
          periods: { "1D": candles },
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    }
    throw new Error(`URL inesperada: ${url}`);
  });

  try {
    const result = await fetchReverseRsiCandles({
      asset: "MSTR",
      market: "STOCKS",
      timeframe: "1D",
    });

    assert.equal(env.calls.length, 1);
    assert.match(env.calls[0], /^\/data\/mstr\.json\?v=/);
    assert.ok(!env.calls.some((u) => /binance|workers\.dev/i.test(u)));
    assert.ok(result.closes.length > 0);
    assert.equal(typeof result.referencePrice, "number");
    assert.ok(Number.isFinite(result.referencePrice));
  } finally {
    env.restore();
  }
});

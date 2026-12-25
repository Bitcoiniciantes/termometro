import assert from "node:assert/strict";
import test from "node:test";
import {
  Viewport,
  mountChartEngine,
  formatChartPrice,
  hasCandleQuoteFlow,
  hasValidQuoteVolumeFlow,
  hasEligibleVolumeFlow,
  applyKlineQuoteVolume,
  parseCandles,
  computeQuoteVolumeMa20,
  computeVisibleVolumeScaleMax,
  formatCompactUsd,
  computeChartPanelLayout,
  resolveAxisBadges,
  VOLUME_PANEL_CONFIG,
} from "../lib/chart-engine.ts";
import { defaults, displayAsset, marketSymbols } from "../lib/config.ts";
import {
  buildCanonicalMarkerKey,
  createMarkersSyncController,
  isValidV2Drawing,
  CANONICAL_MARKER_KEY_REGEX,
} from "../lib/markers-sync.ts";

// Fixtures e stub em memória alinhados ao contrato V2 do Worker Cloudflare
// Referência: commit 97215a3 do repositório estudebitcoin (cloudflare/bitcoiniciantes-ia/src/index.js)
const BASE_TIME_MS = 1_735_689_600_000; // 2025-01-01T00:00:00.000Z em milissegundos
const HOUR_MS = 3_600_000;

function makeCandlesMs(count, startMs = BASE_TIME_MS) {
  const list = [];
  let price = 100_000;
  for (let i = 0; i < count; i += 1) {
    const open = price;
    const close = open + (i % 2 === 0 ? 250 : -180);
    const high = Math.max(open, close) + 120;
    const low = Math.min(open, close) - 110;
    list.push({
      time: startMs + i * HOUR_MS,
      open,
      high,
      low,
      close,
      volume: 10 + i,
    });
    price = close;
  }
  return list;
}

function createMemoryStorage() {
  const map = new Map();
  return {
    map,
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
  };
}

/**
 * Stub fiel ao Worker V2 (/api/public-markers — commit 97215a3 do estudebitcoin):
 * - Valida chave asset contra ^[a-zA-Z0-9:_.=^-]{3,120}$
 * - GET não escreve no KV e retorna rev: 0 quando vazio
 * - POST valida body <= 64 KB (413), schemaVersion === 2 (400), drawings array (400),
 *   limite de 100 desenhos (413), e cada item hline/ray com t1>0, t2>0, t1!==t2, price>0 (422)
 * - rev monotônico por chave
 */
function createWorkerV2Stub() {
  const kv = new Map();
  const calls = [];
  const MAX_DRAWINGS = 100;
  const MAX_BODY_BYTES = 64 * 1024;

  const isPrice = (v) => typeof v === "number" && Number.isFinite(v) && v > 0 && v < 1e15;
  const isTime = (v) => typeof v === "number" && Number.isFinite(v) && v > 0;

  function validateDrawing(item, idx) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return `obj ${idx}`;
    if (item.type === "hline") {
      if (!isPrice(item.price)) return `hline price ${idx}`;
      return null;
    }
    if (item.type === "ray") {
      if (!isTime(item.t1) || !isPrice(item.p1) || !isTime(item.t2) || !isPrice(item.p2) || item.t1 === item.t2) {
        return `ray anchors ${idx}`;
      }
      return null;
    }
    return `unknown type ${idx}`;
  }

  async function fetchStub(input, init = {}) {
    const url = new URL(String(input));
    const method = (init.method || "GET").toUpperCase();
    const asset = url.searchParams.get("asset") || "";
    calls.push({ method, asset, body: init.body });

    if (!CANONICAL_MARKER_KEY_REGEX.test(asset)) {
      return new Response(JSON.stringify({ error: "Ativo invalido." }), { status: 400 });
    }
    const key = `public-markers:${asset}`;

    if (method === "GET") {
      const stored = kv.get(key);
      if (!stored) {
        return new Response(
          JSON.stringify({ schemaVersion: 2, rev: 0, updatedAt: null, drawings: [] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify(stored), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (method !== "POST") {
      return new Response(JSON.stringify({ error: "Metodo nao permitido." }), { status: 405 });
    }

    const rawBody = typeof init.body === "string" ? init.body : "";
    if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) {
      return new Response(JSON.stringify({ error: "Payload muito grande." }), { status: 413 });
    }

    let body;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return new Response(JSON.stringify({ error: "Envie um JSON valido." }), { status: 400 });
    }

    if (!body || typeof body !== "object" || Array.isArray(body) || body.schemaVersion !== 2 || !Array.isArray(body.drawings)) {
      return new Response(JSON.stringify({ error: "Payload V2 invalido." }), { status: 400 });
    }

    if (body.drawings.length > MAX_DRAWINGS) {
      return new Response(JSON.stringify({ error: "Limite maximo de 100 desenhos excedido." }), { status: 413 });
    }

    for (let i = 0; i < body.drawings.length; i += 1) {
      const err = validateDrawing(body.drawings[i], i);
      if (err) {
        return new Response(JSON.stringify({ error: err }), { status: 422 });
      }
    }

    const prev = kv.get(key);
    const prevRev = prev && Number.isInteger(prev.rev) ? prev.rev : 0;
    const saved = {
      schemaVersion: 2,
      rev: prevRev + 1,
      updatedAt: new Date().toISOString(),
      drawings: body.drawings.map((d) => ({ ...d })),
    };
    kv.set(key, saved);
    return new Response(JSON.stringify(saved), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  return { kv, calls, fetchStub };
}

function createFakeCanvasPanel() {
  const listeners = new Map();
  const noop = () => {};
  const ctx = {
    setTransform: noop,
    clearRect: noop,
    beginPath: noop,
    moveTo: noop,
    lineTo: noop,
    stroke: noop,
    fillRect: noop,
    fillText: noop,
    rect: noop,
    clip: noop,
    save: noop,
    restore: noop,
    arc: noop,
    fill: noop,
    setLineDash: noop,
    measureText: (t) => ({ width: String(t).length * 7 }),
    globalAlpha: 1,
    font: "",
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    textAlign: "start",
    textBaseline: "alphabetic",
  };

  const canvas = {
    clientWidth: 800,
    clientHeight: 360,
    width: 800,
    height: 360,
    style: {},
    getContext: () => ctx,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 360 }),
    addEventListener(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(fn);
    },
    removeEventListener(name, fn) {
      listeners.get(name)?.delete(fn);
    },
    setAttribute: noop,
    removeAttribute: noop,
    setPointerCapture: noop,
    focus: noop,
  };

  const panel = {
    querySelector(selector) {
      if (selector === "canvas") return canvas;
      return null;
    },
  };

  return { panel, canvas, listeners };
}

test("Viewport: pan, zoom, now, replace preservando histórico e append em tick ao vivo", () => {
  const candles = makeCandlesMs(120);
  const vp = new Viewport("crypto", 900, candles, 300);

  assert.equal(vp.count, 80);
  assert.equal(vp.follow, true);
  assert.equal(vp.start, 40);
  assert.equal(vp.visible.length, 80);

  // Pan para o histórico desativa follow
  vp.pan(10);
  assert.equal(vp.start, 10);
  assert.equal(vp.follow, false);
  const anchorTime = vp.visible[0].time;

  // Replace com tick ao vivo (atualizando último candle) preserva âncora histórica
  const updated = [...candles];
  updated[updated.length - 1] = { ...updated[updated.length - 1], close: 105_000, high: 105_500 };
  vp.replace(updated);
  assert.equal(vp.follow, false);
  assert.equal(vp.visible[0].time, anchorTime);

  // Zoom reduzindo count mantém janela válida
  vp.zoom(40, 30, 0.5);
  assert.equal(vp.count, 40);
  assert.equal(vp.visible.length, 40);

  // now() retorna ao presente e limpa deslocamento
  vp.now();
  assert.equal(vp.follow, true);
  assert.equal(vp.start, vp.lastStart);

  // append() atualiza o último candle sem deslocar janela e inclui novo candle
  const last = updated[updated.length - 1];
  vp.append({ ...last, close: 106_000, high: 106_200 });
  assert.equal(vp.candles[vp.candles.length - 1].close, 106_000);

  const nextCandle = {
    time: last.time + HOUR_MS,
    open: 106_000,
    high: 106_800,
    low: 105_900,
    close: 106_500,
    volume: 200,
  };
  vp.append(nextCandle);
  assert.equal(vp.candles.length, 121);
  assert.equal(vp.follow, true);
  assert.equal(vp.visible.at(-1).time, nextCandle.time);
});

test("mountChartEngine: unidade em milissegundos, preservação no tick ao vivo e destroy() idempotente", () => {
  const { panel, listeners } = createFakeCanvasPanel();
  const candles = makeCandlesMs(60);
  let overlayCalls = 0;

  const engine = mountChartEngine(panel, {
    kind: "crypto",
    candles,
    currency: "USDT",
    overlay() {
      overlayCalls += 1;
    },
  });

  assert.ok(overlayCalls >= 1);
  assert.ok(listeners.get("pointerdown")?.size === 1);

  // Desenhos com t1 e t2 em milissegundos são aceitos; t1 === t2 é rejeitado
  engine.setDrawings([
    { id: "h1", type: "hline", price: 100_500 },
    { id: "r1", type: "ray", t1: BASE_TIME_MS + HOUR_MS, p1: 100_000, t2: BASE_TIME_MS + 5 * HOUR_MS, p2: 102_000 },
    { id: "r_bad", type: "ray", t1: BASE_TIME_MS, p1: 100_000, t2: BASE_TIME_MS, p2: 101_000 },
  ]);
  const saved = engine.getDrawings();
  assert.equal(saved.length, 2);
  assert.equal(saved[1].t1, BASE_TIME_MS + HOUR_MS);
  assert.equal(saved[1].t2, BASE_TIME_MS + 5 * HOUR_MS);

  // Escala manual preservada em update(..., false) de tick ao vivo
  engine.setScale("manual");
  assert.equal(engine.getScale(), "manual");
  engine.update({ candles: [...candles], currency: "USDT" }, false);
  assert.equal(engine.getScale(), "manual");

  // Reset em troca de ativo/período volta para auto
  engine.update({ candles: [...candles], currency: "USDT" }, true);
  assert.equal(engine.getScale(), "auto");

  // destroy() estritamente idempotente (StrictMode safe)
  engine.destroy();
  engine.destroy();
  assert.equal(listeners.get("pointerdown")?.size ?? 0, 0);
  assert.equal(listeners.get("wheel")?.size ?? 0, 0);

  // formatChartPrice funciona sem DOM
  assert.match(formatChartPrice(95123.45, "USDT"), /95\.123,45/);
});

test("chaves canônicas termometro:markers:<ATIVO> para ativos do Termômetro e fail-closed fora da regex", async () => {
  const expected = [
    ["BTC", "termometro:markers:BTC"],
    ["ETH", "termometro:markers:ETH"],
    ["LINK", "termometro:markers:LINK"],
    ["AVAX", "termometro:markers:AVAX"],
    ["PAXG", "termometro:markers:PAXG"],
    ["MSTR", "termometro:markers:MSTR"],
    ["PRATA", "termometro:markers:PRATA"],
    ["COBRE", "termometro:markers:COBRE"],
    ["URANIO", "termometro:markers:URANIO"],
    ["URÂNIO", "termometro:markers:URANIO"],
    ["BTC/USDT", "termometro:markers:BTCUSDT"],
    ["SI=F", "termometro:markers:SI=F"],
    ["^BVSP", "termometro:markers:^BVSP"],
  ];

  for (const [input, out] of expected) {
    assert.equal(buildCanonicalMarkerKey(input), out);
    assert.match(out, CANONICAL_MARKER_KEY_REGEX);
  }

  for (const asset of defaults) {
    const key = buildCanonicalMarkerKey(asset);
    assert.ok(key && CANONICAL_MARKER_KEY_REGEX.test(key), `default ${asset} deve gerar chave válida`);
    const displayKey = buildCanonicalMarkerKey(displayAsset(asset));
    assert.ok(displayKey && CANONICAL_MARKER_KEY_REGEX.test(displayKey), `display ${asset} deve gerar chave válida`);
  }
  for (const symbol of Object.values(marketSymbols)) {
    const key = buildCanonicalMarkerKey(symbol);
    assert.ok(key && CANONICAL_MARKER_KEY_REGEX.test(key), `marketSymbol ${symbol} deve gerar chave válida`);
  }

  // Fail-closed para símbolos fora da regex
  for (const invalid of ["", "   ", "BTC?x=1", "BTC$INVALIDO", "A".repeat(120)]) {
    assert.equal(buildCanonicalMarkerKey(invalid), null);
  }

  // Fail-closed mantém localStorage funcionando sem disparar fetch remoto
  const stub = createWorkerV2Stub();
  const storage = createMemoryStorage();
  const controller = createMarkersSyncController({ fetchImpl: stub.fetchStub, storage });
  const badSymbol = "BTC?malicioso=1";
  const drawing = { id: "h1", type: "hline", price: 50_000 };

  await controller.push(badSymbol, [drawing]);
  assert.equal(stub.calls.length, 0);
  assert.equal(controller.getStatus(badSymbol), "disabled");
  assert.deepEqual(controller.loadLocal(badSymbol), [drawing]);
  controller.destroy();
});

test("stub Worker V2 valida limites 400/413/422 e GET sem escrita", async () => {
  const stub = createWorkerV2Stub();
  const url = "https://bitcoiniciantes-ia.bitcoiniciantes.workers.dev/api/public-markers?asset=termometro:markers:BTC";

  // GET vazio retorna rev 0 e não grava no KV
  const emptyRes = await stub.fetchStub(url, { method: "GET" });
  assert.equal(emptyRes.status, 200);
  const emptyBody = await emptyRes.json();
  assert.deepEqual(emptyBody, { schemaVersion: 2, rev: 0, updatedAt: null, drawings: [] });
  assert.equal(stub.kv.size, 0);

  // schemaVersion != 2 -> 400
  const badSchema = await stub.fetchStub(url, {
    method: "POST",
    body: JSON.stringify({ schemaVersion: 1, drawings: [] }),
  });
  assert.equal(badSchema.status, 400);

  // > 100 desenhos -> 413
  const tooMany = Array.from({ length: 101 }, (_, i) => ({ id: `h${i}`, type: "hline", price: 100 + i }));
  const overLimit = await stub.fetchStub(url, {
    method: "POST",
    body: JSON.stringify({ schemaVersion: 2, drawings: tooMany }),
  });
  assert.equal(overLimit.status, 413);

  // body > 64 KB -> 413
  const hugeBody = JSON.stringify({ schemaVersion: 2, drawings: [{ id: "x".repeat(70_000), type: "hline", price: 100 }] });
  const overSize = await stub.fetchStub(url, { method: "POST", body: hugeBody });
  assert.equal(overSize.status, 413);

  // ray com t1 === t2 -> 422
  const badRay = await stub.fetchStub(url, {
    method: "POST",
    body: JSON.stringify({
      schemaVersion: 2,
      drawings: [{ type: "ray", t1: BASE_TIME_MS, p1: 100, t2: BASE_TIME_MS, p2: 110 }],
    }),
  });
  assert.equal(badRay.status, 422);
  assert.equal(isValidV2Drawing({ type: "ray", t1: BASE_TIME_MS, p1: 100, t2: BASE_TIME_MS, p2: 110 }), false);
});

test("round-trip V2 + coalescência de POSTs em voo + recuperação após erro no 1º POST", async () => {
  const stub = createWorkerV2Stub();
  const storageA = createMemoryStorage();
  const storageB = createMemoryStorage();

  // Simula 1º POST lento que falha (rede), enquanto 2º e 3º POSTs entram em voo e coalescem
  let postAttempt = 0;
  let releaseFirstPost;
  const firstPostGate = new Promise((resolve) => {
    releaseFirstPost = resolve;
  });

  const flakyFetch = async (input, init = {}) => {
    if ((init.method || "GET").toUpperCase() === "POST") {
      postAttempt += 1;
      if (postAttempt === 1) {
        await firstPostGate;
        throw new Error("simulated network failure on first POST");
      }
    }
    return stub.fetchStub(input, init);
  };

  const writer = createMarkersSyncController({ fetchImpl: flakyFetch, storage: storageA });
  const d1 = [{ id: "h1", type: "hline", price: 90_000 }];
  const d2 = [{ id: "h1", type: "hline", price: 91_000 }];
  const d3 = [
    { id: "h1", type: "hline", price: 92_000 },
    { id: "r1", type: "ray", t1: BASE_TIME_MS, p1: 90_000, t2: BASE_TIME_MS + HOUR_MS * 4, p2: 95_000 },
  ];

  const p1 = writer.push("BTC", d1);
  const p2 = writer.push("BTC", d2);
  const p3 = writer.push("BTC", d3);
  assert.equal(p1, p2);
  assert.equal(p2, p3);

  releaseFirstPost();
  await p1;

  // Apenas 2 POSTs executados: 1º falhou, 2º e 3º coalesceram no último snapshot (d3)
  assert.equal(postAttempt, 2);
  assert.equal(writer.getRev("BTC"), 1);
  assert.equal(writer.getStatus("BTC"), "ready");

  // Outro cliente lê via GET e recebe exatamente d3 com rev 1
  const remoteReceived = [];
  const reader = createMarkersSyncController({
    fetchImpl: stub.fetchStub,
    storage: storageB,
    onRemoteDrawings(asset, drawings, rev) {
      remoteReceived.push({ asset, drawings, rev });
    },
  });
  const pulled = await reader.pull("BTC");
  assert.equal(pulled?.length, 2);
  assert.equal(pulled?.[0].price, 92_000);
  assert.equal(pulled?.[1].t2, BASE_TIME_MS + HOUR_MS * 4);
  assert.equal(remoteReceived.length, 1);
  assert.equal(remoteReceived[0].rev, 1);

  writer.destroy();
  reader.destroy();
});

test("guard defensivo: HTTP 200 inválido desliga sync na sessão sem apagar localStorage; HTTP 500 é transitório", async () => {
  const localSeed = [{ id: "local1", type: "hline", price: 88_000 }];

  // 1) GET 200 sem schemaVersion
  {
    const storage = createMemoryStorage();
    let postCount = 0;
    const ctrl = createMarkersSyncController({
      storage,
      fetchImpl: async (_url, init) => {
        if (init?.method === "POST") postCount += 1;
        return new Response(JSON.stringify({ drawings: [] }), { status: 200 });
      },
    });
    ctrl.saveLocal("BTC", localSeed);
    await ctrl.pull("BTC");
    assert.equal(ctrl.getStatus("BTC"), "unavailable");
    assert.deepEqual(ctrl.loadLocal("BTC"), localSeed);
    await ctrl.push("BTC", localSeed);
    assert.equal(postCount, 0);
    ctrl.destroy();
  }

  // 2) GET 200 com schemaVersion: 1
  {
    const storage = createMemoryStorage();
    let postCount = 0;
    const ctrl = createMarkersSyncController({
      storage,
      fetchImpl: async (_url, init) => {
        if (init?.method === "POST") postCount += 1;
        return new Response(JSON.stringify({ schemaVersion: 1, rev: 2, drawings: [] }), { status: 200 });
      },
    });
    ctrl.saveLocal("ETH", localSeed);
    await ctrl.pull("ETH");
    assert.equal(ctrl.getStatus("ETH"), "unavailable");
    assert.deepEqual(ctrl.loadLocal("ETH"), localSeed);
    await ctrl.push("ETH", localSeed);
    assert.equal(postCount, 0);
    ctrl.destroy();
  }

  // 3) GET 200 com HTML / não-JSON
  {
    const storage = createMemoryStorage();
    let postCount = 0;
    const ctrl = createMarkersSyncController({
      storage,
      fetchImpl: async (_url, init) => {
        if (init?.method === "POST") postCount += 1;
        return new Response("<html><body>Cloudflare Challenge</body></html>", { status: 200 });
      },
    });
    ctrl.saveLocal("LINK", localSeed);
    await ctrl.pull("LINK");
    assert.equal(ctrl.getStatus("LINK"), "unavailable");
    assert.deepEqual(ctrl.loadLocal("LINK"), localSeed);
    await ctrl.push("LINK", localSeed);
    assert.equal(postCount, 0);
    ctrl.destroy();
  }

  // 4) POST 200 sem rev inteiro desliga sync da sessão sem apagar localStorage
  {
    const storage = createMemoryStorage();
    let postCount = 0;
    const ctrl = createMarkersSyncController({
      storage,
      fetchImpl: async (_url, init) => {
        if (init?.method === "POST") postCount += 1;
        return new Response(JSON.stringify({ schemaVersion: 2, rev: "bad", drawings: localSeed }), { status: 200 });
      },
    });
    await ctrl.push("AVAX", localSeed);
    assert.equal(postCount, 1);
    assert.equal(ctrl.getStatus("AVAX"), "unavailable");
    assert.deepEqual(ctrl.loadLocal("AVAX"), localSeed);
    await ctrl.push("AVAX", localSeed);
    assert.equal(postCount, 1);
    ctrl.destroy();
  }

  // 5) Erro HTTP 500 transitório no GET NÃO desliga sync e NÃO apaga localStorage
  {
    const stub = createWorkerV2Stub();
    const storage = createMemoryStorage();
    let failNextGet = true;
    const ctrl = createMarkersSyncController({
      storage,
      fetchImpl: async (url, init) => {
        if ((init?.method || "GET") === "GET" && failNextGet) {
          failNextGet = false;
          return new Response(JSON.stringify({ error: "Internal Server Error" }), { status: 500 });
        }
        return stub.fetchStub(url, init);
      },
    });
    ctrl.saveLocal("PAXG", localSeed);
    await ctrl.pull("PAXG");
    assert.equal(ctrl.getStatus("PAXG"), "ready");
    assert.deepEqual(ctrl.loadLocal("PAXG"), localSeed);

    // Sync continua operacional após o 500 transitório
    await ctrl.push("PAXG", localSeed);
    assert.equal(ctrl.getRev("PAXG"), 1);
    assert.equal(ctrl.getStatus("PAXG"), "ready");
    ctrl.destroy();
  }
});

test("mountChartEngine: update(..., true) reseta lastStatsKey e reemite onWindowStats mesmo com chave idêntica", () => {
  const { panel } = createFakeCanvasPanel();
  const candles = makeCandlesMs(30);
  const statsCalls = [];

  const engine = mountChartEngine(panel, {
    kind: "crypto",
    candles,
    currency: "USDT",
    onWindowStats(stats, currency) {
      statsCalls.push({ stats, currency });
    },
  });

  assert.equal(statsCalls.length, 1);

  // Sem reset (reset = false) e mesma série: deduplica e não reemite
  engine.update({ candles, currency: "USDT" }, false);
  assert.equal(statsCalls.length, 1);

  // Com reset (reset = true, ex: troca de ativo/período): limpa lastStatsKey e reemite
  engine.update({ candles, currency: "USDT" }, true);
  assert.equal(statsCalls.length, 2);
  assert.equal(statsCalls[1].currency, "USDT");
  assert.ok(statsCalls[1].stats?.extremes);

  engine.destroy();
});

test("Vol C/V: layout isola painel de preço, zera quando inativo e preserva proporções desktop/mobile", () => {
  const inactive = computeChartPanelLayout(600, 1200, false);
  assert.equal(inactive.volumeHeight, 0);
  assert.equal(inactive.volumeGap, 0);
  assert.equal(inactive.priceBottom, inactive.xAxisTop);

  const desktop = computeChartPanelLayout(600, 1200, true);
  assert.ok(desktop.volumeHeight >= 64);
  assert.equal(desktop.volumeGap, 8);
  assert.equal(desktop.priceBottom + desktop.volumeGap, desktop.volumeTop);
  assert.equal(desktop.volumeBottom, desktop.xAxisTop);

  const mobileLandscape = computeChartPanelLayout(280, 640, true);
  assert.ok(mobileLandscape.volumeHeight >= 44);
  assert.ok(mobileLandscape.priceHeight >= 80);
  assert.equal(mobileLandscape.priceBottom + mobileLandscape.volumeGap, mobileLandscape.volumeTop);
});

test("Vol C/V: ingestão kline, preservação em atualização parcial e MA20 dos 20 anteriores sem NaN", () => {
  const base = makeCandlesMs(25);
  assert.equal(hasValidQuoteVolumeFlow(base), false);

  const klineUpdated = applyKlineQuoteVolume(base[0], "1000.5", "650.25");
  assert.equal(klineUpdated.quoteVolume, 1000.5);
  assert.equal(klineUpdated.buyQuoteVolume, 650.25);
  assert.equal(klineUpdated.sellQuoteVolume, 350.25);

  const clampedBuy = applyKlineQuoteVolume(base[0], "500", "900");
  assert.equal(clampedBuy.buyQuoteVolume, 500);
  assert.equal(clampedBuy.sellQuoteVolume, 0);

  const invalidKline = applyKlineQuoteVolume(base[0], "0", "0");
  assert.equal(invalidKline.quoteVolume, undefined);

  const flowCandle = applyKlineQuoteVolume(base[0], "70000", "50000");
  assert.equal(flowCandle.quoteVolume, 70_000);
  assert.equal(flowCandle.buyQuoteVolume, 50_000);
  assert.equal(flowCandle.sellQuoteVolume, 20_000);

  // Viewport.append preserva quoteVolume/buy/sell em atualização parcial de preço (tick @ticker)
  const vp = new Viewport("crypto", 800, [flowCandle]);
  vp.append({ ...base[0], close: 100_500, high: 100_600 });
  assert.equal(vp.candles[0].close, 100_500);
  assert.equal(vp.candles[0].quoteVolume, 70_000);
  assert.equal(vp.candles[0].buyQuoteVolume, 50_000);
  assert.equal(vp.candles[0].sellQuoteVolume, 20_000);

  // MA20: média dos 20 anteriores (exclui o próprio candle); null até haver 20 válidos
  const withVol = base.map((c, idx) => ({
    ...c,
    quoteVolume: (idx + 1) * 1_000_000,
    buyQuoteVolume: (idx + 1) * 600_000,
    sellQuoteVolume: (idx + 1) * 400_000,
  }));
  assert.equal(hasValidQuoteVolumeFlow(withVol), true);
  const ma20 = computeQuoteVolumeMa20(withVol);
  assert.equal(ma20[0], null);
  assert.equal(ma20[19], null);
  assert.equal(ma20[20], 10_500_000); // média de idx 0..19, sem o atual (21M)
  assert.equal(ma20[24], 14_500_000); // média de idx 4..23, sem o atual (25M)
  assert.ok(ma20.slice(20).every((v) => typeof v === "number" && Number.isFinite(v)));

  // Buraco na janela anterior → menos de 20 válidos → null
  const withGap = withVol.map((c, idx) => (idx === 23 ? { ...c, quoteVolume: undefined, buyQuoteVolume: undefined, sellQuoteVolume: undefined } : c));
  assert.equal(computeQuoteVolumeMa20(withGap)[24], null);
  assert.equal(computeQuoteVolumeMa20(withGap)[20], 10_500_000);

  assert.equal(formatCompactUsd(115_490_000_000), "$115,49B");
  assert.equal(formatCompactUsd(70_110_000_000), "$70,11B");
  assert.equal(formatCompactUsd(12_500_000), "$12,50M");
});

test("Vol C/V: elegibilidade exige >=90% de cobertura e fluxo C/V consistente", () => {
  const valid = { quoteVolume: 1000, buyQuoteVolume: 600, sellQuoteVolume: 400 };
  assert.equal(hasCandleQuoteFlow({ ...valid }), true);
  assert.equal(hasCandleQuoteFlow({ quoteVolume: 1000, buyQuoteVolume: 1100, sellQuoteVolume: 0 }), false);
  assert.equal(hasCandleQuoteFlow({ quoteVolume: 1000, buyQuoteVolume: 600, sellQuoteVolume: 300 }), false);
  assert.equal(hasCandleQuoteFlow({ quoteVolume: 1000, buyQuoteVolume: 600, sellQuoteVolume: 405 }), true); // dentro de 1%

  const series = (missing) =>
    Array.from({ length: 25 }, (_, idx) =>
      idx < missing ? {} : { quoteVolume: 1000, buyQuoteVolume: 600, sellQuoteVolume: 400 },
    );
  assert.equal(hasValidQuoteVolumeFlow(series(0)), true);
  assert.equal(hasValidQuoteVolumeFlow(series(2)), true); // 23/25 = 92%
  assert.equal(hasValidQuoteVolumeFlow(series(3)), false); // 22/25 = 88%
  assert.equal(hasValidQuoteVolumeFlow([]), false);
});

test("Vol C/V: parseCandles lê quote (campo 7) e taker-buy quote (campo 10) da Binance", () => {
  const rows = Array.from({ length: 60 }, (_, idx) => [
    BASE_TIME_MS + idx * HOUR_MS,
    "100000",
    "101000",
    "99000",
    "100500",
    "12.5",
    BASE_TIME_MS + idx * HOUR_MS + HOUR_MS - 1,
    String((idx + 1) * 1000),
    "42",
    String((idx + 1) * 0.006),
    String((idx + 1) * 600),
    "0",
  ]);
  rows[1][10] = "999999"; // taker-buy acima do quote → clamp em buy=quote, sell=0
  const candles = parseCandles(rows);
  assert.equal(candles.length, 60);
  assert.equal(candles[0].quoteVolume, 1000);
  assert.equal(candles[0].buyQuoteVolume, 600);
  assert.equal(candles[0].sellQuoteVolume, 400);
  assert.equal(candles[0].takerBuyVolume, 0.006);
  assert.equal(candles[1].buyQuoteVolume, 2000);
  assert.equal(candles[1].sellQuoteVolume, 0);
});

test("Vol C/V: escala usa só a maior barra visível com 8% de respiro", () => {
  const candles = [
    { quoteVolume: 500, buyQuoteVolume: 300, sellQuoteVolume: 200 },
    { quoteVolume: 1000, buyQuoteVolume: 600, sellQuoteVolume: 400 },
    {},
  ];
  assert.equal(computeVisibleVolumeScaleMax(candles), 1080);
  assert.equal(computeVisibleVolumeScaleMax([{}]), 0);
});

test("Vol C/V: overlay e coordenadas de preço permanecem isolados ao alternar subpainel", () => {
  const { panel } = createFakeCanvasPanel();
  const candles = makeCandlesMs(30).map((c, i) => ({
    ...c,
    quoteVolume: 50_000_000 + i * 1_000_000,
    buyQuoteVolume: i % 2 === 0 ? 35_000_000 : 15_000_000,
    sellQuoteVolume: i % 2 === 0 ? 15_000_000 + i * 1_000_000 : 35_000_000 + i * 1_000_000,
  }));

  const overlayBottoms = [];
  const engine = mountChartEngine(panel, {
    kind: "crypto",
    candles,
    currency: "USDT",
    showVolumeSubpanel: false,
    overlay(ctx) {
      overlayBottoms.push(ctx.bottom);
    },
  });

  // Inativo: bottom = 360 - 30 = 330
  assert.equal(overlayBottoms.at(-1), 330);

  // Ativo: bottom reduzido para acomodar o subpainel de volume
  engine.update({ candles, currency: "USDT", showVolumeSubpanel: true }, false);
  const activeBottom = overlayBottoms.at(-1);
  assert.ok(activeBottom < 330 && activeBottom > 200);

  // Sem dados de taker quote volume: mesmo com showVolumeSubpanel = true, não reserva espaço
  const noFlowCandles = makeCandlesMs(30);
  engine.update({ candles: noFlowCandles, currency: "USD", showVolumeSubpanel: true }, true);
  assert.equal(overlayBottoms.at(-1), 330);

  engine.destroy();
});

test("Vol C/V: MA20 ignora candle sem fluxo consistente (volume financeiro zero)", () => {
  const period = VOLUME_PANEL_CONFIG.maPeriod;
  const valid = makeCandlesMs(25).map((c, idx) => ({
    ...c,
    quoteVolume: (idx + 1) * 1_000_000,
    buyQuoteVolume: (idx + 1) * 600_000,
    sellQuoteVolume: (idx + 1) * 400_000,
  }));
  // Candle zerado na primeira posição: janela 0..19 o inclui; a janela 1..20 já não inclui.
  const zeroAtFirst = valid.map((c, idx) =>
    idx === 0 ? { ...c, quoteVolume: 0, buyQuoteVolume: 0, sellQuoteVolume: 0 } : c,
  );
  const ma = computeQuoteVolumeMa20(zeroAtFirst);
  assert.equal(ma[period - 1], null);
  assert.equal(ma[period], null); // janela 0..19 contém o zerado
  assert.equal(ma[period + 1], 11_500_000); // janela 1..20 sem o zerado (média de 2..21 milhões)
});

test("Vol C/V: elegibilidade única sanitiza candles antes da cobertura (UI e motor iguais)", () => {
  const valid = makeCandlesMs(25).map((c) => ({
    ...c,
    quoteVolume: 1000,
    buyQuoteVolume: 600,
    sellQuoteVolume: 400,
  }));
  // 25 válidos + 3 com OHLC inválido: 89,28% bruto reprova; após sanitizar, 100% aprova.
  const broken = [0, 5, 10].map((idx) => ({
    time: valid[idx].time,
    open: Number.NaN,
    high: Number.NaN,
    low: Number.NaN,
    close: Number.NaN,
    volume: 1,
  }));
  const raw = [...valid, ...broken];

  assert.equal(hasValidQuoteVolumeFlow(raw), false);
  assert.equal(hasEligibleVolumeFlow(raw), true);

  const { panel } = createFakeCanvasPanel();
  const overlayBottoms = [];
  const engine = mountChartEngine(panel, {
    kind: "crypto",
    candles: raw,
    currency: "USDT",
    showVolumeSubpanel: true,
    overlay(ctx) {
      overlayBottoms.push(ctx.bottom);
    },
  });
  // Motor decide pela mesma regra: painel reservado mesmo com candles inválidos na entrada.
  assert.ok(overlayBottoms.at(-1) < 330);
  engine.destroy();
});

test("Vol C/V: arrasto vertical sobre barras/eixo do volume não altera escala manual de preço", () => {
  const { panel, listeners } = createFakeCanvasPanel();
  const candles = makeCandlesMs(30).map((c, i) => ({
    ...c,
    quoteVolume: 50_000_000 + i * 1_000_000,
    buyQuoteVolume: 35_000_000,
    sellQuoteVolume: 15_000_000 + i * 1_000_000,
  }));
  const ranges = [];
  const engine = mountChartEngine(panel, {
    kind: "crypto",
    candles,
    currency: "USDT",
    showVolumeSubpanel: true,
    overlay(ctx) {
      ranges.push([ctx.low, ctx.high]);
    },
  });
  const dispatch = (name, event) => {
    for (const fn of listeners.get(name) ?? []) fn(event);
  };
  const drag = (fromY, toY, x = 300) => {
    const base = { pointerId: 1, pointerType: "mouse", button: 0, clientX: x };
    dispatch("pointerdown", { ...base, clientY: fromY });
    dispatch("pointermove", { ...base, clientY: toY });
    dispatch("pointerup", { ...base, clientY: toY });
  };

  // Canvas 800x360 com volume ativo: painel de preço termina em y=253; volume vai até 330.
  engine.setScale("manual");
  const [lowBefore, highBefore] = ranges.at(-1);

  drag(300, 270); // sobre as barras
  assert.deepEqual(ranges.at(-1), [lowBefore, highBefore]);

  drag(300, 270, 760); // sobre o eixo direito do volume
  assert.deepEqual(ranges.at(-1), [lowBefore, highBefore]);

  drag(120, 100); // controle: mesma diagonal na área de preço muda o range
  assert.notDeepEqual(ranges.at(-1), [lowBefore, highBefore]);
  assert.equal(engine.getScale(), "manual");

  engine.destroy();
});

test("mobile landscape: subpainel de volume compacto libera mais área vertical para candles", () => {
  const normal = computeChartPanelLayout(320, 844, true);
  const normalExplicit = computeChartPanelLayout(320, 844, true, false);
  const landscape = computeChartPanelLayout(320, 844, true, true);

  assert.deepEqual(normalExplicit, normal);
  assert.ok(landscape.priceHeight > normal.priceHeight);
  assert.ok(landscape.volumeHeight < normal.volumeHeight);
  assert.ok(landscape.volumeHeight >= VOLUME_PANEL_CONFIG.minHeightCompactLandscape);
  assert.ok(landscape.volumeHeight <= VOLUME_PANEL_CONFIG.maxHeightCompactLandscape);
  assert.ok(landscape.priceHeight >= VOLUME_PANEL_CONFIG.minPriceHeight);
  assert.equal(landscape.volumeGap, VOLUME_PANEL_CONFIG.gapCompactLandscape);
  assert.equal(landscape.xAxisTop, 320 - VOLUME_PANEL_CONFIG.axisHeightCompactLandscape);
  assert.equal(landscape.priceBottom + landscape.volumeGap, landscape.volumeTop);
  assert.equal(landscape.volumeBottom, landscape.xAxisTop);
});

test("resolveAxisBadges: evita colisão entre R, S e preço atual no topo, meio e base", () => {
  const badges = (py1, py2, py3) => [
    { py: py1, text: "R 100,00", bg: "#ff5b67" },
    { py: py2, text: "99,50", bg: "#4aa8ff" },
    { py: py3, text: "S 99,00", bg: "#2ee8c2" },
  ];

  // Topo (colados em py=2, 4, 6) com espaçamento de landscape (24px)
  const top = resolveAxisBadges(badges(2, 4, 6), 11, 220, 24);
  assert.ok(top[0].drawY >= 11);
  assert.ok(top[1].drawY - top[0].drawY >= 24);
  assert.ok(top[2].drawY - top[1].drawY >= 24);
  assert.ok(top[2].drawY <= 220);

  // Meio (sobrepostos em py=100) com espaçamento padrão (18px)
  const mid = resolveAxisBadges(badges(100, 100, 100), 9, 220, 18);
  assert.ok(mid[1].drawY - mid[0].drawY >= 18);
  assert.ok(mid[2].drawY - mid[1].drawY >= 18);

  // Base (colados em py=216, 218, 220) com espaçamento de landscape (24px)
  const bot = resolveAxisBadges(badges(216, 218, 220), 11, 220, 24);
  assert.ok(bot[0].drawY >= 11);
  assert.ok(bot[1].drawY - bot[0].drawY >= 24);
  assert.ok(bot[2].drawY - bot[1].drawY >= 24);
  assert.ok(bot[2].drawY <= 220);
});

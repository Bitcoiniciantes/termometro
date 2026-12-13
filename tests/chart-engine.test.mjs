import assert from "node:assert/strict";
import test from "node:test";
import { Viewport, mountChartEngine, formatChartPrice } from "../lib/chart-engine.ts";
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

"use client";
// app/BtcBrakeRadar.tsx — RADAR DE FREIO DA QUEDA (Caça-Fundos).
//
// Radar clonado da implementação final do Preditivo 2.0 (app/BtcBrakeRadar.tsx):
// AQUISIÇÃO DE CANDLES (lib/brake-radar.ts) INVARIÁVEL — candles públicos da
// Binance spot (1h + 15m), a cada 60s, nenhum endpoint novo nem ordem executada.
// Diferencial: modo RÁPIDO (Caça-Fundos) com gatilho 5M implementado em
// lib/brake-radar.ts (calcFastTrigger/calcFastStop/calcFastRR).
// Não repete CVD, funding, OI, RSI, order book nem métricas de microestrutura.

import { useEffect, useMemo, useState } from "react";
import {
  analyzeBrakeRadar,
  brakeRadarOptionsForMode,
  calcFastRR,
  calcFastStop,
  calcFastTrigger,
  emaLast,
  fetchBrakeDailyReference,
  fetchBrakeKlines,
  formatPreservedMinutes,
  readBrakeDailyReferenceStorage,
  resolveOperationalVerdict,
  resolveSetupMapState,
  writeBrakeDailyReferenceStorage,
  BRAKE_FAST_MIN_BRAKE_PCT,
  BRAKE_FAST_PRESERVED_REFERENCE_MIN,
  BRAKE_FAST_STOP_LOOKBACK_5M,
  BRAKE_FAST_STOP_MAX_PCT,
  BRAKE_MIN_BRAKE_PCT,
  BRAKE_PRESERVED_REFERENCE_MIN,
  type BrakeDailyReference,
  type BrakeKlinesSnapshot,
  type BrakeRadarReading,
} from "../lib/brake-radar";
import { RadarMiniChart } from "./RadarMiniChart";

const REFRESH_MS = 60_000;

type Props = {
  asset?: { symbol: string; name: string; ticker: string };
  /** Cotação spot ao vivo (informativa; não entra nos cálculos). */
  currentPrice?: number | null;
  /** Variação percentual em 24h já disponível no contexto. */
  dailyChangePct?: number | null;
  /** Estado da cotação spot para as mensagens de carregamento/falha. */
  quoteState?: "loading" | "ready" | "failed" | "stale";
  quoteUpdatedAt?: number | null;
  /** Estado do snapshot de candles para o minigráfico. */
  chartState?: "loading" | "ready" | "failed" | "stale";
  /** Snapshot compartilhado com o Radar de Reversão. */
  snapshot?: BrakeKlinesSnapshot | null;
  /** Relógio compartilhado com o wrapper de abas. */
  now?: number;
  mode?: "fast" | "conservative";
};


function fmtPct(value: number | null, signed = false): string {
  if (value === null || !Number.isFinite(value)) return "—";
  // Arredonda antes de decidir o sinal: −0,04% deve aparecer como 0,0%, não −0,0%.
  const rounded = Math.round(value * 10) / 10;
  const absolute = Math.abs(rounded).toLocaleString("pt-BR", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  const sign = rounded < 0 ? "−" : signed && rounded > 0 ? "+" : "";
  return `${sign}${absolute}%`;
}

function fmtPrice(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  // Mínimo de duas casas; ativos de preço baixo ganham casas extras para não
  // perder a ordem de grandeza (ex.: 0,00421). Nunca arredonda 9,24 para 9.
  const magnitude = Math.floor(Math.log10(Math.abs(value) || 1));
  const digits = Math.max(2, Math.min(8, 2 - magnitude));
  return `$${value.toLocaleString("pt-BR", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

function fmtCurrentPrice(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return value.toLocaleString("pt-BR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function fmt24hChange(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  const rounded = Math.round(value * 100) / 100;
  return `${rounded > 0 ? "+" : ""}${rounded.toLocaleString("pt-BR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}%`;
}

function fmtTime(value: number | null): string {
  if (!value) return "—";
  return new Date(value).toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function fmtRefDate(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "";
  return new Date(value).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
}

function clampPct(value: number | null): number {
  if (value === null || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

function fmtRecoveryPct(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  if (value > 100) return ">100% (acima do topo da queda)";
  return fmtPct(value);
}

function fmtRecoveryHeadline(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  if (value > 100) return ">100%";
  return fmtPct(value);
}

type BarView = {
  label: string;
  value: number;
  display: string;
  mark: number | null;
  markTitle: string;
  track: boolean;
};

// A barra única representa a métrica do estado atual: freio durante a queda,
// retração durante repique/reação. Sem métrica válida, nenhuma barra é desenhada
// (e nenhum percentual falso é inventado).
function barView(reading: BrakeRadarReading, brakeMinPct: number): BarView {
  if (reading.barMetric === "recovery") {
    return {
      label: "RECUPERAÇÃO DA AMPLITUDE (%)",
      value: clampPct(reading.retracementPct),
      display: fmtRecoveryPct(reading.retracementPct),
      mark: 20,
      markTitle: "Referência de 20% da amplitude",
      track: true,
    };
  }
  if (reading.barMetric === "brake") {
    return {
      label: "FREIO DA QUEDA (%)",
      value: clampPct(reading.brakePct),
      display: fmtPct(reading.brakePct),
      mark: brakeMinPct,
      markTitle: `Mínimo de ${brakeMinPct}% para sinal de reação`,
      track: true,
    };
  }
  return {
    label: "FREIO NÃO APLICÁVEL",
    value: 0,
    display: "",
    mark: null,
    markTitle: "",
    track: false,
  };
}

function returnTone(value: number | null): string {
  if (value === null) return "brMuted";
  const rounded = Math.round(value * 10) / 10;
  if (rounded < 0) return "brNegative";
  if (rounded > 0) return "brPositive";
  return "brMuted";
}

function preservedTone(reading: BrakeRadarReading): string {
  if (!reading.hasDrop || reading.preservedMinutes === null) return "brMuted";
  if (reading.preservedMinutes >= BRAKE_PRESERVED_REFERENCE_MIN) return "brPositive";
  if (reading.preservedMinutes >= 30) return "brCaution";
  return "brNegative";
}

function changeTone(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "brMuted";
  if (value > 0) return "brPositive";
  if (value < 0) return "brNegative";
  return "brMuted";
}

export function BtcBrakeRadar({
  asset = { symbol: "BTCUSDT", name: "Bitcoin", ticker: "BTC" },
  currentPrice,
  dailyChangePct,
  quoteState = "loading",
  quoteUpdatedAt = null,
  chartState = "loading",
  snapshot: externalSnapshot,
  now: externalNow,
  mode,
}: Props) {
  const modeFinal = mode ?? "conservative";
  const [internalSnapshot, setInternalSnapshot] = useState<BrakeKlinesSnapshot | null>(null);
  const [internalNow, setInternalNow] = useState(0);
  // `undefined` = uso autônomo; `null` = wrapper ainda sem dados.
  const shared = externalSnapshot !== undefined;
  const snapshot = shared ? externalSnapshot : internalSnapshot;
  const now = externalNow ?? internalNow;

  const validLivePrice = currentPrice !== null && currentPrice !== undefined && Number.isFinite(currentPrice) && currentPrice > 0
    ? currentPrice
    : null;
  const validDailyChange = dailyChangePct !== undefined && dailyChangePct !== null && Number.isFinite(dailyChangePct)
    ? dailyChangePct
    : null;
  const quoteView = quoteState === "loading" && validLivePrice === null
    ? "loading"
    : quoteState === "failed" && validLivePrice === null
      ? "failed"
      : quoteState === "stale" && validLivePrice !== null
        ? "stale"
        : "ready";

  useEffect(() => {
    if (shared) return;
    const timer = window.setInterval(() => setInternalNow(Date.now()), 1000);
    setInternalNow(Date.now());
    return () => window.clearInterval(timer);
  }, [shared]);

  useEffect(() => {
    if (shared) return;
    let active = true;
    let running = false;
    const controller = new AbortController();

    const load = async () => {
      if (running) return;
      running = true;
      try {
        const next = await fetchBrakeKlines(controller.signal);
        if (active) setInternalSnapshot(next);
      } catch (error) {
        // Mantém a última leitura válida. Se ela envelhecer > 2 min, o próprio
        // analisador classifica DADOS INDISPONÍVEIS e bloqueia qualquer sinal.
        if ((error as Error)?.name !== "AbortError") {
          /* sem dados novos; o estado de staleness cuida do bloqueio */
        }
      } finally {
        running = false;
      }
    };

    load();
    const timer = window.setInterval(load, REFRESH_MS);
    return () => {
      active = false;
      controller.abort();
      window.clearInterval(timer);
    };
  }, [shared]);

  // ── Referência de 30 dias (apenas exibição) ──────────────────────────────
  const [dailyRef, setDailyRef] = useState<BrakeDailyReference | null>(null);
  const [dailyRefStatus, setDailyRefStatus] = useState<"loading" | "ready" | "failed">("loading");

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timers: number[] = [];
    const wait = (ms: number) => new Promise<void>((resolve) => {
      const id = window.setTimeout(resolve, ms);
      timers.push(id);
    });

    const stored = readBrakeDailyReferenceStorage(asset.symbol);
    let hasValue = !!stored;
    if (stored) {
      setDailyRef(stored);
      setDailyRefStatus("ready");
    } else {
      setDailyRef(null);
      setDailyRefStatus("loading");
    }

    const BACKOFF_MS = [3000, 10_000, 30_000];

    const run = async () => {
      // Escalona a busca inicial para não competir com as requisições principais da abertura.
      await wait(2000);
      if (!active) return;
      let failures = 0;
      while (active) {
        try {
          const next = await fetchBrakeDailyReference(asset.symbol, controller.signal);
          if (!active) return;
          hasValue = true;
          setDailyRef(next);
          setDailyRefStatus("ready");
          writeBrakeDailyReferenceStorage(asset.symbol, next);
          failures = 0;
          await wait(10 * 60_000);
        } catch (error) {
          if (!active || (error as Error)?.name === "AbortError") return;
          if (failures < BACKOFF_MS.length) {
            await wait(BACKOFF_MS[failures]);
            failures += 1;
          } else {
            if (!hasValue) setDailyRefStatus("failed");
            failures = 0;
            await wait(10 * 60_000);
          }
        }
      }
    };

    void run();
    return () => {
      active = false;
      controller.abort();
      timers.forEach((id) => window.clearTimeout(id));
    };
  }, [asset.symbol]);

  const brakeMinPct = modeFinal === "fast" ? BRAKE_FAST_MIN_BRAKE_PCT : BRAKE_MIN_BRAKE_PCT;
  const preservedRefMin = modeFinal === "fast" ? BRAKE_FAST_PRESERVED_REFERENCE_MIN : BRAKE_PRESERVED_REFERENCE_MIN;
  const reading = useMemo(
    () => analyzeBrakeRadar(
      {
        h1: snapshot?.h1 ?? [],
        m15: snapshot?.m15 ?? [],
        fetchedAt: snapshot?.fetchedAt ?? null,
        now,
      },
      brakeRadarOptionsForMode(modeFinal),
    ),
    [snapshot, now, modeFinal],
  );
  const assetCode = asset.symbol.replace("USDT", "");
  const displayReason = reading.reason
    .replace(/\bBTC\b/g, assetCode)
    .replace(/Bitcoin/g, asset.name);

  const bar = barView(reading, brakeMinPct);
  // Referência fechada de 15m usada somente nos cálculos; a cotação exibida é
  // o spot atual do próprio ativo.
  const referencePrice = reading.lastClose15m;
  const preservedText = formatPreservedMinutes(reading.preservedMinutes);
  const preservedMet = reading.preservedMinutes !== null
    && reading.preservedMinutes >= BRAKE_PRESERVED_REFERENCE_MIN;
  const preservedTrack = reading.preservedMinutes === null
    ? 0
    : Math.max(0, Math.min(100, (reading.preservedMinutes / (BRAKE_PRESERVED_REFERENCE_MIN * 2)) * 100));
  // Mínima 30d (somente exibição): menor low entre candles 1d fechados (30d)
  // e candles 15M carregados (24h), com fallback limpo para "Mín. 24h" se 1d falhar.
  const dailyMin = dailyRef?.minLow ?? null;
  const dailyMinAt = dailyRef?.minLowAt ?? null;
  let m15MinLow: number | null = null;
  let m15MinLowAt: number | null = null;
  for (const barCandidate of (snapshot?.m15 ?? []).slice(-96)) {
    const low = Number(barCandidate.low);
    if (!Number.isFinite(low) || low <= 0) continue;
    if (m15MinLow === null || low < m15MinLow) {
      m15MinLow = low;
      m15MinLowAt = Number(barCandidate.openTime);
    }
  }
  let minimumRef: number | null = null;
  let minimumRefAt: number | null = null;
  let minimumRefLabel = "Mín. 30d";
  if (dailyRef) {
    if (dailyMin !== null && (m15MinLow === null || dailyMin <= m15MinLow)) {
      minimumRef = dailyMin;
      minimumRefAt = dailyMinAt;
    } else if (m15MinLow !== null) {
      minimumRef = m15MinLow;
      minimumRefAt = m15MinLowAt;
    }
  } else if (dailyRefStatus === "failed" && m15MinLow !== null) {
    minimumRef = m15MinLow;
    minimumRefAt = m15MinLowAt;
    minimumRefLabel = "Mín. 24h";
  }
  const distanceBase = validLivePrice ?? reading.lastClose15m ?? null;
  const minimumRefDistancePct = minimumRef !== null && distanceBase !== null && distanceBase > 0
    ? ((minimumRef / distanceBase) - 1) * 100
    : null;

  const entry = validLivePrice ?? reading.lastClose15m;
  const closedEntry = reading.lastClose15m;
  const stop = reading.minimum12h !== null ? reading.minimum12h * 0.998 : null;
  const amplitude = reading.maximum12h !== null && reading.minimum12h !== null ? reading.maximum12h - reading.minimum12h : null;
  const setupMap = resolveSetupMapState(reading, modeFinal, entry);
  const { target50, target100 } = setupMap;
  // Invalidação estrutural usa exclusivamente candles fechados.
  const setupInvalidated = closedEntry !== null && (
    (reading.minimum12h !== null && closedEntry < reading.minimum12h)
    || (stop !== null && closedEntry <= stop)
  );
  // Avisos visuais ao vivo (não bloqueantes: não alteram veredito nem motor).
  const liveBelowMin = validLivePrice !== null && (
    (reading.minimum12h !== null && validLivePrice < reading.minimum12h)
    || (stop !== null && validLivePrice <= stop)
  );
  const liveAboveOrigin = validLivePrice !== null
    && reading.maximum12h !== null
    && validLivePrice > reading.maximum12h;
  const risk = !setupMap.suppressed && !setupInvalidated && entry !== null && stop !== null && entry > stop
    ? ((entry - stop) / entry) * 100
    : null;
  const conservativeRR = !setupMap.suppressed && !setupInvalidated
    ? calcFastRR(entry, stop, target100)
    : null;
  const liveRecovery = entry !== null && reading.minimum12h !== null && amplitude !== null && amplitude > 0
    ? ((entry - reading.minimum12h) / amplitude) * 100
    : null;
  const closedRecovery = reading.retracementPct;
  const emaDistance = entry !== null && reading.ema9 !== null ? (entry / reading.ema9 - 1) * 100 : null;
  const closedBars = snapshot?.m15 ?? [];
  const fmtHHMM = (value: number | null | undefined) => {
    if (value === null || value === undefined || !Number.isFinite(value)) return "—";
    return new Date(value).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  };
  const fmtHHMMRange = (closeTime: number | null | undefined, intervalMs: number) => {
    if (closeTime === null || closeTime === undefined || !Number.isFinite(closeTime)) return "—";
    const end = closeTime + 1;
    const start = end - intervalMs;
    return `${fmtHHMM(start)}–${fmtHHMM(end)}`;
  };

  // Contexto 1H real vindo de `reading.structure1h*` (sem confundir com blocos 3h).
  const structure1hStatus: "approved" | "rejected" | "unavailable" = !reading.structure1hAvailable
    ? "unavailable"
    : reading.structure1hApproved
      ? "approved"
      : "rejected";
  const structure1hLabel = structure1hStatus === "approved"
    ? "Aprovado"
    : structure1hStatus === "rejected"
      ? "Reprovado"
      : "Indisponível";
  const structure1hDetailBits: string[] = [];
  if (reading.structure1hAvailable) {
    if (reading.structure1hBelowEma20) {
      structure1hDetailBits.push(
        `EMA9 ${reading.structure1hCloseAboveEma9 ? "✓" : "○"}`,
        `Mín. preserv. ${reading.structure1hLowPreserved ? "✓" : "○"}`,
        `Fech. asc. ${reading.structure1hCloseAscending ? "✓" : "○"}`,
      );
    } else {
      structure1hDetailBits.push("Fech. ≥ EMA20 1H");
    }
  }
  const structure1hTitle = reading.structure1hAvailable
    ? (reading.structure1hReasons.length
      ? `Motivos 1H: ${reading.structure1hReasons.join("; ")}`
      : `EMA9 1H: ${fmtPrice(reading.structure1hEma9)} · EMA20 1H: ${fmtPrice(reading.structure1hEma20)}`)
    : "Dados horários insuficientes ou desatualizados";

  // ── Modo Rápido — gatilho 5M (helpers exportados de lib/brake-radar.ts) ──
  const m5 = snapshot?.m5 ?? [];
  const ema5 = emaLast(m5.map((barCandidate) => barCandidate.close), 9);
  const last5 = m5.at(-1) ?? null;
  const prior5 = m5.at(-2) ?? null;
  const fastTrigger = calcFastTrigger({
    lastClose: last5?.close ?? null,
    ema9: ema5,
    previousHigh: prior5?.high ?? null,
  });
  const fastCriteria = fastTrigger.criteria;
  const fastTriggerCount = fastTrigger.count;
  const fastTriggerState = fastTrigger.state;
  const fastDistanceEma5 = last5 && ema5 !== null ? (last5.close / ema5 - 1) * 100 : null;
  const fastDistancePrevHigh = last5 && prior5 ? (last5.close / prior5.high - 1) * 100 : null;
  const m5Lows = m5.map((barCandidate) => Number(barCandidate.low));
  const fastStopFinal = calcFastStop(entry, m5Lows, BRAKE_FAST_STOP_MAX_PCT, BRAKE_FAST_STOP_LOOKBACK_5M);
  const fastTargetPrincipal = target50;
  const fastTarget2 = target100;
  const fastSetupInvalidated = closedEntry !== null && (
    (reading.minimum12h !== null && closedEntry < reading.minimum12h)
    || (fastStopFinal !== null && closedEntry <= fastStopFinal)
  );
  const fastRisk = !setupMap.suppressed && !fastSetupInvalidated && entry !== null && fastStopFinal !== null && entry > fastStopFinal
    ? ((entry - fastStopFinal) / entry) * 100
    : null;
  const fastRR = !setupMap.suppressed && !fastSetupInvalidated
    ? calcFastRR(entry, fastStopFinal, fastTargetPrincipal)
    : null;
  const fastPreservedMet = reading.preservedMinutes !== null && reading.preservedMinutes >= BRAKE_FAST_PRESERVED_REFERENCE_MIN;
  const fastPreservedTrack = reading.preservedMinutes === null
    ? 0
    : Math.max(0, Math.min(100, (reading.preservedMinutes / (BRAKE_FAST_PRESERVED_REFERENCE_MIN * 2)) * 100));
  const fastPreservedMark = 50; // 15 min em escala 0..30 min

  // Veredito operacional único vindo exclusivamente do motor (candles fechados).
  const verdict = resolveOperationalVerdict(
    reading,
    modeFinal,
    modeFinal === "fast" ? fastTrigger : undefined,
  );
  const operationalStatus = verdict.status;
  const entryAuthorized = operationalStatus === "ENTRADA LIBERADA";
  const fastAgainstTrend = verdict.againstTrend;
  const operationalReason = verdict.blockedReason ?? verdict.reason.replace(/\bBTC\b/g, assetCode).replace(/Bitcoin/g, asset.name);
  const technicalLabel = verdict.title;

  const freioReason = !reading.brakeApplicable
    ? (!reading.hasDrop
      ? "n/d: sem queda relevante"
      : reading.previousReturnPct !== null && Math.abs(reading.previousReturnPct) < 0.5
        ? "n/d: bloco anterior de 3h sem queda relevante"
        : "n/d: freio não aplicável neste contexto")
    : reading.brakePct === null
      ? "n/d: dados insuficientes"
      : null;

  const recoveryClass = (value: number | null) => value === null ? "brMuted" : value < 0 ? "brNegative" : value > 0 ? "brPositive" : "brCaution";
  const recentVolume = closedBars.slice(-12).reduce((sum, barCandidate) => sum + barCandidate.volume, 0);
  const olderBars = closedBars.slice(-96, -12);
  const olderHours = Math.round((olderBars.length * 15) / 60);
  const avgVolume3h = olderBars.length ? olderBars.reduce((sum, barCandidate) => sum + barCandidate.volume, 0) / (olderBars.length / 12) : null;
  const volumeRatio = avgVolume3h && avgVolume3h > 0 ? recentVolume / avgVolume3h : null;
  const volumeInDrop = reading.state === "ACCELERATING" || reading.state === "UNSTABLE";
  const volumeStabilizing = verdict.quality !== "SEM ESTABILIZAÇÃO" && verdict.quality !== "DADOS INDISPONÍVEIS";
  const volumeTone = volumeRatio === null
    ? "brMuted"
    : volumeInDrop && volumeRatio >= 1
      ? "brNegative"
      : volumeStabilizing && volumeRatio >= 1
        ? "brPositive"
        : "brMuted";
  const volumeHeadline = volumeRatio === null ? "—" : `${volumeRatio >= 1 ? "▲" : "▼"} ${volumeRatio.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}×`;
  const volumeWindowLabel = olderHours > 0 ? `${olderHours}H` : "21H";
  const volumeContextText = !reading.hasDrop || reading.state === "NO_DROP"
    ? "volume no período"
    : "volume na queda";
  const volumeStatusText = verdict.quality === "FREIO NÃO MENSURÁVEL"
    ? "freio não mensurável"
    : volumeStabilizing
      ? "estabilização em observação"
      : "sem estabilização";
  const volumeDetail = volumeRatio === null
    ? ""
    : reading.aboveDropOrigin
      ? `a média ${volumeWindowLabel.toLowerCase()} · acima do topo de 12h`
      : !reading.hasDrop || reading.state === "NO_DROP"
        ? `a média ${volumeWindowLabel.toLowerCase()} · volume no período`
        : `a média ${volumeWindowLabel.toLowerCase()} · ${volumeContextText} · ${volumeStatusText}`;
  const fastTriggerBlocked = verdict.status === "ENTRADA BLOQUEADA";
  const liveRecoveryAbove100 = liveRecovery !== null && Number.isFinite(liveRecovery) && liveRecovery > 100;
  const closedRecoveryAbove100 = closedRecovery !== null && Number.isFinite(closedRecovery) && closedRecovery > 100;

  const fmtRR = (value: number | null) => value !== null && Number.isFinite(value) && value > 0
    ? `1 : ${value.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`
    : "n/d";

  return (
    <article
      className={`card brakeRadar tone-${reading.tone}`}
      aria-label={`Radar de freio da queda do ${asset.name}`}
    >
      <div className="brHead">
        <div className="brHeadMain">
          <h3 className="brTitle">{asset.name.toUpperCase()} — RADAR DE FREIO DA QUEDA</h3>
          <span className="brKicker">{asset.ticker}/USDT</span>
          <div className="brState">{technicalLabel}</div>
        </div>
        <div className={`brLiveQuote brHeadQuote brLiveQuote-${quoteView === "ready" || quoteView === "stale" ? changeTone(validDailyChange) : "brMuted"}`} aria-label={`Cotação spot de ${asset.symbol}`}>
          <div className="brQuoteLine brLiveQuoteValues">
            {quoteView === "loading" ? (
              <b className="brQuoteValue brQuoteLoading">Atualizando<span className="brLoadingDots" aria-hidden="true"><i>.</i><i>.</i><i>.</i></span></b>
            ) : quoteView === "failed" ? (
              <b className="brQuoteValue brQuoteUnavailable">Sem conexão</b>
            ) : validLivePrice !== null ? (
              <>
                <b className={`brQuoteValue ${changeTone(validDailyChange)}`}>
                  ${fmtCurrentPrice(validLivePrice)}
                </b>
                {validDailyChange !== null && (
                  <small className={`brLiveChange ${changeTone(validDailyChange)}`}>
                    {fmt24hChange(validDailyChange)}
                    <span className="brChangeWindow">24H</span>
                  </small>
                )}
              </>
            ) : null}
          </div>
          {quoteView === "loading" ? <small className="brQuoteRef">buscando Binance spot</small>
            : quoteView === "failed" ? <small className="brQuoteRef">nova tentativa em 60s</small>
              : quoteView === "stale" ? <small className="brQuoteRef">desatualizada · última às {fmtTime(quoteUpdatedAt)}</small>
                : referencePrice !== null && Number.isFinite(referencePrice) && (
              <small className="brQuoteRef">Preço ao vivo (tick) · ref. 15M: {fmtCurrentPrice(referencePrice)}</small>
          )}
        </div>
        <div className="brHeadSide" aria-live="polite">
          <span className={`brBadge${operationalStatus === "GATILHO 5M DISPARADO" ? " brBadgeSpeculative" : ""}`}>{operationalStatus}</span>
          <small className="brUpdated">Snapshot 15M atualizado às {fmtTime(reading.updatedAt)}</small>
        </div>
      </div>

      <section className="brEvolution" aria-label="Evolução do radar">
        <div className="brOperationalGrid">
          <div className={`brOpCard brMap${entryAuthorized ? "" : " brMapHypothetical"}${setupMap.suppressed ? " brMapSuppressed" : ""}`}>
            <span>{entryAuthorized ? "SETUP ATIVO" : "CENÁRIO HIPOTÉTICO — não ativo"} · MAPA DO SETUP</span>
            {setupMap.suppressed ? (
              <p className="brFastMeta brMapSuppressedMsg">{setupMap.message}</p>
            ) : modeFinal === "fast" ? (
              <>
                <dl>
                  <div><dt>Entrada de referência</dt><dd>{fastSetupInvalidated ? "INVÁLIDA" : fmtPrice(entry)}</dd></div>
                  <div><dt>Stop técnico</dt><dd className="brNegative">{fmtPrice(fastStopFinal)}</dd></div>
                  <div><dt>Custo do erro</dt><dd>{fmtPct(fastRisk)}</dd></div>
                  <div><dt>Nível 20% (ref. retração)</dt><dd>{fmtPrice(reading.targetDcaPrice)}</dd></div>
                  <div><dt>Alvo principal (50%)</dt><dd className={fastSetupInvalidated ? "brMuted" : "brPositive"}>{fmtPrice(fastTargetPrincipal)}</dd></div>
                  <div><dt>Alvo 2 (topo amplitude)</dt><dd className={fastSetupInvalidated ? "brMuted" : "brPositive"}>{fmtPrice(fastTarget2)}</dd></div>
                  <div className="brMapRr"><dt>Risco Retorno</dt><dd className="brMapRrValue">{fmtRR(fastRR)}</dd></div>
                </dl>
                {fastRisk !== null && fastRisk < 0.5 && <small className="brFastMeta brCaution">Stop curto: sensível a pavios</small>}
              </>
            ) : (
              <dl>
                <div><dt>Entrada de referência</dt><dd>{setupInvalidated ? "INVÁLIDA" : fmtPrice(entry)}</dd></div>
                <div><dt>Stop técnico</dt><dd className="brNegative">{fmtPrice(stop)}</dd></div>
                <div><dt>Custo do erro</dt><dd>{fmtPct(risk)}</dd></div>
                <div><dt>Nível 20% (ref. retração)</dt><dd>{fmtPrice(reading.targetDcaPrice)}</dd></div>
                <div>
                  <dt>Alvo 50% (histórico)</dt>
                  <dd className={setupInvalidated || setupMap.target50Reached ? "brMuted" : "brPositive"}>
                    {setupMap.target50Reached ? "Atingido" : fmtPrice(target50)}
                  </dd>
                </div>
                <div><dt>Alvo principal (histórico)</dt><dd className={setupInvalidated ? "brMuted" : "brPositive"}>{fmtPrice(target100)}</dd></div>
                <div className="brMapRr"><dt>Risco Retorno</dt><dd className="brMapRrValue">{fmtRR(conservativeRR)}</dd></div>
              </dl>
            )}
            {liveBelowMin && (
              <small className="brFastMeta brCaution">Preço ao vivo abaixo da mínima — aguardando fechamento 15M</small>
            )}
            {setupMap.reason !== "CLOSED_ABOVE_ORIGIN" && setupMap.reason !== "LIVE_ABOVE_ORIGIN" && liveAboveOrigin && (
              <small className="brFastMeta brCaution">Preço ao vivo acima do topo de 12h — aguardando fechamento 15M</small>
            )}
          </div>
          <div className="brOpCard brTrigger">
            <span>{modeFinal === "fast" ? "GATILHO RÁPIDO (5M)" : `${reading.originalCriteriaMet}/5 critérios oficiais`}</span>
            {modeFinal === "fast" ? (
              fastCriteria ? (
                <>
                  <div className={`brFastState brFastState-${fastTriggerState.toLowerCase()}${fastTriggerBlocked ? " brFastState-blocked" : ""}`}>
                    <b>{fastTriggerCount}/2 {fastTriggerState}</b>
                    {fastAgainstTrend && <span className={`brFastContra${fastTriggerBlocked ? " brFastContra-muted" : ""}`}>DISPARADO · CONTRA TENDÊNCIA</span>}
                  </div>
                  <small className="brFastMeta">{verdict.engineSummary}</small>
                  <small className="brFastMeta">Sinal de curto prazo. Não substitui o veredito 15M/1H.</small>
                  <small className="brFastMeta">Candle 5M fechado: {fmtHHMMRange(last5?.closeTime ?? null, 5 * 60_000)}</small>
                  <small className="brFastDistance">Fech. 5M vs EMA9 5M: {fmtPct(fastDistanceEma5, true)} · vs máxima anterior: {fmtPct(fastDistancePrevHigh, true)}</small>
                  <ul className="brCheckList">
                    <li className={fastCriteria[0] ? "confirmed" : "waiting"}>{fastCriteria[0] ? "✓" : "○"} Fech. 5M acima da EMA9</li>
                    <li className={fastCriteria[1] ? "confirmed" : "waiting"}>{fastCriteria[1] ? "✓" : "○"} Fech. 5M acima da máxima anterior</li>
                  </ul>
                  {verdict.blockedReason && <b className="brCaution">{verdict.blockedReason}</b>}
                  {fastAgainstTrend && !verdict.blockedReason && <b className="brCaution">Risco alto: 1H contrário</b>}
                  {fastTriggerCount === 2 && <small className="brFastDisclaimer">Indicador técnico, não é recomendação</small>}
                </>
              ) : (
                <>
                  <b className={setupInvalidated ? "brNegative" : "brMuted"}>{setupInvalidated ? "SETUP INVALIDADO" : "GATILHO 5M INDISPONÍVEL"}</b>
                  <small className="brFastMeta">{verdict.engineSummary}</small>
                  <p>Provisório (15M) · última tentativa: {fmtTime(snapshot?.fetchedAt ?? null)}</p>
                </>
              )
            ) : (
              <ul className="brCheckList">
                {reading.criteria.map((criterion) => {
                  const stateClass = criterion.met ? "confirmed" : criterion.available ? "waiting" : "unavailable";
                  const icon = criterion.met ? "✓" : criterion.available ? "○" : "—";
                  return (
                    <li key={criterion.id} className={stateClass}>
                      {icon} {criterion.label}: {criterion.detail}
                    </li>
                  );
                })}
                <li
                  className={reading.structure1hVetoed ? "invalid" : structure1hStatus === "approved" ? "confirmed" : "unavailable"}
                  title={structure1hTitle}
                >
                  {reading.structure1hVetoed ? "✕" : structure1hStatus === "approved" ? "✓" : structure1hStatus === "rejected" ? "○" : "—"} Estrutura 1H: {structure1hLabel}{structure1hDetailBits.length ? ` (${structure1hDetailBits.join(" · ")})` : ""}
                </li>
              </ul>
            )}
          </div>
          <div className="brOpStats">
            <div
              title={liveRecoveryAbove100 ? "Acima do topo de 12h — (preço atual − mínima da amplitude) ÷ amplitude" : "(preço atual − mínima da amplitude) ÷ amplitude"}
              aria-label={`Recuperação ao vivo: ${liveRecoveryAbove100 ? "acima de 100%, acima do topo de 12h" : fmtRecoveryHeadline(liveRecovery)}`}
            >
              <span>RECUPERAÇÃO AO VIVO ⓘ</span>
              <b className={recoveryClass(liveRecovery)}>{fmtRecoveryHeadline(liveRecovery)}</b>
              <small>{liveRecoveryAbove100 ? "acima do topo de 12h · da amplitude topo→mínima · inclui o candle em formação" : "da amplitude topo→mínima · inclui o candle em formação"}</small>
            </div>
            <div
              title={closedRecoveryAbove100 ? "RECUPERAÇÃO DA QUEDA — acima do topo de 12h — (fechamento 15M − mínima da amplitude) ÷ amplitude" : "RECUPERAÇÃO DA QUEDA — (fechamento 15M − mínima da amplitude) ÷ amplitude"}
              aria-label={`Recuperação fechada 15M: ${closedRecoveryAbove100 ? "acima de 100%, acima do topo de 12h" : fmtRecoveryHeadline(closedRecovery)}`}
            >
              <span>RECUPERAÇÃO FECHADA (15M) ⓘ</span>
              <b className={recoveryClass(closedRecovery)}>{fmtRecoveryHeadline(closedRecovery)}</b>
              <small>{closedRecoveryAbove100 ? "acima do topo de 12h · da amplitude topo→mínima, não é ganho de preço" : "da amplitude topo→mínima, não é ganho de preço"}</small>
            </div>
            <div title="(preço atual ÷ EMA9 15M − 1) × 100"><span>PREÇO VS. EMA9 (15M) · AO VIVO ⓘ</span><b className={emaDistance === null ? "brMuted" : emaDistance < 0 ? "brNegative" : "brPositive"}>{fmtPct(emaDistance, true)}</b></div>
            <div title="Desaceleração entre dois blocos fechados de 3h"><span>FREIO DA QUEDA ⓘ</span><b className={reading.brakeApplicable ? (reading.brakePct ?? 0) >= brakeMinPct ? "brPositive" : "brCaution" : "brMuted"}>{reading.brakeApplicable ? fmtPct(reading.brakePct) : "n/d"}</b><small>{reading.brakeApplicable ? `limite ${brakeMinPct}% (${modeFinal === "fast" ? "Rápido" : "Conservador"})` : (freioReason ?? "motivo indisponível")}</small></div>
          </div>
        </div>
        <div className="brDiagnostics">
          <span>DIREÇÃO <b>{verdict.direction}</b></span>
          <span>QUALIDADE <b>{verdict.quality}</b></span>
          <span title={structure1hTitle}>CONTEXTO 1H <b>{structure1hLabel}{reading.structure1hAvailable && reading.structure1hBelowEma20 ? " (abaixo EMA20)" : ""}</b></span>
        </div>
      </section>

      <div className="brMetrics brMetricsTwo">
        <div className="brMetric">
          <span title="Blocos 3h — variação percentual dos 3h mais recentes em relação aos 3h anteriores">MOVIMENTO RECENTE (3H) ⓘ</span>
          <b className={returnTone(reading.recentReturnPct)}>{fmtPct(reading.recentReturnPct, true)}</b>
          <small className="brMetricSub">
            Blocos 3h · Anterior: <span className={returnTone(reading.previousReturnPct)}>{fmtPct(reading.previousReturnPct, true)}</span>
          </small>
        </div>
        <div className="brMetric">
          <span title="Tempo desde a mínima sem nova mínima por fechamento">FUNDO PRESERVADO ⓘ</span>
          {modeFinal === "fast" ? (
            <>
              <b className={fastPreservedMet ? "brPositive" : preservedTone(reading)}>{preservedText}</b>
              <div className={`brPreserveTrack${fastPreservedMet ? " brPreserveTrackMet" : ""}`} aria-hidden="true">
                <i style={{ width: `${fastPreservedTrack}%` }} />
                <em style={{ left: `${fastPreservedMark}%` }} title={`Referência de ${BRAKE_FAST_PRESERVED_REFERENCE_MIN} minutos`} />
              </div>
              <small className="brMetricSub">{fastPreservedMet ? `meta ${BRAKE_FAST_PRESERVED_REFERENCE_MIN} min atingida` : `meta ${BRAKE_FAST_PRESERVED_REFERENCE_MIN} min`}</small>
            </>
          ) : (
            <>
              <b className={preservedTone(reading)}>{preservedText}</b>
              <div className={`brPreserveTrack${preservedMet ? " brPreserveTrackMet" : ""}`} aria-hidden="true">
                <i style={{ width: `${preservedTrack}%` }} />
                <em title="Referência de 60 minutos" />
              </div>
              <small className="brMetricSub">{preservedMet ? "meta atingida" : "meta 60 min"}</small>
            </>
          )}
        </div>
      </div>

      <div className="brActionRow">
        <div className="brAction">
          <span className="brActionLabel">AÇÃO — {modeFinal === "fast" ? "MODO RÁPIDO" : "MODO CONSERVADOR"}</span>
          <b>{operationalStatus}</b>
          <p>{operationalReason} Movimento {fmtPct(reading.recentReturnPct, true)} (3h), {fmtPct(reading.dropPct, true)} (topo→mínima 12h).</p>
        </div>
        <div className="brVolumeCard" title={`Volume dos últimos 12 candles de 15M comparado à média dos ${olderBars.length} candles (${volumeWindowLabel.toLowerCase()}) anteriores`}><span>VOLUME (3H VS MÉDIA {volumeWindowLabel}) ⓘ</span><b className={volumeTone}>{volumeHeadline}</b><small>{volumeDetail || "—"}</small></div>
      </div>

      <div className={`brBarArea${bar.track ? "" : " brBarAreaEmpty"}`}>
        <div className="brBarHead">
          <span>{bar.label}</span>
          {bar.display ? <b>{bar.display}{reading.barMetric === "recovery" ? " · recuperação (ref. 20%)" : reading.barMetric === "brake" ? ` · freio (mín. ${brakeMinPct}% ${modeFinal === "fast" ? "Rápido" : "Conservador"})` : ""}</b> : null}
        </div>
        {bar.track && (
          <div
            className="brBarTrack"
            role="progressbar"
            aria-label={`${bar.label}: ${bar.display}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(bar.value)}
          >
            <i style={{ width: `${bar.value}%` }} />
            {bar.mark !== null && <em style={{ left: `${bar.mark}%` }} title={bar.markTitle} />}
          </div>
        )}
      </div>

      <div className="brContext brFundContext">
        <div className="brFundLeft">
          <div className="brContextRefs">
            <div className="brContextRef brRefMinima">
              <span>
                {minimumRefLabel}
                {minimumRefDistancePct !== null ? (
                  <small className="brRefLabelPct"> ({fmtPct(minimumRefDistancePct, true)}):</small>
                ) : (
                  ":"
                )}
              </span>
              <b
                className={`${minimumRef !== null ? "brNegative" : "brMuted"} brRefValueWithDate${minimumRef === null && dailyRefStatus !== "failed" ? " brRefPending" : ""}`}
                title={minimumRefAt !== null ? `Fundo em ${fmtRefDate(minimumRefAt)}` : undefined}
              >
                {minimumRef !== null ? fmtPrice(minimumRef) : (dailyRefStatus === "failed" ? "—" : "···")}
                <small className={`brRefDate${minimumRefAt !== null && minimumRef !== null ? "" : " brRefDateHidden"}`} aria-hidden={!(minimumRefAt !== null && minimumRef !== null)}>
                  {minimumRefAt !== null && minimumRef !== null ? fmtRefDate(minimumRefAt) : "00/00"}
                </small>
              </b>
            </div>
            <div className="brContextRef">
              <span>Máx. da amplitude:</span>
              <b>{fmtPrice(reading.maximum12h)}</b>
            </div>
            <div className="brContextRef">
              <span>Mín. da queda:</span>
              <b>{fmtPrice(reading.minimum12h)}</b>
            </div>
            <div className="brContextRef">
              <span>EMA9:</span>
              <b>{fmtPrice(reading.ema9)}</b>
            </div>
          </div>
        </div>
        <div className="brFundChart">
          <RadarMiniChart
            candles={snapshot?.m15 ?? []}
            symbol={asset.symbol}
            minimum={reading.minimum12h}
            ema9={reading.ema9}
            state={chartState}
          />
        </div>
      </div>


      <p className="brNote">
        Motor, veredito e critérios usam apenas candles fechados; cotação e distâncias ao vivo são informativas. Nível 20% é referência de retração da amplitude (exibida no Mapa do setup), não ordem nem gatilho de compra. Binance spot · atualização a cada 60s · não é recomendação.
      </p>
    </article>
  );
}

export default BtcBrakeRadar;

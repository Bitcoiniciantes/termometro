"use client";
// app/BtcRadarReversal.tsx — painel de seleção e comparação do RADAR DE REVERSÃO.
//
// Estrutura:
//   - ativos fixos do Termômetro + até 3 adicionais (Binance Spot) persistidos
//     em chave própria (`termometro-radar-extra-assets-v1`);
//   - um único snapshot por símbolo alimenta pílula, radar principal e comparação;
//   - `COMPARAR` apenas apresenta as leituras nativas do modo atual, sem
//     recalcular métricas nem alterar a seleção principal.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  analyzeBrakeRadar,
  BRAKE_ASSETS,
  BRAKE_EXTRA_STORAGE_KEY,
  BRAKE_MAX_EXTRA_ASSETS,
  brakeAssetMeta,
  brakeRadarOptionsForMode,
  fetchBrakeKlines,
  fetchBrakeSpotQuote,
  isBaseBrakeAssetSymbol,
  normalizeRadarExtraSymbols,
  parseRadarExtraAssets,
  serializeRadarExtraAssets,
  toBrakeSpotSymbol,
  type BrakeKlinesSnapshot,
  type BrakeTone,
} from "../lib/brake-radar";
import { analyzeTopRadar } from "../lib/top-radar";
import { BtcBrakeRadar } from "./BtcBrakeRadar";
import { BtcTopRadar } from "./BtcTopRadar";
import { RadarComparePanel } from "./RadarComparePanel";

const REFRESH_MS = 60_000;
type RadarTab = "fundos" | "topos";
type RadarMode = "fast" | "conservative";
type RadarQuote = { price: number | null; changePct24h: number | null };
type RemoteState = "loading" | "ready" | "failed" | "stale";
type RemoteStatus = { state: RemoteState; updatedAt: number | null };
type AssetMeta = { symbol: string; name: string; ticker: string; base: boolean };

const fundLabels: Record<string, string> = {
  REACTION: "CONFIRMADA",
  REBOUND: "OBSERVAR",
  SLOWING: "DESACELERANDO",
  ACCELERATING: "QUEDA",
  UNSTABLE: "QUEDA",
  NO_DROP: "STAND-BY",
  UNAVAILABLE: "SEM DADOS",
};
const topLabels: Record<string, string> = {
  EXHAUSTION_CONFIRMED: "EXAUSTÃO",
  TOP_WATCH: "OBSERVAR",
  DECELERATING: "DESACELERA",
  STRONG_UPTREND: "ALTA",
  ORIGIN_LOST: "ORIGEM",
  NEUTRAL: "NEUTRO",
  UNAVAILABLE: "SEM DADOS",
};

const EMPTY_KLINE_INPUT = { h1: [], m15: [], fetchedAt: null };

function readingFor(
  snapshot: BrakeKlinesSnapshot | undefined,
  now: number,
  tab: RadarTab,
  mode: RadarMode,
) {
  const input = {
    h1: snapshot?.h1 ?? [],
    m15: snapshot?.m15 ?? [],
    fetchedAt: snapshot?.fetchedAt ?? null,
    now,
  };
  return tab === "fundos"
    ? analyzeBrakeRadar(input, brakeRadarOptionsForMode(mode))
    : analyzeTopRadar(input);
}

function pillReading(
  snapshot: BrakeKlinesSnapshot | undefined,
  now: number,
  tab: RadarTab,
  mode: RadarMode,
) {
  const reading = readingFor(snapshot, now, tab, mode);
  return {
    label: (tab === "fundos" ? fundLabels : topLabels)[reading.state] ?? "SEM DADOS",
    tone: reading.tone as BrakeTone,
  };
}

export function BtcRadarReversal({ currentPrice }: { currentPrice?: number }) {
  const [tab, setTab] = useState<RadarTab>("fundos");
  const [mode, setMode] = useState<RadarMode>("conservative");
  const [selectedSymbol, setSelectedSymbol] = useState("BTCUSDT");
  const [extraSymbols, setExtraSymbols] = useState<string[]>([]);
  const [hydrated, setHydrated] = useState(false);
  const [snapshots, setSnapshots] = useState<Record<string, BrakeKlinesSnapshot>>({});
  const snapshotsRef = useRef<Record<string, BrakeKlinesSnapshot>>({});
  const [snapshotStates, setSnapshotStates] = useState<Record<string, RemoteStatus>>({});
  const [quotes, setQuotes] = useState<Record<string, RadarQuote>>({});
  const quotesRef = useRef<Record<string, RadarQuote>>({});
  const [quoteStates, setQuoteStates] = useState<Record<string, RemoteStatus>>({});
  const [now, setNow] = useState(0);

  const [addOpen, setAddOpen] = useState(false);
  const [addQuery, setAddQuery] = useState("");
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState("");
  const addInputRef = useRef<HTMLInputElement | null>(null);

  const [compareOpen, setCompareOpen] = useState(false);
  const [compareA, setCompareA] = useState("");
  const [compareB, setCompareB] = useState("");
  const [compareQuotes, setCompareQuotes] = useState<Record<string, RadarQuote | null>>({});
  const [compareQuoteLoading, setCompareQuoteLoading] = useState<Record<string, boolean>>({});

  const allowedSymbolsRef = useRef<Set<string>>(new Set());
  const selectedPillRef = useRef<HTMLButtonElement | null>(null);
  const currentPriceRef = useRef<number | undefined>(currentPrice);
  useEffect(() => {
    currentPriceRef.current = currentPrice;
  }, [currentPrice]);

  // Hidratação exclusivamente client-side, evitando mismatch de SSR.
  useEffect(() => {
    try {
      setExtraSymbols(parseRadarExtraAssets(window.localStorage.getItem(BRAKE_EXTRA_STORAGE_KEY)));
    } catch {
      setExtraSymbols([]);
    }
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    try {
      window.localStorage.setItem(BRAKE_EXTRA_STORAGE_KEY, serializeRadarExtraAssets(extraSymbols));
    } catch {
      /* storage indisponível: mantém a sessão em memória */
    }
  }, [extraSymbols, hydrated]);

  const assets = useMemo<AssetMeta[]>(() => {
    const base: AssetMeta[] = BRAKE_ASSETS.map((asset) => ({ ...asset, base: true }));
    const extras: AssetMeta[] = normalizeRadarExtraSymbols(extraSymbols)
      .filter((symbol) => !isBaseBrakeAssetSymbol(symbol))
      .map((symbol) => ({ ...brakeAssetMeta(symbol), base: false }));
    return [...base, ...extras];
  }, [extraSymbols]);

  const allSymbols = useMemo(() => assets.map((asset) => asset.symbol), [assets]);
  const symbolsKey = allSymbols.join("|");

  useEffect(() => {
    allowedSymbolsRef.current = new Set(allSymbols);
  }, [allSymbols]);

  // Ativo selecionado removido volta ao primeiro padrão válido, sem trocar o modo.
  useEffect(() => {
    setSelectedSymbol((current) => (allSymbols.includes(current) ? current : "BTCUSDT"));
  }, [allSymbols]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    setNow(Date.now());
    return () => window.clearInterval(timer);
  }, []);

  // Um snapshot por ativo (BTC incluído) alimenta pílula, radar e comparação.
  useEffect(() => {
    let active = true;
    let running = false;
    const controller = new AbortController();
    const symbols = allSymbols;

    const load = async () => {
      if (running) return;
      running = true;
      try {
        const results = await Promise.allSettled(
          symbols.map((symbol) => fetchBrakeKlines(controller.signal, symbol)),
        );
        if (!active) return;
        const allowed = allowedSymbolsRef.current;
        const priorSnapshots = snapshotsRef.current;
        const nextSnapshots: Record<string, BrakeKlinesSnapshot> = { ...priorSnapshots };
        results.forEach((result, index) => {
          const symbol = symbols[index];
          if (result.status === "fulfilled" && allowed.has(symbol)) {
            nextSnapshots[symbol] = result.value;
          }
        });
        for (const key of Object.keys(nextSnapshots)) {
          if (!allowed.has(key)) delete nextSnapshots[key];
        }
        snapshotsRef.current = nextSnapshots;
        setSnapshots(nextSnapshots);
        setSnapshotStates((previous) => {
          const next: Record<string, RemoteStatus> = {};
          const stamp = Date.now();
          for (const symbol of allowed) {
            if (nextSnapshots[symbol]) {
              next[symbol] = {
                state: "ready",
                updatedAt: nextSnapshots[symbol].fetchedAt ?? previous[symbol]?.updatedAt ?? stamp,
              };
            }
          }
          results.forEach((result, index) => {
            const symbol = symbols[index];
            if (!allowed.has(symbol) || result.status !== "rejected") return;
            const previousValue = priorSnapshots[symbol];
            next[symbol] = {
              state: previousValue ? "stale" : "failed",
              updatedAt: previousValue?.fetchedAt ?? previous[symbol]?.updatedAt ?? null,
            };
          });
          return next;
        });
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
  }, [symbolsKey]);

  // Cotações informativas: uma chamada por par (incluindo BTCUSDT para
  // unificar a variação 24H com o mesmo ticker 24hr da Binance).
  useEffect(() => {
    let active = true;
    let running = false;
    const controller = new AbortController();
    const symbols = allSymbols;

    const load = async () => {
      if (running) return;
      running = true;
      try {
        const results = await Promise.allSettled(
          symbols.map((symbol) => fetchBrakeSpotQuote(symbol, controller.signal)),
        );
        if (!active) return;
        const allowed = allowedSymbolsRef.current;
        const priorQuotes = quotesRef.current;
        const nextQuotes: Record<string, RadarQuote> = { ...priorQuotes };
        results.forEach((result, index) => {
          const symbol = symbols[index];
          if (result.status === "fulfilled" && allowed.has(symbol)) {
            nextQuotes[symbol] = result.value;
          }
        });
        for (const key of Object.keys(nextQuotes)) {
          if (!allowed.has(key)) delete nextQuotes[key];
        }
        quotesRef.current = nextQuotes;
        setQuotes(nextQuotes);
        setQuoteStates((previous) => {
          const next: Record<string, RemoteStatus> = { ...previous };
          const stamp = Date.now();
          results.forEach((result, index) => {
            const symbol = symbols[index];
            if (!allowed.has(symbol)) return;
            if (result.status === "fulfilled") {
              next[symbol] = { state: "ready", updatedAt: stamp };
            } else if (
              symbol === "BTCUSDT"
              && currentPriceRef.current !== undefined
              && Number.isFinite(currentPriceRef.current)
              && currentPriceRef.current > 0
            ) {
              // O preço ao vivo do BTC vem do stream principal da página: falha
              // no ticker 24hr degrada apenas `changePct24h`, sem marcar falha.
              if (previous[symbol]) next[symbol] = previous[symbol];
            } else {
              const previousValue = priorQuotes[symbol];
              next[symbol] = {
                state: previousValue && previousValue.price !== null ? "stale" : "failed",
                updatedAt: previous[symbol]?.updatedAt ?? null,
              };
            }
          });
          return next;
        });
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
  }, [symbolsKey]);

  // BTC usa o stream já existente na página; aqui só acompanhamos se ele está
  // disponível para diferenciar carregamento, leitura válida e valor antigo.
  useEffect(() => {
    const valid = currentPrice !== undefined && Number.isFinite(currentPrice) && currentPrice > 0;
    setQuoteStates((previous) => {
      const prior = previous.BTCUSDT;
      const nextStatus: RemoteStatus = valid
        ? { state: "ready", updatedAt: Date.now() }
        : prior?.updatedAt
          ? { state: "stale", updatedAt: prior.updatedAt }
          : { state: "loading", updatedAt: null };
      return { ...previous, BTCUSDT: nextStatus };
    });
  }, [currentPrice]);

  const quoteFor = useCallback(
    (symbol: string): RadarQuote | null => {
      if (symbol === "BTCUSDT") {
        const ticker = quotes.BTCUSDT ?? null;
        return {
          price: currentPrice ?? ticker?.price ?? null,
          changePct24h: ticker?.changePct24h ?? null,
        };
      }
      return quotes[symbol] ?? compareQuotes[symbol] ?? null;
    },
    [compareQuotes, currentPrice, quotes],
  );

  const readings = useMemo(() => {
    const entries = allSymbols.map((symbol) => {
      const input = {
        h1: snapshots[symbol]?.h1 ?? EMPTY_KLINE_INPUT.h1,
        m15: snapshots[symbol]?.m15 ?? EMPTY_KLINE_INPUT.m15,
        fetchedAt: snapshots[symbol]?.fetchedAt ?? EMPTY_KLINE_INPUT.fetchedAt,
        now,
      };
      return [
        symbol,
        tab === "fundos"
          ? analyzeBrakeRadar(input, brakeRadarOptionsForMode(mode))
          : analyzeTopRadar(input),
      ] as const;
    });
    return Object.fromEntries(entries);
  }, [allSymbols, snapshots, tab, mode, now]);

  const validCompareSymbols = useMemo(
    () =>
      allSymbols.filter((symbol) => {
        const reading = readings[symbol];
        return !!snapshots[symbol] && reading && reading.state !== "UNAVAILABLE";
      }),
    [allSymbols, readings, snapshots],
  );

  useEffect(() => {
    if (!compareOpen) return;
    setCompareA((current) => (current && validCompareSymbols.includes(current) ? current : ""));
    setCompareB((current) => (current && validCompareSymbols.includes(current) ? current : ""));
  }, [compareOpen, validCompareSymbols]);

  // Cotação sob demanda apenas do que ainda não teve cache no ciclo atual.
  useEffect(() => {
    if (!compareOpen) return;
    const needed = [compareA, compareB].filter(
      (symbol) => symbol && symbol !== "BTCUSDT" && quoteFor(symbol) === null,
    );
    if (!needed.length) return;
    let active = true;
    for (const symbol of needed) {
      setCompareQuoteLoading((current) => ({ ...current, [symbol]: true }));
      fetchBrakeSpotQuote(symbol)
        .then((quote) => {
          if (active && allowedSymbolsRef.current.has(symbol)) {
            setCompareQuotes((current) => ({ ...current, [symbol]: quote }));
          }
        })
        .catch(() => {
          if (active && allowedSymbolsRef.current.has(symbol)) {
            setCompareQuotes((current) => ({ ...current, [symbol]: null }));
          }
        })
        .finally(() => {
          if (active) setCompareQuoteLoading((current) => ({ ...current, [symbol]: false }));
        });
    }
    return () => {
      active = false;
    };
  }, [compareOpen, compareA, compareB, quoteFor]);

  useEffect(() => {
    if (addOpen) window.setTimeout(() => addInputRef.current?.focus(), 0);
  }, [addOpen]);

  const addDisabled = extraSymbols.length >= BRAKE_MAX_EXTRA_ASSETS;
  const limitNotice = `Limite de ${BRAKE_MAX_EXTRA_ASSETS} ativos atingido. Remova um ativo pelo × para adicionar outro.`;

  useEffect(() => {
    if (addDisabled && addOpen) {
      setAddOpen(false);
      setAddQuery("");
      setAddError("");
    }
  }, [addDisabled, addOpen]);

  const handleAddExtra = useCallback((symbol: string, snapshot: BrakeKlinesSnapshot) => {
    setExtraSymbols((current) => {
      if (isBaseBrakeAssetSymbol(symbol)) return current;
      if (current.includes(symbol) || current.length >= BRAKE_MAX_EXTRA_ASSETS) return current;
      return [...current, symbol];
    });
    setSnapshots((current) => ({ ...current, [symbol]: snapshot }));
  }, []);

  const handleRemoveExtra = useCallback((symbol: string) => {
    if (isBaseBrakeAssetSymbol(symbol)) return;
    setExtraSymbols((current) => current.filter((item) => item !== symbol));
    setSnapshots((current) => {
      const next = { ...current };
      delete next[symbol];
      return next;
    });
    setQuotes((current) => {
      const next = { ...current };
      delete next[symbol];
      return next;
    });
    setCompareQuotes((current) => {
      const next = { ...current };
      delete next[symbol];
      return next;
    });
    setCompareQuoteLoading((current) => {
      const next = { ...current };
      delete next[symbol];
      return next;
    });
    setCompareA((current) => (current === symbol ? "" : current));
    setCompareB((current) => (current === symbol ? "" : current));
    setSelectedSymbol((current) => (current === symbol ? "BTCUSDT" : current));
    // A pílula removida deixa de existir: devolve o foco ao ativo selecionado.
    window.setTimeout(() => selectedPillRef.current?.focus(), 0);
  }, []);

  const submitAdd = async () => {
    if (addBusy) return;
    const candidate = toBrakeSpotSymbol(addQuery);
    if (!candidate) {
      setAddError("Informe um ticker de criptomoeda válido (ex.: XRP).");
      return;
    }
    if (allSymbols.includes(candidate)) {
      setAddError("Este ativo já está no radar.");
      return;
    }
    if (extraSymbols.length >= BRAKE_MAX_EXTRA_ASSETS) {
      setAddError(limitNotice);
      return;
    }
    setAddBusy(true);
    setAddError("");
    try {
      const [snapshot, quote] = await Promise.all([
        fetchBrakeKlines(undefined, candidate),
        fetchBrakeSpotQuote(candidate).catch(() => null),
      ]);
      if (!snapshot.h1.length || !snapshot.m15.length) {
        setAddError("Dados históricos insuficientes (1h/15m) para este ativo.");
        return;
      }
      if (!quote || quote.price === null || quote.price <= 0) {
        setAddError("Cotação correspondente indisponível para este par Binance Spot.");
        return;
      }
      handleAddExtra(candidate, snapshot);
      setCompareQuotes((current) => ({ ...current, [candidate]: quote }));
      setAddQuery("");
      setAddError("");
      setAddOpen(false);
      setSelectedSymbol(candidate);
    } catch {
      setAddError(
        "Ativo não compatível com o Radar de Reversão. Aceitos apenas criptoativos da Binance Spot com candles 1h/15m disponíveis.",
      );
    } finally {
      setAddBusy(false);
    }
  };

  const selectedAsset = assets.find((asset) => asset.symbol === selectedSymbol) ?? assets[0];
  const selectedSnapshot = snapshots[selectedSymbol] ?? null;
  const selectedQuote = quoteFor(selectedSymbol) ?? { price: null, changePct24h: null };
  const selectedQuoteStatus: RemoteStatus = quoteStates[selectedSymbol]
    ?? { state: selectedQuote.price !== null ? "ready" : "loading", updatedAt: null };
  const selectedSnapshotStatus: RemoteStatus = snapshotStates[selectedSymbol]
    ?? { state: selectedSnapshot ? "ready" : "loading", updatedAt: selectedSnapshot?.fetchedAt ?? null };

  return (
    <section className="radarReversal" aria-label="Radar de Reversão">
      <div className="rrShell">
        <div className="rrHead">
          <div className="rrHeadMain">
            <span className="rrKicker">CANDLES FECHADOS</span>
            <h3 className="rrTitle">RADAR DE REVERSÃO</h3>
          </div>
          <span className="rrSource">
            {tab === "fundos" && mode === "fast"
              ? "BINANCE SPOT · 5M + 15M + 1H"
              : "BINANCE SPOT · 15M + 1H"}
          </span>
        </div>
        <div className="rrTabs" role="tablist" aria-label="Radar de reversão">
          <div className="rrTabGroup" role="tablist" aria-label="Estratégia">
            <span className="rrTabGroupLabel">ESTRATÉGIA</span>
            <div className="rrTabGroupBtns">
              {(["fundos", "topos"] as const).map((tabName) => (
                <button
                  key={tabName}
                  type="button"
                  role="tab"
                  id={`rr-tab-${tabName}`}
                  aria-selected={tab === tabName}
                  tabIndex={tab === tabName ? 0 : -1}
                  className="rrTab"
                  onClick={() => setTab(tabName)}
                >
                  {tabName === "fundos" ? "CAÇA-FUNDOS" : "CAÇA-TOPOS"}
                </button>
              ))}
            </div>
          </div>
          <div className="rrTabGroup" role="group" aria-label="Modo">
            <span className="rrTabGroupLabel">MODO</span>
            <div className="rrTabGroupBtns">
              <button type="button" className={`rrModeTab ${mode === "fast" ? "active" : ""}`} aria-pressed={mode === "fast"} onClick={() => setMode("fast")}>RÁPIDO</button>
              <button type="button" className={`rrModeTab ${mode === "conservative" ? "active" : ""}`} aria-pressed={mode === "conservative"} onClick={() => setMode("conservative")}>CONSERVADOR</button>
            </div>
          </div>
        </div>

        <div className="rrAssets" role="group" aria-label="Ativos monitorados">
          {assets.map((asset) => {
            const status = pillReading(snapshots[asset.symbol], now, tab, mode);
            return (
              <div className="rrAssetWrap" key={asset.symbol}>
                <button
                  type="button"
                  ref={selectedSymbol === asset.symbol ? selectedPillRef : null}
                  className={`rrAsset tone-${status.tone}${asset.base ? "" : " removable"}`}
                  aria-pressed={selectedSymbol === asset.symbol}
                  aria-label={`Selecionar ${asset.name} (${asset.ticker})`}
                  title={asset.name}
                  onClick={() => setSelectedSymbol(asset.symbol)}
                >
                  <span>
                    <i aria-hidden="true" />
                    {asset.ticker}
                  </span>
                  <small>{status.label}</small>
                </button>
                {!asset.base && (
                  <button
                    type="button"
                    className="rrPillRemove"
                    aria-label={`Remover ${asset.ticker}`}
                    title={`Remover ${asset.ticker}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      event.preventDefault();
                      handleRemoveExtra(asset.symbol);
                    }}
                  >
                    ×
                  </button>
                )}
              </div>
            );
          })}

          <button
            type="button"
            className={`rrActionPill rrAddPill ${addOpen ? "active" : ""}`}
            onClick={() => {
              if (addDisabled) return;
              setAddOpen((current) => !current);
              setAddError("");
              if (compareOpen) setCompareOpen(false);
            }}
            aria-expanded={addOpen}
            aria-label="Adicionar ativo ao radar"
            title={addDisabled ? "Limite de 3 ativos adicionais atingido" : "Buscar e incluir ativo compatível"}
            disabled={addDisabled}
          >
            <b>+ ATIVO</b>
          </button>
          <button
            type="button"
            className={`rrActionPill rrComparePill ${compareOpen ? "active" : ""}`}
            onClick={() => {
              setCompareOpen((current) => !current);
              if (!compareOpen) setAddOpen(false);
            }}
            aria-expanded={compareOpen}
            aria-label="Comparar ativos"
            title="Comparar dois ativos no modo técnico atual"
          >
            <b>COMPARAR</b>
          </button>
        </div>

        {addDisabled && (
          <p className="rrLimitNotice" role="status">
            {limitNotice}
          </p>
        )}

        {addOpen && (
          <div className="rrAddPanel" role="region" aria-label="Buscar ativo para o radar">
            <div className="rrAddForm">
              <label className="rrAddLabel" htmlFor="rr-add-input">
                Buscar cripto (Binance Spot)
              </label>
              <div className="rrAddRow">
                <input
                  id="rr-add-input"
                  ref={addInputRef}
                  className="rrAddInput"
                  value={addQuery}
                  onChange={(event) => setAddQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void submitAdd();
                    }
                    if (event.key === "Escape") setAddOpen(false);
                  }}
                  placeholder="XRP"
                  type="search"
                  enterKeyHint="search"
                  autoCapitalize="characters"
                  spellCheck={false}
                  autoComplete="off"
                  disabled={addBusy}
                />
                <button
                  type="button"
                  className="rrAddSubmit"
                  onClick={() => void submitAdd()}
                  disabled={addBusy || addDisabled}
                >
                  {addBusy ? "Validando…" : "Incluir"}
                </button>
                <button
                  type="button"
                  className="rrAddCancel"
                  onClick={() => setAddOpen(false)}
                  disabled={addBusy}
                >
                  Fechar
                </button>
              </div>
              <p className="rrAddHint">
                Somente criptomoedas da Binance Spot com candles 1h/15m compatíveis com o radar.
                Máx. 3 adicionais.
              </p>
              {addError && (
                <p className="rrAddError" role="alert">
                  {addError}
                </p>
              )}
            </div>
          </div>
        )}

        {compareOpen && (
          <RadarComparePanel
            mode={tab}
            strategyMode={mode}
            symbols={validCompareSymbols}
            readings={readings}
            quotes={Object.fromEntries(
              [compareA, compareB].filter(Boolean).map((symbol) => [symbol, quoteFor(symbol)]),
            )}
            quoteLoading={compareQuoteLoading}
            a={compareA}
            b={compareB}
            onChangeA={setCompareA}
            onChangeB={setCompareB}
            onClose={() => setCompareOpen(false)}
          />
        )}
      </div>

      <div className="rrPanel" role="tabpanel">
        {tab === "fundos" ? (
          <BtcBrakeRadar
            asset={selectedAsset}
            snapshot={selectedSnapshot}
            now={now}
            currentPrice={selectedQuote.price ?? undefined}
            dailyChangePct={selectedQuote.changePct24h}
            quoteState={selectedQuoteStatus.state}
            quoteUpdatedAt={selectedQuoteStatus.updatedAt}
            chartState={selectedSnapshotStatus.state}
            mode={mode}
          />
        ) : (
          <BtcTopRadar
            asset={selectedAsset}
            snapshot={selectedSnapshot}
            now={now}
            livePrice={selectedQuote.price}
            dailyChangePct={selectedQuote.changePct24h}
            quoteState={selectedQuoteStatus.state}
            quoteUpdatedAt={selectedQuoteStatus.updatedAt}
            chartState={selectedSnapshotStatus.state}
          />
        )}
      </div>
    </section>
  );
}

export default BtcRadarReversal;

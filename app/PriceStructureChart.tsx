"use client";

import { useEffect, useRef, useState } from "react";
import {
  formatChartPrice,
  formatVisibleExtremesPct,
  hasEligibleVolumeFlow,
  mountChartEngine,
  visibleExtremesLabel,
  type ChartDrawMode,
  type ChartEngineInstance,
  type ChartOverlayContext,
  type ChartReadout,
  type ChartScaleMode,
  type ChartWindowStats,
} from "../lib/chart-engine";
import { neighboringAsset } from "../lib/asset-navigation";
import { displayAsset } from "../lib/config";
import {
  createMarkersSyncController,
  type MarkersSyncController,
  type SyncStatus,
} from "../lib/markers-sync";
import type { ChartMarket } from "../lib/market-search";
import type { Candle } from "../lib/types";
import { useGlobalAlerts } from "./GlobalAlertContext";

type Props = {
  asset: string;
  assetName?: string;
  ticker: string;
  market?: ChartMarket;
  assets?: string[];
  onSelectAsset?: (asset: string) => void;
  onSearchAsset?: (query: string, market: ChartMarket) => boolean | void;
  periods?: readonly string[];
  onChangePeriod?: (period: string) => void;
  candles: Candle[];
  currentPrice: number;
  currency: string;
  loading: boolean;
  errorMessage?: string;
  period: string;
  resistance: number;
  support: number;
  atr: number;
  /** Stream @kline sem conexão: o HUD de volume marca estado discreto "(pausado)". */
  volumeStreamPaused?: boolean;
};

type ChartTheme = "dark" | "light";

const CHART_THEME_KEY = "termometro:chart-theme";
const CHART_FS_VOLUME_KEY = "termometro:chart-fs-volume";
const POLL_INTERVAL_MS = 30_000;

function formatOhlcDate(time: number, period: string): string {
  const options: Intl.DateTimeFormatOptions =
    period === "15M" || period === "1H" || period === "4H"
      ? { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }
      : { day: "2-digit", month: "short", year: "2-digit" };
  return new Date(time).toLocaleString("pt-BR", { ...options, timeZone: "America/Sao_Paulo" });
}

function isEditableTarget(el: EventTarget | null): boolean {
  if (!el || typeof el !== "object") return false;
  const node = el as { tagName?: string; isContentEditable?: boolean };
  const tag = String(node.tagName || "").toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(node.isContentEditable);
}

export default function PriceStructureChart({
  asset,
  assetName = "",
  ticker,
  market = "CRIPTO",
  assets = [],
  onSelectAsset,
  onSearchAsset,
  periods = [],
  onChangePeriod,
  candles,
  currentPrice,
  currency,
  loading,
  errorMessage = "",
  period,
  resistance,
  support,
  atr,
  volumeStreamPaused = false,
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<ChartEngineInstance | null>(null);
  const syncRef = useRef<MarkersSyncController | null>(null);

  const [theme, setTheme] = useState<ChartTheme>("dark");
  const [scale, setScale] = useState<ChartScaleMode>("auto");
  const [drawMode, setDrawMode] = useState<ChartDrawMode>(null);
  const [selectedDrawingId, setSelectedDrawingId] = useState<string | null>(null);
  const [readout, setReadout] = useState<ChartReadout | null>(null);
  const [windowStats, setWindowStats] = useState<ChartWindowStats | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showFsVolume, setShowFsVolume] = useState(() => {
    if (typeof window === "undefined") return true;
    try {
      return window.localStorage.getItem(CHART_FS_VOLUME_KEY) !== "0";
    } catch {
      return true;
    }
  });
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("ready");
  const [isTouchDevice, setIsTouchDevice] = useState(false);
  const [isMobileLandscape, setIsMobileLandscape] = useState(false);
  const [searchMarket, setSearchMarket] = useState<ChartMarket>(market);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchFeedback, setSearchFeedback] = useState("");
  const [assetPopoverOpen, setAssetPopoverOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const shouldFocusSearchRef = useRef(false);
  const assetPopoverRef = useRef<HTMLDivElement | null>(null);
  const assetTriggerRef = useRef<HTMLButtonElement | null>(null);
  const searchBtnRef = useRef<HTMLButtonElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const moreBtnRef = useRef<HTMLButtonElement | null>(null);

  const markerAsset = ticker || asset;
  const isEligibleCrypto =
    market === "CRIPTO" && currency === "USDT" && hasEligibleVolumeFlow(candles);
  const volumeSubpanelActive = isFullscreen && isEligibleCrypto && showFsVolume;

  // Preserva integralmente a lógica de alertas e níveis S/R do Termômetro 2.0:
  // usa níveis congelados/armazenados quando o alerta não é PREDEFINED e coincide com o período atual.
  const { configs, toggleAlert } = useGlobalAlerts();
  const symbol = `${ticker}USDT`;
  const alertConfig = configs[symbol];
  const isAlertEnabled = alertConfig?.enabled ?? false;
  const showStoredLevels = alertConfig?.source !== "PREDEFINED" && alertConfig?.period === period;
  const displayedSupport = showStoredLevels && alertConfig ? alertConfig.support : support;
  const displayedResistance = showStoredLevels && alertConfig ? alertConfig.resistance : resistance;

  // Refs sempre atualizadas para o motor imperativo sem remontar o canvas
  const overlayDataRef = useRef({
    support: displayedSupport,
    resistance: displayedResistance,
    currentPrice,
    currency,
    theme,
  });
  const markerAssetRef = useRef(markerAsset);
  const prevContextRef = useRef<{ assetKey: string; period: string } | null>(null);
  const bodyScrollLockRef = useRef<{ scrollY: number; active: boolean }>({ scrollY: 0, active: false });

  useEffect(() => {
    overlayDataRef.current = {
      support: displayedSupport,
      resistance: displayedResistance,
      currentPrice,
      currency,
      theme,
    };
    engineRef.current?.draw();
  }, [displayedSupport, displayedResistance, currentPrice, currency, theme]);

  useEffect(() => {
    markerAssetRef.current = markerAsset;
  }, [markerAsset]);

  useEffect(() => {
    setSearchMarket(market);
  }, [market]);

  useEffect(() => {
    setSearchFeedback("");
    setAssetPopoverOpen(false);
    setMoreMenuOpen(false);
    setWindowStats(null);
  }, [ticker, period]);

  // Foca o input apenas quando o popover é aberto pela lupa
  useEffect(() => {
    if (!assetPopoverOpen || !shouldFocusSearchRef.current) return;
    shouldFocusSearchRef.current = false;
    const raf = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [assetPopoverOpen]);

  // Fecha popovers ao clicar fora ou pressionar Esc
  useEffect(() => {
    if (!assetPopoverOpen && !moreMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (
        assetPopoverOpen &&
        !assetPopoverRef.current?.contains(target) &&
        !assetTriggerRef.current?.contains(target) &&
        !searchBtnRef.current?.contains(target)
      ) {
        setAssetPopoverOpen(false);
      }
      if (
        moreMenuOpen &&
        !moreMenuRef.current?.contains(target) &&
        !moreBtnRef.current?.contains(target)
      ) {
        setMoreMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setAssetPopoverOpen(false);
      setMoreMenuOpen(false);
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [assetPopoverOpen, moreMenuOpen]);

  // Hidratação segura de tema e detecção de dispositivo touch (somente client)
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(CHART_THEME_KEY);
      if (saved === "light" || saved === "dark") {
        setTheme(saved);
      }
    } catch {
      // localStorage indisponível
    }

    const mq = window.matchMedia?.("(hover: none) and (pointer: coarse)");
    const landscapeMq = window.matchMedia?.("(orientation: landscape) and (max-height: 540px)");
    const updateTouch = () => {
      setIsTouchDevice(Boolean(mq?.matches || window.innerWidth <= 768));
      setIsMobileLandscape(Boolean(landscapeMq?.matches));
    };
    updateTouch();
    mq?.addEventListener?.("change", updateTouch);
    landscapeMq?.addEventListener?.("change", updateTouch);
    window.addEventListener("resize", updateTouch);
    return () => {
      mq?.removeEventListener?.("change", updateTouch);
      landscapeMq?.removeEventListener?.("change", updateTouch);
      window.removeEventListener("resize", updateTouch);
    };
  }, []);

  // Instância encapsulada do controlador de sync V2 (sem vazar entre montagens/HMR)
  useEffect(() => {
    const controller = createMarkersSyncController({
      onRemoteDrawings(targetAsset, drawings) {
        if (targetAsset === markerAssetRef.current) {
          engineRef.current?.setDrawings(drawings);
        }
      },
      onSyncStatusChange(targetAsset, status) {
        if (targetAsset === markerAssetRef.current) {
          setSyncStatus(status);
        }
      },
    });
    syncRef.current = controller;
    return () => {
      controller.destroy();
      if (syncRef.current === controller) {
        syncRef.current = null;
      }
    };
  }, []);

  // Montagem única do motor Canvas 2D (zero remount no tick ao vivo)
  useEffect(() => {
    const panel = containerRef.current;
    if (!panel) return;

    const drawOverlay = ({ ctx, bottom, plot, low, high, y, registerAxisBadge }: ChartOverlayContext) => {
      const {
        support: sup,
        resistance: res,
        currentPrice: cur,
        currency: curCcy,
        theme: activeTheme,
      } = overlayDataRef.current;

      const isLight = activeTheme === "light";
      const resColor = isLight ? "#d92b4b" : "#ff5b67";
      const supColor = isLight ? "#008f5a" : "#2ee8c2";
      const priceColor = isLight ? "#1d6fe2" : "#4aa8ff";

      ctx.save();
      try {
        ctx.beginPath();
        ctx.rect(0, 0, plot, bottom);
        ctx.clip();

        const drawLevelLine = (value: number, stroke: string) => {
          if (!(value > 0) || !Number.isFinite(value)) return;
          if (value < low || value > high) return;
          const py = y(value);
          if (!Number.isFinite(py) || py < 0 || py > bottom) return;
          ctx.save();
          ctx.beginPath();
          ctx.setLineDash([5, 4]);
          ctx.strokeStyle = stroke;
          ctx.lineWidth = 1.25;
          ctx.moveTo(0, py);
          ctx.lineTo(plot, py);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();
        };

        drawLevelLine(res, resColor);
        drawLevelLine(sup, supColor);
        drawLevelLine(cur, priceColor);
      } finally {
        ctx.restore();
      }

      // Ancora badges de Resistência (R), Suporte (S) e Preço Atual no eixo Y
      const step = (high - low) / 5;
      const registerBadge = (
        value: number,
        prefix: string,
        bg: string,
        textColor: string,
      ) => {
        if (!(value > 0) || !Number.isFinite(value) || value < low || value > high) return;
        const py = y(value);
        if (!Number.isFinite(py)) return;
        const label = `${prefix}${formatChartPrice(value, curCcy, step)}`;
        if (typeof registerAxisBadge === "function") {
          registerAxisBadge({ py, text: label, bg, color: textColor });
        }
      };

      registerBadge(res, "R ", resColor, "#ffffff");
      registerBadge(sup, "S ", supColor, isLight ? "#ffffff" : "#07100c");
      registerBadge(cur, "", priceColor, "#ffffff");
    };

    const engine = mountChartEngine(panel, {
      kind: "crypto",
      candles: [],
      currency: overlayDataRef.current.currency,
      limit: 300,
      compact: true,
      nonNegative: true,
      overlay: drawOverlay,
      onWindowStats: (stats) => setWindowStats(stats),
      onReadoutChange: setReadout,
      onScaleChange: setScale,
      onDrawModeChange: setDrawMode,
      onSelectionChange: setSelectedDrawingId,
      onDrawingsChange(nextDrawings) {
        const currentAsset = markerAssetRef.current;
        void syncRef.current?.push(currentAsset, nextDrawings);
      },
    });

    engineRef.current = engine;
    return () => {
      engine.destroy();
      if (engineRef.current === engine) {
        engineRef.current = null;
      }
    };
  }, []);

  // Atualização imperativa de candles (reseta viewport APENAS quando ativo ou período muda)
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const prev = prevContextRef.current;
    const contextChanged = !prev || prev.assetKey !== markerAsset || prev.period !== period;
    prevContextRef.current = { assetKey: markerAsset, period };
    engine.update(
      {
        candles,
        currency,
        nonNegative: true,
        compactLandscape: isMobileLandscape,
        showVolumeSubpanel: volumeSubpanelActive,
        volumeStreamPaused,
      },
      contextChanged,
    );
  }, [candles, currency, markerAsset, period, isMobileLandscape, volumeSubpanelActive, volumeStreamPaused]);

  useEffect(() => {
    try {
      window.localStorage.setItem(CHART_FS_VOLUME_KEY, showFsVolume ? "1" : "0");
    } catch {
      // localStorage indisponível
    }
  }, [showFsVolume]);

  // Carga local + sync remoto V2 por ativo (sem timeframe) + polling discreto
  useEffect(() => {
    const controller = syncRef.current;
    const engine = engineRef.current;
    if (!controller || !engine) return;

    const local = controller.loadLocal(markerAsset);
    engine.setDrawings(local);
    setSyncStatus(controller.getStatus(markerAsset));
    void controller.pull(markerAsset);

    const onVisibility = () => {
      if (!document.hidden) {
        void controller.pull(markerAsset);
      }
    };
    const timer = window.setInterval(() => {
      if (!document.hidden) {
        void controller.pull(markerAsset);
      }
    }, POLL_INTERVAL_MS);

    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      controller.abortPendingPull();
    };
  }, [markerAsset]);

  // Atalhos globais seguros (Esc para sair de tela cheia/desenho, Delete/Backspace para apagar desenho)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) return;
      const engine = engineRef.current;
      if (e.key === "Escape") {
        if (engine?.getDrawMode()) {
          engine.setDrawMode(null);
          e.preventDefault();
          return;
        }
        if (isFullscreen) {
          const fsEl =
            document.fullscreenElement ||
            (document as Document & { webkitFullscreenElement?: Element | null }).webkitFullscreenElement;
          if (!fsEl) {
            setIsFullscreen(false);
            e.preventDefault();
          }
        }
      } else if ((e.key === "Delete" || e.key === "Backspace") && engine?.getSelectedDrawingId()) {
        if (engine.deleteSelectedDrawing()) {
          e.preventDefault();
        }
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isFullscreen]);

  // Sincronização da Fullscreen API nativa + lock de scroll no body compatível com iOS
  useEffect(() => {
    const onFsChange = () => {
      const container = containerRef.current;
      const fsEl =
        document.fullscreenElement ||
        (document as Document & { webkitFullscreenElement?: Element | null }).webkitFullscreenElement;
      if (container && fsEl === container) {
        setIsFullscreen(true);
      } else if (!fsEl) {
        setIsFullscreen(false);
      }
      window.requestAnimationFrame(() => engineRef.current?.draw());
    };

    document.addEventListener("fullscreenchange", onFsChange);
    document.addEventListener("webkitfullscreenchange", onFsChange);
    return () => {
      document.removeEventListener("fullscreenchange", onFsChange);
      document.removeEventListener("webkitfullscreenchange", onFsChange);
    };
  }, []);

  useEffect(() => {
    if (isFullscreen) {
      if (!bodyScrollLockRef.current.active) {
        const scrollY = window.scrollY;
        bodyScrollLockRef.current = { scrollY, active: true };
        document.documentElement.classList.add("chartFullscreenLock");
        document.body.classList.add("chartFullscreenLock");
        document.body.style.top = `-${scrollY}px`;
      }
    } else if (bodyScrollLockRef.current.active) {
      const { scrollY } = bodyScrollLockRef.current;
      bodyScrollLockRef.current = { scrollY: 0, active: false };
      document.documentElement.classList.remove("chartFullscreenLock");
      document.body.classList.remove("chartFullscreenLock");
      document.body.style.top = "";
      window.scrollTo({ top: scrollY, behavior: "auto" });
    }

    const frame = window.requestAnimationFrame(() => engineRef.current?.draw());
    return () => window.cancelAnimationFrame(frame);
  }, [isFullscreen]);

  useEffect(() => {
    return () => {
      if (bodyScrollLockRef.current.active) {
        const { scrollY } = bodyScrollLockRef.current;
        bodyScrollLockRef.current = { scrollY: 0, active: false };
        document.documentElement.classList.remove("chartFullscreenLock");
        document.body.classList.remove("chartFullscreenLock");
        document.body.style.top = "";
        window.scrollTo({ top: scrollY, behavior: "auto" });
      }
    };
  }, []);

  const handleToggleTheme = () => {
    const next: ChartTheme = theme === "dark" ? "light" : "dark";
    setTheme(next);
    try {
      window.localStorage.setItem(CHART_THEME_KEY, next);
    } catch {
      // ignorar
    }
  };

  const handleScaleChange = (next: ChartScaleMode) => {
    setScale(next);
    engineRef.current?.setScale(next);
  };

  const handleGoToNow = () => {
    engineRef.current?.goToNow();
  };

  const handleEnterFullscreen = async () => {
    setIsFullscreen(true);
    const el = containerRef.current as
      | (HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> | void })
      | null;
    try {
      if (el?.requestFullscreen) {
        await el.requestFullscreen();
      } else if (el?.webkitRequestFullscreen) {
        await el.webkitRequestFullscreen();
      }
    } catch {
      // Fallback CSS (.is-chart-fullscreen) já ativo — principal no iOS Safari
    }
  };

  const handleExitFullscreen = async () => {
    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => Promise<void> | void;
    };
    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      } else if (doc.webkitFullscreenElement && doc.webkitExitFullscreen) {
        await doc.webkitExitFullscreen();
      }
    } catch {
      // ignorar
    } finally {
      setIsFullscreen(false);
    }
  };

  const handleToggleFullscreen = () => {
    if (isFullscreen) {
      void handleExitFullscreen();
    } else {
      void handleEnterFullscreen();
    }
  };

  const handleToggleDrawMode = (mode: "hline" | "ray") => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.setDrawMode(engine.getDrawMode() === mode ? null : mode);
  };

  const handleDeleteDrawings = () => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.setDrawMode(null);
    if (!engine.deleteSelectedDrawing()) {
      engine.clearDrawings();
    }
  };

  const scrollChipIntoView = (assetValue: string) => {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        containerRef.current
          ?.querySelector(`[data-chart-asset=${JSON.stringify(assetValue)}]`)
          ?.scrollIntoView({ behavior: "smooth", inline: "center" });
      });
    });
  };

  const stepAsset = (delta: number) => {
    if (!assets.length || !onSelectAsset) return;
    const next = neighboringAsset(assets, ticker || asset, delta);
    if (!next) return;
    onSelectAsset(next);
    scrollChipIntoView(next);
  };

  const handleFullscreenSearch = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!onSearchAsset) return;
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSearchFeedback("Digite o código do ativo");
      return;
    }
    const ok = onSearchAsset(trimmed, searchMarket);
    if (ok === false) {
      setSearchFeedback("Código de ativo inválido");
      return;
    }
    setSearchFeedback("");
    setAssetPopoverOpen(false);
    if (typeof document !== "undefined" && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  };

  const fsSearchPlaceholder =
    searchMarket === "B3" ? "PETR4" : searchMarket === "STOCKS" ? "NVDA" : "BTC";
  const fsStatusMessage = searchFeedback || errorMessage;
  const watermarkLabel = assetName ? `${asset} · ${assetName}` : asset;
  const hasCandles = candles.length >= 2;
  const visibleExtremes = windowStats?.extremes ?? null;
  const extremesStep = windowStats?.step ?? Infinity;

  return (
    <div
      ref={containerRef}
      className={`priceChart realPriceChart chartV2 ${isFullscreen ? "is-chart-fullscreen" : ""}`}
      data-chart-theme={theme}
      aria-busy={loading}
    >
      <div className="chartV2Toolbar">
        <div className="chartV2Identity">
          <strong>{asset}</strong>
          {assetName && (
            <em className="chartV2AssetName" title={assetName}>
              {assetName}
            </em>
          )}
          <span>
            {period} · {currency}
          </span>
          {syncStatus === "unavailable" && (
            <span className="chartV2SyncWarn" role="status">
              Sync indisponível
            </span>
          )}
        </div>

        <div className="chartV2LandscapeLeft">
          <button
            ref={assetTriggerRef}
            type="button"
            className="chartV2Btn chartV2AssetTrigger"
            aria-expanded={assetPopoverOpen}
            aria-haspopup="dialog"
            onClick={() => {
              shouldFocusSearchRef.current = false;
              setMoreMenuOpen(false);
              setAssetPopoverOpen((open) => !open);
            }}
          >
            <span>{asset}</span>
            <span aria-hidden="true">▾</span>
          </button>

          {periods.length > 0 && onChangePeriod && (
            <div className="chartV2InlinePeriods" role="group" aria-label="Timeframe">
              {periods.map((p) => (
                <button
                  key={`inline-period-${p}`}
                  type="button"
                  className={`chartV2PeriodGhost ${period === p ? "active" : ""}`}
                  aria-pressed={period === p}
                  onClick={() => onChangePeriod(p)}
                >
                  {p}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="chartV2Actions">
          {!isTouchDevice && (
            <div className="chartV2DrawGroup" role="group" aria-label="Ferramentas de desenho">
              <button
                type="button"
                className={`chartV2Btn ${drawMode === "hline" ? "active" : ""}`}
                aria-pressed={drawMode === "hline"}
                onClick={() => handleToggleDrawMode("hline")}
                title="Linha horizontal (1 clique)"
              >
                Linha H
              </button>
              <button
                type="button"
                className={`chartV2Btn ${drawMode === "ray" ? "active" : ""}`}
                aria-pressed={drawMode === "ray"}
                onClick={() => handleToggleDrawMode("ray")}
                title="Raio / linha de tendência (2 cliques)"
              >
                Raio
              </button>
              <button
                type="button"
                className="chartV2Btn"
                onClick={handleDeleteDrawings}
                title={selectedDrawingId ? "Apagar desenho selecionado" : "Limpar desenhos do ativo"}
              >
                Apagar
              </button>
            </div>
          )}

          <button
            ref={searchBtnRef}
            type="button"
            className="chartV2Btn chartV2SearchBtn"
            aria-label="Buscar ativo"
            aria-expanded={assetPopoverOpen}
            aria-haspopup="dialog"
            title="Buscar ativo"
            onClick={() => {
              shouldFocusSearchRef.current = !assetPopoverOpen;
              setMoreMenuOpen(false);
              setAssetPopoverOpen((open) => !open);
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="11" cy="11" r="7" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
          </button>

          <button
            type="button"
            className="chartV2Btn chartV2ThemeBtn"
            onClick={handleToggleTheme}
            aria-pressed={theme === "dark"}
            aria-label={theme === "dark" ? "Ativar modo claro no gráfico" : "Ativar modo escuro no gráfico"}
            title={theme === "dark" ? "Modo claro (Dia)" : "Modo escuro (Noite)"}
          >
            {theme === "dark" ? "☀" : "☾"}
          </button>

          <select
            className="chartV2Select"
            data-scale
            aria-label="Escala de preços"
            value={scale}
            onChange={(e) => handleScaleChange(e.target.value === "manual" ? "manual" : "auto")}
          >
            <option value="auto">Auto</option>
            <option value="manual">Manual</option>
          </select>

          <button type="button" className="chartV2Btn" data-now onClick={handleGoToNow}>
            Agora
          </button>

          <button
            type="button"
            onClick={() => toggleAlert(symbol, support, resistance, "GRAPH", period, currentPrice, atr)}
            className={`alertToggleBtn ${isAlertEnabled ? "active" : ""}`}
            aria-pressed={isAlertEnabled}
            title={
              isAlertEnabled
                ? "Desativar alertas de suporte e resistência"
                : "Ativar alertas de suporte e resistência"
            }
          >
            <span aria-hidden="true">{isAlertEnabled ? "🔔" : "🔕"}</span>
            <span className="chartV2AlertLabel"> Alertas</span>
          </button>

          <button
            type="button"
            className={`chartV2Btn ${isFullscreen ? "chartV2ExitBtn" : ""}`}
            data-fullscreen
            onClick={handleToggleFullscreen}
          >
            {isFullscreen ? "Sair" : "Tela cheia"}
          </button>

          <div className="chartV2MoreWrap">
            <button
              ref={moreBtnRef}
              type="button"
              className="chartV2Btn chartV2MoreBtn"
              aria-label="Mais opções"
              title="Mais opções"
              aria-expanded={moreMenuOpen}
              aria-haspopup="menu"
              onClick={() => {
                setAssetPopoverOpen(false);
                setMoreMenuOpen((open) => !open);
              }}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
            </button>
            {moreMenuOpen && (
              <div ref={moreMenuRef} className="chartV2MoreMenu" role="menu" aria-label="Opções do gráfico">
                <button
                  type="button"
                  role="menuitem"
                  className="chartV2MoreItem"
                  onClick={() => {
                    handleToggleTheme();
                    setMoreMenuOpen(false);
                  }}
                >
                  <span>{theme === "dark" ? "☀ Modo claro" : "☾ Modo escuro"}</span>
                </button>
                <div className="chartV2MoreScaleGroup" role="group" aria-label="Escala de preços">
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={scale === "auto"}
                    className={`chartV2MoreItem ${scale === "auto" ? "active" : ""}`}
                    onClick={() => {
                      handleScaleChange("auto");
                      setMoreMenuOpen(false);
                    }}
                  >
                    Escala: Auto
                  </button>
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={scale === "manual"}
                    className={`chartV2MoreItem ${scale === "manual" ? "active" : ""}`}
                    onClick={() => {
                      handleScaleChange("manual");
                      setMoreMenuOpen(false);
                    }}
                  >
                    Escala: Manual
                  </button>
                </div>
                {isFullscreen && isEligibleCrypto && (
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={showFsVolume}
                    className={`chartV2MoreItem ${showFsVolume ? "active" : ""}`}
                    onClick={() => {
                      setShowFsVolume((v) => !v);
                      setMoreMenuOpen(false);
                    }}
                  >
                    <span>Vol C/V</span>
                    <span>{showFsVolume ? "ON" : "OFF"}</span>
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  className={`chartV2MoreItem ${isFullscreen ? "danger" : ""}`}
                  onClick={() => {
                    setMoreMenuOpen(false);
                    handleToggleFullscreen();
                  }}
                >
                  <span>{isFullscreen ? "Sair da tela cheia" : "Tela cheia"}</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {assetPopoverOpen && (
          <div
            ref={assetPopoverRef}
            className="chartV2AssetPopover"
            role="dialog"
            aria-label="Selecionar ou buscar ativo"
          >
            {onSearchAsset && (
              <form className="chartV2PopoverSearch" onSubmit={handleFullscreenSearch}>
                <select
                  className="chartV2Select chartV2FsMarket"
                  aria-label="Mercado da busca"
                  value={searchMarket}
                  onChange={(e) => {
                    setSearchMarket(e.target.value as ChartMarket);
                    setSearchFeedback("");
                  }}
                >
                  <option value="CRIPTO">CRIPTO</option>
                  <option value="STOCKS">STOCKS</option>
                  <option value="B3">B3</option>
                </select>
                <input
                  ref={searchInputRef}
                  className="chartV2FsInput"
                  type="search"
                  aria-label="Buscar ativo"
                  placeholder={fsSearchPlaceholder}
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value.toUpperCase());
                    if (searchFeedback) setSearchFeedback("");
                  }}
                  enterKeyHint="search"
                  autoCapitalize="characters"
                  spellCheck={false}
                  autoComplete="off"
                />
                <button type="submit" className="chartV2Btn chartV2FsSubmit">
                  Ir
                </button>
              </form>
            )}

            {onSearchAsset && (loading ? (
              <span className="chartV2FsStatus loading" role="status" aria-live="polite">
                Carregando…
              </span>
            ) : fsStatusMessage ? (
              <span className="chartV2FsStatus error" role="alert">
                {fsStatusMessage}
              </span>
            ) : null)}

            {assets.length > 0 && onSelectAsset && (
              <div className="chartV2PopoverAssets" role="list" aria-label="Ativos favoritos">
                {assets.map((item) => {
                  const active = item === (ticker || asset);
                  return (
                    <button
                      key={`pop-asset-${item}`}
                      type="button"
                      data-chart-asset={item}
                      className={`chartV2Chip ${active ? "active" : ""}`}
                      aria-pressed={active}
                      onClick={() => {
                        onSelectAsset(item);
                        setAssetPopoverOpen(false);
                      }}
                    >
                      {displayAsset(item)}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {isFullscreen && (
        <div className="chartV2FsBar" role="toolbar" aria-label="Controles em tela cheia">
          {onSearchAsset && (
            <form className="chartV2FsSearch" onSubmit={handleFullscreenSearch}>
              <select
                className="chartV2Select chartV2FsMarket"
                aria-label="Mercado da busca"
                value={searchMarket}
                onChange={(e) => {
                  setSearchMarket(e.target.value as ChartMarket);
                  setSearchFeedback("");
                }}
              >
                <option value="CRIPTO">CRIPTO</option>
                <option value="STOCKS">STOCKS</option>
                <option value="B3">B3</option>
              </select>
              <input
                className="chartV2FsInput"
                type="search"
                aria-label="Buscar ativo na tela cheia"
                placeholder={fsSearchPlaceholder}
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value.toUpperCase());
                  if (searchFeedback) setSearchFeedback("");
                }}
                enterKeyHint="search"
                autoCapitalize="characters"
                spellCheck={false}
                autoComplete="off"
              />
              <button type="submit" className="chartV2Btn chartV2FsSubmit">
                Ir
              </button>
            </form>
          )}

          {onSearchAsset && (loading ? (
            <span className="chartV2FsStatus loading" role="status" aria-live="polite">
              Carregando…
            </span>
          ) : fsStatusMessage ? (
            <span className="chartV2FsStatus error" role="alert">
              {fsStatusMessage}
            </span>
          ) : null)}

          {assets.length > 0 && onSelectAsset && (
            <div className="chartV2FsAssets">
              <button
                type="button"
                className="chartV2Btn"
                onClick={() => stepAsset(-1)}
                aria-label="Ativo anterior"
              >
                ‹
              </button>
              <div className="chartV2FsAssetList">
                {assets.map((item) => {
                  const active = item === (ticker || asset);
                  return (
                    <button
                      key={`fs-asset-${item}`}
                      type="button"
                      data-chart-asset={item}
                      className={`chartV2Chip ${active ? "active" : ""}`}
                      aria-pressed={active}
                      onClick={() => onSelectAsset(item)}
                    >
                      {displayAsset(item)}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                className="chartV2Btn"
                onClick={() => stepAsset(1)}
                aria-label="Próximo ativo"
              >
                ›
              </button>
            </div>
          )}

          {periods.length > 0 && onChangePeriod && (
            <div className="chartV2FsPeriods" role="group" aria-label="Timeframe em tela cheia">
              {periods.map((p) => (
                <button
                  key={`fs-period-${p}`}
                  type="button"
                  className={`chartV2Chip ${period === p ? "active" : ""}`}
                  aria-pressed={period === p}
                  onClick={() => onChangePeriod(p)}
                >
                  {p}
                </button>
              ))}
            </div>
          )}

          {isEligibleCrypto && (
            <button
              type="button"
              className={`chartV2Chip ${showFsVolume ? "active" : ""}`}
              aria-pressed={showFsVolume}
              aria-label="Alternar volume financeiro de compras e vendas"
              onClick={() => setShowFsVolume((v) => !v)}
              title="Alternar subpainel de Volume Financeiro C/V (USDT) + MA 20"
            >
              Vol C/V
            </button>
          )}
        </div>
      )}

      <div className="chartV2CanvasWrap">
        <div className="chartV2Ohlc" aria-live="polite">
          {readout ? (
            <>
              <span className="chartV2OhlcTime">
                {formatOhlcDate(readout.time, period)}
                {readout.pinned ? " · Fixado" : ""}
              </span>
              <dl>
                <div>
                  <dt>Máx</dt>
                  <dd className="chartV2OhlcMax">{formatChartPrice(readout.high, currency)}</dd>
                </div>
                <div>
                  <dt>Mín</dt>
                  <dd className="chartV2OhlcMin">{formatChartPrice(readout.low, currency)}</dd>
                </div>
              </dl>
            </>
          ) : (
            <span className="chartV2OhlcTime">
              {loading ? "Carregando candles reais…" : "Histórico insuficiente para desenhar o gráfico"}
            </span>
          )}
        </div>

        <div className="chartV2CanvasStage">
          {isFullscreen && (
            <div className="chartV2FsWatermark" aria-hidden="true">
              {watermarkLabel}
            </div>
          )}
          <canvas
            tabIndex={0}
            aria-label={`Gráfico de candles de ${asset} no período ${period}`}
          />
          {assets.length > 0 && onSelectAsset && (
            <>
              <button
                type="button"
                className="chartV2Btn chartV2FooterNavBtn chartV2AxisNavBtn chartV2AxisNavPrev"
                onClick={() => stepAsset(-1)}
                title="Ativo anterior"
                aria-label="Ativo anterior"
              >
                <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                  <polygon points="9,1.5 2.5,6 9,10.5" />
                </svg>
              </button>
              <button
                type="button"
                className="chartV2Btn chartV2FooterNavBtn chartV2AxisNavBtn chartV2AxisNavNext"
                onClick={() => stepAsset(1)}
                title="Próximo ativo"
                aria-label="Próximo ativo"
              >
                <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                  <polygon points="3,1.5 9.5,6 3,10.5" />
                </svg>
              </button>
            </>
          )}
          {!hasCandles && (
            <div className="chartV2EmptyOverlay">
              <span>{loading ? "Carregando candles reais…" : "Histórico insuficiente para desenhar o gráfico"}</span>
            </div>
          )}
        </div>
      </div>

      <div className="chartV2Footer" role="region" aria-label="Controles do gráfico">
        {periods.length > 0 && onChangePeriod && (
          <div className="chartV2FooterPeriods" role="group" aria-label="Timeframe">
            {periods.map((p) => (
              <button
                key={`footer-period-${p}`}
                type="button"
                className={`chartV2Chip ${period === p ? "active" : ""}`}
                aria-pressed={period === p}
                onClick={() => onChangePeriod(p)}
              >
                {p}
              </button>
            ))}
          </div>
        )}

        <div className="chartV2VisibleExtremes">
          {visibleExtremes ? (
            <>
              <span className="chartV2ExtremesLabel">{visibleExtremesLabel(visibleExtremes)}</span>
              <span className={`chartV2ExtremesPct ${visibleExtremes.direction}`}>
                {formatVisibleExtremesPct(visibleExtremes)}
              </span>
              <span className="chartV2ExtremesValues">
                · ↑ {formatChartPrice(visibleExtremes.maxHigh, currency, extremesStep)} ↓{" "}
                {formatChartPrice(visibleExtremes.minLow, currency, extremesStep)}
              </span>
            </>
          ) : (
            <>
              <span className="chartV2ExtremesLabel">Topo-Fundo:</span>
              <span className="chartV2ExtremesPct flat">0,00%</span>
            </>
          )}
        </div>

        {assets.length > 0 && onSelectAsset && (
          <div className="chartV2FooterNav">
            <button
              type="button"
              className="chartV2Btn chartV2FooterNavBtn"
              onClick={() => stepAsset(-1)}
              title="Ativo anterior"
              aria-label="Ativo anterior"
            >
              <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                <polygon points="9,1.5 2.5,6 9,10.5" />
              </svg>
            </button>
            <button
              type="button"
              className="chartV2Btn chartV2FooterNavBtn"
              onClick={() => stepAsset(1)}
              title="Próximo ativo"
              aria-label="Próximo ativo"
            >
              <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                <polygon points="3,1.5 9.5,6 3,10.5" />
              </svg>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

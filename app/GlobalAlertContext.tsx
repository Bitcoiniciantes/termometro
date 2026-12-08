"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { calculateAlertLevels } from "../lib/alert-levels";

export type AlertLevelSource = "GRAPH" | "PREDEFINED" | "MANUAL";

export type AssetAlertConfig = {
  symbol: string;
  support: number;
  resistance: number;
  today: number;
  enabled: boolean;
  source: AlertLevelSource;
  period: string;
};

export type TriggeredAlert = {
  id: string;
  symbol: string;
  type: "SUPPORT" | "RESISTANCE";
  price: number;
  support: number;
  resistance: number;
  timestamp: number;
};

type GlobalAlertState = {
  configs: Record<string, AssetAlertConfig>;
  activeAlerts: TriggeredAlert[];
  toggleAlert: (symbol: string, support?: number, resistance?: number, source?: AlertLevelSource, period?: string, currentPrice?: number, atr?: number) => void;
  removeActiveAlert: (id: string) => void;
  registerManualAlert: (symbol: string, support: number, resistance: number) => void;
  removeConfig: (symbol: string) => void;
};

export const AlertContext = createContext<GlobalAlertState | null>(null);

const STORAGE_KEY = "termometro-global-alert-configs";

const PREDEFINED_ALERTS: Record<string, AssetAlertConfig> = {
  BTCUSDT: { symbol: "BTCUSDT", support: 110000, resistance: 115000, today: 112500, enabled: false, source: "PREDEFINED", period: "1H" },
  ETHUSDT: { symbol: "ETHUSDT", support: 4400, resistance: 4800, today: 4600, enabled: false, source: "PREDEFINED", period: "1H" },
};

function migrateConfig(config: AssetAlertConfig): AssetAlertConfig {
  const midpoint = (config.support + config.resistance) / 2;
  const today = Number.isFinite(config.today) && config.today > config.support && config.today < config.resistance
    ? config.today
    : midpoint;
  return { ...config, today, period: config.period ?? "1H" };
}

function loadPersistedConfigs(): Record<string, AssetAlertConfig> | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, AssetAlertConfig>;
    delete parsed.SOLUSDT;
    return Object.fromEntries(
      Object.entries({ ...PREDEFINED_ALERTS, ...parsed }).map(([symbol, config]) => [symbol, migrateConfig(config)]),
    );
  } catch {
    return null;
  }
}

export function GlobalAlertProvider({
  children,
  livePrices,
}: {
  children: React.ReactNode;
  livePrices: Record<string, number>;
}) {
  const [configs, setConfigs] = useState<Record<string, AssetAlertConfig>>(PREDEFINED_ALERTS);
  const [activeAlerts, setActiveAlerts] = useState<TriggeredAlert[]>([]);
  const prevPricesRef = useRef<Record<string, number>>({});
  const prevAlertIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const prevIds = prevAlertIdsRef.current;
    const hasNewAlert = activeAlerts.some((alert) => !prevIds.has(alert.id));
    prevAlertIdsRef.current = new Set(activeAlerts.map((alert) => alert.id));
    if (hasNewAlert && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("PriceAlertTriggered"));
    }
  }, [activeAlerts]);

  useEffect(() => {
    const persisted = loadPersistedConfigs();
    if (persisted) setConfigs(persisted);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(configs));
    } catch {
      // ignore
    }
  }, [configs]);

  const triggerAlert = useCallback(
    (symbol: string, type: "SUPPORT" | "RESISTANCE", price: number, support: number, resistance: number) => {
      setActiveAlerts((prev) => {
        if (prev.some((a) => a.symbol === symbol && a.type === type)) return prev;
        return [
          ...prev,
          { id: `${symbol}-${type}-${Date.now()}`, symbol, type, price, support, resistance, timestamp: Date.now() },
        ];
      });
    },
    []
  );

  useEffect(() => {
    Object.entries(livePrices).forEach(([priceSymbol, currentPrice]) => {
      if (currentPrice == null || !Number.isFinite(currentPrice)) return;

      const previousPrice = prevPricesRef.current[priceSymbol];
      prevPricesRef.current[priceSymbol] = currentPrice;

      const config = configs[priceSymbol]
        ?? configs[`${priceSymbol}USDT`]
        ?? configs[`${priceSymbol}USD`];
      if (!config?.enabled || previousPrice === undefined) return;

      if (previousPrice < config.resistance && currentPrice >= config.resistance) {
        triggerAlert(config.symbol, "RESISTANCE", currentPrice, config.support, config.resistance);
      }

      if (previousPrice > config.support && currentPrice <= config.support) {
        triggerAlert(config.symbol, "SUPPORT", currentPrice, config.support, config.resistance);
      }
    });
  }, [livePrices, configs, triggerAlert]);

  const toggleAlert = useCallback(
    (
      symbol: string,
      support?: number,
      resistance?: number,
      source: AlertLevelSource = "GRAPH",
      period = "1H",
      currentPrice?: number,
      atr?: number,
    ) => {
      setConfigs((prev) => {
        const existing = prev[symbol];
        if (existing?.enabled) {
          return { ...prev, [symbol]: { ...existing, enabled: false } };
        }

        const activationPrice = currentPrice && Number.isFinite(currentPrice) && currentPrice > 0
          ? currentPrice
          : existing?.today;
        if (!activationPrice) return prev;

        const levels = calculateAlertLevels({
          currentPrice: activationPrice,
          supportCandidate: support,
          resistanceCandidate: resistance,
          atr,
          period: period ?? existing?.period,
        });
        return {
          ...prev,
          [symbol]: {
            symbol,
            ...levels,
            source,
            enabled: true,
            period: period ?? existing?.period ?? "1H",
          },
        };
      });
      setActiveAlerts((prev) => prev.filter((alert) => alert.symbol !== symbol));
    },
    []
  );

  const registerManualAlert = useCallback(
    (symbol: string, support: number, resistance: number) => {
      setConfigs((prev) => ({
        ...prev,
        [symbol]: {
          symbol,
          support,
          resistance,
          today: (support + resistance) / 2,
          enabled: true,
          source: "MANUAL",
          period: "1H",
        },
      }));
    },
    []
  );

  const removeConfig = useCallback((symbol: string) => {
    setConfigs((prev) => {
      const next = { ...prev };
      delete next[symbol];
      return next;
    });
    setActiveAlerts((prev) => prev.filter((a) => a.symbol !== symbol));
  }, []);

  const removeActiveAlert = useCallback((id: string) => {
    setActiveAlerts((prev) => prev.filter((a) => a.id !== id));
  }, []);

  const contextValue = useMemo(
    () => ({
      configs,
      activeAlerts,
      toggleAlert,
      removeActiveAlert,
      registerManualAlert,
      removeConfig,
    }),
    [configs, activeAlerts, toggleAlert, removeActiveAlert, registerManualAlert, removeConfig]
  );

  return (
    <AlertContext.Provider value={contextValue}>
      {children}
    </AlertContext.Provider>
  );
}

export const useGlobalAlerts = () => {
  const context = useContext(AlertContext);
  if (!context) throw new Error("useGlobalAlerts must be used within GlobalAlertProvider");
  return context;
};

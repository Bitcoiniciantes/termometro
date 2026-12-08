import type { MarketData } from "./types";

export type ChartMarket = "CRIPTO" | "STOCKS" | "B3";

export const CRYPTO_PERIODS = ["15M", "1H", "4H", "1D", "1S", "1M"] as const;
export const EQUITY_PERIODS = ["1H", "4H", "1D", "1S", "1M"] as const;

const STATIC_ASSET_CURRENCIES: Record<string, string> = {
  MSTR: "USD",
  PRATA: "USD",
  COBRE: "USD",
  URANIO: "USD",
};

const ASSET_DISPLAY_NAMES: Record<string, string> = {
  PRATA: "PRATA",
  COBRE: "COBRE",
  URANIO: "URÂNIO",
};

const KNOWN_ASSET_NAMES: Record<string, string> = {
  BTC: "Bitcoin",
  ETH: "Ethereum",
  SOL: "Solana",
  ZEC: "Zcash",
  LINK: "Chainlink",
  AVAX: "Avalanche",
  PAXG: "PAX Gold",
  BNB: "BNB",
  XRP: "XRP",
  ADA: "Cardano",
  DOGE: "Dogecoin",
  RENDER: "Render",
  SUI: "Sui",
  TON: "Toncoin",
  DOT: "Polkadot",
  LTC: "Litecoin",
  BCH: "Bitcoin Cash",
  NEAR: "NEAR Protocol",
  UNI: "Uniswap",
  AAVE: "Aave",
  POL: "Polygon",
  MATIC: "Polygon",
  ATOM: "Cosmos",
  ARB: "Arbitrum",
  OP: "Optimism",
  APT: "Aptos",
  XLM: "Stellar",
  XMR: "Monero",
  HBAR: "Hedera",
  ICP: "Internet Computer",
  FIL: "Filecoin",
  INJ: "Injective",
  TAO: "Bittensor",
  TRX: "TRON",
  SHIB: "Shiba Inu",
  PEPE: "Pepe",
  ENA: "Ethena",
  PENDLE: "Pendle",
  ONDO: "Ondo",
  HYPE: "Hyperliquid",
  MSTR: "Strategy",
  PRATA: "Prata",
  COBRE: "Cobre",
  URANIO: "Urânio",
  "^BVSP": "Ibovespa",
};

export function formatAssetFullName(ticker: string, marketName?: string): string {
  const fromMarket = typeof marketName === "string" ? marketName.trim() : "";
  if (fromMarket && fromMarket.toUpperCase() !== ticker.trim().toUpperCase()) {
    return fromMarket;
  }
  const key = String(ticker || "").trim().toUpperCase();
  const known = KNOWN_ASSET_NAMES[key];
  if (!known) return "";
  const title = formatAssetTitle(key).toUpperCase();
  return known.toUpperCase() === title ? "" : known;
}

export function isB3Asset(asset: string): boolean {
  const upper = String(asset || "").trim().toUpperCase();
  return upper === "^BVSP" || upper.endsWith(".SA");
}

export function cleanHeaderAsset(value: string): string {
  return String(value || "")
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9.\-^]/g, "");
}

export function normalizeMarketAsset(raw: string, market: ChartMarket): string {
  const cleaned = String(raw || "")
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/\s+/g, "")
    .replace(/[^A-Z0-9.\-^=]/g, "");

  if (!cleaned) return "";
  if (market === "CRIPTO") {
    return cleaned.length > 4 && cleaned.endsWith("USDT") ? cleaned.slice(0, -4) : cleaned;
  }
  if (market === "B3") {
    if (cleaned === "^BVSP" || cleaned.endsWith(".SA")) return cleaned;
    return `${cleaned}.SA`;
  }
  return cleaned;
}

export function inferAssetMarket(
  ticker: string,
  marketData?: Pick<MarketData, "asset" | "source"> | null,
  hint?: ChartMarket | null,
): ChartMarket {
  if (isB3Asset(ticker)) return "B3";
  if (STATIC_ASSET_CURRENCIES[ticker]) return "STOCKS";
  if (hint) return hint;
  if (marketData && marketData.asset === ticker) {
    if (marketData.source === "Binance Public Market Data") return "CRIPTO";
    if (marketData.source === "Yahoo Finance") return "STOCKS";
  }
  return "CRIPTO";
}

export function periodsForMarket(market: ChartMarket): readonly string[] {
  return market === "CRIPTO" ? CRYPTO_PERIODS : EQUITY_PERIODS;
}

export function resolvePeriodForMarket(currentPeriod: string, market: ChartMarket): string {
  const allowed = periodsForMarket(market);
  return allowed.includes(currentPeriod) ? currentPeriod : "1D";
}

export function currencyForAsset(
  ticker: string,
  marketData?: Pick<MarketData, "asset" | "pair" | "source"> | null,
  hint?: ChartMarket | null,
): string {
  if (STATIC_ASSET_CURRENCIES[ticker]) return STATIC_ASSET_CURRENCIES[ticker];
  if (isB3Asset(ticker)) return "BRL";
  if (marketData && marketData.asset === ticker) {
    const [, pairCurrency] = marketData.pair.split("/");
    if (pairCurrency) return pairCurrency;
    if (marketData.source === "Yahoo Finance") return "USD";
    if (marketData.source === "Binance Public Market Data") return "USDT";
  }
  if (hint === "B3") return "BRL";
  if (hint === "STOCKS") return "USD";
  return "USDT";
}

export function formatAssetTitle(ticker: string): string {
  if (ticker.toUpperCase().endsWith(".SA")) {
    return ticker.slice(0, -3);
  }
  return ASSET_DISPLAY_NAMES[ticker] ?? ticker;
}

export function isBinanceStreamTicker(ticker: string): boolean {
  return /^[a-zA-Z0-9]{2,20}$/.test(String(ticker || "").trim());
}

import type { ChartDrawing } from "./chart-engine.ts";

export const PUBLIC_MARKERS_ENDPOINT = "https://bitcoiniciantes-ia.bitcoiniciantes.workers.dev/api/public-markers";
export const PUBLIC_MARKERS_SCHEMA_VERSION = 2;
export const MARKER_KEY_PREFIX = "termometro:markers:";
export const CANONICAL_MARKER_KEY_REGEX = /^[a-zA-Z0-9:_.=^-]{3,120}$/;

export type SyncStatus = "ready" | "unavailable" | "disabled";

export type StorageLike = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
};

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export type MarkersSyncOptions = {
  endpoint?: string;
  fetchImpl?: FetchLike;
  storage?: StorageLike | null;
  onRemoteDrawings?: (asset: string, drawings: ChartDrawing[], rev: number) => void;
  onSyncStatusChange?: (asset: string, status: SyncStatus) => void;
};

type KeySyncState = {
  rev: number;
  inFlight: boolean;
  pendingWrites: number;
  queuedSnapshot: ChartDrawing[] | null;
  writePromise: Promise<void> | null;
  unavailable: boolean;
};

export function normalizeMarkerAsset(raw: string): string {
  return String(raw || "")
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/\//g, "");
}

export function buildCanonicalMarkerKey(rawAsset: string): string | null {
  const normalized = normalizeMarkerAsset(rawAsset);
  if (!normalized) return null;
  const candidate = `${MARKER_KEY_PREFIX}${normalized}`;
  if (!CANONICAL_MARKER_KEY_REGEX.test(candidate)) return null;
  return candidate;
}

function localFallbackStorageKey(rawAsset: string): string {
  const canonical = buildCanonicalMarkerKey(rawAsset);
  if (canonical) return canonical;
  const safe = normalizeMarkerAsset(rawAsset).replace(/[^a-zA-Z0-9:_.=^-]/g, "_").slice(0, 80) || "unknown";
  return `${MARKER_KEY_PREFIX}local:${safe}`;
}

export function isValidV2Drawing(item: unknown): item is ChartDrawing {
  if (!item || typeof item !== "object" || Array.isArray(item)) return false;
  const candidate = item as Record<string, unknown>;
  if (candidate.id !== undefined) {
    if (typeof candidate.id !== "string" || candidate.id.trim().length === 0 || candidate.id.length > 120) return false;
  }
  if (candidate.color !== undefined) {
    if (typeof candidate.color !== "string" || candidate.color.trim().length === 0 || candidate.color.length > 32) {
      return false;
    }
  }
  if (candidate.type === "hline") {
    return (
      typeof candidate.price === "number" &&
      Number.isFinite(candidate.price) &&
      candidate.price > 0 &&
      candidate.price < 1e15
    );
  }
  if (candidate.type === "ray") {
    const t1 = candidate.t1;
    const p1 = candidate.p1;
    const t2 = candidate.t2;
    const p2 = candidate.p2;
    return (
      typeof t1 === "number" &&
      Number.isFinite(t1) &&
      t1 > 0 &&
      typeof t2 === "number" &&
      Number.isFinite(t2) &&
      t2 > 0 &&
      t1 !== t2 &&
      typeof p1 === "number" &&
      Number.isFinite(p1) &&
      p1 > 0 &&
      p1 < 1e15 &&
      typeof p2 === "number" &&
      Number.isFinite(p2) &&
      p2 > 0 &&
      p2 < 1e15
    );
  }
  return false;
}

function cloneDrawings(list: ChartDrawing[]): ChartDrawing[] {
  return list.map((d) => ({ ...d }));
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // localStorage indisponível
  }
  return null;
}

export type MarkersSyncController = {
  loadLocal: (asset: string) => ChartDrawing[];
  saveLocal: (asset: string, drawings: ChartDrawing[]) => void;
  pull: (asset: string) => Promise<ChartDrawing[] | null>;
  push: (asset: string, drawings: ChartDrawing[]) => Promise<void>;
  getStatus: (asset: string) => SyncStatus;
  getRev: (asset: string) => number;
  abortPendingPull: () => void;
  destroy: () => void;
};

export function createMarkersSyncController(options: MarkersSyncOptions = {}): MarkersSyncController {
  const endpoint = options.endpoint ?? PUBLIC_MARKERS_ENDPOINT;
  const fetchImpl: FetchLike = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const storage = options.storage !== undefined ? options.storage : getDefaultStorage();

  const states = new Map<string, KeySyncState>();
  let activeAsset = "";
  let requestSeq = 0;
  let activeAbortController: AbortController | null = null;
  let destroyed = false;

  function getState(canonicalKey: string): KeySyncState {
    let state = states.get(canonicalKey);
    if (!state) {
      state = {
        rev: 0,
        inFlight: false,
        pendingWrites: 0,
        queuedSnapshot: null,
        writePromise: null,
        unavailable: false,
      };
      states.set(canonicalKey, state);
    }
    return state;
  }

  function markUnavailable(asset: string, canonicalKey: string) {
    const state = getState(canonicalKey);
    if (!state.unavailable) {
      state.unavailable = true;
      state.queuedSnapshot = null;
      options.onSyncStatusChange?.(asset, "unavailable");
    }
  }

  function loadLocal(asset: string): ChartDrawing[] {
    if (!storage) return [];
    const storageKey = localFallbackStorageKey(asset);
    try {
      const raw = storage.getItem(storageKey);
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(isValidV2Drawing).map((d) => ({ ...d }));
    } catch {
      return [];
    }
  }

  function saveLocal(asset: string, drawings: ChartDrawing[]): void {
    if (!storage) return;
    const storageKey = localFallbackStorageKey(asset);
    try {
      storage.setItem(storageKey, JSON.stringify(drawings.filter(isValidV2Drawing)));
    } catch {
      // localStorage indisponível ou cheio
    }
  }

  function getStatus(asset: string): SyncStatus {
    const canonicalKey = buildCanonicalMarkerKey(asset);
    if (!canonicalKey) return "disabled";
    return getState(canonicalKey).unavailable ? "unavailable" : "ready";
  }

  function getRev(asset: string): number {
    const canonicalKey = buildCanonicalMarkerKey(asset);
    if (!canonicalKey) return 0;
    return getState(canonicalKey).rev;
  }

  function abortPendingPull() {
    requestSeq += 1;
    activeAbortController?.abort();
    activeAbortController = null;
  }

  async function parseJson200(response: Response): Promise<{ ok: true; data: unknown } | { ok: false }> {
    let text: string;
    try {
      text = await response.text();
    } catch {
      return { ok: false };
    }
    try {
      const data: unknown = JSON.parse(text);
      return { ok: true, data };
    } catch {
      return { ok: false };
    }
  }

  async function pull(asset: string): Promise<ChartDrawing[] | null> {
    if (destroyed) return null;
    activeAsset = asset;
    abortPendingPull();

    const canonicalKey = buildCanonicalMarkerKey(asset);
    if (!canonicalKey) {
      options.onSyncStatusChange?.(asset, "disabled");
      return null;
    }

    const state = getState(canonicalKey);
    if (state.unavailable) {
      options.onSyncStatusChange?.(asset, "unavailable");
      return null;
    }

    const reqId = ++requestSeq;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    activeAbortController = controller;

    try {
      const url = new URL(endpoint);
      url.searchParams.set("asset", canonicalKey);
      const response = await fetchImpl(url, {
        method: "GET",
        cache: "no-store",
        signal: controller?.signal,
      });

      if (destroyed || controller?.signal?.aborted || reqId !== requestSeq || asset !== activeAsset) {
        return null;
      }

      // Erros HTTP 4xx/5xx são transitórios: ignorar sem desligar sync e sem apagar localStorage
      if (!response.ok) {
        return null;
      }

      // Guard defensivo para HTTP 200 malformado / HTML / schemaVersion != 2
      const parsed = await parseJson200(response);
      if (destroyed || controller?.signal?.aborted || reqId !== requestSeq || asset !== activeAsset) {
        return null;
      }

      if (!parsed.ok || !parsed.data || typeof parsed.data !== "object" || Array.isArray(parsed.data)) {
        markUnavailable(asset, canonicalKey);
        return null;
      }

      const body = parsed.data as Record<string, unknown>;
      if (body.schemaVersion !== PUBLIC_MARKERS_SCHEMA_VERSION || !Array.isArray(body.drawings)) {
        markUnavailable(asset, canonicalKey);
        return null;
      }

      if (state.pendingWrites > 0) return null;

      const rev = Number.isInteger(body.rev) && (body.rev as number) >= 0 ? (body.rev as number) : 0;
      if (rev === 0 || rev <= state.rev) return null;

      if (!body.drawings.every(isValidV2Drawing)) {
        return null;
      }

      const validDrawings = cloneDrawings(body.drawings as ChartDrawing[]);
      state.rev = rev;
      saveLocal(asset, validDrawings);
      options.onRemoteDrawings?.(asset, validDrawings, rev);
      return validDrawings;
    } catch (err) {
      if (controller?.signal?.aborted || (err instanceof Error && err.name === "AbortError")) {
        return null;
      }
      // Erro de rede transitório: não desliga sync e não apaga localStorage
      return null;
    } finally {
      if (activeAbortController === controller) {
        activeAbortController = null;
      }
    }
  }

  function push(asset: string, drawings: ChartDrawing[]): Promise<void> {
    const valid = cloneDrawings(drawings.filter(isValidV2Drawing));
    saveLocal(asset, valid);

    if (destroyed) return Promise.resolve();

    const canonicalKey = buildCanonicalMarkerKey(asset);
    if (!canonicalKey) {
      options.onSyncStatusChange?.(asset, "disabled");
      return Promise.resolve();
    }

    const state = getState(canonicalKey);
    if (state.unavailable) {
      options.onSyncStatusChange?.(asset, "unavailable");
      return Promise.resolve();
    }

    if (state.inFlight) {
      state.queuedSnapshot = valid;
      return state.writePromise ?? Promise.resolve();
    }

    state.inFlight = true;
    state.pendingWrites += 1;

    const drain = (async () => {
      let current: ChartDrawing[] | null = valid;
      try {
        while (current && !destroyed && !state.unavailable) {
          const payload = {
            schemaVersion: PUBLIC_MARKERS_SCHEMA_VERSION,
            drawings: current,
          };
          try {
            const url = new URL(endpoint);
            url.searchParams.set("asset", canonicalKey);
            const response = await fetchImpl(url, {
              method: "POST",
              cache: "no-store",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(payload),
            });

            if (response.ok) {
              const parsed = await parseJson200(response);
              if (
                !parsed.ok ||
                !parsed.data ||
                typeof parsed.data !== "object" ||
                Array.isArray(parsed.data)
              ) {
                markUnavailable(asset, canonicalKey);
                break;
              }
              const body = parsed.data as Record<string, unknown>;
              if (
                body.schemaVersion !== PUBLIC_MARKERS_SCHEMA_VERSION ||
                !Number.isInteger(body.rev) ||
                (body.rev as number) < 0
              ) {
                markUnavailable(asset, canonicalKey);
                break;
              }
              if ((body.rev as number) > state.rev) {
                state.rev = body.rev as number;
              }
            }
          } catch {
            // Erro transitório de rede: segue para o próximo snapshot enfileirado se houver
          }

          if (state.unavailable || destroyed) {
            state.queuedSnapshot = null;
            break;
          }
          current = state.queuedSnapshot;
          state.queuedSnapshot = null;
        }
      } finally {
        state.inFlight = false;
        state.pendingWrites = Math.max(0, state.pendingWrites - 1);
      }
    })();

    state.writePromise = drain;
    return drain;
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    abortPendingPull();
  }

  return {
    loadLocal,
    saveLocal,
    pull,
    push,
    getStatus,
    getRev,
    abortPendingPull,
    destroy,
  };
}

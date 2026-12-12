/**
 * Analyse de la connectivité à partir de messages périodiques : tant que des messages arrivent
 * à intervalle régulier, on est connecté ; un silence plus long que le seuil signifie une déconnexion.
 */
export interface ConnectivityConfig {
  /** Message dont la présence prouve la connexion. */
  message: RegExp;
  /** Lignes d'erreur qui valent déconnexion (de l'erreur jusqu'au message suivant). */
  errors?: RegExp;
  /** Intervalle attendu entre deux messages (réglable dans l'interface). */
  intervalMs: number;
  /** Silence toléré, en multiples de l'intervalle : au-delà, on est déconnecté. */
  toleranceFactor: number;
}

export type ConnectionState = 'connected' | 'disconnected';

export interface Period {
  state: ConnectionState;
  startMs: number;
  endMs: number;
  /** Nombre de messages reçus pendant une période connectée. */
  messages: number;
  /** Erreurs (valant déconnexion) comprises dans cette déconnexion. */
  errors?: number;
  /** Déconnexion encore en cours (aucun message depuis, jusqu'à maintenant). */
  ongoing?: boolean;
}

export interface Connectivity {
  periods: Period[];
  messages: number;
  /** Nombre d'erreurs prises en compte comme des déconnexions. */
  errors: number;
  disconnections: number;
  startMs: number;
  endMs: number;
  /** Silence toléré avant de déclarer la déconnexion. */
  thresholdMs: number;
  longestGapMs: number;
  /** Écart médian entre deux messages reçus : révèle le vrai rythme d'envoi. */
  medianGapMs: number;
  connectedMs: number;
  disconnectedMs: number;
  /** Part du temps passée connecté, entre le premier et le dernier instant analysé (0–100). */
  availabilityPct: number;
}

export const EMPTY_CONNECTIVITY: Connectivity = {
  periods: [], messages: 0, errors: 0, disconnections: 0, startMs: 0, endMs: 0, thresholdMs: 0,
  longestGapMs: 0, medianGapMs: 0, connectedMs: 0, disconnectedMs: 0, availabilityPct: 0,
};

/**
 * @param times instants (ms) des messages reçus, dans n'importe quel ordre
 * @param until si fourni (direct), un silence depuis le dernier message jusqu'à cet instant compte aussi
 * @param errors instants (ms) d'erreurs qui valent déconnexion : de l'erreur jusqu'au message suivant
 */
export function analyseConnectivity(times: number[], intervalMs: number, toleranceFactor: number, until?: number, errors: number[] = []): Connectivity {
  const thresholdMs = intervalMs * toleranceFactor;
  const good = [...times].sort((a, b) => a - b);
  const errs = [...errors].sort((a, b) => a - b);
  if (!good.length && !errs.length) return { ...EMPTY_CONNECTIVITY, thresholdMs };

  const startMs = Math.min(good[0] ?? Infinity, errs[0] ?? Infinity);
  const lastGood = good[good.length - 1] ?? -Infinity;
  const lastEvent = Math.max(lastGood, errs[errs.length - 1] ?? -Infinity);

  // Intervalles de déconnexion : silences trop longs, silence final (direct), erreurs.
  const raw: { startMs: number; endMs: number; errors: number; ongoing?: boolean }[] = [];
  let longestGapMs = 0;
  for (let i = 1; i < good.length; i++) {
    const gap = good[i] - good[i - 1];
    longestGapMs = Math.max(longestGapMs, gap);
    if (gap > thresholdMs) raw.push({ startMs: good[i - 1], endMs: good[i], errors: 0 });
  }
  const reference = Math.max(lastEvent, until ?? -Infinity);
  if (until !== undefined && good.length && until - lastGood > thresholdMs) {
    raw.push({ startMs: lastGood, endMs: until, errors: 0, ongoing: true });
    longestGapMs = Math.max(longestGapMs, until - lastGood);
  }
  for (const e of errs) {
    const next = firstAfter(good, e);
    const end = next ?? Math.max(e, until ?? e);
    raw.push({ startMs: e, endMs: end, errors: 1, ongoing: next === undefined && until !== undefined && until > e });
  }

  // Fusion des intervalles qui se chevauchent (une erreur dans un silence, deux erreurs consécutives…).
  raw.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const gaps: typeof raw = [];
  for (const g of raw) {
    const prev = gaps[gaps.length - 1];
    if (prev && g.startMs <= prev.endMs) {
      prev.endMs = Math.max(prev.endMs, g.endMs);
      prev.errors += g.errors;
      prev.ongoing = prev.ongoing || g.ongoing;
    } else gaps.push({ ...g });
  }

  const endMs = Math.max(reference, gaps.length ? gaps[gaps.length - 1].endMs : -Infinity);
  const periods: Period[] = [];
  const countGood = (a: number, b: number) => good.filter((t) => t >= a && t <= b).length;
  let cursor = startMs;
  for (const g of gaps) {
    if (g.startMs > cursor) {
      periods.push({ state: 'connected', startMs: cursor, endMs: g.startMs, messages: countGood(cursor, g.startMs) });
    }
    periods.push({ state: 'disconnected', startMs: g.startMs, endMs: g.endMs, messages: 0, ...(g.errors ? { errors: g.errors } : {}), ...(g.ongoing ? { ongoing: true } : {}) });
    cursor = g.endMs;
  }
  if (cursor < endMs || !periods.length) periods.push({ state: 'connected', startMs: cursor, endMs: Math.max(endMs, cursor), messages: countGood(cursor, endMs) });

  const sum = (state: ConnectionState) => periods.filter((p) => p.state === state).reduce((n, p) => n + (p.endMs - p.startMs), 0);
  const connectedMs = sum('connected');
  const disconnectedMs = sum('disconnected');
  const total = connectedMs + disconnectedMs;
  return {
    periods,
    messages: good.length,
    errors: errs.length,
    disconnections: periods.filter((p) => p.state === 'disconnected').length,
    startMs,
    endMs,
    thresholdMs,
    longestGapMs,
    medianGapMs: median(good),
    connectedMs,
    disconnectedMs,
    availabilityPct: total ? (connectedMs / total) * 100 : 100,
  };
}

/** Écart médian entre instants consécutifs d'une liste triée (0 s'il y en a moins de deux). */
function median(sorted: number[]): number {
  if (sorted.length < 2) return 0;
  const gaps = sorted.slice(1).map((t, i) => t - sorted[i]).sort((a, b) => a - b);
  return gaps[gaps.length >> 1];
}

/** Premier instant strictement après `t` dans une liste triée, ou undefined. */
function firstAfter(sorted: number[], t: number): number | undefined {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] > t) hi = mid;
    else lo = mid + 1;
  }
  return sorted[lo];
}

/** Durée lisible : « 340 ms », « 2,5 s », « 3 min 05 s », « 1 h 02 min ». */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${String(Math.floor(s % 60)).padStart(2, '0')} s`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

export interface Tile {
  startMs: number;
  endMs: number;
  state: ConnectionState;
  /** Temps passé déconnecté dans cette tranche. */
  disconnectedMs: number;
}

/** Durées de tranche proposées (secondes) : on prend la plus fine qui tient dans `maxTiles` carrés. */
const BUCKETS_S = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400, 21600, 43200, 86400];

export function bucketMs(spanMs: number, maxTiles: number): number {
  const s = BUCKETS_S.find((b) => Math.ceil(spanMs / (b * 1000)) <= maxTiles) ?? BUCKETS_S[BUCKETS_S.length - 1];
  return s * 1000;
}

/**
 * Découpe la période en tranches de temps alignées sur l'horloge locale : une tranche est rouge
 * dès qu'une déconnexion la touche, verte sinon.
 */
export function toTiles(periods: Period[], startMs: number, endMs: number, bucket: number): Tile[] {
  if (!periods.length) return [];
  const offset = new Date(startMs).getTimezoneOffset() * 60000;
  const first = Math.floor((startMs - offset) / bucket) * bucket + offset;
  const gaps = periods.filter((p) => p.state === 'disconnected');
  const tiles: Tile[] = [];
  let from = 0;
  for (let start = first; start <= endMs; start += bucket) {
    const end = start + bucket;
    // Les déconnexions sont triées : on saute celles qui sont déjà terminées avant cette tranche.
    while (from < gaps.length && (gaps[from].endMs < start || (gaps[from].endMs === start && gaps[from].startMs < start))) from++;
    let disconnectedMs = 0;
    let touched = false;
    for (let i = from; i < gaps.length && gaps[i].startMs < end; i++) {
      disconnectedMs += Math.min(gaps[i].endMs, end) - Math.max(gaps[i].startMs, start);
      touched = true;
    }
    tiles.push({ startMs: start, endMs: end, state: touched ? 'disconnected' : 'connected', disconnectedMs });
  }
  return tiles;
}

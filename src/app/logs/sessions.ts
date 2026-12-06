/**
 * Regroupement des logs par session : une ligne « déclencheur » (ex. « Start Authentification
 * Session with Type: DYN ») identifie un identifiant de requête (3ᵉ colonne du log), et toutes
 * les lignes portant le même identifiant, dans toutes les applications, forment la session.
 * Format attendu : `date|NIVEAU|identifiant|application|logger|message`.
 */
export interface SessionFilter {
  /** Message déclencheur. Le groupe 1 (facultatif) donne le type de la session. */
  trigger: RegExp;
}

export interface SourceEvent {
  application: string;
  timestampMs: number;
  seq: number;
  /** Ligne complète (suites de lignes, ex. stack trace, incluses). */
  raw: string;
}

export interface SessionLine {
  time: string;
  level: string;
  application: string;
  logger: string;
  text: string;
  raw: string;
}

export interface Session {
  id: string;
  type: string;
  start: string;
  startMs: number;
  lines: SessionLine[];
  errors: number;
}

const LINE = /^([^|]*)\|([A-Z]+)\|([^|]*)\|([^|]*)\|([^|]*)\|([\s\S]*)$/;

interface Parsed extends SessionLine {
  id: string;
  timestampMs: number;
  seq: number;
}

export function buildSessions(events: SourceEvent[], filter: SessionFilter): Session[] {
  const parsed: Parsed[] = [];
  for (const e of events) {
    const m = LINE.exec(e.raw);
    if (!m) continue;
    parsed.push({
      id: m[3].trim(),
      time: m[1],
      level: m[2],
      application: e.application,
      logger: m[5],
      text: m[6],
      raw: e.raw,
      timestampMs: e.timestampMs,
      seq: e.seq,
    });
  }

  const types = new Map<string, string>();
  for (const line of parsed) {
    if (line.id && !types.has(line.id)) {
      const match = filter.trigger.exec(line.text);
      if (match) types.set(line.id, match[1] ?? '');
    }
  }

  const byId = new Map<string, Parsed[]>();
  for (const line of parsed) {
    if (types.has(line.id)) {
      const group = byId.get(line.id);
      if (group) group.push(line);
      else byId.set(line.id, [line]);
    }
  }

  return [...byId.entries()]
    .map(([id, lines]) => {
      lines.sort((a, b) => a.timestampMs - b.timestampMs || a.seq - b.seq);
      return {
        id,
        type: types.get(id) ?? '',
        start: lines[0].time,
        startMs: lines[0].timestampMs,
        lines: lines.map(({ time, level, application, logger, text, raw }) => ({ time, level, application, logger, text, raw })),
        errors: lines.filter((l) => l.level === 'ERROR' || l.level === 'FATAL').length,
      };
    })
    .sort((a, b) => a.startMs - b.startMs);
}

/** Toutes les lignes des sessions, au format d'origine, dans l'ordre chronologique. */
export function sessionsToText(sessions: Session[]): string {
  const all = sessions.flatMap((s) => s.lines.map((l) => ({ ms: Date.parse(l.time.replace(' ', 'T')) || 0, raw: l.raw })));
  all.sort((a, b) => a.ms - b.ms);
  return all.map((l) => l.raw).join('\n') + '\n';
}

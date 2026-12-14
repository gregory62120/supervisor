/**
 * Client du protocole WebSocket/HTTP de logAggregator (protocole v5/v6).
 * Classe sans dépendance Angular : seulement WebSocket et fetch du navigateur.
 */
export interface AggregatorSource {
  id: string;
  name: string;
  group: string;
  applications: string[];
}
export interface AggregatorEvent {
  seq: number;
  timestampMs: number;
  sourceId: string;
  sourceName: string;
  filePath: string;
  sourceSeq: number;
  raw: string;
}
export interface Selection {
  sourceId: string;
  project: string;
  date: string;
}
interface Page {
  events: AggregatorEvent[];
  hasMoreOlder: boolean;
}
type Message = { type: string; [key: string]: any };

export const DEFAULT_AGGREGATOR_URL = 'http://127.0.0.1:3000';
const PAGE_SIZE = 2000;
const STREAM_TIMEOUT_MS = 60_000;

export class AggregatorConnection {
  private socket?: WebSocket;
  private clientId = '';
  private readonly listeners = new Set<(message: Message) => void>();
  private queue: Promise<unknown> = Promise.resolve();

  readonly baseUrl: string;
  private readonly handlers: {
    onState: (state: 'connecting' | 'connected' | 'closed', error?: string) => void;
    onSources: (sources: AggregatorSource[]) => void;
  };

  constructor(baseUrl: string, handlers: AggregatorConnection['handlers']) {
    this.baseUrl = baseUrl;
    this.handlers = handlers;
  }

  connect() {
    this.close();
    this.handlers.onState('connecting');
    const url = new URL('/ws', this.baseUrl);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch (e) {
      this.handlers.onState('closed', String(e));
      return;
    }
    this.socket = socket;
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as Message;
      if (message['type'] === 'connected') {
        this.clientId = message['clientId'];
        this.handlers.onSources(message['options'].sources);
        this.handlers.onState('connected');
      } else if (message['type'] === 'source-options') {
        this.handlers.onSources(message['options'].sources);
      }
      for (const listener of [...this.listeners]) listener(message);
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.handlers.onState('closed');
      for (const listener of [...this.listeners]) listener({ type: '__closed' });
    };
    socket.onerror = () => {
      /* onclose suit toujours : l'état y est mis à jour */
    };
  }

  close() {
    const socket = this.socket;
    this.socket = undefined;
    socket?.close();
  }

  /** Récupère tous les événements d'une sélection (environnement, application, jour), du plus récent au plus ancien. */
  fetchEvents(selection: Selection, onProgress?: (count: number) => void): Promise<AggregatorEvent[]> {
    // Une session ne suit qu'un flux à la fois : les récupérations sont sérialisées.
    const run = this.queue.then(() => this.doFetch(selection, onProgress));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async doFetch(selection: Selection, onProgress?: (count: number) => void) {
    const first = await this.expect<Message>(
      () => this.send({ type: 'subscribe', selection }),
      (m) => {
        const s = m['status']?.selection;
        return m['type'] === 'snapshot' && s?.sourceId === selection.sourceId && s?.project === selection.project && s?.date === selection.date ? m : undefined;
      },
    );
    try {
      let page = first['page'] as Page;
      const events = [...page.events];
      onProgress?.(events.length);
      while (page.hasMoreOlder && events.length) {
        const oldest = events[events.length - 1];
        page = await this.history({
          type: 'before',
          cursor: { timestampMs: oldest.timestampMs, sourceId: oldest.sourceId, sourceSeq: oldest.sourceSeq },
          limit: PAGE_SIZE,
        });
        if (!page.events.length) break;
        events.push(...page.events);
        onProgress?.(events.length);
      }
      return events;
    } finally {
      this.send({ type: 'unsubscribe' });
    }
  }

  /**
   * Suit un flux en direct sur une connexion dédiée (une session logAggregator ne suit qu'un flux à la fois).
   * Reçoit d'abord le dernier lot (le « snapshot », pour combler l'écart avec la lecture initiale),
   * puis chaque nouveau lot. Se reconnecte seule en cas de coupure. Retourne la fonction d'arrêt.
   */
  follow(selection: Selection, onEvents: (events: AggregatorEvent[]) => void, onState?: (connected: boolean) => void): () => void {
    let stopped = false;
    let socket: WebSocket | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    // L'état n'est signalé que lorsqu'il change : les reconnexions ratées ne sont pas de nouvelles coupures.
    let up = false;
    const report = (value: boolean) => {
      if (up === value) return;
      up = value;
      onState?.(value);
    };
    const open = () => {
      const url = new URL('/ws', this.baseUrl);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      let ws: WebSocket;
      try {
        ws = new WebSocket(url);
      } catch {
        retry = setTimeout(open, 3000);
        return;
      }
      socket = ws;
      ws.onmessage = (event) => {
        const message = JSON.parse(String(event.data)) as Message;
        if (message['type'] === 'connected') {
          ws.send(JSON.stringify({ type: 'subscribe', selection }));
        } else if (message['type'] === 'snapshot') {
          const s = message['status']?.selection;
          if (s?.sourceId === selection.sourceId && s?.project === selection.project && s?.date === selection.date) {
            // « Connecté » seulement une fois le retard rattrapé, sinon le silence de la coupure passerait pour une déconnexion.
            onEvents(message['page']?.events ?? []);
            report(true);
          }
        } else if (message['type'] === 'logs') {
          onEvents(message['events'] ?? []);
        }
      };
      ws.onclose = () => {
        if (stopped || socket !== ws) return;
        report(false);
        retry = setTimeout(open, 3000);
      };
      ws.onerror = () => {
        /* onclose suit toujours */
      };
    };
    open();
    return () => {
      stopped = true;
      clearTimeout(retry);
      const ws = socket;
      socket = undefined;
      ws?.close();
    };
  }

  private async history(query: object): Promise<Page> {
    const response = await fetch(new URL('/api/logs', this.baseUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-log-client-id': this.clientId },
      body: JSON.stringify(query),
    });
    if (!response.ok) throw new Error((await response.json().catch(() => ({})))['error'] ?? `HTTP ${response.status}`);
    return response.json();
  }

  private send(message: object) {
    if (this.socket?.readyState !== WebSocket.OPEN) throw new Error('logAggregator non connecté');
    this.socket.send(JSON.stringify(message));
  }

  /** Attend un message précis ; échoue sur erreur serveur, fermeture ou délai dépassé. */
  private expect<T>(trigger: () => void, pick: (message: Message) => T | undefined): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const done = (fn: () => void) => {
        clearTimeout(timer);
        this.listeners.delete(listener);
        fn();
      };
      const listener = (message: Message) => {
        if (message['type'] === 'error') return done(() => reject(new Error(message['details'] ? `${message['message']} (${message['details']})` : message['message'])));
        if (message['type'] === '__closed') return done(() => reject(new Error('Connexion à logAggregator perdue')));
        const value = pick(message);
        if (value !== undefined) done(() => resolve(value));
      };
      const timer = setTimeout(() => done(() => reject(new Error('Délai dépassé en attendant logAggregator'))), STREAM_TIMEOUT_MS);
      this.listeners.add(listener);
      try {
        trigger();
      } catch (e) {
        done(() => reject(e));
      }
    });
  }
}

export interface BuiltFile {
  name: string;
  lines: number;
  text: string;
}

/** Reconstruit un fichier de log par fichier d'origine (ordre d'apparition conservé). */
export function buildFiles(events: AggregatorEvent[]): BuiltFile[] {
  const byFile = new Map<string, AggregatorEvent[]>();
  for (const event of events) {
    const group = byFile.get(event.filePath);
    if (group) group.push(event);
    else byFile.set(event.filePath, [event]);
  }
  const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;
  const counts = new Map<string, number>();
  for (const path of byFile.keys()) counts.set(baseName(path), (counts.get(baseName(path)) ?? 0) + 1);

  return [...byFile.entries()]
    .map(([path, group]) => {
      group.sort((a, b) => a.sourceSeq - b.sourceSeq || a.seq - b.seq);
      // Même nom de fichier sur plusieurs serveurs : on préfixe par le nom du serveur.
      const name = counts.get(baseName(path))! > 1 ? `${group[0].sourceName.replace(/\s*\(.*\)$/, '')}__${baseName(path)}` : baseName(path);
      return { name: name.replace(/[\\/:*?"<>|]/g, '_'), lines: group.length, text: group.map((e) => e.raw).join('\n') + '\n' };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

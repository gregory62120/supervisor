import { Injectable, signal } from '@angular/core';
import { AggregatorConnection, AggregatorEvent, AggregatorSource, DEFAULT_AGGREGATOR_URL, Selection } from './aggregator-connection';

const URL_KEY = 'supervisor.aggregatorUrl';

/** État réactif de la connexion au logAggregator local. */
@Injectable({ providedIn: 'root' })
export class LogAggregator {
  readonly url = signal(localStorage.getItem(URL_KEY) ?? DEFAULT_AGGREGATOR_URL);
  readonly state = signal<'connecting' | 'connected' | 'closed'>('closed');
  readonly connectionError = signal<string | null>(null);
  readonly sources = signal<AggregatorSource[]>([]);
  private connection?: AggregatorConnection;

  constructor() {
    this.connect();
  }

  connect(url = this.url()) {
    this.connection?.close();
    this.url.set(url);
    localStorage.setItem(URL_KEY, url);
    try {
      this.connection = new AggregatorConnection(url, {
        onState: (state, error) => {
          this.state.set(state);
          this.connectionError.set(error ?? null);
        },
        onSources: (sources) => this.sources.set(sources),
      });
      this.connection.connect();
    } catch (e) {
      this.state.set('closed');
      this.connectionError.set(e instanceof Error ? e.message : String(e));
    }
  }

  fetchEvents(selection: Selection, onProgress?: (count: number) => void) {
    if (!this.connection) throw new Error('logAggregator non connecté');
    return this.connection.fetchEvents(selection, onProgress);
  }

  /** Suit un flux en direct ; retourne la fonction d'arrêt. */
  follow(selection: Selection, onEvents: (events: AggregatorEvent[]) => void, onState?: (connected: boolean) => void) {
    if (!this.connection) throw new Error('logAggregator non connecté');
    return this.connection.follow(selection, onEvents, onState);
  }
}

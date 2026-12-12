import { DatePipe } from '@angular/common';
import { Component, computed, input } from '@angular/core';
import { Connectivity, bucketMs, formatDuration, toTiles } from './connectivity';

/** Chronologie des connexions (vert) et déconnexions (rouge), avec les déconnexions détaillées dessous. */
@Component({
  selector: 'app-connectivity-timeline',
  imports: [DatePipe],
  templateUrl: './connectivity-timeline.html',
  styleUrl: './connectivity-timeline.css',
})
export class ConnectivityTimeline {
  readonly data = input.required<Connectivity>();
  /** Nombre maximal de déconnexions listées. */
  private static readonly MAX_LISTED = 200;

  protected readonly formatDuration = formatDuration;
  /** Carrés par ligne et nombre maximal de carrés affichés. */
  private static readonly PER_ROW = 40;
  private static readonly MAX_TILES = 200;

  private readonly bucket = computed(() => bucketMs(Math.max(this.data().endMs - this.data().startMs, 1), ConnectivityTimeline.MAX_TILES));
  protected readonly bucketLabel = computed(() => formatDuration(this.bucket()));

  /** Grille de petits carrés, ligne par ligne, chaque ligne étant repérée par son heure de début. */
  protected readonly rows = computed(() => {
    const { periods, startMs, endMs } = this.data();
    const tiles = toTiles(periods, startMs, endMs, this.bucket()).map((t) => ({
      state: t.state,
      title:
        t.state === 'connected'
          ? `Connecté — ${this.hms(t.startMs)} → ${this.hms(t.endMs)}`
          : `Déconnecté — ${this.hms(t.startMs)} → ${this.hms(t.endMs)} (${formatDuration(t.disconnectedMs)} sans message ou en erreur)`,
      startMs: t.startMs,
    }));
    const rows: { label: string; tiles: typeof tiles }[] = [];
    for (let i = 0; i < tiles.length; i += ConnectivityTimeline.PER_ROW) {
      const chunk = tiles.slice(i, i + ConnectivityTimeline.PER_ROW);
      rows.push({ label: this.hms(chunk[0].startMs), tiles: chunk });
    }
    return rows;
  });

  /** Déconnexions, la plus récente d'abord. */
  protected readonly gaps = computed(() => this.data().periods.filter((p) => p.state === 'disconnected').reverse());
  protected readonly listed = computed(() => this.gaps().slice(0, ConnectivityTimeline.MAX_LISTED));

  private hms(ms: number) {
    return new Date(ms).toLocaleTimeString('fr-FR', { hour12: false });
  }
}

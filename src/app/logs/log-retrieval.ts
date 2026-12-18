import { analyse, exchangeText, type Step } from './interactions';
import { layout } from './flow-diagram';
import { DatePipe } from '@angular/common';
import { Component, DestroyRef, ElementRef, computed, effect, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { buildFiles, type AggregatorEvent } from './aggregator-connection';
import { analyseConnectivity, formatDuration } from './connectivity';
import { ConnectivityTimeline } from './connectivity-timeline';
import { LogAggregator } from './log-aggregator';
import { DirEntry, FoundFile, LogStore, saveBlob } from './log-store';
import { Session, SessionPart, SourceEvent, buildSessions, countUnlinkedCalls, sessionsToText, type SessionLine } from './sessions';
import { TOOLS } from './tools.config';
import { extractXml, formatXml } from './xml';

type Mode = 'auto' | 'manual';
interface Crumb {
  name: string;
  handle: FileSystemDirectoryHandle;
}
interface Retrieved {
  name: string;
  lines: number;
  size: number;
  blob: Blob;
}
interface AppResult {
  application: string;
  /** Environnement lu (vide si l'application n'existe dans aucun des environnements choisis). */
  env: string;
  status: 'ok' | 'absent' | 'empty' | 'error';
  message?: string;
  /** Nombre de lignes lues pour cette application. */
  count: number;
  files: Retrieved[];
}

@Component({
  selector: 'app-log-retrieval',
  imports: [FormsModule, DatePipe, ConnectivityTimeline],
  templateUrl: './log-retrieval.html',
  styleUrl: './log-retrieval.css',
})
export class LogRetrieval {
  protected readonly store = inject(LogStore);
  protected readonly aggregator = inject(LogAggregator);

  protected readonly mode = signal<Mode>('auto');
  protected readonly error = signal<string | null>(null);
  protected readonly loading = signal(false);
  protected readonly progress = signal('');

  // Mode automatique : environnements fournis par logAggregator
  protected readonly urlInput = signal(this.aggregator.url());
  protected readonly envIds = signal<ReadonlySet<string>>(new Set());
  protected readonly unlinked = signal(0);
  protected readonly tools = TOOLS;
  protected readonly toolId = signal(TOOLS[0].id);
  protected readonly tool = computed(() => TOOLS.find((t) => t.id === this.toolId()) ?? TOOLS[0]);
  protected readonly date = signal(new Date().toISOString().slice(0, 10));
  protected readonly results = signal<AppResult[] | null>(null);
  protected readonly sessions = signal<Session[]>([]);
  protected readonly typeFilter = signal('');
  protected readonly errorsOnly = signal(false);
  /** Masque les pings (0800/0810) des outils qui en ont : actif par défaut. */
  protected readonly hidePings = signal(true);
  protected readonly openIds = signal<ReadonlySet<string>>(new Set());
  protected readonly limit = signal(100);
  /** Sessions hors pings masqués : base des filtres, des puces de type et de leurs compteurs. */
  protected readonly listed = computed(() => {
    const pings = this.tool().pings;
    return pings && this.hidePings() ? this.sessions().filter((s) => !pings.test(s.type)) : this.sessions();
  });
  protected readonly pingCount = computed(() => {
    const pings = this.tool().pings;
    return pings ? this.sessions().filter((s) => pings.test(s.type)).length : 0;
  });
  protected readonly types = computed(() => [...new Set(this.listed().flatMap((s) => this.typesOf(s)).filter(Boolean))].sort());
  protected readonly visibleSessions = computed(() => {
    const shown = this.listed().filter((s) => (!this.typeFilter() || this.typesOf(s).includes(this.typeFilter())) && (!this.errorsOnly() || s.errors > 0));
    // En direct, les sessions les plus récentes d'abord : les nouvelles apparaissent en haut.
    return this.live() ? [...shown].reverse() : shown;
  });

  // Connectivité (outils qui analysent des messages périodiques plutôt que des sessions)
  protected readonly tcpTimes = signal<number[]>([]);
  protected readonly tcpErrors = signal<number[]>([]);
  protected readonly intervalSec = signal(1);
  /** Silence toléré, en multiples de l'intervalle : absorbe les messages un peu en avance ou en retard. */
  protected readonly toleranceFactor = signal(2);
  protected readonly now = signal(Date.now());
  protected readonly formatDuration = formatDuration;
  protected readonly connectivity = computed(() => {
    const conn = this.tool().connectivity;
    if (!conn) return null;
    const intervalMs = Math.max(this.intervalSec(), 0.01) * 1000;
    // En direct sur le jour courant, l'absence de nouveaux messages doit elle-même apparaître comme une déconnexion.
    const today = new Date().toISOString().slice(0, 10) === this.date();
    return analyseConnectivity(this.tcpTimes(), intervalMs, this.toleranceFactor(), this.live() && today && this.liveState().connected ? this.now() : undefined, this.tcpErrors());
  });
  /** Ce que la détection a vu : de quoi comprendre pourquoi des messages ne seraient pas reconnus. */
  protected readonly tcpDiag = signal<{ matched: number; errors: number; badTime: number; sample: string; unmatched: string[] }>({ matched: 0, errors: 0, badTime: 0, sample: '', unmatched: [] });
  private diag = { matched: 0, errors: 0, badTime: 0, sample: '', unmatched: [] as string[] };
  private times: number[] = [];
  private errorTimes: number[] = [];

  // Temps réel
  protected readonly live = signal(false);
  protected readonly liveState = signal<{ connected: boolean; received: number; last: string }>({ connected: false, received: 0, last: '' });
  private readonly destroyRef = inject(DestroyRef);
  /** Notification navigateur à la déconnexion (et à la reconnexion) en temps réel. */
  protected readonly notify = signal(false);
  protected readonly notifyDenied = signal(false);
  private alerted: number | null = null;
  /** Flux de logs injoignable : ce n'est pas une déconnexion du canal, mais on le signale. */
  private feedDownSince: number | null = null;
  private feedAlerted = false;
  private collected: SourceEvent[] = [];
  private seen = new Set<string>();
  private followers: (() => void)[] = [];
  private targets: { application: string; sourceId: string; project: string }[] = [];
  private rebuildTimer?: ReturnType<typeof setTimeout>;
  private connectedCount = 0;

  protected readonly groups = computed(() => {
    const groups = new Map<string, { id: string; name: string }[]>();
    for (const s of this.aggregator.sources()) {
      const list = groups.get(s.group) ?? [];
      list.push({ id: s.id, name: s.name });
      groups.set(s.group, list);
    }
    return [...groups].map(([name, items]) => ({ name, items }));
  });
  protected readonly envs = computed(() => this.aggregator.sources().filter((s) => this.envIds().has(s.id)));
  protected readonly envNames = computed(() => this.envs().map((e) => e.name).join(', '));
  protected readonly retrievedFiles = computed(() => this.results()?.flatMap((r) => r.files) ?? []);

  // Mode manuel : navigation dans un dossier de serveur monté
  protected readonly crumbs = signal<Crumb[]>([]);
  protected readonly entries = signal<DirEntry[]>([]);
  protected readonly entryInfo = signal<ReadonlyMap<string, FoundFile>>(new Map());
  protected readonly selected = signal<ReadonlyMap<string, FoundFile>>(new Map());
  protected readonly selectedList = computed(() => [...this.selected().values()]);
  protected readonly selectedSize = computed(() => this.selectedList().reduce((n, f) => n + f.size, 0));

  constructor() {
    this.destroyRef.onDestroy(() => this.stopFollowers());
    // En direct, l'horloge avance chaque seconde pour que le silence soit détecté même sans nouveau log.
    effect((onCleanup) => {
      if (!this.live()) return;
      this.now.set(Date.now());
      const timer = setInterval(() => this.now.set(Date.now()), 1000);
      onCleanup(() => clearInterval(timer));
    });
    effect(() => {
      const connected = this.liveState().connected;
      const now = this.now();
      if (!this.live()) {
        this.feedDownSince = null;
        this.feedAlerted = false;
        return;
      }
      if (connected) {
        if (this.feedAlerted && this.notify()) this.alert(`${this.tool().name} : logs de nouveau disponibles`, 'La récupération des logs a repris.');
        this.feedDownSince = null;
        this.feedAlerted = false;
      } else {
        this.feedDownSince ??= now;
        // Délai de grâce : la connexion initiale et les reconnexions rapides ne sont pas des incidents.
        if (!this.feedAlerted && now - this.feedDownSince > 10_000) {
          this.feedAlerted = true;
          if (this.notify()) this.alert(`${this.tool().name} : problème de récupération des logs`, 'Le flux de logs est injoignable. L’état du canal est inconnu, ce n’est pas compté comme une déconnexion.');
        }
      }
    });
    effect(() => {
      const c = this.connectivity();
      // Flux coupé : l'état du canal est inconnu, ni déconnexion ni reconnexion à annoncer.
      if (!this.live() || !this.notify() || !c || !this.liveState().connected) return;
      const last = c.periods[c.periods.length - 1];
      const down = last?.state === 'disconnected' && last.ongoing ? last : null;
      if (down && this.alerted !== down.startMs) {
        this.alerted = down.startMs;
        this.alert(`${this.tool().name} : canal déconnecté`, `Aucun message depuis ${new Date(down.startMs).toLocaleTimeString('fr-FR')}.`);
      } else if (!down && this.alerted !== null) {
        this.alerted = null;
        this.alert(`${this.tool().name} : canal reconnecté`, 'Les messages arrivent de nouveau.');
      }
    });
  }

  protected async toggleNotify() {
    if (this.notify()) {
      this.notify.set(false);
      return;
    }
    if (typeof Notification === 'undefined') {
      this.notifyDenied.set(true);
      return;
    }
    const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
    this.notifyDenied.set(permission !== 'granted');
    this.notify.set(permission === 'granted');
  }

  private alert(title: string, body: string) {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    new Notification(title, { body, requireInteraction: true });
  }

  private async run(action: () => Promise<void>) {
    this.error.set(null);
    this.loading.set(true);
    try {
      await action();
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.loading.set(false);
      this.progress.set('');
    }
  }

  protected setMode(mode: Mode) {
    this.mode.set(mode);
    this.error.set(null);
  }

  // ---- mode automatique ----
  protected reconnect() {
    this.aggregator.connect(this.urlInput().trim() || undefined);
  }

  protected toggleEnv(id: string) {
    const next = new Set(this.envIds());
    if (!next.delete(id)) next.add(id);
    this.envIds.set(next);
    this.clearResults();
    this.restartLive();
  }

  protected setDate(value: string) {
    this.date.set(value);
    this.restartLive();
  }

  // ---- temps réel ----
  protected toggleLive() {
    if (this.live()) {
      this.live.set(false);
      this.stopFollowers();
      return;
    }
    if (!this.envs().length) {
      this.error.set('Choisissez d’abord au moins un environnement.');
      return;
    }
    this.live.set(true);
    void this.retrieve();
  }

  /** Environnement ou jour modifié : en direct, on repart tout seul, sans clic sur le bouton. */
  private restartLive() {
    this.stopFollowers();
    if (!this.live()) return;
    if (!this.envs().length || !this.date()) return;
    void this.retrieve();
  }

  private stopFollowers() {
    this.followers.forEach((stop) => stop());
    this.followers = [];
    clearTimeout(this.rebuildTimer);
    this.liveState.set({ connected: false, received: 0, last: '' });
    this.connectedCount = 0;
  }

  private follow() {
    this.stopFollowers();
    const date = this.date();
    for (const t of this.targets) {
      this.followers.push(
        this.aggregator.follow(
          { sourceId: t.sourceId, project: t.project, date },
          (events) => this.onLive(t.application, events),
          (up) => {
            this.connectedCount += up ? 1 : -1;
            // Le rattrapage doit être pris en compte avant de recommencer à mesurer le silence.
            if (up) {
              clearTimeout(this.rebuildTimer);
              this.rebuild();
            }
            this.liveState.update((s) => ({ ...s, connected: this.connectedCount >= this.targets.length }));
          },
        ),
      );
    }
  }

  private static key(e: AggregatorEvent) {
    return `${e.sourceId}|${e.filePath}|${e.sourceSeq}`;
  }

  /** Classe une ligne de l'outil de connectivité et alimente le diagnostic. */
  private classify(conn: NonNullable<ReturnType<LogRetrieval['tool']>['connectivity']>, e: AggregatorEvent): 'error' | 'message' | 'skip' {
    // Un instant illisible (avant 2001) fausserait toute la chronologie : on l'écarte et on le signale.
    if (!(e.timestampMs > 978307200000)) {
      this.diag.badTime++;
      return 'skip';
    }
    if (conn.errors?.test(e.raw)) {
      this.diag.errors++;
      return 'error';
    }
    if (conn.message.test(e.raw)) {
      this.diag.matched++;
      if (!this.diag.sample) this.diag.sample = e.raw.slice(0, 220);
      return 'message';
    }
    if (/tcp/i.test(e.raw) && this.diag.unmatched.length < 4) {
      const line = e.raw.slice(0, 220);
      if (!this.diag.unmatched.includes(line)) this.diag.unmatched.push(line);
    }
    return 'skip';
  }

  private onLive(application: string, events: AggregatorEvent[]) {
    const conn = this.tool().connectivity;
    let added = 0;
    for (const e of events) {
      const kind = conn ? this.classify(conn, e) : 'message';
      if (kind === 'skip') continue;
      const key = LogRetrieval.key(e);
      if (this.seen.has(key)) continue;
      this.seen.add(key);
      if (kind === 'error') this.errorTimes.push(e.timestampMs);
      else if (conn) this.times.push(e.timestampMs);
      else this.collected.push({ application, timestampMs: e.timestampMs, seq: e.seq, raw: e.raw });
      added++;
    }
    if (!added) return;
    this.liveState.update((s) => ({ ...s, received: s.received + added, last: new Date().toLocaleTimeString('fr-FR') }));
    // Regroupement différé : un lot de logs peut en entraîner d'autres juste derrière.
    clearTimeout(this.rebuildTimer);
    this.rebuildTimer = setTimeout(() => this.rebuild(), 700);
  }

  private rebuild() {
    if (this.tool().connectivity) {
      this.tcpTimes.set([...this.times]);
      this.tcpErrors.set([...this.errorTimes]);
      this.tcpDiag.set({ ...this.diag, unmatched: [...this.diag.unmatched] });
      return;
    }
    const filter = this.tool().filter;
    if (!filter) return;
    this.sessions.set(buildSessions(this.collected, filter));
    if (filter.link) this.unlinked.set(countUnlinkedCalls(this.collected, this.sessions(), filter.link));
  }

  protected chooseTool(id: string) {
    this.live.set(false);
    this.stopFollowers();
    this.toolId.set(id);
    const conn = this.tool().connectivity;
    if (conn) {
      this.intervalSec.set(conn.intervalMs / 1000);
      this.toleranceFactor.set(conn.toleranceFactor);
    }
    this.clearResults();
  }

  private clearResults() {
    this.results.set(null);
    this.sessions.set([]);
    this.tcpTimes.set([]);
    this.tcpErrors.set([]);
    this.unlinked.set(0);
    this.typeFilter.set('');
    this.errorsOnly.set(false);
    this.hidePings.set(true);
    this.openIds.set(new Set());
    this.limit.set(100);
  }

  private readonly xmlDialog = viewChild.required<ElementRef<HTMLDialogElement>>('xmlDialog');
  protected readonly xml = signal<{ title: string; text: string } | null>(null);
  protected readonly copyStatus = signal('');
  protected readonly extractXml = extractXml;
  protected readonly diagram = (lines: SessionLine[]) => {
    const team = this.tool().diagram?.team;
    const f = analyse(lines, team);
    return { flow: f, d: layout(f, team) };
  };

  protected readonly exchangeSteps = (steps: Step[]) => steps.filter((st) => st.kind !== 'db');
  protected readonly hasExchange = (st: Step) => !!(st.request || st.response || st.error || st.status);

  /** Affiche, dans la popup, ce qui a été envoyé puis reçu pour un appel. */
  protected showExchange(st: Step) {
    this.xml.set({ title: `${st.n} · ${st.name} — ${st.label}`, text: exchangeText(st) });
    this.copyStatus.set('');
    this.xmlDialog().nativeElement.showModal();
  }

  protected showXml(title: string, xml: string) {
    this.xml.set({ title, text: formatXml(xml) });
    this.copyStatus.set('');
    this.xmlDialog().nativeElement.showModal();
  }

  protected async copyXml() {
    try {
      await navigator.clipboard.writeText(this.xml()!.text);
      this.copyStatus.set('✓ Copié');
    } catch {
      this.copyStatus.set('Copie refusée : sélectionnez le texte');
    }
  }

  protected countOf(type: string) {
    return this.listed().filter((s) => this.typesOf(s).includes(type)).length;
  }

  /** Types de messages d'une session : un par partie (ex. 0200 et son accusé 9210). */
  protected typesOf(s: Session) {
    return s.parts ? s.parts.map((p) => p.type) : [s.type];
  }

  /** Parties à afficher : toutes, ou seulement celle du type choisi en haut de la liste. */
  protected partsOf(s: Session): SessionPart[] {
    if (!s.parts) return [{ type: s.type, lines: s.lines }];
    const wanted = this.typeFilter();
    return wanted ? s.parts.filter((p) => p.type === wanted) : s.parts;
  }

  protected toggleSession(id: string) {
    const next = new Set(this.openIds());
    if (!next.delete(id)) next.add(id);
    this.openIds.set(next);
  }

  protected downloadSessions() {
    const text = sessionsToText(this.visibleSessions());
    saveBlob(`${this.tool().name}-${this.envs().map((e) => e.name).join('+') || 'env'}-${this.date()}.log`.replace(/[\\/:*?"<>|\s]+/g, '_'), new Blob([text], { type: 'text/plain;charset=utf-8' }));
  }

  /** Récupère, via logAggregator, les logs de chaque application de l'outil pour l'environnement choisi. */
  protected retrieve() {
    this.stopFollowers();
    return this.run(async () => {
      const envs = this.envs();
      if (!envs.length) return;
      const results: AppResult[] = [];
      const collected: SourceEvent[] = [];
      this.collected = collected;
      this.seen = new Set();
      this.targets = [];
      this.times = [];
      this.errorTimes = [];
      this.diag = { matched: 0, errors: 0, badTime: 0, sample: '', unmatched: [] };
      this.clearResults();
      const filter = this.tool().filter;
      const conn = this.tool().connectivity;
      for (const application of this.tool().applications) {
        // Chaque application est lue dans tous les environnements choisis qui la contiennent (back et front).
        const found = envs.flatMap((env) => {
          const project = env.applications.find((a) => a.toLowerCase() === application.toLowerCase());
          return project ? [{ env, project }] : [];
        });
        if (!found.length) results.push({ application, env: '', status: 'absent', count: 0, files: [] });
        for (const { env, project } of found) {
          const label = `${application} (${env.name})`;
          this.progress.set(`${label} : lecture…`);
          try {
            const events = await this.aggregator.fetchEvents({ sourceId: env.id, project, date: this.date() }, (n) =>
              this.progress.set(`${label} : ${n.toLocaleString('fr-FR')} lignes`),
            );
            for (const e of events) {
              if (conn) {
                // Seuls les instants des messages attendus comptent : inutile de garder le reste des logs.
                const kind = this.classify(conn, e);
                if (kind === 'error') this.errorTimes.push(e.timestampMs);
                else if (kind === 'message') this.times.push(e.timestampMs);
                else continue;
              } else collected.push({ application, timestampMs: e.timestampMs, seq: e.seq, raw: e.raw });
              this.seen.add(LogRetrieval.key(e));
            }
            this.targets.push({ application, sourceId: env.id, project });
            const files = filter || conn
              ? []
              : buildFiles(events).map((f) => {
                  const blob = new Blob([f.text], { type: 'text/plain;charset=utf-8' });
                  // Deux environnements peuvent avoir des fichiers de même nom.
                  const name = found.length > 1 ? `${env.id}-${f.name}` : f.name;
                  return { name, lines: f.lines, size: blob.size, blob };
                });
            results.push({ application, env: env.name, status: events.length ? 'ok' : 'empty', count: events.length, files });
          } catch (e) {
            results.push({ application, env: env.name, status: 'error', message: e instanceof Error ? e.message : String(e), count: 0, files: [] });
          }
        }
      }
      this.results.set(results);
      if (filter) {
        // Seules les sessions repérées par le filtre sont conservées : rien n'est téléchargé d'office.
        this.sessions.set(buildSessions(collected, filter));
        if (filter.link) this.unlinked.set(countUnlinkedCalls(collected, this.sessions(), filter.link));
        if (this.live()) this.follow();
      } else if (conn) {
        this.tcpTimes.set([...this.times]);
        this.tcpErrors.set([...this.errorTimes]);
        this.tcpDiag.set({ ...this.diag, unmatched: [...this.diag.unmatched] });
        if (this.live()) this.follow();
      } else {
        await this.saveAll(results.flatMap((r) => r.files));
      }
    });
  }

  protected saveOne(file: Retrieved) {
    saveBlob(file.name, file.blob);
  }

  protected saveAllRetrieved() {
    return this.run(() => this.saveAll(this.retrievedFiles()));
  }

  private async saveAll(files: Retrieved[]) {
    for (const f of files) {
      saveBlob(f.name, f.blob);
      await new Promise((r) => setTimeout(r, 300)); // évite le blocage des téléchargements multiples
    }
  }

  // ---- mode manuel ----
  protected pickRoot() {
    return this.run(async () => {
      const handle = await this.store.pickDirectory();
      if (!handle) return;
      this.crumbs.set([{ name: handle.name, handle }]);
      await this.loadEntries();
    });
  }

  protected enter(entry: DirEntry) {
    return this.run(async () => {
      this.crumbs.update((c) => [...c, { name: entry.name, handle: entry.handle as FileSystemDirectoryHandle }]);
      await this.loadEntries();
    });
  }

  protected goTo(index: number) {
    return this.run(async () => {
      this.crumbs.update((c) => c.slice(0, index + 1));
      await this.loadEntries();
    });
  }

  private async loadEntries() {
    const crumbs = this.crumbs();
    const current = crumbs.at(-1);
    if (!current) return;
    const location = crumbs.map((c) => c.name).join('/');
    const entries = await this.store.list(current.handle);
    const info = new Map<string, FoundFile>();
    await Promise.all(
      entries.filter((e) => !e.isDir).map(async (e) => info.set(e.name, await this.store.describe(e.handle as FileSystemFileHandle, location))),
    );
    this.entries.set(entries);
    this.entryInfo.set(info);
  }

  protected isSelected(file: FoundFile) {
    return this.selected().has(file.key);
  }
  protected toggle(file: FoundFile) {
    const next = new Map(this.selected());
    if (!next.delete(file.key)) next.set(file.key, file);
    this.selected.set(next);
  }
  protected clearSelection() {
    this.selected.set(new Map());
  }
  protected download(files: FoundFile[]) {
    return this.run(async () => {
      for (const f of files) {
        await this.store.save(f);
        await new Promise((r) => setTimeout(r, 300));
      }
    });
  }

  protected size(bytes: number) {
    if (bytes < 1024) return `${bytes} o`;
    const units = ['Ko', 'Mo', 'Go', 'To'];
    let v = bytes / 1024;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i++;
    }
    return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
  }
}

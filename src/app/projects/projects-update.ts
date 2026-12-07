import { Component, computed, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { buildCommitScript, buildMergeRequestScript, buildPushScript } from './git-script';
import { GitProjectInfo, listProjects } from './git-info';
import { ProjectTree } from './project-tree';
import { createRootPath } from './root-path';
import { ScriptView } from './script-view';
import { shell } from './shell';
import { Rule, ruleError } from './rules';
import { ProjectChange, ScanResult, scan, writeChange } from './scanner';

@Component({
  selector: 'app-projects-update',
  imports: [FormsModule, ProjectTree, ScriptView],
  templateUrl: './projects-update.html',
  styleUrls: ['../logs/log-retrieval.css', './projects-update.css'],
})
export class ProjectsUpdate {
  protected readonly rootPath = createRootPath();
  protected readonly projects = signal<GitProjectInfo[]>([]);
  /** Projets cochés à l'étape 1 : seuls eux sont analysés. */
  protected readonly chosen = signal<ReadonlySet<string>>(new Set());
  protected readonly supported = 'showDirectoryPicker' in window;
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal('');
  protected readonly root = signal<FileSystemDirectoryHandle | null>(null);
  protected readonly rules = signal<Rule[]>([newRule('maven')]);
  protected readonly ready = computed(() => this.chosen().size > 0 && this.rules().length > 0 && this.rules().every((r) => !ruleError(r)));
  protected readonly ruleError = ruleError;

  protected readonly result = signal<ScanResult | null>(null);
  protected readonly excluded = signal<ReadonlySet<string>>(new Set());
  protected readonly selected = computed(() => (this.result()?.changes ?? []).filter((p) => p.files.length && !this.excluded().has(p.path)));
  /** Projets dont au moins un fichier a été écrit : ce sont eux que le script git traite. */
  protected readonly written = signal<{ path: string; files: string[] }[] | null>(null);

  protected readonly branch = signal('chore/mise-a-jour');
  protected readonly message = signal('chore: mise à jour');
  protected readonly existing = signal(false);
  protected readonly force = signal(false);
  protected readonly amend = signal(false);
  /** Nouveau message lors d'un amend ; vide : on garde celui du commit. */
  protected readonly amendMessage = signal('');
  protected readonly target = signal('');
  protected readonly title = signal('');
  protected readonly mrMethod = signal<'glab' | 'browser'>('browser');

  protected addRule(kind: Rule['kind']) {
    this.rules.update((r) => [...r, newRule(kind)]);
    this.reset();
  }

  protected removeRule(index: number) {
    this.rules.update((r) => r.filter((_, i) => i !== index));
    this.reset();
  }

  protected patch(index: number, change: object) {
    this.rules.update((r) => r.map((rule, i) => (i === index ? ({ ...rule, ...change } as Rule) : rule)));
    this.reset();
  }

  /** Toute modification des règles ou du dossier invalide l'aperçu. */
  private reset() {
    this.result.set(null);
    this.written.set(null);
    this.excluded.set(new Set());
    this.error.set(null);
  }

  protected async pickRoot() {
    try {
      const handle = await (window as any).showDirectoryPicker({ mode: 'readwrite' });
      this.root.set(handle);
      this.rootPath.load(handle.name);
      this.projects.set([]);
      this.chosen.set(new Set());
      this.reset();
      this.busy.set('Lecture des projets…');
      this.projects.set(await listProjects(handle));
      this.chosen.set(new Set(this.projects().map((p) => p.path)));
    } catch (e) {
      if ((e as DOMException).name !== 'AbortError') this.error.set(String(e));
    } finally {
      this.busy.set('');
    }
  }

  protected async preview() {
    const root = this.root();
    if (!root || !this.ready()) return;
    this.reset();
    this.busy.set('Analyse…');
    try {
      this.projects.set(await listProjects(root));
      this.result.set(await scan(root, this.rules(), (path) => this.busy.set(`Analyse : ${path}`), this.chosen()));
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.busy.set('');
    }
  }

  protected choose(path: string) {
    const next = new Set(this.chosen());
    if (!next.delete(path)) next.add(path);
    this.chosen.set(next);
    this.reset();
  }

  protected chooseAll() {
    const all = this.chosen().size === this.projects().length;
    this.chosen.set(new Set(all ? [] : this.projects().map((p) => p.path)));
    this.reset();
  }

  protected toggle(project: ProjectChange) {
    const next = new Set(this.excluded());
    if (!next.delete(project.path)) next.add(project.path);
    this.excluded.set(next);
  }

  protected async apply() {
    const projects = this.selected();
    this.busy.set('Écriture…');
    const written: { path: string; files: string[] }[] = [];
    const failures: string[] = [];
    for (const project of projects) {
      const files: string[] = [];
      for (const file of project.files) {
        try {
          await writeChange(file);
          files.push(file.path);
        } catch (e) {
          failures.push(`${this.label(project.path)}/${file.path} : ${e instanceof Error ? e.message : e}`);
        }
      }
      if (files.length) written.push({ path: project.path, files });
    }
    this.written.set(written);
    this.error.set(failures.length ? `Fichiers non modifiés : ${failures.join(' ; ')}` : null);
    this.busy.set('');
  }

  private location() {
    return { root: this.rootPath.path().trim(), folder: this.root()?.name ?? '' };
  }

  protected readonly commitScript = computed(() =>
    buildCommitScript(shell(), this.written() ?? [], {
      ...this.location(),
      branch: this.branch().trim(),
      existing: this.existing(),
      amend: this.amend(),
      message: (this.amend() ? this.amendMessage() : this.message()).trim(),
    }),
  );
  protected readonly pushScript = computed(() =>
    buildPushScript(shell(), this.written() ?? [], { ...this.location(), branch: this.branch().trim(), force: this.force() }),
  );
  protected readonly mrScript = computed(() =>
    buildMergeRequestScript(shell(), this.written() ?? [], {
      ...this.location(),
      branch: this.branch().trim(),
      target: this.target().trim(),
      title: this.title().trim() || (this.amend() && this.amendMessage().trim()) || this.message().trim(),
      method: this.mrMethod(),
    }),
  );
  protected readonly knownBranches = computed(() => [...new Set(this.projects().flatMap((p) => [...p.local, ...p.remote]))].sort());

  /** Un amend vise une branche qui a déjà son commit, et réécrit l'historique : force-push proposé. */
  protected setAmend(amend: boolean) {
    this.amend.set(amend);
    this.force.set(amend);
    if (amend) this.existing.set(true);
  }

  protected currentBranch(path: string) {
    return this.projects().find((p) => p.path === path)?.current ?? 'branche inconnue';
  }

  protected label(path: string) {
    return path || (this.root()?.name ?? '');
  }
}

function newRule(kind: Rule['kind']): Rule {
  if (kind === 'maven') return { kind, target: 'parent', name: '', value: '' };
  if (kind === 'npm') return { kind, target: 'project', name: '', value: '' };
  return { kind, files: '', search: '', value: '', regex: false };
}

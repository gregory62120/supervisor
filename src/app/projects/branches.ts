import { Component, computed, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { buildBranchScript } from './git-script';
import { GitProjectInfo, listProjects } from './git-info';
import { ProjectTree } from './project-tree';
import { createRootPath } from './root-path';
import { ScriptView } from './script-view';
import { shell } from './shell';

@Component({
  selector: 'app-branches',
  imports: [FormsModule, ProjectTree, ScriptView],
  templateUrl: './branches.html',
  styleUrl: '../logs/log-retrieval.css',
})
export class Branches {
  protected readonly rootPath = createRootPath();
  protected readonly supported = 'showDirectoryPicker' in window;
  protected readonly error = signal<string | null>(null);
  protected readonly loading = signal(false);
  protected readonly root = signal<FileSystemDirectoryHandle | null>(null);
  protected readonly projects = signal<GitProjectInfo[]>([]);
  protected readonly selected = signal<ReadonlySet<string>>(new Set());

  protected readonly action = signal<'switch' | 'create' | 'pull'>('switch');
  protected readonly rebase = signal(false);
  protected readonly branch = signal('');
  protected readonly base = signal('');
  protected readonly fetch = signal(true);
  protected readonly pull = signal(true);
  protected readonly push = signal(false);

  protected readonly knownBranches = computed(() => [...new Set(this.projects().flatMap((p) => [...p.local, ...p.remote]))].sort());

  protected async pickRoot() {
    try {
      this.root.set(await (window as any).showDirectoryPicker());
      this.rootPath.load(this.root()!.name);
      this.selected.set(new Set());
      await this.refresh();
    } catch (e) {
      if ((e as DOMException).name !== 'AbortError') this.error.set(String(e));
    }
  }

  protected async refresh() {
    const root = this.root();
    if (!root) return;
    this.error.set(null);
    this.loading.set(true);
    try {
      this.projects.set(await listProjects(root));
    } catch (e) {
      this.projects.set([]);
      this.error.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.loading.set(false);
    }
  }

  protected toggle(path: string) {
    const next = new Set(this.selected());
    if (!next.delete(path)) next.add(path);
    this.selected.set(next);
  }

  protected setAction(action: 'switch' | 'create' | 'pull') {
    this.action.set(action);
    // Mettre tout à jour est le cas courant : on coche tout si rien n'est choisi.
    if (action === 'pull' && !this.selected().size) this.selected.set(new Set(this.projects().map((p) => p.path)));
  }

  protected toggleAll() {
    const all = this.selected().size === this.projects().length;
    this.selected.set(new Set(all ? [] : this.projects().map((p) => p.path)));
  }

  protected readonly script = computed(() => {
    const paths = this.projects()
      .map((p) => p.path)
      .filter((p) => this.selected().has(p));
    return buildBranchScript(shell(), paths, {
      root: this.rootPath.path().trim(),
      folder: this.root()?.name ?? '',
      action: this.action(),
      branch: this.branch().trim(),
      base: this.base().trim(),
      fetch: this.fetch(),
      pull: this.pull(),
      push: this.push(),
      rebase: this.rebase(),
    });
  });
}

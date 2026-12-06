import { Component, computed, input, output } from '@angular/core';
import { GitProjectInfo } from './git-info';

interface Row {
  depth: number;
  name: string;
  project?: GitProjectInfo;
}

/** Schéma des projets git et de leurs branches. */
@Component({
  selector: 'app-project-tree',
  templateUrl: './project-tree.html',
  styleUrls: ['../logs/log-retrieval.css', './project-tree.css'],
})
export class ProjectTree {
  readonly projects = input.required<GitProjectInfo[]>();
  readonly rootName = input('');
  /** Projets cochés ; null : schéma en lecture seule. */
  readonly selected = input<ReadonlySet<string> | null>(null);
  readonly toggled = output<string>();

  /** Arborescence à plat : une ligne par dossier intermédiaire et par projet. */
  protected readonly rows = computed(() => {
    const rows: Row[] = [];
    const seen = new Set<string>();
    for (const project of this.projects()) {
      const parts = project.path ? project.path.split('/') : [this.rootName()];
      parts.forEach((name, depth) => {
        const key = parts.slice(0, depth + 1).join('/');
        if (depth === parts.length - 1) rows.push({ depth, name, project });
        else if (!seen.has(key)) rows.push({ depth, name });
        seen.add(key);
      });
    }
    return rows;
  });
}

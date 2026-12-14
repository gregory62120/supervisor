import { Routes } from '@angular/router';
import { Branches } from './projects/branches';
import { LogRetrieval } from './logs/log-retrieval';
import { ProjectsUpdate } from './projects/projects-update';

/** Une fonctionnalité = un onglet : chaque route avec un `title` apparaît dans la barre de navigation. */
export const routes: Routes = [
  { path: 'analyse-log', title: 'Analyse log', component: LogRetrieval },
  { path: 'authorizations', title: 'Authorizations', component: LogRetrieval, data: { tool: 'authorizations' } },
  { path: 'mise-a-jour-projets', title: 'Mise à jour projets', component: ProjectsUpdate },
  { path: 'branches', title: 'Branches', component: Branches },
  { path: '**', redirectTo: 'analyse-log' },
];

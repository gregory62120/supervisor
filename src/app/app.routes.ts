import { Routes } from '@angular/router';
import { LogRetrieval } from './logs/log-retrieval';

/** Une fonctionnalité = un onglet : chaque route avec un `title` apparaît dans la barre de navigation. */
export const routes: Routes = [
  { path: 'analyse-log', title: 'Analyse log', component: LogRetrieval },
  { path: '**', redirectTo: 'analyse-log' },
];

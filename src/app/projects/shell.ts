import { signal } from '@angular/core';

export type Shell = 'bash' | 'powershell';

const KEY = 'script-shell';
const initial = (localStorage.getItem?.(KEY) as Shell | null) ?? (navigator.userAgent.includes('Windows') ? 'powershell' : 'bash');

/** Terminal visé par les scripts, commun à tous les onglets. */
export const shell = signal<Shell>(initial);

export function setShell(value: Shell) {
  shell.set(value);
  localStorage.setItem?.(KEY, value);
}

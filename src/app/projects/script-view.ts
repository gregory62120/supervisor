import { Component, effect, input, signal } from '@angular/core';
import { setShell, shell } from './shell';

/** Affiche un script à copier dans un terminal. */
@Component({
  selector: 'app-script-view',
  template: `
    <div class="head">
      <div class="shells" role="group" aria-label="Terminal">
        <button [class.on]="shell() === 'bash'" (click)="setShell('bash')">Bash / zsh</button>
        <button [class.on]="shell() === 'powershell'" (click)="setShell('powershell')">PowerShell</button>
      </div>
      <button class="ghost" (click)="copy()">{{ status() || '⧉ Copier' }}</button>
    </div>
    <pre>{{ script() }}</pre>
  `,
  styleUrls: ['../logs/log-retrieval.css', './script-view.css'],
})
export class ScriptView {
  readonly script = input.required<string>();
  protected readonly status = signal('');
  protected readonly shell = shell;
  protected readonly setShell = setShell;

  constructor() {
    // Un script modifié n'est plus celui qui a été copié.
    effect(() => {
      this.script();
      this.status.set('');
    });
  }

  protected async copy() {
    try {
      await navigator.clipboard.writeText(this.script());
      this.status.set('✓ Copié');
    } catch {
      this.status.set('Copie refusée : sélectionnez le texte');
    }
  }
}

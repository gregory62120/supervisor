import { signal } from '@angular/core';

/** Chemin complet du dossier choisi, facultatif : le navigateur ne le donne pas, on mémorise la saisie par nom de dossier. */
export function createRootPath() {
  const path = signal('');
  let key = '';
  return {
    path: path.asReadonly(),
    load(folderName: string) {
      key = `root-path:${folderName}`;
      path.set(localStorage.getItem(key) ?? '');
    },
    set(value: string) {
      path.set(value);
      localStorage.setItem(key, value);
    },
    /** Vide, ou utilisable dans un script : chemin absolu (ou commençant par ~). */
    valid: () => /^($|\/|~$|~[/\\]|[A-Za-z]:[/\\]|\\\\)/.test(path().trim()),
  };
}

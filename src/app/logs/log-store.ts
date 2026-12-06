import { Injectable } from '@angular/core';

export interface FoundFile {
  key: string;
  name: string;
  /** Chemin lisible (dossier racine + sous-dossiers). */
  location: string;
  size: number;
  modified: number;
  handle: FileSystemFileHandle;
}
export interface DirEntry {
  name: string;
  handle: FileSystemDirectoryHandle | FileSystemFileHandle;
  isDir: boolean;
}

type DirHandleIterable = FileSystemDirectoryHandle & {
  values(): AsyncIterable<FileSystemDirectoryHandle | FileSystemFileHandle>;
};

/** Déclenche le téléchargement navigateur d'un contenu en mémoire. */
export function saveBlob(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Navigation manuelle dans des dossiers (locaux ou partages réseau montés)
 * via la File System Access API : lecture locale, aucun envoi de données.
 */
@Injectable({ providedIn: 'root' })
export class LogStore {
  readonly supported = typeof window !== 'undefined' && 'showDirectoryPicker' in window;

  async pickDirectory(): Promise<FileSystemDirectoryHandle | null> {
    try {
      return await (window as unknown as { showDirectoryPicker(o?: object): Promise<FileSystemDirectoryHandle> }).showDirectoryPicker({ mode: 'read' });
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return null;
      throw e;
    }
  }

  async list(dir: FileSystemDirectoryHandle): Promise<DirEntry[]> {
    const out: DirEntry[] = [];
    for await (const handle of (dir as unknown as DirHandleIterable).values()) {
      out.push({ name: handle.name, handle, isDir: handle.kind === 'directory' });
    }
    return out.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));
  }

  async describe(handle: FileSystemFileHandle, location: string): Promise<FoundFile> {
    const f = await handle.getFile();
    return { key: `${location}/${handle.name}`, name: handle.name, location, size: f.size, modified: f.lastModified, handle };
  }

  async save(file: FoundFile) {
    saveBlob(file.name, await file.handle.getFile());
  }
}

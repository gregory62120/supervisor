import { Rule, applyRule, matchesFile } from './rules';

export interface FileChange {
  /** Chemin relatif au projet. */
  path: string;
  handle: FileSystemFileHandle;
  before: string;
  after: string;
  lines: { number: number; before: string; after: string }[];
}

export interface ProjectChange {
  /** Chemin relatif au dossier choisi (vide si le dossier choisi est lui-même un projet). */
  path: string;
  files: FileChange[];
  warnings: string[];
}

export interface ScanResult {
  projects: number;
  changes: ProjectChange[];
}

const IGNORED = new Set(['.git', 'node_modules', '.angular', '.idea', '.gradle']);
/** Dossiers générés : ignorés dans un projet, mais un groupe de projets peut porter ce nom. */
const BUILD_OUTPUT = new Set(['target', 'dist', 'build']);

export async function listEntries(dir: FileSystemDirectoryHandle): Promise<FileSystemHandle[]> {
  const entries: FileSystemHandle[] = [];
  for await (const entry of (dir as any).values()) entries.push(entry);
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

export const isIgnored = (name: string, inProject: boolean) => IGNORED.has(name) || (inProject && BUILD_OUTPUT.has(name));
const MAX_SIZE = 2 * 1024 * 1024;

/**
 * Parcourt tous les sous-dossiers, repère les projets git (présence de `.git`) et calcule les
 * modifications, sans rien écrire. Les fichiers hors d'un projet git sont ignorés.
 */
export async function scan(
  root: FileSystemDirectoryHandle,
  rules: Rule[],
  onProgress?: (path: string) => void,
  /** Chemins des projets à traiter ; absent : tous. */
  include?: ReadonlySet<string>,
): Promise<ScanResult> {
  let projects = 0;
  const changes: ProjectChange[] = [];

  async function walk(dir: FileSystemDirectoryHandle, path: string, current: { change: ProjectChange; prefix: string; skip: boolean } | null) {
    const entries = await listEntries(dir);

    if (entries.some((e) => e.name === '.git')) {
      current = { change: { path, files: [], warnings: [] }, prefix: path, skip: !!include && !include.has(path) };
      if (!current.skip) {
        projects++;
        changes.push(current.change);
        onProgress?.(path || dir.name);
      }
    }

    for (const entry of entries) {
      const entryPath = path ? `${path}/${entry.name}` : entry.name;
      if (entry.kind === 'directory') {
        if (!isIgnored(entry.name, !!current)) await walk(entry as FileSystemDirectoryHandle, entryPath, current);
      } else if (current && !current.skip && rules.some((r) => matchesFile(r, entry.name))) {
        const relative = current.prefix ? entryPath.slice(current.prefix.length + 1) : entryPath;
        await inspect(entry as FileSystemFileHandle, relative, current.change);
      }
    }
  }

  async function inspect(handle: FileSystemFileHandle, path: string, project: ProjectChange) {
    const before = await readText(handle);
    if (before === null) {
      project.warnings.push(`${path} : ignoré (binaire, trop volumineux ou non UTF-8).`);
      return;
    }
    let after = before;
    for (const rule of rules.filter((r) => matchesFile(r, handle.name))) {
      const result = applyRule(rule, after);
      after = result.text;
      project.warnings.push(...result.warnings.map((w) => `${path} : ${w}`));
    }
    if (after !== before) project.files.push({ path, handle, before, after, lines: diffLines(before, after) });
  }

  await walk(root, '', null);
  return { projects, changes: changes.filter((c) => c.files.length || c.warnings.length) };
}

/** Texte UTF-8 (BOM conservé), ou null : on ne réécrit jamais un fichier qu'on risquerait d'abîmer. */
export async function readText(handle: FileSystemFileHandle): Promise<string | null> {
  const file = await handle.getFile();
  if (file.size > MAX_SIZE) return null;
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
    return text.includes('\0') ? null : text;
  } catch {
    return null;
  }
}

function diffLines(before: string, after: string) {
  const a = before.split('\n');
  const b = after.split('\n');
  // Si le nombre de lignes change, on montre le bloc modifié en une fois.
  if (a.length !== b.length) {
    let start = 0;
    while (start < a.length && a[start] === b[start]) start++;
    let end = 0;
    while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
    return [{ number: start + 1, before: a.slice(start, a.length - end).join('\n'), after: b.slice(start, b.length - end).join('\n') }];
  }
  return a.flatMap((line, i) => (line === b[i] ? [] : [{ number: i + 1, before: line, after: b[i] }]));
}

/** Écrit le fichier, sauf s'il a changé depuis l'aperçu. */
export async function writeChange(change: FileChange): Promise<void> {
  if ((await readText(change.handle)) !== change.before) throw new Error('modifié depuis l’aperçu, relancez l’analyse');
  const writable = await (change.handle as any).createWritable();
  await writable.write(change.after);
  await writable.close();
}

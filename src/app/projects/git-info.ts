import { isIgnored, listEntries } from './scanner';

export interface GitProjectInfo {
  /** Chemin relatif au dossier choisi (vide si le dossier choisi est lui-même un projet). */
  path: string;
  /** Branche ouverte, ou null si elle ne peut pas être lue (HEAD détaché, sous-module…). */
  current: string | null;
  local: string[];
  /** Branches d'origin connues depuis le dernier fetch. */
  remote: string[];
}

/** Liste les projets git et leurs branches en lisant les dossiers `.git`, sans rien écrire. */
export async function listProjects(root: FileSystemDirectoryHandle): Promise<GitProjectInfo[]> {
  const projects: GitProjectInfo[] = [];

  async function walk(dir: FileSystemDirectoryHandle, path: string, inProject: boolean) {
    const entries = await listEntries(dir);
    const git = entries.find((e) => e.name === '.git');
    if (git) {
      projects.push({ path, ...(await readGit(git)) });
      inProject = true;
    }
    for (const entry of entries) {
      if (entry.kind === 'directory' && !isIgnored(entry.name, inProject)) {
        await walk(entry as FileSystemDirectoryHandle, path ? `${path}/${entry.name}` : entry.name, inProject);
      }
    }
  }

  await walk(root, '', false);
  return projects;
}

async function readGit(git: FileSystemHandle): Promise<Omit<GitProjectInfo, 'path'>> {
  const info: Omit<GitProjectInfo, 'path'> = { current: null, local: [], remote: [] };
  if (git.kind !== 'directory') return info;
  const dir = git as FileSystemDirectoryHandle;
  const local = new Set<string>();
  const remote = new Set<string>();
  const add = (ref: string) => {
    if (ref.startsWith('refs/heads/')) local.add(ref.slice('refs/heads/'.length));
    if (ref.startsWith('refs/remotes/origin/') && !ref.endsWith('/HEAD')) remote.add(ref.slice('refs/remotes/origin/'.length));
  };

  info.current = /^ref: refs\/heads\/(.+)$/m.exec(await readFile(dir, 'HEAD'))?.[1].trim() ?? null;
  for (const line of (await readFile(dir, 'packed-refs')).split('\n')) {
    const ref = /^[0-9a-f]{40,64} (\S+)/.exec(line)?.[1];
    if (ref) add(ref);
  }

  async function walkRefs(parent: FileSystemDirectoryHandle, prefix: string) {
    for (const entry of await listEntries(parent)) {
      if (entry.kind === 'directory') await walkRefs(entry as FileSystemDirectoryHandle, `${prefix}/${entry.name}`);
      else add(`${prefix}/${entry.name}`);
    }
  }
  try {
    await walkRefs(await dir.getDirectoryHandle('refs'), 'refs');
  } catch (e) {
    if ((e as DOMException).name !== 'NotFoundError') throw e;
  }

  info.local = [...local].sort();
  info.remote = [...remote].sort();
  return info;
}

async function readFile(dir: FileSystemDirectoryHandle, name: string) {
  try {
    return await (await (await dir.getFileHandle(name)).getFile()).text();
  } catch (e) {
    if ((e as DOMException).name === 'NotFoundError') return '';
    throw e;
  }
}

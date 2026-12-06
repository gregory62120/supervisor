import { scan } from './scanner';

type Tree = { [name: string]: Tree | string };

function dir(name: string, tree: Tree): any {
  return {
    name,
    kind: 'directory',
    async *values() {
      for (const [n, v] of Object.entries(tree)) {
        yield typeof v === 'string'
          ? { name: n, kind: 'file', getFile: async () => ({ size: v.length, arrayBuffer: async () => new TextEncoder().encode(v).buffer }) }
          : dir(n, v);
      }
    },
  };
}

describe('scan', () => {
  it('trouve les projets git imbriqués et ignore le reste', async () => {
    const root = dir('racine', {
      'hors-projet.txt': 'old',
      groupe: { sous: { api: { '.git': {}, 'a.txt': 'old', module: { 'b.txt': 'old' }, target: { 'c.txt': 'old' } } } },
      web: { '.git': {}, 'a.txt': 'rien' },
    });
    const result = await scan(root, [{ kind: 'replace', files: '*.txt', search: 'old', value: 'new', regex: false }]);
    expect(result.projects).toBe(2);
    expect(result.changes.map((c) => [c.path, c.files.map((f) => f.path)])).toEqual([['groupe/sous/api', ['a.txt', 'module/b.txt']]]);

    const only = await scan(root, [{ kind: 'replace', files: '*.txt', search: 'old', value: 'new', regex: false }], undefined, new Set(['web']));
    expect([only.projects, only.changes]).toEqual([1, []]);
  });
});

import { buildBranchScript, buildCommitScript, buildMergeRequestScript, buildPushScript } from './git-script';

const location = { root: '', folder: 'projets' };
const projects = [{ path: 'a/api', files: ["l'a.txt"] }];

describe('scripts git', () => {
  it("remonte jusqu'au dossier choisi par défaut, ou va au chemin saisi", () => {
    const options = { action: 'switch' as const, branch: 'main', base: '', fetch: false, pull: false, push: false, rebase: false, folder: 'projets' };
    expect(buildBranchScript('bash', ['a/api'], { ...options, root: '' })).toContain(`[ ! -e './a/api/.git' ]`);
    expect(buildBranchScript('bash', ['a/api'], { ...options, root: '~/mes projets' })).toContain(`cd "$HOME"'/mes projets' || exit 1`);
  });

  it('crée une branche ou reprend une branche existante', () => {
    const options = { ...location, branch: 'feat/x', message: 'm', existing: false };
    expect(buildCommitScript('bash', projects, options)).toContain('git switch -c feat/x');
    const existing = buildCommitScript('powershell', projects, { ...options, existing: true });
    expect(existing).toContain('git switch feat/x; Check');
    expect(existing).toContain("Apply 'a/api' @('l''a.txt')");
  });

  it('complète le dernier commit en gardant son message sauf indication', () => {
    const options = { ...location, branch: 'x', existing: true, amend: true };
    expect(buildCommitScript('bash', projects, { ...options, message: '' })).toContain('git commit --amend --no-edit -- "$@"');
    expect(buildCommitScript('bash', projects, { ...options, message: 'm2' })).toContain('git commit --amend -m m2 -- "$@"');
  });

  it('met à jour la branche actuelle sans la changer', () => {
    const options = { ...location, action: 'pull' as const, branch: '', base: '', fetch: false, pull: false, push: false, rebase: false };
    expect(buildBranchScript('bash', ['a/api'], options)).toContain('git pull --ff-only');
    expect(buildBranchScript('powershell', ['a/api'], { ...options, rebase: true })).toContain('git pull --rebase; Check');
    expect(buildBranchScript('bash', ['a/api'], options)).not.toContain('git switch');
  });

  it('ne force le push que sur demande, et avec garde-fou', () => {
    expect(buildPushScript('bash', projects, { ...location, branch: 'x', force: false })).not.toContain('--force');
    expect(buildPushScript('bash', projects, { ...location, branch: 'x', force: true })).toContain('git push --force-with-lease -u origin x');
  });

  it('prépare la merge request', () => {
    const options = { ...location, branch: 'feat/x', target: '', title: "l'essai" };
    expect(buildMergeRequestScript('bash', projects, { ...options, method: 'glab' })).not.toContain('--target-branch');
    expect(buildMergeRequestScript('bash', projects, { ...options, method: 'browser' })).toContain('source_branch%5D=feat%2Fx&merge_request%5Btitle%5D=l%27essai');
  });
});

import type { Shell } from './shell';

export interface Location {
  /** Chemin complet du dossier analysé, facultatif. */
  root: string;
  /** Nom du dossier choisi à l'étape 1. */
  folder: string;
}

export interface GitProject {
  path: string;
  files: string[];
}

/** Remplacé par les fichiers modifiés du projet. */
const FILES = Symbol('files');
/** Une commande (arguments échappés selon le terminal) ou un extrait propre à chaque terminal. */
type Step = (string | typeof FILES)[] | Record<Shell, string[]>;

const bashQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
// PowerShell traite aussi les apostrophes typographiques comme des délimiteurs : on les double toutes.
const psQuote = (value: string) => `'${value.replace(/['‘’‚‛]/g, '$&$&')}'`;
const argument = (shell: Shell, value: string) => (/^[A-Za-z0-9_./-]+$/.test(value) ? value : shell === 'bash' ? bashQuote(value) : psQuote(value));

/**
 * Sans chemin complet (le navigateur ne le donne pas), on remonte depuis le dossier courant jusqu'au
 * dossier choisi : même nom, et contenant le premier projet visé.
 */
function goToRoot(shell: Shell, { root, folder }: Location, firstProject: string): string[] {
  const marker = `./${firstProject || '.'}/.git`;
  const lost = `Placez le terminal dans le dossier « ${folder} » puis recommencez.`;
  const home = root === '~' || /^~[/\\]/.test(root);
  if (shell === 'bash') {
    // `~` n'est pas développé entre guillemets : on le remplace par $HOME.
    if (root) return [`cd ${home ? `"$HOME"${bashQuote(root.slice(1))}` : bashQuote(root)} || exit 1`];
    return [
      `while [ "\${PWD##*/}" != ${bashQuote(folder)} ] || [ ! -e ${bashQuote(marker)} ]; do`,
      `  if [ "$PWD" = / ]; then echo ${bashQuote(lost)}; exit 1; fi`,
      '  cd ..',
      'done',
    ];
  }
  if (root) return [`Set-Location -LiteralPath ${home ? `($HOME + ${psQuote(root.slice(1))})` : psQuote(root)} -ErrorAction Stop`];
  return [
    `while ((Split-Path -Leaf (Get-Location).Path) -ne ${psQuote(folder)} -or -not (Test-Path -LiteralPath ${psQuote(marker)})) {`,
    '  $parent = Split-Path -Parent (Get-Location).Path',
    `  if (-not $parent) { Write-Host ${psQuote(lost)}; return }`,
    '  Set-Location -LiteralPath $parent',
    '}',
  ];
}

/**
 * Script prêt à coller dans un terminal, exécuté depuis le dossier racine, sans fermer le terminal.
 * Un projet en échec n'arrête pas les autres.
 */
function render(shell: Shell, location: Location, projects: GitProject[], steps: Step[]): string {
  const lines = steps.flatMap((step) =>
    Array.isArray(step)
      ? [step.map((a) => (a === FILES ? (shell === 'bash' ? '"$@"' : '$Files') : argument(shell, a))).join(' ')]
      : step[shell],
  );
  const first = projects[0]?.path ?? '';
  const withFiles = steps.some((s) => Array.isArray(s) && s.includes(FILES));

  if (shell === 'bash') {
    const calls = projects.map((p) => ['apply', bashQuote(p.path || '.'), ...(withFiles ? p.files.map(bashQuote) : [])].join(' '));
    // bash même depuis zsh ; l'entrée de chaque projet est coupée pour ne pas consommer le script collé.
    return `bash <<'FIN_DU_SCRIPT'
${goToRoot(shell, location, first).join('\n')}
FAILED=()

apply() {
  local project="$1"
  shift
  echo "== $project"
  (
    cd "./$project" &&
    ${lines.join(' &&\n    ')}
  ) </dev/null || FAILED+=("$project")
}

${calls.join('\n')}

if [ \${#FAILED[@]} -gt 0 ]; then
  echo "Échec pour :"
  printf '  %s\\n' "\${FAILED[@]}"
  exit 1
fi
echo "Terminé."
FIN_DU_SCRIPT
`;
  }

  const calls = projects.map((p) => `    Apply ${psQuote(p.path || '.')}${withFiles ? ` @(${p.files.map(psQuote).join(', ')})` : ''}`);
  // Les commandes git ne lèvent pas d'erreur PowerShell : on vérifie leur code de retour une à une.
  const body = lines.map((l) => (/^(git|glab) /.test(l) ? `${l}; Check` : l));
  return `& {
  function Check { if ($LASTEXITCODE -ne 0) { throw 'échec' } }
  function Apply($Project, $Files) {
    Write-Host "== $Project"
    Push-Location -LiteralPath $Project -ErrorAction SilentlyContinue -ErrorVariable missing
    if ($missing) { Write-Host 'Dossier introuvable.'; $script:failed += $Project; return }
    try {
      ${body.join('\n      ')}
    } catch {
      Write-Host $_
      $script:failed += $Project
    } finally {
      Pop-Location
    }
  }
  $script:failed = @()
  Push-Location
  try {
    ${goToRoot(shell, location, first).join('\n    ')}
${calls.join('\n')}
    if ($script:failed.Count) { Write-Host "Échec pour : $($script:failed -join ', ')" } else { Write-Host 'Terminé.' }
  } finally {
    Pop-Location
  }
}
`;
}

export interface CommitOptions extends Location {
  branch: string;
  /** La branche existe déjà : on s'y place au lieu de la créer. */
  existing: boolean;
  /** Complète le dernier commit de la branche au lieu d'en créer un. */
  amend?: boolean;
  /** Avec `amend`, vide : le message du commit est conservé. */
  message: string;
}

/** Crée ou reprend la branche, puis commite uniquement les fichiers modifiés par l'outil. */
export function buildCommitScript(shell: Shell, projects: GitProject[], o: CommitOptions): string {
  return render(shell, o, projects, [
    o.existing ? ['git', 'switch', o.branch] : ['git', 'switch', '-c', o.branch],
    ['git', 'add', '--', FILES],
    ['git', 'commit', ...(o.amend ? ['--amend'] : []), ...(o.amend && !o.message ? ['--no-edit'] : ['-m', o.message]), '--', FILES],
  ]);
}

export interface PushOptions extends Location {
  branch: string;
  force: boolean;
}

/** `--force-with-lease` refuse d'écraser des commits distants que vous n'avez pas encore vus. */
export function buildPushScript(shell: Shell, projects: GitProject[], o: PushOptions): string {
  return render(shell, o, projects, [['git', 'push', ...(o.force ? ['--force-with-lease'] : []), '-u', 'origin', o.branch]]);
}

export interface MergeRequestOptions extends Location {
  branch: string;
  /** Vide : branche par défaut de chaque projet. */
  target: string;
  title: string;
  /** `glab` crée la MR ; `browser` ouvre le formulaire GitLab prérempli. */
  method: 'glab' | 'browser';
}

export function buildMergeRequestScript(shell: Shell, projects: GitProject[], o: MergeRequestOptions): string {
  if (o.method === 'glab') {
    const target = o.target ? ['--target-branch', o.target] : [];
    return render(shell, o, projects, [
      ['glab', 'mr', 'create', '--source-branch', o.branch, ...target, '--title', o.title, `--description=${o.title}`, '--yes'],
    ]);
  }
  const query = Object.entries({ source_branch: o.branch, target_branch: o.target, title: o.title })
    .filter(([, value]) => value)
    .map(([key, value]) => `merge_request%5B${key}%5D=${encodeURIComponent(value).replace(/'/g, '%27')}`)
    .join('&');
  // L'adresse web du projet se déduit de l'adresse d'origin (SSH ou HTTPS).
  return render(shell, o, projects, [
    {
      bash: [
        `web="$(git remote get-url origin | sed -E 's#\\.git$##; s#^ssh://([^@/]*@)?([^/:]+)(:[0-9]+)?/#https://\\2/#; s#^[^/@:]+@([^:/]+):#https://\\1/#; s#^(https?://)[^/@]*@#\\1#')"`,
        `url="$web/-/merge_requests/new?${query}"`,
        'echo "$url"',
        '{ open "$url" 2>/dev/null || xdg-open "$url" 2>/dev/null || true; }',
      ],
      powershell: [
        '$web = git remote get-url origin; Check',
        `$web = $web -replace '\\.git$', '' -replace '^ssh://([^@/]*@)?([^/:]+)(:[0-9]+)?/', 'https://$2/' -replace '^[^/@:]+@([^:/]+):', 'https://$1/' -replace '^(https?://)[^/@]*@', '$1'`,
        `$url = "$web/-/merge_requests/new?" + ${psQuote(query)}`,
        'Write-Host $url',
        'Start-Process $url',
      ],
    },
  ]);
}

export interface BranchOptions extends Location {
  action: 'switch' | 'create' | 'pull';
  branch: string;
  /** Branche de départ d'une création ; vide : la branche courante de chaque projet. */
  base: string;
  fetch: boolean;
  /** Après un changement de branche : récupérer les derniers commits (avance rapide seulement). */
  pull: boolean;
  push: boolean;
  /** Pour `pull` : rejouer ses commits locaux au-dessus de ceux récupérés, au lieu d'exiger une avance rapide. */
  rebase: boolean;
}

/** Changement ou création de branche. Un projet avec des changements non commités n'est pas touché. */
export function buildBranchScript(shell: Shell, paths: string[], o: BranchOptions): string {
  const projects = paths.map((path) => ({ path, files: [] }));
  // Mise à jour de la branche actuelle : git refuse seul d'écraser des changements locaux.
  if (o.action === 'pull') return render(shell, o, projects, [['git', 'pull', o.rebase ? '--rebase' : '--ff-only']]);
  const create = o.action === 'create';
  const dirty = 'Changements non commités : projet laissé tel quel.';
  const steps: Step[] = [
    {
      bash: [`{ [ -z "$(git status --porcelain --untracked-files=no)" ] || { echo ${bashQuote(dirty)}; false; }; }`],
      powershell: [`if (git status --porcelain --untracked-files=no) { throw ${psQuote(dirty)} }`],
    },
  ];
  if (o.fetch) steps.push(['git', 'fetch', '--prune']);
  if (create && o.base) {
    steps.push(
      {
        bash: [`start=${bashQuote(o.base)}`, `{ git rev-parse -q --verify ${bashQuote(`origin/${o.base}`)} >/dev/null && start=${bashQuote(`origin/${o.base}`)} || true; }`],
        powershell: [
          `$start = ${psQuote(o.base)}`,
          `git rev-parse -q --verify ${psQuote(`origin/${o.base}`)} | Out-Null`,
          `if ($LASTEXITCODE -eq 0) { $start = ${psQuote(`origin/${o.base}`)} }`,
        ],
      },
      { bash: [`git switch --no-track -c ${bashQuote(o.branch)} "$start"`], powershell: [`git switch --no-track -c ${psQuote(o.branch)} $start`] },
    );
  } else {
    steps.push(create ? ['git', 'switch', '-c', o.branch] : ['git', 'switch', o.branch]);
  }
  if (!create && o.pull) steps.push(['git', 'pull', '--ff-only']);
  if (create && o.push) steps.push(['git', 'push', '-u', 'origin', o.branch]);
  return render(shell, o, projects, steps);
}

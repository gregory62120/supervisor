/**
 * Règles de modification. Les fichiers ne sont jamais reformatés : seules les valeurs visées
 * sont remplacées, à leur position exacte (indentation, commentaires et fins de ligne conservés).
 */
export type MavenTarget = 'project' | 'parent' | 'dependency' | 'property';
export type NpmTarget = 'project' | 'dependency';

export type Rule =
  /** `name` : artifactId ou groupId:artifactId (parent, dépendance), nom de la propriété sinon. */
  | { kind: 'maven'; target: MavenTarget; name: string; value: string }
  | { kind: 'npm'; target: NpmTarget; name: string; value: string }
  /** `files` : noms de fichiers avec `*`, séparés par des virgules. */
  | { kind: 'replace'; files: string; search: string; value: string; regex: boolean };

export interface RuleResult {
  text: string;
  warnings: string[];
}

interface Span {
  start: number;
  end: number;
  value: string;
}

/** Message expliquant pourquoi la règle est incomplète, ou null si elle est utilisable. */
export function ruleError(rule: Rule): string | null {
  if (rule.kind === 'replace') {
    if (!rule.files.trim()) return 'Indiquez les fichiers concernés.';
    if (!rule.search) return 'Indiquez le texte à rechercher.';
    if (rule.regex) {
      try {
        new RegExp(rule.search);
      } catch {
        return 'Expression régulière invalide.';
      }
    }
    return null;
  }
  if (rule.target !== 'project' && !rule.name.trim()) return 'Indiquez le nom visé.';
  return rule.value.trim() ? null : 'Indiquez la nouvelle valeur.';
}

export function matchesFile(rule: Rule, fileName: string): boolean {
  if (rule.kind === 'maven') return fileName === 'pom.xml';
  if (rule.kind === 'npm') return fileName === 'package.json';
  return rule.files
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
    .some((p) => new RegExp(`^${p.split('*').map(escapeRegex).join('.*')}$`, 'i').test(fileName));
}

export function applyRule(rule: Rule, text: string): RuleResult {
  if (rule.kind === 'replace') {
    const pattern = new RegExp(rule.regex ? rule.search : escapeRegex(rule.search), 'g');
    // Hors expression régulière, `$` dans la nouvelle valeur reste un simple caractère.
    return { text: rule.regex ? text.replace(pattern, rule.value) : text.replace(pattern, () => rule.value), warnings: [] };
  }
  return rule.kind === 'maven' ? applyMaven(rule, text) : applyNpm(rule, text);
}

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function splice(text: string, spans: Span[], value: string) {
  return [...spans].sort((a, b) => b.start - a.start).reduce((t, s) => t.slice(0, s.start) + value + t.slice(s.end), text);
}

// ---- Maven ----
interface Element {
  path: string;
  children: Map<string, Span>;
}

/** Parcourt le XML en notant la position du texte de chaque élément, sans le réécrire. */
function parseXml(text: string): Element[] {
  const tokens = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<[?!][^>]*>|<(\/?)([\w.:-]+)(?:[^>"']|"[^"]*"|'[^']*')*?(\/?)>/g;
  const stack: { name: string; contentStart: number; element: Element }[] = [];
  const elements: Element[] = [];
  for (let m = tokens.exec(text); m; m = tokens.exec(text)) {
    const [tag, closing, name, selfClosing] = m;
    if (!name || selfClosing) continue;
    if (!closing) {
      const path = [...stack.map((s) => s.name), name].join('/');
      const element = { path, children: new Map<string, Span>() };
      elements.push(element);
      stack.push({ name, contentStart: m.index + tag.length, element });
      continue;
    }
    const open = stack.pop();
    const parent = stack.at(-1);
    if (!open || !parent) continue;
    const raw = text.slice(open.contentStart, m.index);
    if (raw.includes('<')) continue;
    const start = open.contentStart + raw.length - raw.trimStart().length;
    parent.element.children.set(name, { start, end: start + raw.trim().length, value: raw.trim() });
  }
  return elements;
}

function applyMaven(rule: Extract<Rule, { kind: 'maven' }>, text: string): RuleResult {
  const elements = parseXml(text);
  const name = rule.name.trim();
  const [groupId, artifactId] = name.includes(':') ? name.split(':') : ['', name];
  const matches = (e: Element) => e.children.get('artifactId')?.value === artifactId && (!groupId || e.children.get('groupId')?.value === groupId);

  let spans: (Span | undefined)[] = [];
  if (rule.target === 'project') spans = elements.filter((e) => e.path === 'project').map((e) => e.children.get('version'));
  if (rule.target === 'parent') spans = elements.filter((e) => e.path === 'project/parent' && matches(e)).map((e) => e.children.get('version'));
  if (rule.target === 'property') {
    spans = elements.filter((e) => e.path === 'project/properties' || e.path === 'project/profiles/profile/properties').map((e) => e.children.get(name));
  }
  if (rule.target === 'dependency') {
    spans = elements.filter((e) => /\/(dependency|plugin)$/.test(e.path) && matches(e)).map((e) => e.children.get('version'));
  }

  const warnings: string[] = [];
  const targets = spans.filter((s): s is Span => {
    if (!s) return false;
    // Une version « ${…} » se change via la propriété : on ne l'écrase pas.
    if (rule.target !== 'property' && s.value.startsWith('${')) {
      warnings.push(`Version définie par ${s.value} : utilisez une règle « propriété ».`);
      return false;
    }
    return s.value !== rule.value.trim();
  });
  return { text: splice(text, targets, escapeXml(rule.value.trim())), warnings };
}

function escapeXml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ---- npm ----
/** Position de chaque valeur texte d'un JSON, repérée par son chemin de clés. */
function jsonStrings(text: string): (Span & { path: string[] })[] {
  const tokens = /"(?:\\.|[^"\\])*"|[{}[\]:,]/g;
  const found: (Span & { path: string[] })[] = [];
  const stack: { array: boolean; key: string }[] = [];
  let expectKey = false;
  for (let m = tokens.exec(text); m; m = tokens.exec(text)) {
    const token = m[0];
    const top = stack.at(-1);
    if (token === '{' || token === '[') {
      stack.push({ array: token === '[', key: '' });
      expectKey = token === '{';
    } else if (token === '}' || token === ']') {
      stack.pop();
      expectKey = false;
    } else if (token === ',') {
      expectKey = !!top && !top.array;
    } else if (token !== ':') {
      if (expectKey && top) {
        top.key = JSON.parse(token);
        expectKey = false;
      } else {
        found.push({ start: m.index, end: m.index + token.length, value: JSON.parse(token), path: stack.map((s) => (s.array ? '[]' : s.key)) });
      }
    }
  }
  return found;
}

const NPM_SECTIONS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];

function applyNpm(rule: Extract<Rule, { kind: 'npm' }>, text: string): RuleResult {
  try {
    JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return { text, warnings: ['package.json illisible : ignoré.'] };
  }
  const value = rule.value.trim();
  const spans = jsonStrings(text).filter(({ path, value: current }) => {
    const hit =
      rule.target === 'project'
        ? path.length === 1 && path[0] === 'version'
        : path.length === 2 && NPM_SECTIONS.includes(path[0]) && path[1] === rule.name.trim();
    return hit && current !== value;
  });
  return { text: splice(text, spans, JSON.stringify(value)), warnings: [] };
}

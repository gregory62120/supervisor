import type { SessionLine } from './sessions';
import { formatXml } from './xml';

/** Identifiant d'une application de l'équipe dans le schéma. */
export type Side = 'front' | 'back' | 'tcp' | 'card';

/** Une application de l'équipe, dessinée dans le cadre central, dans l'ordre de la chaîne d'appels. */
export interface Member {
  id: Side;
  application: string;
  /** Sous-titre affiché dans sa boîte. */
  role: string;
  /** Reconnaît les lignes de cette application. */
  match: RegExp;
  /** Codes d'API (api=[X]) qui désignent cette application quand une autre l'appelle. */
  apiCode?: RegExp;
}

export const THREE_DS_TEAM: Member[] = [
  { id: 'front', application: 'secure-protocol-application', role: 'front 3DS', match: /secure/i },
  { id: 'back', application: 'bicei-api', role: 'back', match: /bicei-api/i, apiCode: /^BICEI/ },
];

/** Un appel, dans l'ordre chronologique (appels consécutifs identiques fusionnés). */
export interface Step {
  n: number;
  /** Application de l'équipe qui appelle. */
  from: Side;
  /** Cible : identifiant en majuscules d'une application de l'équipe ('BACK'…), sinon du système extérieur. */
  to: string;
  name: string;
  kind: 'partner' | 'api' | 'db' | 'internal';
  protocol: string;
  /** Heure (hh:mm:ss.SSS). */
  time: string;
  label: string;
  count: number;
  /** Nombre d'erreurs rattachées à cet appel. */
  errors: number;
  /** Détail de l'échange, pour le débogage (absent pour la base de données). */
  url?: string;
  status?: string;
  request?: string;
  response?: string;
  /** Message d'erreur renvoyé par l'API (log « Error message=[…] »). */
  error?: string;
}

/** Un système extérieur contacté pendant une session. */
export interface Interaction {
  id: string;
  name: string;
  kind: 'partner' | 'api' | 'db';
  protocol: string;
  /** Nombre total d'appels. */
  count: number;
  /** Libellés distincts des appels (5 au plus). */
  labels: string[];
  /** Nombre d'erreurs rattachées à ce système. */
  errorCount: number;
  /** Messages d'erreur distincts (3 au plus). */
  errors: string[];
}

export interface Flow {
  /** Systèmes extérieurs, par ordre du premier appel. */
  externals: Interaction[];
  /** Tous les appels (front → back compris) dans l'ordre chronologique. */
  steps: Step[];
  hasFront: boolean;
  /** Applications de l'équipe qui ont des logs ou sont appelées. */
  seen: Side[];
  /** Erreurs qu'on ne peut pas rattacher à un appel extérieur : elles restent sur l'application. */
  appErrors: Record<Side, string[]>;
}

const REST = /Creating (GET|POST|PUT|PATCH|DELETE) request for api=\[([A-Z_]+)\] url=\[https?:\/\/[^/\]]+\/([^\]?]*)/;
const NEXI = /NEXI_CALL_START .*operation=\\?([A-Z0-9_]+) endpoint=/;

const REQUEST_BODY = /^Request body=\[([\s\S]*)\]\s*$/;
const RESPONSE_STATUS = /^Response statusCode=\[([^\]]*)\]/;
const RESPONSE_BODY = /^Response body=\[([\s\S]*)\]\s*$/;
const ERROR_BODY = /^Error message=\[([\s\S]*)\]\s*$/;
const SOAP_REQUEST = /^Soap Request : ([\s\S]*)$/;
const SOAP_RESPONSE = /^Soap Response : ([\s\S]*)$/;
const SOAP_STATUS = /^Response Code :(\d+)/;

/** URL complète de l'appel, requête (?…) comprise. */
function fullUrl(text: string): string | undefined {
  return /url=\[([^\]]*)\]/.exec(text)?.[1];
}

/** Table principale et opération d'une requête SQL (la première table rencontrée, jointures comprises). */
export function sqlTarget(sql: string): { table: string; op: string } {
  const m = /\b(insert\s+into|update|delete\s+from|merge\s+into|from)\s+([A-Za-z0-9_.$"]+)/i.exec(sql);
  const first = /^\s*(select|insert|update|delete|merge|call|\{\s*call)/i.exec(sql)?.[1].replace(/[{\s]/g, '').toUpperCase();
  if (!m) return { table: '', op: first ?? 'SQL' };
  const table = m[2].replace(/"/g, '').split('.').pop()!.toUpperCase();
  return { table, op: first ?? (m[1].toLowerCase().startsWith('from') ? 'SELECT' : m[1].split(/\s/)[0].toUpperCase()) };
}

/** Erreurs qui concernent un appel sortant (réponse d'API, SOAP) plutôt que l'application elle-même. */
const CALL_LOGGER = /ApiServiceImpl|[Ss]oap|Nexi|RestClient|ApiService/;
const SOAP_FAILED = /Response Code :[45]\d\d/;

/** Résumé court d'une erreur : codes d'erreur de l'API s'il y en a, sinon le début du message. */
function errorMessage(text: string): string {
  const codes = [...text.matchAll(/"code":"([^"]+)"/g)].map((m) => m[1]);
  if (codes.length) return codes.join(', ');
  const known = /\b(?:bicei\.error|error)\.[\w.]+/.exec(text);
  if (known) return known[0];
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > 70 ? t.slice(0, 69) + '…' : t;
}

/** WEB_CLIENT → web-client-api, CUSTOMER_REFERENCE → customer-reference-api… */
function apiName(code: string): string {
  return code.toLowerCase().replace(/_/g, '-') + '-api';
}

/** Déduit les interactions d'une session à partir de ses lignes (ordre chronologique). */
export function analyse(lines: SessionLine[], team: Member[] = THREE_DS_TEAM): Flow {
  const externals = new Map<string, Interaction>();
  const steps: Step[] = [];
  const seen = new Set<Side>();
  const fallback = team.find((m) => m.id === 'back') ?? team[0];

  const add = (
    from: Side, to: string, name: string, kind: Step['kind'], protocol: string, time: string, label: string, url?: string,
  ) => {
    if (kind !== 'internal') {
      let ext = externals.get(to);
      if (!ext) {
        ext = { id: to, name, kind, protocol, count: 0, labels: [], errorCount: 0, errors: [] };
        externals.set(to, ext);
      }
      ext.count++;
      if (!ext.labels.includes(label) && ext.labels.length < 5) ext.labels.push(label);
    }
    const last = steps[steps.length - 1];
    if (last && kind === 'db' && last.from === from && last.to === to && last.label === label) {
      last.count++;
      lastCall[from] = last;
      return;
    }
    steps.push({ n: steps.length + 1, from, to, name, kind, protocol, time: time.slice(11), label, count: 1, errors: 0, url });
    lastCall[from] = steps[steps.length - 1];
    if (kind !== 'db') lastHttp[from] = steps[steps.length - 1];
  };

  const appErrors = Object.fromEntries(team.map((m) => [m.id, [] as string[]])) as Record<Side, string[]>;
  const lastCall: Partial<Record<Side, Step>> = {};
  /** Dernier appel non SQL : c'est lui que concernent corps, statut et erreurs qui suivent. */
  const lastHttp: Partial<Record<Side, Step>> = {};
  const attach = (from: Side, text: string) => {
    const step = lastHttp[from];
    if (!step) return;
    let m: RegExpExecArray | null;
    if ((m = REQUEST_BODY.exec(text))) step.request = m[1];
    else if ((m = RESPONSE_STATUS.exec(text))) step.status = m[1];
    else if ((m = RESPONSE_BODY.exec(text))) step.response = m[1];
    else if ((m = ERROR_BODY.exec(text))) step.error = m[1];
    else if ((m = SOAP_REQUEST.exec(text))) step.request = m[1];
    else if ((m = SOAP_RESPONSE.exec(text))) step.response = m[1];
    else if ((m = SOAP_STATUS.exec(text))) step.status = m[1];
  };
  const addError = (from: Side, line: SessionLine) => {
    const msg = errorMessage(line.text);
    const target = lastHttp[from];
    const ext = target && target.kind !== 'internal' ? externals.get(target.to) : undefined;
    if (target && ext && CALL_LOGGER.test(line.logger + ' ' + line.text)) {
      target.errors++;
      ext.errorCount++;
      if (!ext.errors.includes(msg) && ext.errors.length < 3) ext.errors.push(msg);
    } else {
      appErrors[from].push(msg);
    }
  };

  for (const l of lines) {
    const from = (team.find((m) => m.match.test(l.application)) ?? fallback).id;
    seen.add(from);
    attach(from, l.text);
    if (l.level === 'ERROR' || l.level === 'FATAL' || SOAP_FAILED.test(l.text)) {
      addError(from, l);
      continue;
    }
    const rest = REST.exec(l.text);
    if (rest) {
      const path = rest[3].replace(/\/\d{3,}/g, '/…');
      const callee = team.find((m) => m.id !== from && m.apiCode?.test(rest[2]));
      if (callee) {
        seen.add(callee.id);
        add(from, callee.id.toUpperCase(), callee.application, 'internal', 'REST', l.time, `${rest[1]} ${path.replace(/^.*\//, '')}`, fullUrl(l.text));
      } else {
        add(from, rest[2], apiName(rest[2]), 'api', 'REST', l.time, `${rest[1]} ${path}`, fullUrl(l.text));
      }
      continue;
    }
    const nexi = NEXI.exec(l.text);
    if (nexi) {
      add(from, 'NEXI', 'Nexi 3DS', 'partner', 'SOAP', l.time, nexi[1], /endpoint=(\S+)/.exec(l.text)?.[1]);
      continue;
    }
    if (/hibernate\.SQL$/.test(l.logger)) {
      const { table, op } = sqlTarget(l.text);
      add(from, table ? `DB:${table}:${op}` : `DB:${op}`, table || 'Base de données', 'db', `SQL ${op}`, l.time, op);
    }
  }
  return { externals: [...externals.values()], steps, hasFront: seen.has('front'), seen: [...seen], appErrors };
}

/** Raccourci : uniquement les systèmes extérieurs. */
export function interactions(lines: SessionLine[]): Interaction[] {
  return analyse(lines).externals;
}


/** Met en forme un corps : JSON indenté, XML indenté, sinon tel quel. */
export function prettyBody(body: string): string {
  const t = body.trim();
  if (t.startsWith('<')) return formatXml(t);
  try {
    return JSON.stringify(JSON.parse(t), null, 2);
  } catch {
    return t;
  }
}

/** Texte de la popup d'un échange : requête envoyée, puis réponse reçue. */
export function exchangeText(st: Step): string {
  const out = [`${st.label}${st.url ? `\n${st.url}` : ''}`];
  out.push(`\n── Requête envoyée ──\n${st.request ? prettyBody(st.request) : '(aucun corps dans les logs)'}`);
  out.push(`\n── Réponse reçue${st.status ? ` (${st.status})` : ''} ──\n${st.response ? prettyBody(st.response) : '(aucun corps dans les logs)'}`);
  if (st.error) out.push(`\n── Erreur ──\n${prettyBody(st.error)}`);
  return out.join('\n');
}

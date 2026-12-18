/**
 * Regroupement des logs par session : une ligne « déclencheur » (ex. « Start Authentification
 * Session with Type: DYN ») identifie un identifiant de requête (3ᵉ colonne du log), et toutes
 * les lignes portant le même identifiant, dans toutes les applications, forment la session.
 * Format attendu : `date|NIVEAU|identifiant|application|logger|message`.
 */
export interface SessionFilter {
  /** Message déclencheur. Le premier groupe capturé (facultatif) donne le type de la session. */
  trigger: RegExp;
  /** Rattachement des logs de l'application appelante quand elle n'a pas le même identifiant. */
  link?: CallLink;
  /** Rattachement par l'heure des traitements asynchrones qui n'ont pas d'identifiant de requête. */
  background?: BackgroundLink;
  /** Suit les appels de la session vers une autre application dont l'identifiant de requête diffère (dans l'ordre). */
  follow?: FollowLink[];
  /** Messages déclencheurs sans identifiant de requête (canal TCP) : une session par échange reçu / envoyé. */
  messages?: MessageExchange;
}

export interface MessageExchange {
  application: string;
  /** Message envoyé ; le groupe 1 (facultatif) donne son type ISO 8583. */
  sent: RegExp;
  /** Délai maximal entre une demande et sa réponse. */
  maxMs: number;
  /**
   * Une autorisation s'arrête au message envoyé : rien n'est rattaché après, sauf les traitements dont le texte
   * correspond à ce motif (ex. création de réservation), qui peuvent continuer jusqu'à maxMs plus tard.
   */
  after?: RegExp;
}

export interface FollowLink {
  from: string;
  to: string;
}

export interface BackgroundLink {
  /** Application qui exécute le traitement. */
  application: string;
  /** Début d'un appel ; le groupe 1 identifie l'appel (ex. correlationId). */
  start: RegExp;
  /** Fin du même appel ; le groupe 1 porte le même identifiant. */
  end: RegExp;
  /** Types de session qui déclenchent ces appels (ex. OOB). */
  sessionTypes: string[];
  /** Délai maximal entre le début de la session et l'appel. */
  maxDelayMs: number;
}

export interface CallLink {
  /** Application appelante et application appelée (noms de l'outil). */
  from: string;
  to: string;
  /** Message de l'appelant au moment de l'appel ; le groupe 1 donne le service appelé. */
  call: RegExp;
  /** Trace de l'appel reçu ; groupe 1 : service appelé, groupe 2 : heure de début de la requête. */
  received: RegExp;
}

export interface SourceEvent {
  application: string;
  timestampMs: number;
  seq: number;
  /** Ligne complète (suites de lignes, ex. stack trace, incluses). */
  raw: string;
}

export interface SessionLine {
  time: string;
  level: string;
  application: string;
  logger: string;
  text: string;
  raw: string;
}

/** Une partie d'une session (ex. l'autorisation 0200, puis l'accusé 9210 de l'hôte) : son propre schéma et ses propres logs. */
export interface SessionPart {
  type: string;
  lines: SessionLine[];
}

export interface Session {
  id: string;
  type: string;
  start: string;
  startMs: number;
  lines: SessionLine[];
  /** Présent quand la session regroupe plusieurs messages : chacun garde son schéma et ses logs. */
  parts?: SessionPart[];
  errors: number;
  /** Présent si l'appelant a été rattaché par l'heure : écart entre l'appel et sa réception. */
  link?: { deltaMs: number; ambiguous: boolean };
}

const LINE = /^([^|]*)\|([A-Z]+)\|([^|]*)\|([^|]*)\|([^|]*)\|([\s\S]*)$/;

interface Parsed extends SessionLine {
  id: string;
  timestampMs: number;
  seq: number;
}

export function buildSessions(events: SourceEvent[], filter: SessionFilter): Session[] {
  const parsed: Parsed[] = [];
  for (const e of events) {
    const m = LINE.exec(e.raw);
    if (!m) continue;
    parsed.push({
      id: m[3].trim(),
      time: m[1],
      level: m[2],
      application: e.application,
      logger: m[5],
      text: m[6],
      raw: e.raw,
      timestampMs: e.timestampMs,
      seq: e.seq,
    });
  }

  const types = new Map<string, string>();
  for (const line of parsed) {
    if (line.id && !types.has(line.id)) {
      const match = filter.trigger.exec(line.text);
      if (match) types.set(line.id, match.slice(1).find(Boolean) ?? '');
    }
  }

  const byId = new Map<string, Parsed[]>();
  for (const line of parsed) {
    if (types.has(line.id)) {
      const group = byId.get(line.id);
      if (group) group.push(line);
      else byId.set(line.id, [line]);
    }
  }

  // Partie d'une session à laquelle appartient une ligne (absente : la partie principale).
  const partOf = new Map<Parsed, string>();
  const exchanged = filter.messages ? groupMessages(byId, parsed, types, filter.trigger, filter.messages, partOf) : new Map<string, Session['link']>();
  const links = filter.link ? linkCallers(byId, parsed, filter.link) : new Map<string, Session['link']>();
  for (const [id, link] of exchanged) links.set(id, link);
  const ends = filter.messages ? sessionEnds(byId, filter.messages, filter.trigger) : new Map<string, number>();
  for (const f of filter.follow ?? []) for (const [id, link] of followCalls(byId, parsed, f, ends, partOf, filter.messages)) links.set(id, link);
  if (filter.background) linkBackground(byId, parsed, types, filter.background);

  return [...byId.entries()]
    .map(([id, lines]) => {
      lines.sort((a, b) => a.timestampMs - b.timestampMs || a.seq - b.seq);
      const toLine = ({ time, level, application, logger, text, raw }: Parsed): SessionLine => ({ time, level, application, logger, text, raw });
      const extra = [...new Set(lines.map((l) => partOf.get(l)).filter((t): t is string => !!t))];
      const parts = extra.length
        ? [types.get(id) ?? '', ...extra].map((type, i) => ({ type, lines: lines.filter((l) => (i ? partOf.get(l) === type : !partOf.has(l))).map(toLine) }))
        : undefined;
      return {
        id,
        type: types.get(id) ?? '',
        start: lines[0].time,
        startMs: lines[0].timestampMs,
        lines: lines.map(({ time, level, application, logger, text, raw }) => ({ time, level, application, logger, text, raw })),
        ...(parts ? { parts } : {}),
        errors: lines.filter((l) => l.level === 'ERROR' || l.level === 'FATAL').length,
        link: links.get(id),
      };
    })
    .sort((a, b) => a.startMs - b.startMs);
}

// Tolérance entre l'appel et sa réception : latence réseau et petit décalage d'horloge entre serveurs.
const MIN_DELTA_MS = -2000;
const MAX_DELTA_MS = 5000;
const CLOSE_MS = 500;

// Une autorisation s'arrête au message envoyé : petite marge pour les horloges et l'ordre d'écriture des logs.
const END_MARGIN_MS = 100;
const START_MARGIN_MS = 2000;
/** Durée pendant laquelle le traitement d'un accusé de l'hôte (9xxx) est attendu. */
const ACK_MS = 3000;

/** Heure du dernier message envoyé de chaque session (celui qui la termine) : absente tant qu'aucun n'a été envoyé. */
function sessionEnds(sessions: Map<string, Parsed[]>, ex: MessageExchange, trigger: RegExp) {
  const ends = new Map<string, number>();
  for (const [id, lines] of sessions) {
    const own = lines.filter((l) => same(l.application, ex.application));
    const ends9 = own.filter((l) => trigger.exec(l.text)?.[1]?.startsWith('9')).map((l) => l.timestampMs + ACK_MS);
    const sent = own.filter((l) => ex.sent.test(l.text)).map((l) => l.timestampMs);
    const end = Math.max(...sent, ...ends9);
    if (Number.isFinite(end)) ends.set(id, end);
  }
  return ends;
}

const SKEW_RANGE_MS = 3000;
/** Fenêtre, avant la trace d'une requête reçue, où ses lignes sans identifiant sont rattachées. */
const TAIL_MS = 60;
const SKEW_CLUSTER_MS = 60;

/** Écart d'horloge le plus fréquent entre les appels et leur réception (aucun s'il n'y a pas de regroupement net). */
function clockSkew(deltas: number[]) {
  let best = { offset: 0, count: 0 };
  for (const d of deltas) {
    const count = deltas.filter((o) => Math.abs(o - d) <= SKEW_CLUSTER_MS).length;
    if (count > best.count || (count === best.count && Math.abs(d) < Math.abs(best.offset))) best = { offset: d, count };
  }
  return best.count >= 3 ? { offset: best.offset, found: true } : { offset: 0, found: false };
}

const toMs = (time: string) => Date.parse(time.trim().replace(' ', 'T').replace(',', '.'));
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Chaque appel est rattaché à la session reçue au moment le plus proche (une seule fois chacun).
 * Les lignes de l'appelant portant l'identifiant de l'appel rejoignent alors la session.
 */
function linkCallers(sessions: Map<string, Parsed[]>, parsed: Parsed[], link: CallLink) {
  const calls = parsed.filter((l) => same(l.application, link.from) && link.call.test(l.text) && !sessions.has(l.id));
  const candidates: { call: Parsed; id: string; deltaMs: number }[] = [];
  for (const [id, lines] of sessions) {
    // Même identifiant des deux côtés : le lien est déjà fait.
    if (lines.some((l) => same(l.application, link.from))) continue;
    const received = lines.map((l) => (same(l.application, link.to) ? link.received.exec(l.text) : null)).find(Boolean);
    if (!received) continue;
    for (const call of calls) {
      if (link.call.exec(call.text)![1] !== received[1]) continue;
      const deltaMs = toMs(received[2]) - toMs(call.time);
      if (deltaMs >= MIN_DELTA_MS && deltaMs <= MAX_DELTA_MS) candidates.push({ call, id, deltaMs });
    }
  }
  candidates.sort((a, b) => Math.abs(a.deltaMs) - Math.abs(b.deltaMs));

  const links = new Map<string, Session['link']>();
  const used = new Set<Parsed>();
  const owners = new Map<string, { id: string; call: Parsed }[]>();
  for (const { call, id, deltaMs } of candidates) {
    if (links.has(id) || used.has(call)) continue;
    used.add(call);
    // Incertain seulement si un autre rapprochement était presque aussi bon.
    const rivals = candidates.filter((c) => (c.call === call) !== (c.id === id) && Math.abs(c.deltaMs) - Math.abs(deltaMs) < CLOSE_MS);
    links.set(id, { deltaMs, ambiguous: rivals.length > 0 });
    const list = owners.get(call.id) ?? [];
    list.push({ id, call });
    owners.set(call.id, list);
  }

  // Un même identifiant appelant peut couvrir plusieurs appels : chaque ligne va à l'appel le plus proche.
  for (const line of parsed) {
    if (!same(line.application, link.from)) continue;
    const list = line.id ? owners.get(line.id) : [...owners.values()].flat().filter((o) => o.call === line);
    if (!list?.length) continue;
    const distance = (o: { call: Parsed }) => Math.abs(line.timestampMs - o.call.timestampMs);
    sessions.get(list.reduce((best, o) => (distance(o) < distance(best) ? o : best)).id)!.push(line);
  }
  return links;
}

// Longueurs des champs ISO 8583 jusqu'au 37 ; -2 / -3 : longueur variable annoncée sur 2 / 3 chiffres.
const ISO_LENGTHS = [0, 0, -2, 6, 12, 12, 12, 10, 8, 8, 8, 6, 6, 4, 4, 4, 4, 4, 4, 3, 3, 3, 3, 3, 3, 2, 2, 1, 9, 9, 9, 9, -2, -2, -2, -2, -3, 12];

/** Champs qui identifient une transaction : date d'envoi (7), numéro d'audit (11) et référence (37). */
export function isoKeys(text: string): { f7?: string; f11?: string; f37?: string } {
  const m = /ISO\d{9}\d{4}([0-9A-Fa-f]{16})(.*)/.exec(text);
  if (!m) return {};
  let bits = BigInt('0x' + m[1]).toString(2).padStart(64, '0');
  let data = m[2];
  if (bits[0] === '1') data = data.slice(16);
  const fields: Record<number, string> = {};
  for (let f = 2; f < ISO_LENGTHS.length; f++) {
    if (bits[f - 1] !== '1') continue;
    let length = ISO_LENGTHS[f];
    if (length < 0) {
      const digits = -length;
      length = Number(data.slice(0, digits));
      data = data.slice(digits);
    }
    if (!Number.isFinite(length) || data.length < length) break;
    fields[f] = data.slice(0, length);
    data = data.slice(length);
  }
  return { f7: fields[7], f11: fields[11], f37: fields[37] };
}

/**
 * Deux messages de la même transaction : les champs présents des deux côtés doivent concorder.
 * La date d'envoi (7) ne compte qu'en l'absence de numéro d'audit : l'hôte répond souvent avec sa propre
 * horloge, décalée d'une seconde.
 */
function sameTransaction(a: ReturnType<typeof isoKeys>, b: ReturnType<typeof isoKeys>) {
  const fields = a.f11 && b.f11 ? (['f11', 'f37'] as const) : (['f7', 'f11', 'f37'] as const);
  return fields.every((k) => !a[k] || !b[k] || a[k] === b[k]);
}

interface Message {
  id: string;
  line: Parsed;
  mti: string;
  keys: ReturnType<typeof isoKeys>;
  other?: Parsed;
  /** Fin de la période pendant laquelle le traitement peut avoir lieu. */
  endMs: number;
  /** Demande de transaction reçue (ni réponse, ni gestion du réseau 08xx) : elle seule déclenche un traitement. */
  processes: boolean;
  served: boolean;
  ambiguous: boolean;
  /** Traitement (identifiant de requête) qui se termine par l'envoi de la réponse à ce message : lien exact. */
  claimed: Parsed[];
  reply?: Parsed;
  /** Accusé de l'hôte (9xxx) déjà rattaché à ce message. */
  acked?: boolean;
}

/** Lignes d'un même traitement : un identifiant de requête, ou un appel sans identifiant et ses suites. */
interface Unit {
  lines: Parsed[];
  startMs: number;
  /** Contient l'appel à l'autorisation : au plus un traitement de ce genre par message. */
  authorization: boolean;
}

/**
 * Un message reçu sans identifiant forme sa propre session, avec le message envoyé qui lui répond (ou qu'il
 * confirme). Les traitements sont ensuite répartis entre les demandes reçues : d'abord ceux qui citent la
 * référence ou le numéro d'audit du message, puis les autres dans l'ordre d'arrivée.
 */
function groupMessages(sessions: Map<string, Parsed[]>, parsed: Parsed[], types: Map<string, string>, trigger: RegExp, ex: MessageExchange, partOf: Map<Parsed, string>) {
  const lines = parsed.filter((l) => same(l.application, ex.application)).sort((a, b) => a.timestampMs - b.timestampMs || a.seq - b.seq);
  const taken = new Set<Parsed>();
  const mtiOf = (re: RegExp, l: Parsed) => re.exec(l.text)?.[1] ?? '';
  // Réponse à une demande : 0200 → 0210, 0220 et sa répétition 0221 → 0230. L'accusé de l'hôte (9230…) répète notre message.
  const answerOf = (mti: string) => (mti ? `${mti[0]}${mti[1]}${Number(mti[2]) + 1}0` : '');
  const isAck = (mti: string) => mti.startsWith('9');
  const isAnswer = (mti: string) => !isAck(mti) && Number(mti[2]) % 2 === 1;
  const requestsOf = (mti: string) => [`${mti.slice(0, 2)}${Number(mti[2]) - 1}0`, `${mti.slice(0, 2)}${Number(mti[2]) - 1}1`];

  const messages: Message[] = [];
  lines.forEach((line, i) => {
    if (line.id || !trigger.test(line.text)) return;
    const mti = mtiOf(trigger, line);
    const keys = isoKeys(line.text);
    const ack = isAck(mti);
    const isResponse = isAnswer(mti);
    const matches = (l: Parsed) => {
      const sent = mtiOf(ex.sent, l);
      const right = !mti || (isResponse ? requestsOf(mti).includes(sent) : sent === answerOf(mti));
      return !l.id && !taken.has(l) && ex.sent.test(l.text) && Math.abs(l.timestampMs - line.timestampMs) <= ex.maxMs && right && sameTransaction(keys, isoKeys(l.text));
    };
    const other = ack ? undefined : isResponse ? lines.slice(0, i).reverse().find(matches) : lines.slice(i + 1).find(matches);
    taken.add(line);
    if (other) taken.add(other);
    messages.push({
      id: `tcp-${messages.length + 1}`, line, mti, keys, other,
      endMs: ack ? line.timestampMs + ACK_MS : !isResponse && other ? other.timestampMs : line.timestampMs + ex.maxMs,
      // L'accusé déclenche lui aussi un traitement (appel à l'autorisation, création de réservation).
      processes: ack || (!isResponse && !mti.startsWith('08')),
      served: false, ambiguous: false, claimed: [],
    });
  });

  // Un traitement se termine par « message sent » : même transaction que le message reçu, donc lien exact.
  // Toutes les lignes portant son identifiant (appel, base de données, autres applications) rejoignent la session.
  const claimedIds = new Set<string>();
  const sentWithId = parsed.filter((l) => l.id && !taken.has(l) && ex.sent.test(l.text));
  for (const m of messages.filter((x) => x.processes && !isAck(x.mti) && x.keys.f11)) {
    const wanted = answerOf(m.mti);
    const reply = sentWithId
      .filter((l) => {
        const keys = isoKeys(l.text);
        return !claimedIds.has(l.id) && !types.has(l.id) && keys.f11 === m.keys.f11 && sameTransaction(m.keys, keys) &&
          (!wanted || mtiOf(ex.sent, l) === wanted) && l.timestampMs >= m.line.timestampMs - 2000 && l.timestampMs - m.line.timestampMs <= ex.maxMs;
      })
      .sort((a, b) => a.timestampMs - b.timestampMs)[0];
    if (!reply) continue;
    claimedIds.add(reply.id);
    m.reply = reply;
    m.endMs = Math.max(m.endMs, reply.timestampMs);
    m.claimed = parsed.filter((l) => l.id === reply.id);
    m.served = m.claimed.some((l) => /authori[sz]ation/i.test(OUT_CALL.exec(l.text)?.[1] ?? ''));
  }
  for (const m of messages) {
    sessions.set(m.id, [m.line, ...(m.other ? [m.other] : []), ...m.claimed]);
    types.set(m.id, m.mti);
  }

  const byId = new Map<string, Parsed[]>();
  const loose: Parsed[][] = [];
  let current: Parsed[] | undefined;
  for (const l of lines) {
    // Un message TCP interrompt la suite de lignes d'un appel : ce qui suit appartient à un autre traitement.
    if (taken.has(l) || trigger.test(l.text) || ex.sent.test(l.text)) {
      current = undefined;
      continue;
    }
    if (l.id) {
      if (!types.has(l.id) && !claimedIds.has(l.id)) byId.set(l.id, [...(byId.get(l.id) ?? []), l]);
    } else if (OUT_CALL.test(l.text)) loose.push((current = [l]));
    else if (current && !/\bTCP\b/.test(l.text)) current.push(l);
    else loose.push([l]);
  }
  const units: Unit[] = [...byId.values(), ...loose]
    .map((group) => ({
      lines: group,
      startMs: group[0].timestampMs,
      authorization: group.some((l) => /authori[sz]ation/i.test(OUT_CALL.exec(l.text)?.[1] ?? '')),
    }))
    .sort((a, b) => a.startMs - b.startMs);

  // Un traitement appartient à l'autorisation entre sa réception et son message envoyé, pas après (sauf exceptions).
  const continues = (u: Unit) => !!ex.after && u.lines.some((l) => ex.after!.test(l.text));
  const inside = (u: Unit, m: Message, from: number) =>
    u.startMs >= m.line.timestampMs - from && (u.startMs <= m.endMs + END_MARGIN_MS || (continues(u) && u.startMs <= m.endMs + ex.maxMs));
  const candidates = (u: Unit) => messages.filter((m) => m.processes && inside(u, m, 0));
  const give = (u: Unit, m: Message) => {
    sessions.get(m.id)!.push(...u.lines);
    if (u.authorization) m.served = true;
  };

  const pending: Unit[] = [];
  for (const u of units) {
    const text = u.lines.map((l) => l.text).join('\n');
    const quoted = (value?: string) => !!value && new RegExp(`(?<!\\d)${value.replace(/[^0-9A-Za-z]/g, '')}(?!\\d)`).test(text);
    const all = messages.filter((m) => m.processes && inside(u, m, START_MARGIN_MS));
    const byReference = all.filter((m) => quoted(m.keys.f37));
    const exact = byReference.length ? byReference : all.filter((m) => quoted(m.keys.f11));
    if (exact.length === 1 && !(u.authorization && exact[0].served)) give(u, exact[0]);
    else pending.push(u);
  }
  for (const u of pending) {
    const open = candidates(u).filter((m) => !u.authorization || !m.served);
    if (u.authorization) {
      if (!open.length) continue;
      if (open.length > 1) open[0].ambiguous = true;
      give(u, open[0]);
    } else if (open.length === 1) give(u, open[0]);
  }

  // L'accusé de l'hôte (9230 pour notre 0230) clôt l'échange : lui et son traitement rejoignent l'autorisation.
  const sentOf = (m: Message) => m.other ?? m.reply;
  for (const a of messages.filter((m) => isAck(m.mti))) {
    const owner = messages.find((m) => {
      const sent = sentOf(m);
      return !isAck(m.mti) && !m.acked && !!sent && mtiOf(ex.sent, sent) === `0${a.mti.slice(1)}` && sameTransaction(isoKeys(sent.text), a.keys) &&
        a.line.timestampMs >= sent.timestampMs && a.line.timestampMs - sent.timestampMs <= ex.maxMs;
    });
    if (!owner) continue;
    owner.acked = true;
    for (const l of sessions.get(a.id)!) partOf.set(l, a.mti);
    sessions.get(owner.id)!.push(...sessions.get(a.id)!);
    sessions.delete(a.id);
    types.delete(a.id);
  }

  return new Map<string, Session['link']>(
    messages.filter((m) => m.other || m.reply).map((m) => [m.id, { deltaMs: Math.abs((m.other ?? m.reply)!.timestampMs - m.line.timestampMs), ambiguous: m.ambiguous && !m.reply }]),
  );
}

const OUT_CALL = /Creating (?:GET|POST|PUT|PATCH|DELETE) request for api=\[[^\]]*\] url=\[https?:\/\/[^/\]]+([^\]?]*)/;
const IN_CALL = /HttpTrace .*url=\[([^\]?]*)[^\]]*\] .*date=\[([^\]]+)\]/;

/**
 * Appel sortant d'une session → requête reçue par l'application appelée : même chemin, heure la plus proche.
 * Toutes les lignes portant l'identifiant de la requête reçue rejoignent la session.
 */
function followCalls(sessions: Map<string, Parsed[]>, parsed: Parsed[], follow: FollowLink, ends: Map<string, number>, partOf: Map<Parsed, string>, ex?: MessageExchange) {
  const taken = new Set([...sessions.values()].flat());
  const received = parsed.flatMap((line) => {
    const m = line.id && !taken.has(line) && same(line.application, follow.to) ? IN_CALL.exec(line.text) : null;
    return m ? [{ id: line.id, path: m[1], startMs: toMs(m[2]), loggedMs: line.timestampMs }] : [];
  });
  const attached = new Set<Parsed>();
  const candidates: { session: string; call: Parsed; callee: string; deltaMs: number }[] = [];
  for (const [session, lines] of sessions) {
    for (const call of lines) {
      const out = same(call.application, follow.from) ? OUT_CALL.exec(call.text) : null;
      if (!out) continue;
      // Un appel parti après le message envoyé n'appartient plus à cette autorisation (sauf création de réservation).
      const end = ends.get(session);
      if (end !== undefined && call.timestampMs > end + END_MARGIN_MS && !ex?.after?.test(call.text)) continue;
      for (const r of received) {
        const deltaMs = r.startMs - toMs(call.time);
        if (r.path === out[1] && deltaMs >= MIN_DELTA_MS - SKEW_RANGE_MS && deltaMs <= MAX_DELTA_MS + SKEW_RANGE_MS) candidates.push({ session, call, callee: r.id, deltaMs });
      }
    }
  }
  // Les horloges des deux serveurs peuvent différer de quelques centaines de ms : les bons rapprochements
  // se regroupent autour du même écart, que l'on retire avant de choisir le plus proche.
  const skew = clockSkew(candidates.map((c) => c.deltaMs));
  for (const c of candidates) c.deltaMs -= skew.offset;
  // Une fois l'écart d'horloge retiré, deux rapprochements ne se confondent que s'ils sont presque aussi bons.
  const close = skew.found ? SKEW_CLUSTER_MS : CLOSE_MS;
  candidates.splice(0, candidates.length, ...candidates.filter((c) => c.deltaMs >= MIN_DELTA_MS && c.deltaMs <= MAX_DELTA_MS));
  candidates.sort((a, b) => Math.abs(a.deltaMs) - Math.abs(b.deltaMs));

  const links = new Map<string, Session['link']>();
  const calls = new Set<Parsed>();
  const callees = new Set<string>();
  for (const c of candidates) {
    if (calls.has(c.call) || callees.has(c.callee)) continue;
    calls.add(c.call);
    callees.add(c.callee);
    const rivals = candidates.filter((o) => (o.call === c.call) !== (o.callee === c.callee) && Math.abs(o.deltaMs) - Math.abs(c.deltaMs) < close);
    links.set(c.session, { deltaMs: c.deltaMs, ambiguous: rivals.length > 0 || !!links.get(c.session)?.ambiguous });
    const callee = received.find((r) => r.id === c.callee)!;
    // Les appels lancés en fin de traitement n'ont souvent pas d'identifiant : on les rattache par l'heure de la fin de la requête.
    const tail = parsed.filter(
      (l) => !l.id && same(l.application, follow.to) && !taken.has(l) && !attached.has(l) && l.timestampMs > callee.loggedMs - TAIL_MS && l.timestampMs <= callee.loggedMs + 5,
    );
    tail.forEach((l) => attached.add(l));
    const added = [...parsed.filter((l) => l.id === c.callee && same(l.application, follow.to) && !taken.has(l)), ...tail];
    // Le traitement appelé reste dans la partie de la session qui l'a appelé.
    const part = partOf.get(c.call);
    if (part) for (const l of added) partOf.set(l, part);
    sessions.get(c.session)!.push(...added);
  }
  return links;
}

const BACKGROUND_TAIL_MS = 50;
const BACKGROUND_NO_END_MS = 30000;

/**
 * Un traitement asynchrone (sans identifiant) est rattaché à la dernière session du bon type
 * démarrée avant lui, dans le délai autorisé. Toutes les lignes sans identifiant de l'application
 * pendant l'appel (de son début à sa fin) le suivent : requête SOAP, SQL, erreurs…
 */
function linkBackground(sessions: Map<string, Parsed[]>, parsed: Parsed[], types: Map<string, string>, bg: BackgroundLink) {
  const lines = parsed.filter((l) => !l.id && same(l.application, bg.application));
  const starts = new Map<string, Parsed>();
  const ends = new Map<string, Parsed>();
  for (const l of lines) {
    const s = bg.start.exec(l.text);
    if (s && !starts.has(s[1])) starts.set(s[1], l);
    const e = bg.end.exec(l.text);
    if (e && !ends.has(e[1])) ends.set(e[1], l);
  }
  const owners = [...sessions.entries()]
    .filter(([id]) => bg.sessionTypes.includes(types.get(id) ?? ''))
    .map(([id, group]) => ({ id, startMs: Math.min(...group.map((l) => l.timestampMs)) }));

  const taken = new Set<Parsed>();
  for (const [key, start] of starts) {
    const owner = owners
      .filter((o) => o.startMs <= start.timestampMs && start.timestampMs - o.startMs <= bg.maxDelayMs)
      .sort((a, b) => b.startMs - a.startMs)[0];
    if (!owner) continue;
    const endMs = (ends.get(key)?.timestampMs ?? start.timestampMs + BACKGROUND_NO_END_MS) + BACKGROUND_TAIL_MS;
    for (const l of lines) {
      if (taken.has(l) || l.timestampMs < start.timestampMs || l.timestampMs > endMs) continue;
      taken.add(l);
      sessions.get(owner.id)!.push(l);
    }
  }
}

/** Nombre d'appels de l'appelant qui n'ont été rattachés à aucune session. */
export function countUnlinkedCalls(events: SourceEvent[], sessions: Session[], link: CallLink): number {
  const isCall = (application: string, raw: string) => same(application, link.from) && link.call.test(raw);
  const linked = sessions.reduce((n, s) => n + s.lines.filter((l) => isCall(l.application, l.raw)).length, 0);
  return events.filter((e) => isCall(e.application, e.raw)).length - linked;
}

/** Toutes les lignes des sessions, au format d'origine, dans l'ordre chronologique. */
export function sessionsToText(sessions: Session[]): string {
  const all = sessions.flatMap((s) => s.lines.map((l) => ({ ms: Date.parse(l.time.replace(' ', 'T')) || 0, raw: l.raw })));
  all.sort((a, b) => a.ms - b.ms);
  return all.map((l) => l.raw).join('\n') + '\n';
}

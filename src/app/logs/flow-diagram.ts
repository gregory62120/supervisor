import { THREE_DS_TEAM, type Flow, type Interaction, type Member } from './interactions';

export interface Box { x: number; y: number; w: number; h: number }
export interface ExtBox extends Box { ext: Interaction; label: string; error: string }
export interface Edge {
  d: string;
  /** Position de l'étiquette (numéros d'ordre des appels). */
  lx: number;
  ly: number;
  text: string;
  kind: string;
  error: boolean;
  /** Largeur de l'étiquette. */
  lw: number;
}
export interface AppBox extends Box {
  member: Member;
  /** Des logs (ou un appel reçu) existent pour cette application. */
  present: boolean;
  failed: boolean;
  /** « ⚠ n erreur(s) » et premier message, pour les erreurs non rattachées à un appel. */
  errors: string;
  errorMsg: string;
}
/** Flèche entre deux applications voisines de l'équipe. */
export interface Link {
  x: number;
  y1: number;
  y2: number;
  text: string;
  failed: boolean;
}
export interface Diagram {
  width: number;
  height: number;
  client: Box;
  team: Box;
  apps: AppBox[];
  links: Link[];
  externals: ExtBox[];
  edges: Edge[];
}

const EXT_W = 300;
const EXT_H = 66;
const GAP = 14;
const ERR_H = 32;

/** Étiquette au milieu de la courbe, ou un peu plus loin si une autre occupe déjà la place (flèches qui se croisent). */
function labelSpot(placed: Edge[], x0: number, y0: number, x1: number, y1: number): { lx: number; ly: number } {
  const at = (t: number) => {
    const u = 1 - t;
    const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
    return { lx: a * x0 + b * (x0 + 120) + c * (x1 - 120) + d * x1, ly: (a + b) * y0 + (c + d) * y1 };
  };
  const spots = [0.5, 0.68, 0.32, 0.8].map(at);
  return spots.find((s) => !placed.some((e) => Math.abs(e.lx - s.lx) < 34 && Math.abs(e.ly - s.ly) < 22)) ?? spots[0];
}

/** Calcule la géométrie du schéma : client → applications de l'équipe → systèmes extérieurs. */
export function layout(flow: Flow, members: Member[] = THREE_DS_TEAM): Diagram {
  const heights = flow.externals.map((e) => EXT_H + (e.errorCount ? ERR_H : 0));
  const extTotal = heights.reduce((a, b) => a + b, 0) + Math.max(heights.length - 1, 0) * GAP || EXT_H;
  const teamH = 160 + (members.length - 1) * 90;
  const height = Math.max(extTotal + 40, teamH + 50);
  const width = 1000;
  const top = (height - extTotal) / 2;
  let cursor = top;
  const externals: ExtBox[] = flow.externals.map((ext, i) => {
    const box: ExtBox = {
      ext,
      x: width - EXT_W - 10,
      y: cursor,
      w: EXT_W,
      h: heights[i],
      label: ext.kind === 'db' ? '' : ext.labels[0] ? ext.labels[0] + (ext.labels.length > 1 ? ` (+${ext.labels.length - 1})` : '') : '',
      error: ext.errors.join(' ; '),
    };
    cursor += heights[i] + GAP;
    return box;
  });

  const team: Box = { x: 190, y: (height - teamH) / 2, w: 300, h: teamH };
  const apps: AppBox[] = members.map((member, i) => {
    const list = flow.appErrors[member.id] ?? [];
    const msg = list[0] ?? '';
    return {
      member,
      x: team.x + 25,
      y: team.y + 50 + i * 90,
      w: 250,
      h: 60,
      present: flow.seen.includes(member.id),
      failed: list.length > 0,
      errors: list.length ? `⚠ ${list.length} erreur(s)` : '',
      errorMsg: msg.length > 40 ? msg.slice(0, 39) + '…' : msg,
    };
  });
  const client: Box = { x: 10, y: apps[0].y, w: 120, h: 60 };
  const links: Link[] = apps.slice(1).map((box, i) => {
    const calls = flow.steps.filter((s) => s.from === members[i].id && s.to === box.member.id.toUpperCase());
    const nums = calls.map((s) => s.n);
    return {
      x: box.x + 40,
      y1: apps[i].y + apps[i].h,
      y2: box.y,
      text: nums.length ? `${nums.length > 3 ? nums.slice(0, 2).join(' · ') + ' …' : nums.join(' · ')} · ${calls[0].label}`.slice(0, 26) : '',
      failed: box.failed || calls.some((s) => s.errors > 0),
    };
  });

  const nodeY = (e: ExtBox) => e.y + e.h / 2;
  const steps = flow.steps;
  const edges: Edge[] = [];
  for (const box of apps) {
    const x0 = box.x + box.w;
    const y0 = box.y + box.h / 2;
    for (const e of externals) {
      const mine = steps.filter((s) => s.from === box.member.id && s.to === e.ext.id);
      const nums = mine.map((s) => s.n);
      if (!nums.length) continue;
      const x1 = e.x;
      const y1 = nodeY(e);
      const text = nums.length > 4 ? `${nums.slice(0, 3).join(' · ')} … ${nums[nums.length - 1]}` : nums.join(' · ');
      edges.push({
        d: `M${x0},${y0} C${x0 + 120},${y0} ${x1 - 120},${y1} ${x1},${y1}`,
        ...labelSpot(edges, x0, y0, x1, y1),
        text,
        kind: e.ext.kind,
        error: mine.some((s) => s.errors > 0),
        lw: 18 + (text.length + (mine.some((s) => s.errors > 0) ? 2 : 0)) * 7,
      });
    }
  }
  return { width, height, client, team, apps, links, externals, edges };
}

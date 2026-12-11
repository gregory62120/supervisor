import type { Flow, Interaction, Side } from './interactions';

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
export interface Diagram {
  width: number;
  height: number;
  client: Box;
  team: Box;
  front: Box;
  back: Box;
  externals: ExtBox[];
  edges: Edge[];
  /** Erreurs affichées sur les applications (non rattachées à un appel). */
  appErrors: { front: string; back: string };
  /** Premier message d'erreur de chaque application. */
  appErrorMsg: { front: string; back: string };
  /** Application en erreur (boîte et flèche d'entrée en rouge). */
  failed: { front: boolean; back: boolean };
}

const EXT_W = 300;
const EXT_H = 66;
const GAP = 14;
const ERR_H = 32;

/** Calcule la géométrie du schéma : client → équipe 3DS (front, back) → systèmes extérieurs. */
export function layout(flow: Flow): Diagram {
  const heights = flow.externals.map((e) => EXT_H + (e.errorCount ? ERR_H : 0));
  const extTotal = heights.reduce((a, b) => a + b, 0) + Math.max(heights.length - 1, 0) * GAP || EXT_H;
  const height = Math.max(extTotal + 40, 300);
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

  const teamH = 250;
  const team: Box = { x: 190, y: (height - teamH) / 2, w: 300, h: teamH };
  const front: Box = { x: team.x + 25, y: team.y + 50, w: 250, h: 60 };
  const back: Box = { x: team.x + 25, y: team.y + 140, w: 250, h: 60 };
  const client: Box = { x: 10, y: front.y, w: 120, h: 60 };

  const nodeY = (e: ExtBox) => e.y + e.h / 2;
  const steps = flow.steps;
  const edges: Edge[] = [];
  const x0 = front.x + front.w;
  for (const side of ['front', 'back'] as Side[]) {
    const box = side === 'front' ? front : back;
    const y0 = box.y + box.h / 2;
    for (const e of externals) {
      const mine = steps.filter((s) => s.from === side && s.to === e.ext.id);
      const nums = mine.map((s) => s.n);
      if (!nums.length) continue;
      const x1 = e.x;
      const y1 = nodeY(e);
      const text = nums.length > 4 ? `${nums.slice(0, 3).join(' · ')} … ${nums[nums.length - 1]}` : nums.join(' · ');
      edges.push({
        d: `M${x0},${y0} C${x0 + 120},${y0} ${x1 - 120},${y1} ${x1},${y1}`,
        lx: (x0 + x1) / 2,
        ly: (y0 + y1) / 2,
        text,
        kind: e.ext.kind,
        error: mine.some((s) => s.errors > 0),
        lw: 18 + (text.length + (mine.some((s) => s.errors > 0) ? 2 : 0)) * 7,
      });
    }
  }
  const msg = (side: Side) => {
    const m = flow.appErrors[side][0] ?? '';
    return m.length > 40 ? m.slice(0, 39) + '…' : m;
  };
  const app = (side: Side) => {
    const list = flow.appErrors[side];
    if (!list.length) return '';
    return `⚠ ${list.length} erreur(s)`;
  };
  return { width, height, client, team, front, back, externals, edges, appErrors: { front: app('front'), back: app('back') },
    appErrorMsg: { front: msg('front'), back: msg('back') },
    failed: { front: flow.appErrors.front.length > 0, back: flow.appErrors.back.length > 0 } };
}

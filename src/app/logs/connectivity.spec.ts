import { analyseConnectivity, bucketMs, formatDuration, toTiles } from './connectivity';

const t = (seconds: number) => Date.UTC(2026, 11, 12, 10, 0, 0) + seconds * 1000;

describe('analyseConnectivity', () => {
  it('reste connecté tant que les messages arrivent à l\'intervalle attendu', () => {
    const r = analyseConnectivity([0, 1, 2, 3, 4].map(t), 1000, 2);
    expect(r.disconnections).toBe(0);
    expect(r.periods).toEqual([{ state: 'connected', startMs: t(0), endMs: t(4), messages: 5 }]);
    expect(r.availabilityPct).toBe(100);
  });

  it('tolère un silence de 2 s mais pas plus', () => {
    expect(analyseConnectivity([0, 2].map(t), 1000, 2).disconnections).toBe(0);
    expect(analyseConnectivity([0, 2.001].map(t), 1000, 2).disconnections).toBe(1);
  });

  it('détecte une déconnexion puis la reconnexion, quel que soit l\'ordre des messages', () => {
    const r = analyseConnectivity([9, 0, 1, 2, 10].map(t), 1000, 2);
    expect(r.periods.map((p) => [p.state, (p.startMs - t(0)) / 1000, (p.endMs - t(0)) / 1000])).toEqual([
      ['connected', 0, 2],
      ['disconnected', 2, 9],
      ['connected', 9, 10],
    ]);
    expect(r.disconnections).toBe(1);
    expect(r.longestGapMs).toBe(7000);
    expect(Math.round(r.availabilityPct)).toBe(30);
  });

  it('applique le paramètre d\'intervalle : à 5 s, un silence de 8 s est toléré (seuil 10 s)', () => {
    expect(analyseConnectivity([0, 8].map(t), 5000, 2).disconnections).toBe(0);
    expect(analyseConnectivity([0, 11].map(t), 5000, 2).disconnections).toBe(1);
  });

  it('en direct, un silence depuis le dernier message est une déconnexion en cours', () => {
    const r = analyseConnectivity([0, 1].map(t), 1000, 2, t(10));
    const last = r.periods[r.periods.length - 1];
    expect(last).toEqual({ state: 'disconnected', startMs: t(1), endMs: t(10), messages: 0, ongoing: true });
    expect(analyseConnectivity([0, 1].map(t), 1000, 2, t(2.5)).disconnections).toBe(0);
  });

  it('sans message : rien à afficher', () => {
    expect(analyseConnectivity([], 1000, 2).periods).toEqual([]);
  });
});

describe('erreurs valant déconnexion', () => {
  it('une erreur au milieu de messages réguliers est une déconnexion, jusqu\'au message suivant', () => {
    const r = analyseConnectivity([0, 1, 2, 3, 4].map(t), 1000, 2, undefined, [t(2.4)]);
    expect(r.errors).toBe(1);
    expect(r.disconnections).toBe(1);
    expect(r.periods.map((p) => [p.state, (p.startMs - t(0)) / 1000, (p.endMs - t(0)) / 1000, p.errors ?? 0])).toEqual([
      ['connected', 0, 2.4, 0],
      ['disconnected', 2.4, 3, 1],
      ['connected', 3, 4, 0],
    ]);
  });

  it('fusionne l\'erreur avec le silence qui la contient, et plusieurs erreurs consécutives', () => {
    const r = analyseConnectivity([0, 1, 9, 10].map(t), 1000, 2, undefined, [t(3), t(5)]);
    expect(r.disconnections).toBe(1);
    expect(r.periods[1]).toEqual({ state: 'disconnected', startMs: t(1), endMs: t(9), messages: 0, errors: 2 });
  });

  it('une erreur sans message ensuite reste déconnectée jusqu\'à maintenant (direct)', () => {
    const r = analyseConnectivity([0, 1].map(t), 1000, 2, t(5), [t(1.5)]);
    const last = r.periods[r.periods.length - 1];
    expect(last.state).toBe('disconnected');
    expect(last.ongoing).toBe(true);
    expect(last.errors).toBe(1);
  });

  it('une erreur dès le premier instant compte aussi, même sans message avant', () => {
    const r = analyseConnectivity([5, 6].map(t), 1000, 2, undefined, [t(4)]);
    expect(r.periods[0]).toMatchObject({ state: 'disconnected', startMs: t(4), endMs: t(5), errors: 1 });
  });

  it('colore la tranche d\'une erreur sans durée', () => {
    const r = analyseConnectivity([0, 1].map(t), 1000, 2, undefined, [t(1)]);
    const tiles = toTiles(r.periods, r.startMs, r.endMs, 1000);
    expect(tiles.some((x) => x.state === 'disconnected')).toBe(true);
  });
});

describe('formatDuration', () => {
  it('formate selon l\'ordre de grandeur', () => {
    expect(formatDuration(340)).toBe('340 ms');
    expect(formatDuration(2500)).toContain('2,5');
    expect(formatDuration(185000)).toBe('3 min 05 s');
    expect(formatDuration(3720000)).toBe('1 h 02 min');
  });
});

describe('tuiles', () => {
  it('choisit la tranche la plus fine qui tient dans le nombre de carrés', () => {
    expect(bucketMs(60_000, 200)).toBe(1000);
    expect(bucketMs(600_000, 200)).toBe(5000);
    expect(bucketMs(86_400_000, 200)).toBe(600_000);
  });

  it('colore en rouge toute tranche touchée par une déconnexion', () => {
    const r = analyseConnectivity([0, 1, 2, 9, 10, 11].map(t), 1000, 2);
    const tiles = toTiles(r.periods, r.startMs, r.endMs, 2000);
    const states = tiles.map((x) => x.state[0]);
    expect(states.join('')).toBe('cddddc');
    expect(tiles.filter((x) => x.state === 'disconnected').length).toBeGreaterThan(0);
    expect(tiles.reduce((n, x) => n + x.disconnectedMs, 0)).toBe(7000);
  });

  it('reste vert sans déconnexion', () => {
    const r = analyseConnectivity([0, 1, 2, 3].map(t), 1000, 2);
    expect(toTiles(r.periods, r.startMs, r.endMs, 1000).every((x) => x.state === 'connected')).toBe(true);
  });
});

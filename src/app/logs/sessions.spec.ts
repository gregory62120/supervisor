import { buildSessions, countUnlinkedCalls, sessionsToText, SourceEvent } from './sessions';
import { TOOLS } from './tools.config';

const filter = { trigger: /Start Authentification Session with Type: (DYN|TFA)\b/ };
const ev = (application: string, seq: number, raw: string): SourceEvent => ({
  application,
  seq,
  timestampMs: Date.parse(raw.slice(0, 23).replace(' ', 'T')),
  raw,
});

describe('buildSessions', () => {
  const events = [
    ev('bicei-api', 1, '2026-11-02 10:00:00.000|INFO|aaa|BICEI-API|c.S|Start Authentification Session with Type: DYN'),
    ev('bicei-api', 2, '2026-11-02 10:00:01.000|INFO||BICEI-API|c.S|ligne sans identifiant'),
    ev('secure-protocol-application', 3, '2026-11-02 10:00:00.500|DEBUG|aaa|SPA|c.X|ligne liée, autre application'),
    ev('bicei-api', 4, '2026-11-02 10:00:02.000|INFO|bbb|BICEI-API|c.S|Start Authentification Session with Type: OOB'),
    ev('bicei-api', 5, '2026-11-02 10:00:03.000|ERROR|bbb|BICEI-API|c.S|erreur hors 3DS'),
    ev('bicei-api', 6, '2026-11-02 10:00:04.000|INFO|ccc|BICEI-API|c.S|Start Authentification Session with Type: TFA'),
    ev('bicei-api', 7, '2026-11-02 10:00:05.000|ERROR|ccc|BICEI-API|c.E|boom\n\tat Foo.bar'),
  ];

  it('garde uniquement les sessions DYN et TFA, avec toutes leurs lignes', () => {
    const sessions = buildSessions(events, filter);
    expect(sessions.map((s) => [s.id, s.type, s.lines.length, s.errors])).toEqual([
      ['aaa', 'DYN', 2, 0],
      ['ccc', 'TFA', 2, 1],
    ]);
    expect(sessions[0].lines.map((l) => l.application)).toEqual(['bicei-api', 'secure-protocol-application']);
  });

  it('restitue les lignes brutes en ordre chronologique', () => {
    const text = sessionsToText(buildSessions(events, filter));
    expect(text.split('\n').filter((l) => l.startsWith('2026'))).toHaveLength(4);
    expect(text).toContain('\tat Foo.bar');
    expect(text).not.toContain('OOB');
  });
});

describe('lien front / back', () => {
  const filter = TOOLS[0].filter!;
  const front = 'secure-protocol-application';
  const call = (id: string, time: string) =>
    ev(front, 1, `2026-11-02 ${time}|INFO|${id}|SPA|c.A|Creating POST request for api=[BICEI] url=[https://h/bicei-api/v1/secure-protocol/start-auth]`);
  const back = [
    ev('bicei-api', 2, '2026-11-02 16:03:07.516|INFO|back1|BICEI-API|c.S|Start Authentification Session with Type: OOB'),
    ev('bicei-api', 3, '2026-11-02 16:03:16.841|INFO|back1|BICEI-API|c.F|HttpTrace appCode=[BICEI-API] url=[/bicei-api/v1/secure-protocol/start-auth] status=[200] date=[2026-11-02T16:03:06.928] timeTakenMs=[9636]'),
  ];

  it("rattache les lignes du front par l'heure de l'appel", () => {
    const events = [
      ...back,
      call('f1', '16:03:06.900'),
      ev(front, 4, '2026-11-02 16:03:17.000|ERROR|f1|SPA|c.A|Réponse en erreur'),
      call('f2', '16:20:00.000'),
    ];
    const [session] = buildSessions(events, filter);
    expect(session.lines.map((l) => l.application)).toEqual([front, 'bicei-api', 'bicei-api', front]);
    expect(session.link).toEqual({ deltaMs: 28, ambiguous: false });
    expect(session.errors).toBe(1);
    expect(countUnlinkedCalls(events, [session], filter.link!)).toBe(1);
  });

  it('fait de verify-factors une session, liée au seul appel du même service', () => {
    const events = [
      ev('bicei-api', 2, '2026-11-02 16:27:55.877|INFO|v1|BICEI-API|c.F|HttpTrace client=[X] url=[/bicei-api/v1/secure-protocol/verify-factors] status=[200] date=[2026-11-02T16:27:55.227] timeTakenMs=[384]'),
      call('autre', '16:27:55.220'),
      ev(front, 3, '2026-11-02 16:27:55.100|INFO|f9|SPA|c.A|Creating POST request for api=[BICEI] url=[https://h/bicei-api/v1/secure-protocol/verify-factors]'),
    ];
    const [session] = buildSessions(events, filter);
    expect([session.type, session.link?.deltaMs, session.lines.length]).toEqual(['verify-factors', 127, 2]);
  });

  it('signale un lien incertain quand deux appels sont proches', () => {
    expect(buildSessions([...back, call('f1', '16:03:06.900'), call('f2', '16:03:06.500')], filter)[0].link?.ambiguous).toBe(true);
  });
});

describe('traitement asynchrone (Nexi)', () => {
  const bg = {
    application: 'bicei-api',
    start: /NEXI_CALL_START correlationId=(\S+)/,
    end: /NEXI_CALL_(?:SUCCESS|FAILURE) correlationId=(\S+)/,
    sessionTypes: ['OOB'],
    maxDelayMs: 600000,
  };
  const f = { trigger: /Start Authentification Session with Type: (DYN|OOB)\b/, background: bg };
  const events = [
    ev('bicei-api', 1, '2026-11-02 10:00:00.000|INFO|aaa|B|c.S|Start Authentification Session with Type: OOB'),
    ev('bicei-api', 2, '2026-11-02 10:00:05.000|INFO|bbb|B|c.S|Start Authentification Session with Type: DYN'),
    ev('bicei-api', 3, '2026-11-02 10:00:30.000|INFO||B|c.N|NEXI_CALL_START correlationId=x1 operation=\\SET endpoint=https://n/y'),
    ev('bicei-api', 4, '2026-11-02 10:00:30.100|DEBUG||B|org.hibernate.SQL|select a from T'),
    ev('bicei-api', 5, '2026-11-02 10:00:31.000|INFO||B|c.N|NEXI_CALL_SUCCESS correlationId=x1 operation=\\SET'),
    ev('bicei-api', 6, '2026-11-02 10:00:40.000|INFO||B|c.autre|ligne sans identifiant hors appel'),
  ];

  it('rattache l\'appel et ses lignes à la dernière session OOB, pas aux autres types', () => {
    const [oob, dyn] = buildSessions(events, f);
    expect(oob.id).toBe('aaa');
    expect(oob.lines.map((l) => l.text)).toEqual([
      'Start Authentification Session with Type: OOB',
      expect.stringContaining('NEXI_CALL_START'),
      'select a from T',
      expect.stringContaining('NEXI_CALL_SUCCESS'),
    ]);
    expect(dyn.lines).toHaveLength(1);
  });

  it('ignore un appel trop tardif', () => {
    const late = [events[0], ev('bicei-api', 9, '2026-11-02 10:30:00.000|INFO||B|c.N|NEXI_CALL_START correlationId=z operation=\\SET endpoint=e')];
    expect(buildSessions(late, f)[0].lines).toHaveLength(1);
  });
});

describe('autorisations : suivi des appels entre applications', () => {
  const auth = TOOLS.find((t) => t.id === 'authorizations')!.filter!;
  const events = [
    ev('bicei-application', 1, '2026-11-02 10:00:00.000|DEBUG|t1|BICEI-APPLICATION|c.Tcp|BICEI TCP message received: ISOxxxx'),
    ev('bicei-application', 2, '2026-11-02 10:00:00.100|INFO|t1|BICEI-APPLICATION|c.ApiServiceImpl|Creating POST request for api=[BICEI] url=[https://h/bicei-api/v1/authorizations]'),
    ev('bicei-api', 3, '2026-11-02 10:00:00.200|INFO|a1|BICEI-API|c.ApiServiceImpl|Creating GET request for api=[CARD] url=[https://h/card-api/v1/cards?x=1]'),
    ev('card-api', 4, '2026-11-02 10:00:00.300|INFO|c1|CARD-API|c.Filter|HttpTrace url=[/card-api/v1/cards] status=[200] date=[2026-11-02T10:00:00.220]'),
    ev('bicei-api', 5, '2026-11-02 10:00:00.500|INFO|a1|BICEI-API|c.Filter|HttpTrace url=[/bicei-api/v1/authorizations] status=[200] date=[2026-11-02T10:00:00.120]'),
    ev('bicei-api', 6, '2026-11-02 10:05:00.000|INFO|a2|BICEI-API|c.Filter|HttpTrace url=[/bicei-api/v1/authorizations] status=[200] date=[2026-11-02T10:05:00.000]'),
  ];

  it('réunit les trois applications malgré des identifiants différents', () => {
    const [session, ...others] = buildSessions(events, auth);
    expect(others).toEqual([]);
    expect(session.lines.map((l) => l.application)).toEqual(['bicei-application', 'bicei-application', 'bicei-api', 'card-api', 'bicei-api']);
    expect(session.link?.ambiguous).toBe(false);
  });
});

describe('autorisations : messages TCP sans identifiant de requête', () => {
  const auth = TOOLS.find((t) => t.id === 'authorizations')!.filter!;
  const tcp = (seq: number, time: string, text: string) => ev('bicei-application', seq, `2026-11-02 ${time}|INFO||BICEI-APPLICATION|c.e.b.t.transport.Socket|${text}`);

  it('associe une réponse 0810 à la demande envoyée juste avant', () => {
    const [s, ...others] = buildSessions([
      tcp(1, '10:00:00.000', 'BICEI TCP message sent: ISO006000060080082200000000'),
      tcp(2, '10:00:00.200', 'BICEI TCP message received: ISO006000066081082200000'),
    ], auth);
    expect(others).toEqual([]);
    expect([s.type, s.lines.length, s.link?.deltaMs]).toEqual(['0810', 2, 200]);
  });

  it("associe la réponse même si l'hôte y met sa propre heure", () => {
    const echo = (dir: string, header: string, body: string) => `BICEI TCP message ${dir}: ISO0060000${header}`.concat(body);
    const sessions = buildSessions(
      [
        tcp(1, '09:28:07.232', echo('sent', '60', '0800822000000000000004000000000000001216082807132038301')),
        tcp(2, '09:28:07.337', echo('received', '66', '081082200000020000000400000000000000121608280613203800301')),
      ],
      auth,
    );
    expect(sessions.map((s) => s.lines.length)).toEqual([2]);
  });

  it('suit une demande 0100 reçue jusqu’à sa réponse, appel à bicei-api compris', () => {
    const [s] = buildSessions([
      tcp(1, '10:00:00.000', 'BICEI TCP message received: ISO006000060010072300000'),
      tcp(2, '10:00:00.100', 'Creating POST request for api=[BICEI] url=[https://h/bicei-api/v1/authorizations]'),
      ev('bicei-api', 3, '2026-11-02 10:00:00.400|INFO|a1|BICEI-API|c.F|HttpTrace url=[/bicei-api/v1/authorizations] date=[2026-11-02T10:00:00.120]'),
      tcp(4, '10:00:00.500', 'BICEI TCP message sent: ISO006000060011072300000'),
    ], auth);
    expect(s.type).toBe('0100');
    expect(s.lines.map((l) => l.application)).toEqual(['bicei-application', 'bicei-application', 'bicei-api', 'bicei-application']);
  });

  const call = 'Creating POST request for api=[BICEI] url=[https://h/bicei-api/v1/authorization]';
  const msg = (dir: string, mti: string, stan: string) => `BICEI TCP message ${dir}: ISO006000060${mti}02200000000000001214204929${stan}`;
  const calls = (s: { lines: { text: string }[] }) => s.lines.filter((l) => l.text.startsWith('Creating') && l.text.includes('/authorization]')).length;
  const unit = (seq: number, time: string, id: string, body: string) => [
    ev('bicei-application', seq, `2026-11-02 ${time}|INFO|${id}|BICEI-APPLICATION|c.Api|${call}`),
    ev('bicei-application', seq + 1, `2026-11-02 ${time}|INFO|${id}|BICEI-APPLICATION|c.Api|Request body=[${body}]`),
  ];

  it('donne un seul appel à chacune de deux autorisations qui se chevauchent', () => {
    const sessions = buildSessions([
      tcp(1, '10:00:00.000', msg('received', '0100', '111111')),
      tcp(2, '10:00:00.010', msg('received', '0100', '222222')),
      ...unit(3, '10:00:00.100', 'x', '{}'),
      ...unit(5, '10:00:00.110', 'y', '{}'),
      tcp(7, '10:00:00.500', msg('sent', '0110', '222222')),
      tcp(8, '10:00:00.600', msg('sent', '0110', '111111')),
    ], auth);
    expect(sessions.map(calls)).toEqual([1, 1]);
    expect(sessions.map((s) => s.link?.deltaMs)).toEqual([600, 490]);
  });

  it('suit le numéro d’audit cité dans la requête, même si l’ordre est inversé', () => {
    const sessions = buildSessions([
      tcp(1, '10:00:00.000', msg('received', '0100', '111111')),
      tcp(2, '10:00:00.010', msg('received', '0100', '222222')),
      ...unit(3, '10:00:00.100', 'x', '{"stan":"222222"}'),
      ...unit(5, '10:00:00.110', 'y', '{"stan":"111111"}'),
    ], auth);
    expect(sessions.map((s) => s.lines.find((l) => l.text.startsWith('Request body'))!.text)).toEqual(['Request body=[{"stan":"111111"}]', 'Request body=[{"stan":"222222"}]']);
  });

  it('ne laisse pas un test de ligne 0800 prendre l’appel d’une autorisation', () => {
    const sessions = buildSessions([
      tcp(1, '10:00:00.000', msg('received', '0800', '333333')),
      tcp(2, '10:00:00.010', msg('received', '0100', '111111')),
      ...unit(3, '10:00:00.100', 'x', '{}'),
      tcp(5, '10:00:00.200', msg('sent', '0810', '333333')),
    ], auth);
    expect(sessions.map((s) => [s.type, calls(s)])).toEqual([['0800', 0], ['0100', 1]]);
  });

  it('rattache le traitement qui se termine par « message sent » (même numéro d’audit), quel que soit l’ordre', () => {
    const app = (seq: number, time: string, id: string, text: string) => ev('bicei-application', seq, `2026-11-02 ${time}|INFO|${id}|BICEI-APPLICATION|c.Api|${text}`);
    const sessions = buildSessions([
      tcp(1, '10:00:00.000', msg('received', '0100', '111111')),
      tcp(2, '10:00:00.010', msg('received', '0100', '222222')),
      ...unit(3, '10:00:00.100', 'x', '{}'),
      ...unit(5, '10:00:00.110', 'y', '{}'),
      app(7, '10:00:00.300', 'y', msg('sent', '0110', '222222')),
      app(8, '10:00:00.320', 'x', msg('sent', '0110', '111111')),
    ], auth);
    expect(sessions.map((s) => s.lines.filter((l) => l.text.startsWith('BICEI TCP message sent')).map((l) => l.text.slice(-6)))).toEqual([['111111'], ['222222']]);
    expect(sessions.map(calls)).toEqual([1, 1]);
    expect(sessions.map((s) => s.link?.ambiguous)).toEqual([false, false]);
  });

  const lineOf = (app: string, seq: number, time: string, id: string, text: string) =>
    ev(app, seq, `2026-11-02 ${time}|INFO|${id}|${app.toUpperCase()}|c.Api|${text}`);

  it("ne rattache pas, après le message envoyé, un traitement qui cite pourtant le même numéro d'audit", () => {
    const sessions = buildSessions([
      tcp(1, '10:00:00.000', msg('received', '0100', '111111')),
      tcp(2, '10:00:00.500', msg('sent', '0110', '111111')),
      ...unit(3, '10:00:01.000', 'x', '{"stan":"111111"}'),
    ], auth);
    expect(sessions.map(calls)).toEqual([0]);
  });

  it('laisse la création de réservation continuer après le message envoyé', () => {
    const reservation = 'Creating POST request for api=[BICEI] url=[https://h/bicei-api/v1/reservations]';
    const [s] = buildSessions([
      tcp(1, '10:00:00.000', msg('received', '0100', '111111')),
      tcp(2, '10:00:00.500', msg('sent', '0110', '111111')),
      lineOf('bicei-application', 3, '10:00:01.000', '', reservation),
      lineOf('bicei-application', 4, '10:00:01.010', '', 'Request body=[{"stan":"111111"}]'),
    ], auth);
    expect(s.lines.some((l) => l.text.includes('/reservations]'))).toBe(true);
  });

  it("se fie à l'identifiant de requête de bicei-application, propagé aux autres applications", () => {
    const sessions = buildSessions([
      lineOf('bicei-application', 1, '10:00:00.000', 'u1', 'BICEI TCP message received: ISO006000060010072300000'),
      lineOf('bicei-application', 2, '10:00:00.010', 'u2', 'BICEI TCP message received: ISO006000060010072300000'),
      lineOf('bicei-api', 3, '10:00:00.100', 'u2', 'a'),
      lineOf('card-api', 4, '10:00:00.110', 'u1', 'b'),
      lineOf('card-api', 5, '10:00:00.120', 'u2', 'c'),
      lineOf('bicei-api', 6, '10:00:00.130', 'u1', 'd'),
      lineOf('bicei-application', 7, '10:00:00.300', 'u2', 'BICEI TCP message sent: ISO006000060011072300000'),
      lineOf('bicei-application', 8, '10:00:00.310', 'u1', 'BICEI TCP message sent: ISO006000060011072300000'),
    ], auth);
    expect(sessions.map((s) => [s.id, s.lines.map((l) => l.application).join()])).toEqual([
      ['u1', 'bicei-application,card-api,bicei-api,bicei-application'],
      ['u2', 'bicei-application,bicei-api,card-api,bicei-application'],
    ]);
  });

  it('ne suit pas un appel parti vers card-api après le message envoyé', () => {
    const out = (seq: number, time: string, path: string) => lineOf('bicei-api', seq, time, 'u1', `Creating POST request for api=[CARD] url=[https://h${path}]`);
    const inCall = (seq: number, time: string, id: string, path: string, at: string) =>
      lineOf('card-api', seq, time, id, `HttpTrace appCode=[CARD] url=[${path}] status=[200] date=[2026-11-02T${at}]`);
    const [s] = buildSessions([
      lineOf('bicei-application', 1, '10:00:00.000', 'u1', 'BICEI TCP message received: ISO006000060010072300000'),
      out(2, '10:00:00.100', '/card-api/v1/check'),
      inCall(3, '10:00:00.150', 'c1', '/card-api/v1/check', '10:00:00.110'),
      lineOf('bicei-application', 4, '10:00:00.300', 'u1', 'BICEI TCP message sent: ISO006000060011072300000'),
      out(5, '10:00:02.000', '/card-api/v1/late'),
      inCall(6, '10:00:02.050', 'c2', '/card-api/v1/late', '10:00:02.010'),
    ], auth);
    expect(s.lines.filter((l) => l.application === 'card-api').map((l) => l.text.includes('/check]'))).toEqual([true]);
  });

  it("rattache la réponse 0230 à un 0221 et l'accusé 9230 à l'échange, avec le traitement qui le suit", () => {
    const sessions = buildSessions([
      tcp(1, '10:00:00.000', msg('received', '0221', '111111')),
      tcp(2, '10:00:00.010', call),
      tcp(3, '10:00:00.100', msg('sent', '0230', '111111')),
      tcp(4, '10:00:00.150', msg('received', '9230', '111111')),
      tcp(5, '10:00:00.152', call),
    ], auth);
    expect(sessions.map((s) => [s.type, s.lines.length, calls(s)])).toEqual([['0221', 5, 2]]);
    expect(sessions[0].parts!.map((p) => [p.type, p.lines.length, p.lines.filter((l) => l.text.startsWith('Creating')).length])).toEqual([['0221', 3, 1], ['9230', 2, 1]]);
  });

  describe('horloges décalées entre bicei-application et bicei-api', () => {
    const trace = (seq: number, time: string, id: string, date: string) =>
      lineOf('bicei-api', seq, time, id, `HttpTrace appCode=[BICEI-API] url=[/bicei-api/v1/authorization] status=[200] date=[2026-11-02T${date}]`);
    const dates = ['09:59:59.600', '10:00:09.600', '10:00:19.600'];
    const flows = [0, 1, 2].flatMap((k) => {
      const at = `10:00:${String(k * 10).padStart(2, '0')}`;
      return [
        tcp(k * 10 + 1, `${at}.000`, msg('received', '0100', String(100000 + k))),
        tcp(k * 10 + 2, `${at}.100`, call),
        trace(k * 10 + 3, `${at}.300`, `real${k}`, dates[k]),
        tcp(k * 10 + 4, `${at}.500`, msg('sent', '0110', String(100000 + k))),
      ];
    });

    it("choisit la requête de bicei-api qui suit l'écart d'horloge, pas la plus proche de l'heure de l'appel", () => {
      const decoy = trace(99, '10:00:00.250', 'decoy', '10:00:00.120');
      const [first] = buildSessions([...flows, decoy], auth);
      expect(first.lines.filter((l) => l.application === 'bicei-api').map((l) => l.text.slice(-13))).toEqual(['09:59:59.600]']);
    });
  });

  it("rattache l'appel à card-api lancé sans identifiant à la fin de la requête de bicei-api", () => {
    const [s] = buildSessions([
      tcp(1, '10:00:00.000', msg('received', '0100', '111111')),
      tcp(2, '10:00:00.100', call),
      lineOf('bicei-api', 3, '10:00:00.299', '', 'Creating POST request for api=[CARD] url=[https://h/card-api/v1/reservations/create]'),
      lineOf('bicei-api', 4, '10:00:00.300', 'b1', 'HttpTrace appCode=[BICEI-API] url=[/bicei-api/v1/authorization] status=[200] date=[2026-11-02T10:00:00.110]'),
      lineOf('card-api', 5, '10:00:00.500', 'c1', 'HttpTrace appCode=[CARD-API] url=[/card-api/v1/reservations/create] status=[200] date=[2026-11-02T10:00:00.310]'),
      tcp(6, '10:00:00.400', msg('sent', '0110', '111111')),
    ], auth);
    expect(s.lines.map((l) => l.application)).toContain('card-api');
  });
});

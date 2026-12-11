import { analyse, exchangeText, interactions, sqlTarget } from './interactions';
import type { SessionLine } from './sessions';

const line = (text: string, logger = 'x', time = '2026-11-02 10:00:00.000'): SessionLine =>
  ({ time, level: 'INFO', application: 'bicei-api', logger, text, raw: text });

describe('interactions', () => {
  it('regroupe les appels REST par API et masque les identifiants', () => {
    const r = interactions([
      line('Creating GET request for api=[WEB_CLIENT] url=[https://h:443/web-client-api/securedTransaction/TransactionState/123456]'),
      line('Creating GET request for api=[WEB_CLIENT] url=[https://h:443/web-client-api/securedTransaction/TransactionState/789012]'),
    ]);
    expect(r).toHaveLength(1);
    expect(r[0].name).toBe('web-client-api');
    expect(r[0].count).toBe(2);
    expect(r[0].labels).toEqual(['GET web-client-api/securedTransaction/TransactionState/…']);
    
  });

  it('reconnaît Nexi et la base de données', () => {
    const r = interactions([
      line('NEXI_CALL_START correlationId=a cardId=1 operation=\\3DS_SET_AUTH_STATUS endpoint=https://x/y'),
      line('select a.X from CICB_BEI_3DS a where a.ID=?', 'org.hibernate.SQL'),
    ]);
    expect(r.map((i) => i.name)).toEqual(['Nexi 3DS', 'CICB_BEI_3DS']);
    expect(r[0].labels).toEqual(['3DS_SET_AUTH_STATUS']);
  });

  it('numérote les appels dans l\'ordre, front → back compris, et fusionne les doublons consécutifs', () => {
    const front = { ...line('Creating POST request for api=[BICEI_X] url=[https://h/bicei-api/start-auth]'), application: 'secure-protocol-application' };
    const f = analyse([
      front,
      line('select x from T_A', 'org.hibernate.SQL'),
      line('select y from T_A', 'org.hibernate.SQL'),
      line('Creating GET request for api=[CARD] url=[https://h/card-api/v1/cards]'),
      line('update T_B set a=?', 'org.hibernate.SQL'),
    ]);
    expect(f.hasFront).toBe(true);
    expect(f.steps.map((s) => `${s.n}:${s.from}>${s.to}x${s.count}`)).toEqual(['1:front>BACKx1', '2:back>DB:T_A:SELECTx2', '3:back>CARDx1', '4:back>DB:T_B:UPDATEx1']);
    expect(f.externals.map((e) => e.name)).toEqual(['T_A', 'card-api', 'T_B'])
    expect(f.externals[0].protocol).toBe('SQL SELECT');
  });

  it('rattache une erreur d\'API à l\'appel précédent, sinon à l\'application', () => {
    const err = (text: string, logger: string): SessionLine => ({ ...line(text, logger), level: 'ERROR' });
    const f = analyse([
      line('Creating POST request for api=[USER] url=[https://h/user-api/auth/simplified]'),
      err('Error message=[{"globalCode":-2,"errors":[{"code":"error.invalid.credentials"}]}]', 'c.e.fwk.restapi.impl.ApiServiceImpl'),
      err('NullPointerException ailleurs', 'c.e.b.Autre'),
    ]);
    expect(f.externals[0].errorCount).toBe(1);
    expect(f.externals[0].errors).toEqual(['error.invalid.credentials']);
    expect(f.steps[0].errors).toBe(1);
    expect(f.appErrors.back).toEqual(['NullPointerException ailleurs']);
  });

  it('extrait la table et l\'opération d\'une requête SQL', () => {
    expect(sqlTarget('select c1_0.A,c1_0.B from CICB_BEI_CRT c1_0 join CICB_BEI_CLI d on d.id=c1_0.id')).toEqual({ table: 'CICB_BEI_CRT', op: 'SELECT' });
    expect(sqlTarget('insert into LOG_HTTP_TRACE (a,b) values (?,?)')).toEqual({ table: 'LOG_HTTP_TRACE', op: 'INSERT' });
    expect(sqlTarget('update CICB_BEI_3DS set a=? where id=?')).toEqual({ table: 'CICB_BEI_3DS', op: 'UPDATE' });
    expect(sqlTarget('delete from X where 1=1')).toEqual({ table: 'X', op: 'DELETE' });
  });

  it('rattache corps envoyé, statut, réponse et erreur à l\'appel, malgré le SQL intercalé', () => {
    const f = analyse([
      line('Creating POST request for api=[COMMUNICATION] url=[https://h:8443/communication-api/x/createAndSend?a=1]'),
      line('Request body=[{"a":1}]'),
      line('select 1 from T', 'org.hibernate.SQL'),
      line('Response statusCode=[200 OK]'),
      line('Response body=[{"id":42}]'),
    ]);
    const st = f.steps[0];
    expect(st.url).toBe('https://h:8443/communication-api/x/createAndSend?a=1');
    expect([st.status, st.request, st.response]).toEqual(['200 OK', '{"a":1}', '{"id":42}']);
    const text = exchangeText(st);
    expect(text).toContain('── Requête envoyée ──\n{\n  "a": 1\n}');
    expect(text).toContain('── Réponse reçue (200 OK) ──\n{\n  "id": 42\n}');
  });

  it('ne fusionne pas les appels non SQL consécutifs identiques', () => {
    const c = line('Creating GET request for api=[CARD] url=[https://h/card-api/v1/cards]');
    expect(analyse([c, c]).steps).toHaveLength(2);
  });
});

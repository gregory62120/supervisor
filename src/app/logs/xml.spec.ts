import { extractXml, formatXml } from './xml';

describe('xml des lignes REQ_IN / REQ_OUT', () => {
  it('extrait et indente sans toucher aux valeurs', () => {
    const xml = extractXml('REQ_OUT id=1 payload=<?xml version="1.0"?><a x="1>0"><b> v w </b><c/><d></d><e><f>1</f></e></a> fin')!;
    expect(formatXml(xml)).toBe(['<?xml version="1.0"?>', '<a x="1>0">', '  <b> v w </b>', '  <c/>', '  <d></d>', '  <e>', '    <f>1</f>', '  </e>', '</a>'].join('\n'));
  });

  it('ignore les autres lignes', () => {
    expect(extractXml('réponse <a>1</a>')).toBeNull();
    expect(extractXml('REQ_IN valeur <inconnue>')).toBeNull();
  });
});

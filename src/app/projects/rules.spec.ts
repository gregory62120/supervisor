import { Rule, applyRule } from './rules';

const pom = `<?xml version="1.0"?>\r
<project>\r
  <!-- <version>0</version> -->\r
  <parent><groupId>com.acme</groupId><artifactId>base</artifactId><version>1.0</version></parent>\r
  <version>2.0</version>\r
  <properties><java.version>17</java.version></properties>\r
  <dependencies>\r
    <dependency><groupId>g</groupId><artifactId>lib</artifactId><version>3.0</version></dependency>\r
    <dependency><groupId>g</groupId><artifactId>other</artifactId><version>\${other.version}</version></dependency>\r
  </dependencies>\r
</project>\r
`;

describe('règles', () => {
  const maven = (target: 'project' | 'parent' | 'dependency' | 'property', name: string, value: string): Rule => ({ kind: 'maven', target, name, value });

  it('ne change que la valeur visée du pom', () => {
    expect(applyRule(maven('project', '', '9'), pom).text).toBe(pom.replace('>2.0<', '>9<'));
    expect(applyRule(maven('parent', 'com.acme:base', '9'), pom).text).toBe(pom.replace('>1.0<', '>9<'));
    expect(applyRule(maven('dependency', 'lib', '9'), pom).text).toBe(pom.replace('>3.0<', '>9<'));
    expect(applyRule(maven('property', 'java.version', '21'), pom).text).toBe(pom.replace('>17<', '>21<'));
  });

  it("signale une version portée par une propriété sans l'écraser", () => {
    const result = applyRule(maven('dependency', 'other', '9'), pom);
    expect(result.text).toBe(pom);
    expect(result.warnings.length).toBe(1);
  });

  it('modifie le package.json sans le reformater', () => {
    const json = '{\n    "version": "1.0.0",\n    "engines": {"version": "x"},\n    "devDependencies": { "lib": "^1.0.0" }\n}\n';
    expect(applyRule({ kind: 'npm', target: 'project', name: '', value: '2.0.0' }, json).text).toBe(json.replace('"1.0.0",', '"2.0.0",'));
    expect(applyRule({ kind: 'npm', target: 'dependency', name: 'lib', value: '^2' }, json).text).toBe(json.replace('^1.0.0', '^2'));
  });

  it('remplace du texte littéralement hors expression régulière', () => {
    const rule: Rule = { kind: 'replace', files: '*', search: 'a.b', value: '$&', regex: false };
    expect(applyRule(rule, 'a.b axb a.b').text).toBe('$& axb $&');
  });
});

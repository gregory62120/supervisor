const MARKER = /\b(REQ|RES|RESP)_(IN|OUT)\b/;

/** XML porté par une ligne REQ_IN / REQ_OUT (ou réponse), ou null. */
export function extractXml(text: string): string | null {
  if (!MARKER.test(text)) return null;
  const start = text.search(/<[?A-Za-z]/);
  const end = text.lastIndexOf('>');
  if (start < 0 || end <= start) return null;
  const xml = text.slice(start, end + 1);
  // Au moins une balise fermante ou auto-fermante : sinon ce n'est qu'un chevron dans du texte.
  return /<\/[\w.:-]+\s*>|\/>/.test(xml) ? xml : null;
}

/** Indente le XML sans modifier son contenu ; un XML tronqué reste affiché. */
export function formatXml(xml: string): string {
  const tokens = xml.match(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<(?:[^>"']|"[^"]*"|'[^']*')*>|[^<]+|</g) ?? [];
  const lines: string[] = [];
  let depth = 0;
  const add = (value: string) => lines.push('  '.repeat(depth) + value);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i].trim();
    if (!token) continue;
    if (token.startsWith('</')) {
      depth = Math.max(0, depth - 1);
      add(token);
    } else if (/^<[A-Za-z_]/.test(token) && !token.endsWith('/>')) {
      // Élément simple (`<a>valeur</a>` ou vide) : gardé sur une seule ligne.
      const next = tokens[i + 1] ?? '';
      if (next.startsWith('</')) {
        add(token + next);
        i += 1;
      } else if (!next.startsWith('<') && tokens[i + 2]?.startsWith('</')) {
        add(token + next + tokens[i + 2]);
        i += 2;
      } else {
        add(token);
        depth++;
      }
    } else {
      add(token);
    }
  }
  return lines.join('\n');
}

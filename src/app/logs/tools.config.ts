import type { SessionFilter } from './sessions';

/**
 * Outils supervisés. Choisir un outil détermine automatiquement les applications
 * dont on récupère les logs : rien d'autre n'est cherché.
 * Pour ajouter un outil, ajouter une entrée ici.
 */
export interface Tool {
  id: string;
  name: string;
  /** Préfixes de fichiers de logs (partie {project} du modèle de nom, insensible à la casse). */
  applications: string[];
  /** Si présent, seules les sessions repérées par ce filtre sont conservées et affichées. */
  filter?: SessionFilter;
}

export const TOOLS: Tool[] = [
  {
    id: '3ds',
    name: '3DS',
    applications: ['secure-protocol-application', 'bicei-api'],
    // Une session 3DS commence par « Start Authentification Session with Type: DYN|TFA|OOB ».
    filter: {
      trigger: /Start Authentification Session with Type: (DYN|TFA|OOB)\b/,
      link: {
        from: 'secure-protocol-application',
        to: 'bicei-api',
        call: /Creating POST request for api=\[BICEI[^\]]*\].*\/start-auth\b/,
        received: /HttpTrace .*url=\[[^\]]*\/start-auth\] .*date=\[([^\]]+)\]/,
      },
    },
  },
];

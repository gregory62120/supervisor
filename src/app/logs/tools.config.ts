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
      // verify-factors est une requête à part, sans ligne « Start… » : sa trace de réception la désigne.
      trigger: /Start Authentification Session with Type: (DYN|TFA|OOB)\b|HttpTrace .*url=\[[^\]]*\/(verify-factors)\]/,
      // Les appels à Nexi partent d'un traitement asynchrone sans identifiant de requête : on les rattache
      // par l'heure à la dernière session OOB (appels repris toutes les ~10 s tant que la transaction n'est pas validée).
      background: {
        application: 'bicei-api',
        start: /NEXI_CALL_START correlationId=(\S+)/,
        end: /NEXI_CALL_(?:SUCCESS|FAILURE) correlationId=(\S+)/,
        sessionTypes: ['OOB'],
        maxDelayMs: 10 * 60 * 1000,
      },
      link: {
        from: 'secure-protocol-application',
        to: 'bicei-api',
        call: /Creating POST request for api=\[BICEI[^\]]*\].*\/(start-auth|verify-factors)\b/,
        received: /HttpTrace .*url=\[[^\]]*\/(start-auth|verify-factors)\] .*date=\[([^\]]+)\]/,
      },
    },
  },
];

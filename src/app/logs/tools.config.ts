import type { ConnectivityConfig } from './connectivity';
import { THREE_DS_TEAM, type Member } from './interactions';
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
  /** Si présent, l'outil analyse une connectivité (chronologie connecté / déconnecté) au lieu de sessions. */
  connectivity?: ConnectivityConfig;
  /** Schéma des interactions d'une session : qui appelle, qui sont les applications de l'équipe. */
  diagram?: { team: Member[]; teamLabel: string; client: string };
  /** Types de session qui sont de simples pings (ex. 0800/0810) : masqués par défaut, au choix de l'utilisateur. */
  pings?: RegExp;
  /** Message affiché quand aucune session n'est trouvée. */
  empty?: string;
}

export const TOOLS: Tool[] = [
  {
    id: '3ds',
    name: '3DS',
    diagram: { team: THREE_DS_TEAM, teamLabel: 'ÉQUIPE 3DS', client: 'Client' },
    empty:
      'Aucune session « Start Authentification Session » (DYN, TFA, OOB) ni appel verify-factors ce jour-là.',
    applications: ['secure-protocol-application', 'bicei-api'],
    // Une session 3DS commence par « Start Authentification Session with Type: DYN|TFA|OOB ».
    filter: {
      // verify-factors est une requête à part, sans ligne « Start… » : sa trace de réception la désigne.
      trigger:
        /Start Authentification Session with Type: (DYN|TFA|OOB)\b|HttpTrace .*url=\[[^\]]*\/(verify-factors)\]/,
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
  {
    id: 'tcp-authorization',
    name: 'TCP-Authorization',
    applications: ['bicei-application'],
    // Le canal TCP est vivant tant qu'un message arrive à chaque intervalle (60 s par défaut d'après les logs observés,
    // réglable dans l'interface) ; sans message pendant plus de 2 × l'intervalle (réglable aussi), on est déconnecté.
    connectivity: {
      message: /TCP\s+message\s+received/i,
      // Un payload TCP rejeté (champ mac vide) vaut déconnexion, de l'erreur jusqu'au message suivant.
      errors: /TCP payload[\s\S]*The mac field is empty/i,
      intervalMs: 60000,
      toleranceFactor: 2,
    },
  },
  {
    id: 'authorizations',
    name: 'Authorizations',
    applications: ['bicei-application', 'bicei-api', 'card-api'],
    // Une autorisation commence par la réception d'un message TCP ; même identifiant de requête ensuite,
    // et à défaut on suit les appels d'une application à la suivante.
    filter: {
      // Le type ISO 8583 (0100, 0810…) suit les 9 chiffres d'en-tête : « ISO006000066 0810 … ».
      trigger: /BICEI TCP message received:\s*(?:ISO\d{9}(\d{4}))?/,
      messages: {
        application: 'bicei-application',
        sent: /BICEI TCP message sent:\s*(?:ISO\d{9}(\d{4}))?/,
        maxMs: 30000,
        // Après le message envoyé plus rien n'est rattaché, sauf la création de réservation.
        after: /r[ée]servation/i,
      },
      follow: [
        { from: 'bicei-application', to: 'bicei-api' },
        { from: 'bicei-api', to: 'card-api' },
      ],
    },
    diagram: {
      team: [
        {
          id: 'tcp',
          application: 'bicei-application',
          role: 'canal TCP',
          match: /bicei-application/i,
        },
        {
          id: 'back',
          application: 'bicei-api',
          role: 'back',
          match: /bicei-api/i,
          apiCode: /^BICEI/,
        },
        {
          id: 'card',
          application: 'card-api',
          role: 'cartes',
          match: /card-api/i,
          apiCode: /^CARD/,
        },
      ],
      teamLabel: 'DD30',
      client: 'Canal TCP',
    },
    // 0800 / 0810 : gestion du réseau (test de présence, connexion), pas des autorisations.
    pings: /^08/,
    empty: 'Aucune ligne « BICEI TCP message received: » ce jour-là.',
  },
];

// Senden aus dem Tresor (lib/tresor.ts, ausTresorSenden): die Pruefung vor
// Bestaetigung und Biometrie, und welcher Text zu welcher Meldung gehoert.
//
// Reine Rechnung ohne Netz und ohne Geraet, damit jede Pruefung einen Test
// hat. Werte vom Knoten sind feindlich: Was nicht passt, wird nicht gesendet.
import type { TranslationKey } from '@/contexts/LanguageContext';
import { isValidAddress, parseAEQToWei } from './format';
import { knotenText } from './quantenS';
import { fehlerArt, gebuehrFuer, type WirtschaftKonto } from './ueberweisung';

/** Hoechstens 10^30 Wei, wie die Kette (pqWeiStellen) und lib/tresor.ts. */
const WEI_MAX = 10n ** 30n;

export type SendeFehler = 'adresse' | 'selbst' | 'betrag' | 'guthaben' | 'netz';

export type SendePruefung =
  | { ok: true; an: string; wei: bigint; betrag: number; gebuehr: number }
  | { ok: false; fehler: SendeFehler };

/**
 * Prueft eine Ueberweisung aus dem Tresor, bevor die App nach Bestaetigung
 * und Biometrie fragt. eigene: die Adressen dieser Wallet (Tresor und
 * klassische Adresse); an sie geht aus dem Tresor nichts. guthaben null:
 * Stand des Tresors unbekannt, dann wird nicht gesendet. konto: die
 * Kontoauskunft des Tresors fuer die Gebuehr (null: volle Gebuehr).
 */
export function pruefeSenden(e: {
  an: string;
  betrag: string;
  eigene: (string | null | undefined)[];
  guthaben: number | null;
  konto: WirtschaftKonto | null;
}): SendePruefung {
  const an = e.an.trim();
  if (!isValidAddress(an)) return { ok: false, fehler: 'adresse' };
  if (e.eigene.some((x) => typeof x === 'string' && x.toLowerCase() === an.toLowerCase())) return { ok: false, fehler: 'selbst' };
  const text = e.betrag.trim().replace(',', '.');
  const wei = parseAEQToWei(text);
  const betrag = Number(text);
  if (wei === null || wei <= 0n || wei > WEI_MAX || !Number.isFinite(betrag) || betrag <= 0) return { ok: false, fehler: 'betrag' };
  if (e.guthaben === null || !Number.isFinite(e.guthaben)) return { ok: false, fehler: 'netz' };
  // Die Kontoauskunft kommt ungeprueft vom Knoten; ergibt sie keine
  // endliche Gebuehr, wird nicht gesendet.
  const gebuehr = gebuehrFuer(betrag, e.konto);
  if (!Number.isFinite(gebuehr) || gebuehr < 0) return { ok: false, fehler: 'netz' };
  if (betrag + gebuehr > e.guthaben + 1e-9) return { ok: false, fehler: 'guthaben' };
  return { ok: true, an: an.toLowerCase(), wei, betrag, gebuehr };
}

export const SENDE_FEHLER_TEXT: Record<SendeFehler, TranslationKey> = {
  adresse: 'wallet.invalidRecipient',
  selbst: 'wallet.sendToSelf',
  betrag: 'wallet.enterAmount',
  guthaben: 'wallet.err_guthaben',
  netz: 'wallet.err_netz',
};

/**
 * Text zu einem Ergebnis von ausTresorSenden, das nicht ok ist. Nur 'unklar'
 * sagt, dass die Ueberweisung angekommen sein kann. 'offen_gebucht' sagt,
 * dass seit einem Senden ohne bestaetigte Buchung eine Ueberweisung mit
 * dessen Nonce gebucht ist, 'offen_unklar', dass ein solches Senden gebucht
 * sein kann; dieses wurde deshalb nicht gesendet. 'abgelehnt' ist die
 * Ablehnung des Knotens (sein Text in grund). Jede andere Meldung kommt,
 * bevor etwas eingereicht wurde.
 */
export function tresorFehler(r: { meldung?: string; grund?: string }): { key: TranslationKey; grund?: string } {
  switch (r.meldung) {
    case 'unklar':
      return { key: 'wallet.unklar' };
    case 'offen_gebucht':
      return { key: 'tresor.offenGebucht' };
    case 'offen_unklar':
      return { key: 'tresor.offenUnklar' };
    case 'abgelehnt':
      return ablehnung(r.grund);
    case 'speicher':
      return { key: 'wallet.errUnknown' };
    case 'zeit':
      return { key: 'wallet.err_zeitueberschreitung' };
    case 'abgebrochen':
      return { key: 'wallet.err_abgebrochen' };
    case 'kein_tresor':
      return { key: 'tresor.keinTresor' };
    case 'netz':
      return { key: 'wallet.err_netz' };
    case 'adresse':
      return { key: 'wallet.invalidRecipient' };
    case 'selbst':
      return { key: 'wallet.sendToSelf' };
    case 'betrag':
      return { key: 'wallet.enterAmount' };
    case 'unterschrift':
      return { key: 'wallet.errUnknown' };
  }
  // Andere Meldungen gibt ausTresorSenden nicht.
  return { key: 'wallet.errUnknown' };
}

/**
 * Die Ablehnung des Knotens: eine bekannte Art (fehlerArt) oder sein Text,
 * gekuerzt. Die Texte zu "abgebrochen" und "zeitueberschreitung" sprechen von
 * der Wallet und vom Menschen, nicht vom Knoten, und "netz" sagt "keine
 * Verbindung", obwohl der Knoten geantwortet hat; sie passen hier nicht. Mit
 * den Meldungen der App wird sein Text nie verglichen: Schreibt er
 * "offen_gebucht", bekommt er nicht deren Text.
 */
function ablehnung(text: string | undefined): { key: TranslationKey; grund?: string } {
  const grund = knotenText(String(text ?? ''), 120);
  const art = fehlerArt({ message: grund });
  if (art !== 'unbekannt' && art !== 'abgebrochen' && art !== 'zeitueberschreitung' && art !== 'netz') {
    return { key: ('wallet.err_' + art) as TranslationKey };
  }
  return { key: 'tresor.fehler', grund };
}

// Was eine Seite zu einem Fehler des Quantengelds zeigt. Die Meldungen der
// Bibliothek sind deutsch; hat der Fehler eine Art, steht darum davor ein Satz in der
// Sprache der Person. Sonst steht nur die Meldung da, ohne Meldung ein allgemeiner Satz.
import type { TranslationKey } from '@/contexts/LanguageContext';
import { QuantenSFehler, fehlerMeldung, type QuantenSArt } from './quantenS';

/** Nr. 140 Teil 2: Text je Art eines Fehlers der Bibliothek (QuantenSFehler.art). */
export const ART_TEXT: Record<QuantenSArt, TranslationKey> = {
  netz: 'node.qtArtNetz',
  antwort: 'node.qtArtAntwort',
  eingabe: 'node.qtArtEingabe',
  reihenfolge: 'node.qtArtReihenfolge',
  kette: 'node.qtArtKette',
  pruefung: 'node.qtArtPruefung',
  geraet: 'node.qtArtGeraet',
};

/** Laenger zeigt eine Seite keine Meldung; sie kann vom Knoten kommen. */
const TEXT_MAX = 200;

export interface FehlerAngabe {
  text: string;
  art?: QuantenSArt;
}

/** Dieselben Angaben, die der Lauf im Hintergrund zu einem Fehler nennt (HintergrundStand.fehler). */
export const fehlerAngabe = (e: unknown): FehlerAngabe => ({ text: fehlerMeldung(e), art: e instanceof QuantenSFehler ? e.art : undefined });

export function fehlerText(t: (k: TranslationKey) => string, { text, art }: FehlerAngabe): string {
  const meldung = text.slice(0, TEXT_MAX);
  const satz = art !== undefined && Object.prototype.hasOwnProperty.call(ART_TEXT, art) ? t(ART_TEXT[art]) : '';
  return satz && meldung ? `${satz} (${meldung})` : satz || meldung || t('node.qtArtUnbekannt');
}

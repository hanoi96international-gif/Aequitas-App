// Die Wallet mit Faechern (Auftrag des Betreibers vom 11.12.2026, Schritt
// QA1 in docs/OFFEN.md im Haupt-Repo):
//
//   - Konto (Tresor): die quantensichere Adresse (lib/tresor.ts). Eine Wallet
//     in der App sendet von hier, mit ML-DSA-65 unterschrieben, und empfaengt
//     hier.
//   - Alte Adresse: die klassische Adresse der Wallet (secp256k1). Ihr Rest
//     geht mit einer gewoehnlichen Ueberweisung ins Konto (app/tresor.tsx).
//
// Die Pruefung vor dem Senden aus dem Konto steht in lib/tresorSenden.ts.
// Hier steht nur Rechnung ohne Netz und ohne Geraet, damit jede Pruefung
// einen Test hat. Werte vom Knoten sind feindlich: Was nicht passt, zaehlt
// als unbekannt, nie als 0.

/**
 * Was der Wallet-Tab ueber den Tresor dieser Wallet weiss: 'laedt' (noch
 * nicht gelesen), 'keiner' (keine Tresor-Adresse gemerkt), 'unlesbar' (der
 * Speicher ist nicht lesbar, ob es einen Tresor gibt, ist offen) oder 'da'.
 */
export type TresorFach = { art: 'laedt' } | { art: 'keiner' } | { art: 'unlesbar' } | { art: 'da'; adresse: string };

/** 'keine': Der Tab sendet nicht, bis feststeht, ob es einen Tresor gibt. */
export type Quelle = 'tresor' | 'klassisch' | 'keine';

/**
 * Woraus die Wallet sendet. Eine Wallet in der App mit Tresor sendet nur aus
 * dem Tresor, auch wenn der Knoten gerade nicht antwortet: Dann scheitert das
 * Senden, die App weicht nie auf die alte Adresse aus. Klassisch senden
 * WalletConnect (die fremde Wallet haelt keinen ML-DSA-Schluessel) und eine
 * Wallet in der App, die sicher keinen Tresor hat. Solange das offen ist
 * ('laedt', 'unlesbar') oder es keine Wallet gibt, sendet der Tab nicht.
 */
export function sendeQuelle(modus: string | null | undefined, tresor: TresorFach): Quelle {
  if (modus === 'walletconnect') return 'klassisch';
  if (modus !== 'local') return 'keine';
  if (tresor.art === 'da') return 'tresor';
  return tresor.art === 'keiner' ? 'klassisch' : 'keine';
}

/**
 * Wohin Zahlungen gehen: ins Konto (Tresor). Ausnahme: Der Tresor ist noch
 * eine freie Adresse (hoechstens 250 AEQ) und das Menschsein liegt auf der
 * alten Adresse -- dann dorthin, bis es in den Tresor umzieht. Eine unbekannte
 * Kontoart zaehlt wie ein Tresor ohne Grenze; eine Zahlung ueber die Grenze
 * weist die Kette ab, verloren geht dabei nichts. Ohne Tresor und mit
 * WalletConnect: die alte Adresse. Ist offen, ob es einen Tresor gibt, oder
 * ist der Modus weder 'local' noch 'walletconnect' (etwa 'none' vor dem Laden
 * oder nach dem Trennen): keine (null), wie bei sendeQuelle, damit keine
 * Zahlung an die alte Adresse geht, die in den Tresor gehoert.
 */
export function empfangsAdresse(
  modus: string | null | undefined,
  alt: string | null | undefined,
  tresor: TresorFach,
  artAlt?: string,
  artTresor?: string,
): string | null {
  if (!alt) return null;
  if (modus === 'walletconnect') return alt;
  if (modus !== 'local') return null;
  if (tresor.art === 'keiner') return alt;
  if (tresor.art !== 'da') return null;
  if (artTresor === 'frei' && artAlt === 'mensch') return alt;
  return tresor.adresse;
}

/** Ein Betrag vom Knoten: endliche Zahl ab 0, sonst unbekannt (null). */
export function wert(x: unknown): number | null {
  const n = typeof x === 'string' && x.trim() !== '' ? Number(x) : x;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * Der Kontostand aus den Faechern. undefined: das Fach gibt es nicht (kein
 * Tresor). null: das Fach gibt es, sein Wert ist unbekannt -- dann gibt es
 * keine Summe (null), lieber keine Zahl als eine zu kleine.
 */
export function gesamt(teile: (number | null | undefined)[]): number | null {
  let summe = 0;
  for (const v of teile) {
    if (v === undefined) continue;
    if (v === null || !Number.isFinite(v) || v < 0) return null;
    summe += v;
  }
  return Math.round(summe * 1_000_000) / 1_000_000;
}

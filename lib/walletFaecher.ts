// Die Wallet mit zwei Faechern (Auftrag des Betreibers vom 11.12.2026,
// Schritt A1 in forschung/quantengeld/UMSTELLUNG.md im Haupt-Repo):
//
//   - Konto (Tresor): die quantensichere Adresse (lib/tresor.ts). Eine Wallet
//     in der App sendet von hier, mit ML-DSA-65 unterschrieben, und empfaengt
//     hier.
//   - Token: der Quanten-Token, den die App haelt (lib/quantenSInhaberin.ts).
//   - Alte Adresse: die klassische Adresse der Wallet (secp256k1). Ihr Rest
//     geht mit einer gewoehnlichen Ueberweisung ins Konto (app/tresor.tsx).
//
// Die Pruefung vor dem Senden aus dem Konto steht in lib/tresorSenden.ts.
// Hier steht nur Rechnung ohne Netz und ohne Geraet, damit jede Pruefung
// einen Test hat. Werte vom Knoten sind feindlich: Was nicht passt, zaehlt
// als unbekannt, nie als 0.
import type { QuantenWErgebnis } from './quantenW';

export type Quelle = 'tresor' | 'klassisch';

/**
 * Woraus die Wallet sendet. Eine Wallet in der App mit eingerichtetem Tresor
 * sendet nur aus dem Tresor, auch wenn der Knoten gerade nicht antwortet:
 * Dann scheitert das Senden, die App weicht nie auf die alte Adresse aus.
 * Klassisch senden WalletConnect (die fremde Wallet haelt keinen
 * ML-DSA-Schluessel) und eine Wallet in der App, deren Tresor noch nicht
 * eingerichtet ist.
 */
export function sendeQuelle(modus: string | null | undefined, tresor: string | null): Quelle {
  return modus === 'local' && !!tresor ? 'tresor' : 'klassisch';
}

/** Ein Betrag vom Knoten: endliche Zahl ab 0, sonst unbekannt (null). */
export function wert(x: unknown): number | null {
  const n = typeof x === 'string' && x.trim() !== '' ? Number(x) : x;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * Ein Kontostand aus den Faechern. undefined: das Fach gibt es nicht (kein
 * Tresor, kein Token). null: das Fach gibt es, sein Wert ist unbekannt --
 * dann gibt es keine Summe (null), lieber keine Zahl als eine zu kleine.
 */
export function gesamt(teile: { alt: number | null; tresor?: number | null; token?: number | null }): number | null {
  let summe = 0;
  for (const v of [teile.alt, teile.tresor, teile.token]) {
    if (v === undefined) continue;
    if (v === null || !Number.isFinite(v) || v < 0) return null;
    summe += v;
  }
  return Math.round(summe * 1_000_000) / 1_000_000;
}

/**
 * Wohin Zahlungen gehen: ins Konto (Tresor). Ausnahme: Der Tresor ist noch
 * eine freie Adresse (hoechstens 250 AEQ) und das Menschsein liegt auf der
 * alten Adresse -- dann dorthin, bis es in den Tresor umzieht. Eine unbekannte
 * Kontoart zaehlt wie ein Tresor ohne Grenze; eine Zahlung ueber die Grenze
 * weist die Kette ab, verloren geht dabei nichts.
 */
export function empfangsAdresse(alt: string, tresor: string | null, artAlt?: string, artTresor?: string): string {
  if (!tresor) return alt;
  if (artTresor === 'frei' && artAlt === 'mensch') return alt;
  return tresor;
}

/**
 * Wert des Tokens, den die App haelt, in AEQ. 0: Die Kette nennt ihn beendet
 * oder kennt ihn nicht (mehr). null: unbekannt (Netz, eine Antwort zu einer
 * anderen Kennung, eine Note statt eines Tokens).
 */
export function tokenWert(e: QuantenWErgebnis, k: string): number | null {
  if (!e.ok) return e.grund === 'unbekannt' ? 0 : null;
  if (e.stand.k !== k) return null;
  if (e.stand.art === 'tot') return 0;
  if (e.stand.art === 's') return e.stand.wertMikro / 1_000_000;
  return null;
}

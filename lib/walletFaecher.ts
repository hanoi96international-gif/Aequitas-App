import type { QuantenWErgebnis } from './quantenW';

// Die Wallet mit Faechern (Auftrag des Betreibers vom 11.12.2026, Schritt
// QA1 in docs/OFFEN.md im Haupt-Repo):
//
//   - Konto (Tresor): die quantensichere Adresse (lib/tresor.ts). Eine Wallet
//     in der App sendet von hier, mit ML-DSA-65 unterschrieben, und empfaengt
//     hier.
//   - Alte Adresse: die klassische Adresse der Wallet (secp256k1). Ihr Rest
//     geht mit einer gewoehnlichen Ueberweisung ins Konto (app/tresor.tsx).
//   - Token: der Quanten-Token dieser App (lib/quantenSInhaberin.ts). Er
//     gehoert dem Geraet, nicht einer Wallet; die App zeigt ihn bei jeder
//     Wallet und zaehlt seinen Wert zum Kontostand.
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

/** 'keine': Der Tab sendet nicht, weil es keinen Tresor gibt, offen ist, ob es ihn gibt, oder die Wallet in einer anderen App liegt. */
export type Quelle = 'tresor' | 'keine';

/**
 * Woraus die Wallet sendet. Eine Wallet in der App sendet nur aus dem Tresor,
 * auch wenn der Knoten gerade nicht antwortet: Dann scheitert das Senden, die
 * App weicht nie auf die alte Adresse aus. Hat sie keinen Tresor oder ist das
 * offen ('laedt', 'unlesbar'), sendet der Tab nicht; ihr Guthaben geht nach dem
 * Einrichten auf der Tresor-Seite hinein (app/tresor.tsx). Mit WalletConnect
 * sendet er auch nicht: Die fremde Wallet haelt keinen ML-DSA-Schluessel, und
 * die klassische Ueberweisung bietet die App nicht mehr an.
 */
export function sendeQuelle(modus: string | null | undefined, tresor: TresorFach): Quelle {
  return modus === 'local' && tresor.art === 'da' ? 'tresor' : 'keine';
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
 * Tresor, kein angenommener Token). null: das Fach gibt es, sein Wert ist unbekannt -- dann gibt es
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

/**
 * Was der Wallet-Tab ueber den Quanten-Token dieser App weiss: 'laedt' (noch
 * nicht gelesen), 'leer' (keine Bestellung), 'bestellt' (bestellt, noch kein
 * Token angenommen), 'unlesbar' (der Zustand im Geraet ist nicht lesbar; ob
 * es einen Token gibt, ist offen) oder 'token' mit seiner Kennung K und
 * seinem Wert auf der Kette (null: unbekannt).
 */
export type TokenFach =
  | { art: 'laedt' }
  | { art: 'leer' }
  | { art: 'bestellt' }
  | { art: 'unlesbar' }
  | { art: 'token'; k: string; wert: number | null };

/**
 * Der Wert des Tokens k nach der Antwort der Kette: 0, wenn die Kette ihn tot
 * nennt (eingeloest, erloschen oder abgelaufen; sein Wert liegt nicht mehr im Token). Bei
 * einem Token der Variante S sein Wert, aber nur, wenn die Kette dieselben
 * beiden Annahmestellen nennt wie der Zustand im Geraet (stellen): Zeigt ein
 * beschaedigter oder ausgetauschter Zustand auf einen fremden Token, zaehlt
 * dessen Wert nicht. Den Inhaber vergleicht es nicht; dafuer muesste die App
 * den Schluessel der Inhaberin lesen, also die Geraetesperre abfragen. Sonst
 * unbekannt (null): kein Netz, eine Antwort zu einer anderen Kennung, andere
 * oder fehlende Annahmestellen, eine Note statt eines Tokens, und auch, wenn
 * die Kette die Kennung nicht kennt -- was dann zu tun ist, zeigt die
 * Token-Seite (app/quanten-token.tsx).
 *
 * Nur Anzeige, nicht geprueft: Wert und Urteil "tot" nimmt die App so, wie der
 * Knoten sie meldet. Ein feindlicher Knoten kann einen falschen, gueltig
 * geformten Wert melden oder einen lebenden Token tot nennen. Gesendet wird
 * auf diese Angabe nichts.
 */
export function tokenWert(e: QuantenWErgebnis, k: string, stellen: readonly string[]): number | null {
  if (!e.ok || e.stand.k !== k.trim().toLowerCase()) return null;
  if (e.stand.art === 'tot') return 0;
  if (e.stand.art !== 's') return null;
  const kette = e.stand.stellen;
  if (!kette || stellen.length !== 2 || stellen.some((a, i) => a.trim().toLowerCase() !== kette[i])) return null;
  return wert(e.stand.wertMikro / 1_000_000);
}

/**
 * Das Fach Token laden. zustand liest den Zustand der App im Geraet
 * (zustandAnzeigen mit Frist); wirft es, ist der Zustand nicht lesbar
 * ('unlesbar'). Hat die App einen angenommenen Token (Kennung k), fragt stand
 * die Kette nach ihm (holeQuantenWStand mit Frist); wirft das, ist sein Wert
 * unbekannt, das Fach bleibt 'token'. Wirft nie.
 */
export async function tokenFachLaden(
  zustand: () => Promise<{ k?: string; stellen: readonly string[] } | null>,
  stand: (k: string) => Promise<QuantenWErgebnis>,
): Promise<TokenFach> {
  let z: { k?: string; stellen: readonly string[] } | null;
  try {
    z = await zustand();
  } catch {
    return { art: 'unlesbar' };
  }
  if (!z) return { art: 'leer' };
  if (!z.k) return { art: 'bestellt' };
  let e: QuantenWErgebnis;
  try {
    e = await stand(z.k);
  } catch {
    e = { ok: false, grund: 'netz' };
  }
  return { art: 'token', k: z.k, wert: tokenWert(e, z.k, z.stellen) };
}

/**
 * Der Teil des Tokens am Kontostand (gesamt): undefined ohne angenommenen
 * Token ('leer', 'bestellt'; das Fach zaehlt nicht), null solange er nicht
 * gelesen oder sein Wert unbekannt ist -- dann gibt es keine Summe.
 */
export function tokenTeil(f: TokenFach): number | null | undefined {
  if (f.art === 'leer' || f.art === 'bestellt') return undefined;
  return f.art === 'token' ? f.wert : null;
}

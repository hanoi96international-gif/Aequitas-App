// Quantengeld QK3/QA2: wie viele Token fuer Zahlungen das Geraet bereithaelt, und wie
// gross. Ein Token zahlt genau einmal, und sein Rest kommt gleich als Guthaben zurueck;
// ein neuer dauert, bis die Validatoren gemessen haben. Drei verschieden grosse
// (ANTEILE) reichen darum fuer mehrere Zahlungen nacheinander und fuer Betraege bis zur
// Haelfte des Geldes.
//
// WARUM NICHT ALLES: y und x liegen nur in diesem Geraet. Geht es verloren, kommt der
// Wert der Token von allein zurueck, aber erst am Ende ihrer Laufzeit. Etwa ein Drittel
// bleibt deshalb Guthaben.
//
// Nachgefuellt wird nur, wenn die Person den Vorrat fuer diese Wallet eingeschaltet hat.
import { QuantenSFehler } from './quantenS';
import { DECKUNG_MIN } from './quantenSAusgeber';
import type { Umgebung } from './quantenSInhaberin';
import { holeZahlungAb } from './quantenSPraeparator';
import { ausstehend, bestandLesen, gebucht, offene, platzFrei, tokenBeginnen, type ZahlToken } from './quantenSZahlBestand';
import type { ZahlungWege } from './quantenSZahlung';

export type VorratWege = Pick<ZahlungWege, 'wallet' | 'kontostand' | 'istMensch' | 'validatoren'>;

/** Je Token ein Teil des ganzen Geldes: 1/32, 1/8 und 1/2. Der kleinste zuerst, er wird am oeftesten gebraucht. */
const ANTEILE = [32, 8, 2] as const;
/** Betraege in ganzen AEQ */
const AEQ = 1_000_000;
/** Ein Token, der frueher ablaeuft, zaehlt nicht mehr zum Vorrat: ein Tag und die Zeit, die passendeToken verlangt. */
export const VORRAT_REST = 2 * 3600 + 86400;

const SCHALTER = 'aequitas.quantenS.vorrat';

/**
 * Was als Naechstes fehlt (Mikro-AEQ), oder null. guthaben: was die Kette fuer die Wallet
 * nennt; liste: ihre Token. Ein Teil gilt als da, solange sein Token zwischen der Haelfte
 * und dem Doppelten liegt: So zieht nicht jede kleine Zahlung einen neuen nach sich.
 */
export function vorratFehlt(guthaben: number, liste: ZahlToken[], jetzt: number): number | null {
  const unterwegs = offene(liste);
  const bereit = liste.filter((z) => z.stand === 'bereit');
  const wert = (l: ZahlToken[]): number => l.reduce((s, z) => s + z.deckung, 0);
  // Was unterwegs ist, steht noch im Guthaben, bis die Ausgabe gebucht ist oder in keinen Block mehr kommt.
  const frei = guthaben - wert(unterwegs.filter((z) => ausstehend(z, jetzt)));
  const gesamt = guthaben + wert(bereit) + wert(unterwegs.filter(gebucht));
  const zaehlt = [...unterwegs, ...bereit.filter((z) => z.laeuftAb! > jetzt + VORRAT_REST)];
  for (const teil of ANTEILE) {
    const ziel = Math.floor(gesamt / teil / AEQ) * AEQ;
    if (ziel < DECKUNG_MIN || ziel > frei) continue;
    if (!zaehlt.some((z) => 2 * z.deckung > ziel && z.deckung <= 2 * ziel)) return ziel;
  }
  return null;
}

/** Ist der Vorrat fuer diese Wallet eingeschaltet? */
export async function vorratAn(u: Pick<Umgebung, 'ablage'>, wallet: string): Promise<boolean> {
  return (await u.ablage?.lesen(SCHALTER)) === wallet.toLowerCase();
}

/** Schaltet ihn fuer diese Wallet ein oder aus. Token, die es schon gibt, bleiben und zahlen weiter. */
export async function vorratSchalten(u: Pick<Umgebung, 'ablage'>, wallet: string, an: boolean): Promise<void> {
  if (!u.ablage) throw new QuantenSFehler('keine Ablage auf diesem Geraet', 'geraet');
  if (an) await u.ablage.schreiben(SCHALTER, wallet.toLowerCase(), false);
  else await u.ablage.loeschen(SCHALTER);
}

/** Beginnt hoechstens einen fehlenden Token; true, wenn einer dazukam. Vor dem Stichtag der Kette, ohne den Schalter und ohne freien Platz bei den Validatoren tut es nichts. */
export async function vorratNachfuellen(u: Umgebung, w: VorratWege, wallet: string): Promise<boolean> {
  if (!(await vorratAn(u, wallet)) || !(await platzFrei(u))) return false;
  const ab = await holeZahlungAb(u.fetchFn, u.apiBasis);
  const jetzt = Math.floor(u.jetzt() / 1000);
  if (ab === null || jetzt < ab) return false;
  const guthaben = await w.kontostand(wallet);
  if (!Number.isSafeInteger(guthaben)) throw new QuantenSFehler('Guthaben der Wallet unlesbar', 'antwort');
  const deckung = vorratFehlt(guthaben, (await bestandLesen(u)).filter((z) => z.ausgeber === wallet.toLowerCase()), jetzt);
  if (deckung === null) return false;
  await tokenBeginnen(u, w, { ausgeber: wallet, deckung, validatoren: await w.validatoren() });
  return true;
}

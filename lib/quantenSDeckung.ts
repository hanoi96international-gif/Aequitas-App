// Quantengeld Weg A (QA3a, Teil 2): Womit bezahlt die App einen Token, den sie
// selbst ausgibt (lib/quantenSDienstAusgabe.ts)? Die Kette nimmt zweimal etwas
// vom Konto der Menschen-Wallet:
//   - bei der Ausgabe die Deckung, also den Wert des Tokens;
//   - beim Binden vor dem Bezahlen ein Pfand, Deckung plus 10 %
//     (Aequitas x/humanity/keeper/quanten_s_inhaberin_pfand.go). Ab 7 Tagen
//     nach dem Ende des Tokens laesst es sich zurueckholen, mit einer eigenen
//     Transaktion (ipfandZurueck in lib/quantenSInhaberin.ts); von allein kommt
//     es nicht.
// Ohne das Pfand laesst sich ein ausgegebener Token nicht verwenden. Darum
// zaehlt hier immer beides zusammen (bedarfFuer), und zwar vor der Ausgabe.
// Dazu kommt eine kleine Reserve (zielFuer): Die Kette nimmt jeden Tag eine
// Umlaufabgabe vom Guthaben (0,5 % im Monat), und zwischen Plan und Binden kann
// eine Tagesrunde liegen. Liegt auf der Wallet zu wenig, kommt der Fehlbetrag
// aus ihrem Tresor, mit einer gewoehnlichen Ueberweisung (lib/tresor.ts).
// Die Reserve ist eine Zugabe, keine Bedingung: Reichen Wallet und Tresor nur
// fuer den Bedarf, plant es ohne sie. Und sie traegt nicht beliebig lange: Vor
// der Ausgabe deckt sie etwa sechs Tagesrunden, fuer das Pfand allein etwa elf.
// Wer spaeter bindet, muss das Guthaben vorher neu pruefen; reicht es dann nicht
// mehr fuer das Pfand, plant pfandPlanen das Nachfuellen.
//
// Hier steht nur Lesen und Rechnen, nichts wird gesendet:
//   deckungPlanen    liest beide Guthaben frisch und sagt, wie viel aus dem
//                    Tresor kommen muss, samt Gebuehr. Die Seite zeigt das der
//                    Person, bevor sie freigibt.
//   pfandPlanen      dasselbe fuer einen Token, der schon ausgegeben ist: nur
//                    noch das Pfand, denn die Deckung hat die Kette schon.
//   deckungAbwarten  wartet, bis das Guthaben auf der Wallet reicht.
//
// Senden tut die Seite mit useTresorSenden (hooks/use-tresor-senden.ts); dort
// liegt der Schutz vor doppeltem Zahlen. Zusaetzlich gilt: Vor jedem neuen
// Versuch plant die Seite neu. Ist ein Senden mit unklarem Ausgang doch
// gebucht, reicht das Guthaben dann, und der Plan verlangt nichts mehr.
//
// Fail-closed: Ist ein Guthaben oder die Auskunft zur Gebuehr nicht lesbar oder
// kommt binnen AUSKUNFT_FRIST_MS keine Antwort, gibt es keinen Plan. Reicht
// beides zusammen nicht, ebenso.
//
// Grenze: Meldet der Knoten die Wallet zu niedrig, verlangt der Plan eine
// Ueberweisung aus dem Tresor, die es nicht braucht. Das Geld bleibt bei der
// Person, verlaesst aber die quantensichere Adresse.
import { QuantenSFehler, type QuantenSArt } from './quantenS';
import { DECKUNG_MIN } from './quantenSAusgeber';
import { gebuehrFuer, type WirtschaftKonto } from './ueberweisung';

const MIKRO = 1_000_000;
/** Ein Mikro-AEQ in der kleinsten Einheit der Ueberweisung (10^18 je AEQ). */
const WEI_JE_MIKRO = 10n ** 12n;
const ADRESSE = /^0x[0-9a-f]{40}$/;
/** So oft fragt deckungAbwarten hoechstens nach, und so lange liegt dazwischen. */
export const ABWARTEN_VERSUCHE = 20;
export const ABWARTEN_MS = 3_000;
/** So lange wartet jede Auskunft (Guthaben, Gebuehr, Adresse des Tresors) hoechstens. */
export const AUSKUNFT_FRIST_MS = 15_000;
/** Reserve: ein Tausendstel des Bedarfs, etwa sechs Tagesrunden der Umlaufabgabe. */
const RESERVE_TEILER = 1_000;

/**
 * Warum eine Zahlung nicht beginnt oder sich nicht erneuern laesst, mit einem festen Wort, zu dem die
 * Seite einen Satz in der Sprache der Person hat (app/bezahlen.tsx).
 */
export type HindernisWas = 'guthaben' | 'selbst' | 'empfaenger' | 'absender' | 'belegt' | 'pfaender' | 'laeuftAb';
export class Hindernis extends QuantenSFehler {
  constructor(readonly was: HindernisWas, text: string, art: QuantenSArt) {
    super(text, art);
  }
}

function fehler(text: string, art: QuantenSArt): never {
  throw new QuantenSFehler(text, art);
}

/** Pfand der Inhaberin beim Binden: Deckung plus 10 %, der Aufschlag aufgerundet (quantenSIPfandFuer im Knoten). */
export function pfandFuer(deckung: number): number {
  const rest = deckung % 10; // ganze Zahlen: eine Kommazahl koennte bei grossen Betraegen danebenliegen
  return deckung + (deckung - rest) / 10 + (rest > 0 ? 1 : 0);
}

/** Was fuer einen Token auf der Wallet liegen muss: Deckung und Pfand, in Mikro-AEQ. */
export function bedarfFuer(deckung: number): number {
  return deckung + pfandFuer(deckung);
}

const mitReserve = (bedarf: number): number => bedarf + Math.ceil(bedarf / RESERVE_TEILER);

/** Bis hierher fuellt der Plan die Wallet auf: Bedarf und Reserve, in Mikro-AEQ. */
export function zielFuer(deckung: number): number {
  return mitReserve(bedarfFuer(deckung));
}

/** p, hoechstens AUSKUNFT_FRIST_MS lang; danach wirft es. */
async function mitFrist<T>(p: Promise<T>): Promise<T> {
  let uhr: ReturnType<typeof setTimeout> | undefined;
  const frist = new Promise<never>((_, wirf) => {
    uhr = setTimeout(() => wirf(new Error('Frist')), AUSKUNFT_FRIST_MS);
  });
  try {
    return await Promise.race([p, frist]);
  } finally {
    clearTimeout(uhr);
  }
}

/** Was die Deckung vom Knoten und vom Geraet braucht. */
export interface DeckungWege {
  /** Guthaben einer Adresse in AEQ, frisch vom Knoten; null = nicht lesbar */
  guthaben: (adresse: string) => Promise<number | null>;
  /** Tresor-Adresse, die die App fuer diese Wallet zeigt; null = kein Tresor */
  tresor: (wallet: string) => Promise<string | null>;
  /** Auskunft zur Gebuehr fuer den Absender (/api/wirtschaft/konto) */
  konto: (adresse: string) => Promise<WirtschaftKonto>;
}

export interface DeckungPlan {
  /** Menschen-Wallet, von der die Kette die Deckung nimmt */
  ausgeber: string;
  /** Mikro-AEQ, der Wert des Tokens */
  deckung: number;
  /** Mikro-AEQ, die die Kette von der Wallet noch nimmt: Deckung und Pfand, bei pfandPlanen nur das Pfand */
  bedarf: number;
  /** Mikro-AEQ, die nach dem Plan auf der Wallet liegen sollen: Bedarf und, wenn das Geld reicht, die Reserve */
  ziel: number;
  /** fehlt auf der Wallet und kommt aus dem Tresor; null = die Wallet reicht */
  ausTresor: null | {
    von: string;
    /** Mikro-AEQ, die auf der Wallet ankommen */
    mikro: number;
    /** derselbe Betrag fuer ausTresorSenden */
    wei: bigint;
    /** Mikro-AEQ Gebuehr obendrauf */
    gebuehr: number;
  };
}

/** Guthaben in Mikro-AEQ. Der Knoten fuehrt ganze Mikro-AEQ und nennt sie als Kommazahl. */
async function mikroVon(w: DeckungWege, adresse: string): Promise<number> {
  let g: number | null;
  try {
    g = await mitFrist(w.guthaben(adresse));
  } catch {
    g = null;
  }
  if (g === null) fehler('Guthaben nicht lesbar', 'netz');
  const m = Math.round(g * MIKRO);
  if (!Number.isSafeInteger(m) || m < 0) fehler('Guthaben: Antwort passt nicht', 'antwort');
  return m;
}

/** Der Kontostand fuer AusgabeWege.kontostand (lib/quantenSDienstAusgabe.ts). */
export function kontostandAus(w: DeckungWege): (adresse: string) => Promise<number> {
  return (adresse) => mikroVon(w, adresse.trim().toLowerCase());
}

/**
 * Reicht das Guthaben der Wallet fuer Deckung, Pfand und Reserve, und wenn
 * nicht, wie viel muss aus ihrem Tresor kommen? Gibt der Tresor die Reserve nicht
 * her oder ist er nicht lesbar, plant es ohne sie. Wirft, wenn beides zusammen nicht fuer Deckung und
 * Pfand reicht.
 */
export function deckungPlanen(w: DeckungWege, wallet: string, deckung: number): Promise<DeckungPlan> {
  return planen(w, wallet, deckung, bedarfFuer);
}

/**
 * Wie deckungPlanen, aber fuer einen Token, der schon ausgegeben und noch nicht
 * gebunden ist: Die Wallet braucht nur noch das Pfand. Zwischen Ausgabe und
 * Binden kann das Guthaben gesunken sein (Umlaufabgabe, eine andere Zahlung).
 */
export function pfandPlanen(w: DeckungWege, wallet: string, deckung: number): Promise<DeckungPlan> {
  return planen(w, wallet, deckung, pfandFuer);
}

async function planen(w: DeckungWege, wallet: string, deckung: number, bedarfVon: (deckung: number) => number): Promise<DeckungPlan> {
  const ausgeber = wallet.trim().toLowerCase();
  if (!ADRESSE.test(ausgeber)) fehler('Wallet: Adresse', 'eingabe');
  if (!Number.isSafeInteger(deckung) || deckung < DECKUNG_MIN) fehler(`Deckung mindestens ${DECKUNG_MIN} Mikro-AEQ`, 'eingabe');
  const bedarf = bedarfVon(deckung);
  const ziel = mitReserve(bedarf);
  if (!Number.isSafeInteger(ziel)) fehler('Deckung zu gross', 'eingabe');
  const da = await mikroVon(w, ausgeber);
  const ohneTresor: DeckungPlan = { ausgeber, deckung, bedarf, ziel: Math.min(ziel, da), ausTresor: null };
  if (da >= ziel) return ohneTresor;
  // Fehlt nur die Reserve, haelt der Tresor den Plan nicht auf: keiner da, zu leer oder nicht lesbar.
  if (da >= bedarf) return ausTresorBis(w, ohneTresor, da, [ziel]).catch(() => ohneTresor);
  return ausTresorBis(w, ohneTresor, da, [ziel, bedarf]);
}

/** Der Plan, der die Wallet aus ihrem Tresor bis zum ersten der `ziele` auffuellt, das er samt Gebuehr hergibt. Wirft, wenn er keines hergibt. */
async function ausTresorBis(w: DeckungWege, plan: DeckungPlan, da: number, ziele: number[]): Promise<DeckungPlan> {
  let roh: string | null;
  try {
    roh = await mitFrist(w.tresor(plan.ausgeber));
  } catch {
    fehler('Tresor nicht lesbar', 'geraet');
  }
  if (roh === null) throw new Hindernis('guthaben', 'Guthaben der Wallet reicht nicht', 'kette');
  const von = roh.trim().toLowerCase();
  if (!ADRESSE.test(von) || von === plan.ausgeber) fehler('Tresor: Adresse', 'geraet');
  const imTresor = await mikroVon(w, von);
  let konto: WirtschaftKonto;
  try {
    konto = await mitFrist(w.konto(von));
  } catch {
    fehler('Gebuehr nicht lesbar', 'netz');
  }
  for (const bis of ziele) {
    const mikro = bis - da;
    const gebuehr = Math.round(gebuehrFuer(mikro / MIKRO, konto) * MIKRO);
    if (!Number.isSafeInteger(gebuehr) || gebuehr < 0) fehler('Gebuehr: Antwort passt nicht', 'antwort');
    if (mikro + gebuehr <= imTresor) return { ...plan, ziel: bis, ausTresor: { von, mikro, wei: BigInt(mikro) * WEI_JE_MIKRO, gebuehr } };
  }
  throw new Hindernis('guthaben', 'Guthaben von Wallet und Tresor reicht zusammen nicht', 'kette');
}

/**
 * Wartet, bis das Guthaben der Wallet fuer den Bedarf des Plans reicht (nach dem
 * Senden aus dem Tresor). Die Reserve zaehlt nicht mit: Nimmt eine Tagesrunde der
 * Umlaufabgabe dazwischen etwas weg, reicht es trotzdem. true = es reicht. false =
 * nach ABWARTEN_VERSUCHE noch nicht; dann neu planen, nie einfach noch einmal
 * senden. Ein Lesefehler zaehlt als Versuch und ist kein Nein. Jeder Versuch
 * wartet hoechstens AUSKUNFT_FRIST_MS.
 */
export async function deckungAbwarten(w: DeckungWege, plan: DeckungPlan, warten: (ms: number) => Promise<void>): Promise<boolean> {
  for (let i = 0; i < ABWARTEN_VERSUCHE; i++) {
    if (i > 0) await warten(ABWARTEN_MS);
    const da = await mikroVon(w, plan.ausgeber).catch(() => 0);
    if (da >= plan.bedarf) return true;
  }
  return false;
}

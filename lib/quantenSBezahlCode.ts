// Quantengeld: der Code einer empfangenden Person, als QR-Code oder Text (QA3c).
//
//   aequitas-zahlung:1:<Adresse>:<Schluessel>[:<Betrag>]
//
// Wer bezahlt, braucht Adresse und oeffentlichen Schluessel der empfangenden Wallet:
// Der Token nennt sie als Annahmestelle, und der Briefkasten verschluesselt an den
// Schluessel (lib/quantenSZahlung.ts). Der Schluessel steht komprimiert da (66
// Zeichen). Beide muessen zusammenpassen; ein verstuemmelter Code faellt damit auf.
// Der Betrag (Mikro-AEQ, ganze Zahl) ist nur ein Vorschlag fuer die Seite: Was
// bezahlt wird, bestaetigt die Person.
//
// Ein eigenes Format statt eines EIP-681-Links ("ethereum:"): Eine andere Wallet
// zahlte an so einen Link mit einer gewoehnlichen Ueberweisung.
//
// Hier steht auch der eigene Schluessel. Ihn aus dem privaten abzuleiten, brauchte
// jedes Mal die entsperrte Wallet; darum merkt die App ihn sich (Ablage, nicht
// geheim) und prueft ihn beim Lesen an der Adresse.
import { ethers } from 'ethers';
import type { Locale } from './i18n/languages';
import { pubVon } from './quantenS';
import { DECKUNG_MIN, schluesselAus } from './quantenSAusgeber';
import { stelleSchluesselPruefen, type Speicher, type Stelle } from './quantenSInhaberin';
import type { WalletSchluessel } from './quantenSPraepAblauf';

/** Laenger ist kein Code; geprueft vor allem anderen. */
export const CODE_MAX = 200;
export const EIGENER_SCHLUESSEL = 'aequitas.quantenS.empfang.schluessel';
const FORM = /^aequitas-zahlung:1:(0x[0-9a-f]{40}):(0[23][0-9a-f]{64})(?::([1-9][0-9]{0,15}))?$/;

export interface BezahlCode {
  an: Stelle;
  /** Mikro-AEQ */
  betrag?: number;
}

const betragGut = (m: number): boolean => Number.isSafeInteger(m) && m >= DECKUNG_MIN;

export function codeText({ an, betrag }: BezahlCode): string {
  const { adresse, schluessel } = stelleSchluesselPruefen(an);
  if (betrag !== undefined && !betragGut(betrag)) throw new Error('Betrag');
  const kurz = ethers.SigningKey.computePublicKey('0x' + schluessel, true).slice(2);
  return `aequitas-zahlung:1:${adresse}:${kurz}${betrag === undefined ? '' : `:${betrag}`}`;
}

/** null: kein (gueltiger) Code. Ein Code mit unbrauchbarem Betrag gilt ganz nicht. */
export function codeLesen(roh: unknown): BezahlCode | null {
  if (typeof roh !== 'string' || roh.length > CODE_MAX) return null;
  const m = FORM.exec(roh.trim());
  if (!m) return null;
  const betrag = m[3] === undefined ? undefined : Number(m[3]);
  if (betrag !== undefined && !betragGut(betrag)) return null;
  try {
    const an = stelleSchluesselPruefen({ adresse: m[1], schluessel: ethers.SigningKey.computePublicKey('0x' + m[2], false) });
    return betrag === undefined ? { an } : { an, betrag };
  } catch {
    return null; // kein Punkt der Kurve, oder er gehoert nicht zur Adresse
  }
}

/** Arabische, persische und Devanagari-Ziffern, wie Tastaturen sie liefern, und das arabische Dezimalzeichen. */
function lateinisch(text: string): string {
  const ziffer = (z: string) => {
    const c = z.charCodeAt(0);
    return String(c - (c >= 0x966 ? 0x966 : c >= 0x6f0 ? 0x6f0 : 0x660));
  };
  return text.replace(/[\u0660-\u0669\u06f0-\u06f9\u0966-\u096f]/g, ziffer).replace(/\u066b/g, '.');
}

/**
 * Ein eingetippter Betrag in AEQ als Mikro-AEQ, ohne Rundung; null: keiner, zu
 * klein, zu gross oder zu genau. Punkt und Komma trennen beide die Nachkommastellen,
 * nie Tausender: „1.234“ ist in jeder Sprache etwas mehr als ein AEQ. Eine Seite zeigt
 * darum den gelesenen Betrag mit aeqGenau.
 */
export function betragLesen(text: string): number | null {
  const m = /^([0-9]{1,9})(?:[.,]([0-9]{1,6}))?$/.exec(lateinisch(text.trim()));
  const mikro = m ? Number(m[1]) * 1_000_000 + Number((m[2] ?? '').padEnd(6, '0')) : 0;
  return betragGut(mikro) ? mikro : null;
}

const KOMMA: ReadonlySet<Locale> = new Set<Locale>(['de', 'es', 'fr', 'id', 'it', 'pt', 'ru', 'tr']);

/**
 * Mikro-AEQ genau (aeqText in lib/quantenW.ts rundet), mit dem Dezimalzeichen der
 * Sprache und ohne Tausenderzeichen. Nullen am Ende fallen weg, aber es stehen nie genau
 * drei Nachkommastellen da: „1,234“ hiesse in manchen Regionen tausend, „1,2340“ nirgends.
 */
export function aeqGenau(mikro: number, sprache: Locale): string {
  const rest = String(mikro % 1_000_000).padStart(6, '0').replace(/0+$/, '').replace(/^...$/, '$&0');
  return `${Math.floor(mikro / 1_000_000)}${rest && `${KOMMA.has(sprache) ? ',' : '.'}${rest}`} AEQ`;
}

/** Die eigene Wallet als empfangende Stelle, wenn die App ihren Schluessel schon kennt; sonst null. Fragt nie. */
export async function eigeneStelle(ablage: Speicher, wallet: string): Promise<Stelle | null> {
  const schluessel = await ablage.lesen(EIGENER_SCHLUESSEL);
  try {
    return schluessel === null ? null : stelleSchluesselPruefen({ adresse: wallet, schluessel });
  } catch {
    return null; // beschaedigt, oder von einer anderen Wallet
  }
}

/** Dieselbe Stelle aus der entsperrten Wallet; merkt sich den Schluessel. */
export async function eigeneStelleMerken(ablage: Speicher, wallet: string, w: WalletSchluessel): Promise<Stelle> {
  const schluessel = pubVon(schluesselAus((await w.entsperren()).privateKey));
  const stelle = stelleSchluesselPruefen({ adresse: wallet, schluessel });
  await ablage.schreiben(EIGENER_SCHLUESSEL, schluessel, false);
  return stelle;
}

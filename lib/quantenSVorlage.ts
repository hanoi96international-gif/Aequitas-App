// Quantengeld QK3: Zahlen mit einem Token fuer Zahlungen, reine Bausteine ohne
// Netz und ohne Speicher (aequitas forschung/quantengeld/UMSTELLUNG.md 3.4).
//
// Zeichen fuer Zeichen wie der Knoten (aequitas x/humanity/keeper/
// quanten_s_zahlung.go, quanten_s_zahlung_buchen.go), geprueft gegen dessen
// Pruefvektor (lib/__tests__/vektoren/quanten_s_zahlung_vektor.json):
//
//  - zahlungK: K gehoert der Wallet, die ausgibt: Kennung und Hash aus Wallet und
//    Zufall. Den Zufall nennt erst die Ausgabe (k_zufall).
//  - vorlageBinden, vorlageNachricht: Die Inhaberin unterschreibt Empfaenger,
//    Betrag, Adresse des Wechselgelds, Beginn und eine Bindung ueber ihre Basen y
//    und Ergebnisse x. y, x und das Salz nennt sie dabei nicht.
//  - vorlegenAngaben, offenlegungKoerper: was in die Kette und danach zu den
//    Validatoren geht. Die Offenlegung darf erst hinaus, wenn die Vorlage
//    endgueltig ist (zahlungStandLesen, eigeneVorlage).
//  - messungUrteil: rechnet nach, ob eine Zahlung mit diesen Werten besteht.
//
// Nichts hier haelt einen Schluessel, y, x oder das Salz fest.
import { ethers } from 'ethers';
import { bestuende, CHAIN_ID, merkleWurzel, QuantenSFehler, toleranzBekannt, unterschreiben, unterschriftVon, type QuantenSArt } from './quantenS';
import { zerlegen } from './quantenSPraeparieren';
import { pruefsumme } from './quantenSStelle';

const DOM = 'aequitas-quanten-s-zahlung-v1';
const DOM_K = 'aequitas-quanten-s-zahlung-k-v1';
/** quantenSZahlungKVorn: So beginnt K eines Tokens fuer Zahlungen und keines anderen. */
export const ZAHLUNG_K_VORN = '7a61686c';
/** quantenSZahlungStellen: so viele Stellen hat ein solcher Token hoechstens. */
export const ZAHLUNG_N_MAX = 1760;
/** quantenSWertZeichen: Hex-Zeichen je Wert der Validatoren; ein Wert hat hoechstens 126 Bit. */
const WERT_ZEICHEN = 32;
const WERT_GRENZE = 1n << 126n;

const HEX64 = /^[0-9a-f]{64}$/;
const ADRESSE = /^0x[0-9a-f]{40}$/;
// istSystemAdresse: An diese Adressen zahlt die Kette nicht. 0x00..00 bis 0x00..ff, die
// Toepfe des Protokolls und der V7-Vertrag. Fehlt hier eine neue, lehnt erst die Kette
// die Vorlage ab; Geld geht dabei keines verloren.
const SYSTEM_VORN = /^0x0{38}/;
const SYSTEM: ReadonlySet<string> = new Set([
  '0x78c1c143e395b181f13bcb6868ff53aa86c3d2ba',
  '0xc181c3a4d09444b99089ae0f56c1e7f4c20d01eb',
  '0x4a9b8f99f0d8cff0e510fef502100571203b054a',
  '0x2273894fb781978d54e767f9fba2dcb33d93eb15',
  '0x339d4a87e569d95be1848f31a630fc514bae2205',
  '0x5b83eeed08570c5d3552d649481a60aa6fb60097',
  '0x2582a1eaec4a5c7ada70dcd9bc99032b599febf7',
  '0x052123b62991002ab41a1be8957267e74f29dd8a',
  '0x20d271028f32577fcd07b4583a8e0e4ebbdb4f78',
]);
const BITS = /^[01]+$/;

function fehler(text: string, art: QuantenSArt): never {
  throw new QuantenSFehler(text, art);
}

const sha = (text: string): string => ethers.sha256(ethers.toUtf8Bytes(text)).slice(2);

/** quantenSZahlungK: das K, das `wallet` mit diesem Zufall (32 Bytes hex) ausgeben darf. */
export function zahlungK(wallet: string, zufall: string): string {
  if (!ADRESSE.test(wallet)) fehler('K: Wallet', 'eingabe');
  if (!HEX64.test(zufall)) fehler('K: Zufall', 'geraet');
  return ZAHLUNG_K_VORN + sha(`${DOM_K}|${wallet}|${zufall}`).slice(0, 56);
}

/** Alles, was die Person freigibt, zu genau einem Token. */
export interface ZahlVorlage {
  k: string;
  an: string;
  /** Mikro-AEQ, hoechstens der Wert des Tokens. */
  betrag: number;
  /** Hierhin geht der Rest. */
  wechsel: string;
  /** Unix-Sekunden; die Kette nimmt die Vorlage von 5 Minuten davor bis eine Stunde danach an. */
  beginn: number;
}

/** Was die Inhaberin bis zur Endgueltigkeit fuer sich behaelt. */
export interface Offenlegung {
  y: string;
  x: string;
  salz: string;
}

/** Form wie quantenSVorlage.gueltig im Knoten; den Betrag begrenzt dort der Wert des Tokens. */
export function vorlagePruefen(v: ZahlVorlage): void {
  if (!HEX64.test(v.k) || !v.k.startsWith(ZAHLUNG_K_VORN)) fehler('Vorlage: K ist kein Token fuer Zahlungen', 'pruefung');
  for (const a of [v.an, v.wechsel]) {
    if (typeof a !== 'string' || !ADRESSE.test(a) || SYSTEM_VORN.test(a) || SYSTEM.has(a)) fehler('Vorlage: Adresse', 'eingabe');
  }
  if (!Number.isSafeInteger(v.betrag) || v.betrag <= 0) fehler('Vorlage: Betrag', 'eingabe');
  if (!Number.isSafeInteger(v.beginn) || v.beginn <= 0) fehler('Vorlage: Beginn', 'eingabe');
}

function offenlegungPruefen(o: Offenlegung): void {
  if (!BITS.test(o.y) || !BITS.test(o.x) || o.y.length !== o.x.length || o.y.length > ZAHLUNG_N_MAX) fehler('Offenlegung: y und x', 'geraet');
  if (!HEX64.test(o.salz)) fehler('Offenlegung: Salz', 'geraet');
}

const rumpf = (v: ZahlVorlage): string => `chain:${CHAIN_ID}|${v.k}|${v.an}|${v.betrag}|${v.wechsel}|${v.beginn}`;

/** quantenSBindung: legt y und x fuer genau diese Zahlung fest. */
export function vorlageBinden(v: ZahlVorlage, o: Offenlegung): string {
  vorlagePruefen(v);
  offenlegungPruefen(o);
  return sha(`${DOM}-bindung|${rumpf(v)}|${o.salz}|${o.y}|${o.x}`);
}

/** quantenSVorlageNachricht: was die Inhaberin unterschreibt. */
export function vorlageNachricht(v: ZahlVorlage, bindung: string): string {
  vorlagePruefen(v);
  if (!HEX64.test(bindung)) fehler('Vorlage: Bindung', 'pruefung');
  return `${DOM}|${rumpf(v)}|${bindung}`;
}

/**
 * Die Angaben fuer quanten_w_s_vorlegen (zeit der Transaktion = v.beginn). Der
 * Schluessel muss der der Inhaberin sein; das sieht die App hier, nicht erst an
 * der Ablehnung der Kette. `n` ist die Zahl der Stellen des Tokens: Mit y und x anderer
 * Laenge oeffnete die Bindung nie, und der Wert laege bis zum Ende der Laufzeit fest.
 * y, x und Salz kommen nicht darin vor.
 */
export function vorlegenAngaben(schluessel: string, inhaberin: string, n: number, v: ZahlVorlage, o: Offenlegung): { k: string; an: string; betrag: number; wechsel: string; bindung: string; wallet_sig: string } {
  const bindung = vorlageBinden(v, o);
  if (o.y.length !== n) fehler('Vorlage: y und x passen nicht zu den Stellen des Tokens', 'geraet');
  const nachricht = vorlageNachricht(v, bindung);
  const sig = unterschreiben(schluessel, nachricht);
  if (!unterschriftVon(nachricht, sig, inhaberin)) fehler('Vorlage: der Schluessel gehoert nicht zur Inhaberin', 'geraet');
  return { k: v.k, an: v.an, betrag: v.betrag, wechsel: v.wechsel, bindung, wallet_sig: sig };
}

/** Der Stand einer Zahlung bei einem Validator (QuantenSZahlungStand). */
export interface ZahlungStand {
  validator: string;
  /** Bindung der Vorlage auf der Kette. */
  vorlage: string;
  endgueltig: boolean;
  offengelegt: boolean;
  durchgefallen: boolean;
}

/**
 * Antwort eines Validators streng lesen. Sie muss von `validator` kommen (die
 * Adresse kennt die App aus der Ausgabe) und zu K gehoeren. Ob sie stimmt, weiss
 * die App nicht: Ein Validator kann `endgueltig` zu frueh melden.
 */
export function zahlungStandLesen(roh: unknown, K: string, validator: string): ZahlungStand {
  const o = roh as Record<string, unknown>;
  if (!o || typeof o !== 'object') fehler('Stand der Zahlung: Form', 'antwort');
  if (o.k !== K || o.validator !== validator) fehler('Stand der Zahlung: anderer Token oder Validator', 'antwort');
  const { vorlage, endgueltig, offengelegt, durchgefallen } = o;
  if (typeof vorlage !== 'string' || !HEX64.test(vorlage) || typeof endgueltig !== 'boolean' || typeof offengelegt !== 'boolean' || typeof durchgefallen !== 'boolean') {
    fehler('Stand der Zahlung: Form', 'antwort');
  }
  return { validator, vorlage: vorlage as string, endgueltig: endgueltig as boolean, offengelegt: offengelegt as boolean, durchgefallen: durchgefallen as boolean };
}

/**
 * Der Koerper der Offenlegung (POST .../validator/zahlung). Oeffnen y, x und Salz
 * die Vorlage auf der Kette nicht, gibt es ihn nicht: Dann ist es nicht die eigene
 * (gestohlener Schluessel), und mit y und x koennte jemand sie erst bezahlen.
 */
export function offenlegungKoerper(v: ZahlVorlage, o: Offenlegung, bindungAufKette: string): string {
  if (vorlageBinden(v, o) !== bindungAufKette) fehler('Offenlegung: die Vorlage auf der Kette ist nicht die eigene', 'pruefung');
  return JSON.stringify({ k: v.k, y: o.y, x: o.x, salz: o.salz });
}

/**
 * messungPruefen im Knoten: Ergeben die Werte aller Stellen die Wurzel der Ausgabe,
 * und passt x an genug Stellen? Mit falschen Werten kommt 'wurzel', das sagt nichts
 * ueber die Messung. 'durchgefallen' ist endgueltig: y, x und die Werte liegen fest.
 */
export function messungUrteil(K: string, wurzel: string, tol: number, o: Offenlegung, werte: string): 'bestanden' | 'durchgefallen' | 'wurzel' {
  offenlegungPruefen(o);
  if (!HEX64.test(K) || !HEX64.test(wurzel) || !toleranzBekannt(tol)) fehler('Messung: K, Wurzel oder Toleranz', 'pruefung');
  const n = o.y.length;
  if (typeof werte !== 'string' || werte.length !== n * WERT_ZEICHEN || !/^[0-9a-f]+$/.test(werte)) return 'wurzel';
  const blaetter: string[] = [];
  let treffer = 0;
  let falsch = 0;
  for (let i = 0; i < n; i++) {
    const w = BigInt('0x' + werte.slice(i * WERT_ZEICHEN, (i + 1) * WERT_ZEICHEN));
    if (w >= WERT_GRENZE) return 'wurzel';
    blaetter.push(pruefsumme(K, i, w));
    const [basis, bit] = zerlegen(w);
    if (String(basis) === o.y[i]) {
      treffer++;
      if (String(bit) !== o.x[i]) falsch++;
    }
  }
  if (merkleWurzel(blaetter) !== wurzel) return 'wurzel';
  return bestuende(treffer, falsch, tol) ? 'bestanden' : 'durchgefallen';
}

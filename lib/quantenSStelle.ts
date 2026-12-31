// Quantengeld Variante S: die App als ANNAHMESTELLE (aequitas
// forschung/quantengeld/DEZENTRAL.md 17, R6).
//
// Wer bei der Bestellung als Stelle genannt ist (Adresse und oeffentlicher
// Schluessel dieses Kontos), nimmt hier die Vorlage einer Inhaberin an -- den
// QR-Code aus deren App -- und loest den Token ein. Der Wert (die Deckung)
// geht dann an dieses Konto. Genau so wie quantenSAnnahmeLauf im Knoten
// (aequitas x/humanity/keeper/quanten_s_rollen.go), Schritt fuer Schritt gegen
// den Pruefvektor des Knotens getestet
// (lib/__tests__/vektoren/quanten_s_stelle_vektor.json):
//
//  1. Stand von der Kette: Token mit Stichprobe v2, gebunden und gewaehlt,
//     nicht tot, keine offene Anmeldung, Stelle b ist dieses Konto.
//  2. Die Vorlage ist von der Inhaberin AUF DER KETTE unterschrieben.
//  3. Die Blaetter von jedem Validator selbst (seine Unterschrift), zusammen
//     die Wurzel auf der Kette.
//  4. Erst nach der Finalitaet von Bindung und Wahl gibt jeder Validator die
//     Oeffnung fuer diese Stelle heraus (verschluesselt auf ihren Schluessel).
//     Jeder Wert passt zu seinem Blatt und gehoert zu dieser Stelle; Stichprobe
//     und Salze ergeben die Bindung der Ausgabe auf der Kette.
//  5. Vorab dieselbe Rechnung wie die Kette (Basis an Stelle b: d XOR b XOR c).
//  6. Anmelden (unterschrieben von diesem Konto), dann das Urteil der Kette.
//     Weicht es von der eigenen Rechnung ab: BEFUND.
//
// Fail-closed: jede Abweichung bricht ab, bevor angemeldet wird. Grenzen:
// Antworten hoechstens ABSCHNITT_MAX, Warten hoechstens WARTEN_MAX_MS je
// Schritt (das Urteil: Offenlegungsfrist der Kette plus Nachlauf).
import { ethers } from 'ethers';
import {
  CHAIN_ID,
  QuantenSFehler,
  abschnitt,
  abschnittPruefen,
  adresseVon,
  bestuende,
  eciesOeffnen,
  eciesVerschluesseln,
  kNote,
  merkleWurzel,
  mitArt,
  probeHashV2,
  pubVon,
  unterschreiben,
  unterschriftVon,
  kanonisch,
  vorlageText,
  type KettenStand,
  type QuantenSArt,
} from './quantenS';
import {
  ABSCHNITT_MAX,
  STELLE_SCHLUESSEL,
  WARTEN_MAX_MS,
  abschnittHolen,
  apiPruefen,
  beendetAbweisen,
  einreichen,
  holeJson,
  stand,
  type Umgebung,
  type ValidatorAngabe,
  type Vorlage,
  SCHLUESSEL_WEG,
} from './quantenSInhaberin';

const DOM_POS = 'aequitas-quanten-w-pos-v1|chain:1926|';
const DOM_OEFFNUNG = 'aequitas-quanten-s-oeffnung-v1';
const DOM_ANTEIL_OEFFNUNG = 'aequitas-quanten-s-anteil-oeffnung-v1';
const DOM_PROBE_TEIL = 'aequitas-quanten-s-probe-teil-v1|';
const DOM_ANMELDEN = 'aequitas-quanten-s-anmelden-v1';
const SALZ_BITS = 124; // quantenWSalzBits
const FEHL_MAX = 3; // quantenWFehlMax
const FRIST_OFFEN_MS = 1800_000; // quantenWFristOffen
const NACHLAUF_MS = 3 * 60_000; // quantenSUrteilNachlauf
const NACHFRAGEN_MS = 2_000; // quantenSV2Nachfragen
const N_MAX = 16384;
const P = (1n << 127n) - 1n; // quantenWP, Koerper der Anteile
const PAKET_MAX = 2 * (N_MAX * 44 + 4096); // quantenSAnteilOeffnungHoechstens
const VERSUCHE_MAX = 64; // quantenSAnteilOeffnungVersuche

const HEX64 = /^[0-9a-f]{64}$/;
const ADRESSE = /^0x[0-9a-f]{40}$/;
/** Hoechstens so viele Gelosten in einer Vorlage (quantenSLosVMax). */
const V_MAX_STELLE = 16;

function fehler(text: string, art: QuantenSArt): never {
  throw new QuantenSFehler(text, art);
}

const utf8 = (s: string) => ethers.toUtf8Bytes(s);
const sha256Hex = (...t: Uint8Array[]) => ethers.sha256(ethers.concat(t)).slice(2);

// ------------------------------------------------------------ Rechnung (wie der Knoten)

/** quantenWPruefsumme: Blatt zu Stelle i und Wert w (16 Byte, big-endian). */
export function pruefsumme(K: string, i: number, w: bigint): string {
  if (w < 0n || w >= 1n << 128n) fehler('Wert', 'eingabe');
  const vb = ethers.getBytes(ethers.toBeHex(w, 16));
  return sha256Hex(utf8(DOM_POS), utf8(K), utf8('|'), utf8(String(i)), utf8('|'), vb);
}

/** quantenSProbeTeilHash: Teil der Stichprobe von Stelle b im Abschnitt j. */
export function probeTeilHash(K: string, b: number, j: number, salzHex: string, stellen: number[]): string {
  if (!HEX64.test(salzHex)) fehler('Salz', 'eingabe');
  const s = [...stellen].sort((a, c) => a - c);
  return sha256Hex(
    utf8(DOM_PROBE_TEIL), utf8(K), utf8('|'), utf8(String(b)), utf8('|'), utf8(String(j)), utf8('|'),
    ethers.getBytes('0x' + salzHex), utf8('|'), utf8(s.join(',')),
  );
}

/**
 * quantenSProbeV2Pruefen: aus Stichprobe und Salzen die Bindung (hex). Ein
 * Formfehler hat die Art eingabe, auch in annehmenAlsStelle, wo beide von den
 * Validatoren kommen; dort sind Salze, Stellen und ihre Zahl vorher geprueft
 * (oeffnungLesen, anteilPaketLesen, oeffnungLaden).
 */
export function probeV2Pruefen(K: string, b: number, n: number, v: number, probe: number[], salze: string[]): string {
  if (b !== 0 && b !== 1) fehler('Stichprobe v2: Stelle', 'eingabe');
  if (v < 1 || n < v || n > N_MAX || salze.length !== v) fehler('Stichprobe v2: ein Salz je Abschnitt', 'eingabe');
  const s = [...probe].sort((a, c) => a - c);
  s.forEach((p, i) => {
    if (!Number.isInteger(p) || p < 0 || p >= n || (i > 0 && s[i - 1] === p)) fehler('Stichprobe v2: Stelle doppelt oder ausserhalb', 'eingabe');
  });
  const teile: string[] = [];
  let k = 0;
  for (let j = 1; j <= v; j++) {
    const a = abschnitt(n, v, j);
    if (!a) fehler('Stichprobe v2: Abschnitte', 'eingabe');
    const start = k;
    while (k < s.length && s[k] < a.bis) k++;
    if (start < k && s[start] < a.von) fehler('Stichprobe v2: Abschnitte', 'eingabe');
    teile.push(probeTeilHash(K, b, j, salze[j - 1], s.slice(start, k)));
  }
  return mitArt('eingabe', () => probeHashV2(K, b, teile));
}

/** quantenWSAnmeldenNachricht: was die Stelle zur Anmeldung unterschreibt. */
export function anmeldenNachricht(wallet: string, K: string, b: string, xBits: string, probe: number[], fehl: number): string {
  return `${DOM_ANMELDEN}|chain:${CHAIN_ID}|${wallet.toLowerCase()}|${K}|${b}|${sha256Hex(utf8(xBits))}|${sha256Hex(utf8(probe.join(',')))}|${fehl}`;
}

/**
 * quantenSOeffnungLesen (v2): die Werte des Abschnitts x fuer Stelle b und das
 * Salz. Die Meldungen sind feste Texte: Feldnamen und Werte waehlt der
 * Validator, und die Meldung erreicht die Seite.
 */
export function oeffnungLesen(schluesselHex: string, chiffratHex: string, K: string, b: number, x: number, von: number, bis: number): { werte: Map<number, bigint>; salz: string } {
  if (chiffratHex.length === 0 || chiffratHex.length > ABSCHNITT_MAX) fehler('Oeffnung: Form', 'antwort');
  const roh = mitArt('antwort', () => eciesOeffnen(schluesselHex, chiffratHex));
  let inhalt: any;
  try {
    inhalt = JSON.parse(ethers.toUtf8String(roh));
  } catch {
    fehler('Oeffnung: kein JSON', 'antwort');
  }
  // Streng wie im Knoten (DisallowUnknownFields); v2 verlangt das Salz.
  if (!inhalt || typeof inhalt !== 'object' || Array.isArray(inhalt) || Object.keys(inhalt).sort().join(',') !== 'b,bis,dom,k,salz,von,werte,x') {
    fehler('Oeffnung: Felder', 'antwort');
  }
  if (inhalt.dom !== DOM_OEFFNUNG || inhalt.k !== K || inhalt.b !== b || inhalt.x !== x || inhalt.von !== von || inhalt.bis !== bis) fehler('Oeffnung: passt nicht', 'pruefung');
  if (typeof inhalt.salz !== 'string' || !HEX64.test(inhalt.salz)) fehler('Oeffnung: Salz', 'antwort');
  if (!inhalt.werte || typeof inhalt.werte !== 'object' || Array.isArray(inhalt.werte)) fehler('Oeffnung: Werte', 'antwort');
  const werte = new Map<number, bigint>();
  for (const [si, wh] of Object.entries(inhalt.werte)) {
    const i = Number(si);
    if (!/^(0|[1-9][0-9]*)$/.test(si) || i < von || i >= bis || typeof wh !== 'string' || !/^[0-9a-f]{1,33}$/.test(wh)) fehler('Oeffnung: Stelle oder Wert', 'antwort');
    werte.set(i, BigInt('0x' + wh));
  }
  return { werte, salz: inhalt.salz };
}

// ------------------------------------------------------------ Gruende mehrerer Validatoren

/**
 * Die Art einer Meldung, die Fehler mehrerer Validatoren zusammenfasst (Nr. 140,
 * N2 der Pruefung von #223): die erste dieser Arten, die unter den Gruenden
 * vorkommt. netz (einer antwortet gerade nicht, ein spaeterer Versuch kann
 * helfen), reihenfolge (nur Weg B: eine Antwort fehlt noch, erst sammeln),
 * eingabe (eine falsche Adresse kann die Person berichtigen), kette (HTTP 409,
 * auch vor der Finalitaet), pruefung. Jeder andere Grund und einer ohne Art
 * zaehlt als antwort. Die Art waehlt nur den Text der Seite.
 */
export function sammelArt(gruende: readonly QuantenSFehler[]): QuantenSArt {
  for (const art of ['netz', 'reihenfolge', 'eingabe', 'kette', 'pruefung'] as const) {
    if (gruende.some((g) => g.art === art)) return art;
  }
  return 'antwort';
}

/** Woran es bei Validator j (seine Nummer, ab 1) lag. */
interface Grund {
  j: number;
  fehler: QuantenSFehler;
}

/**
 * Art und Text zu mindestens einem Grund: der Text ist der erste Grund, der die
 * Art bestimmt, mit der Nummer seines Validators. So nennt die Meldung genau
 * das, wozu der Text der Seite raet.
 */
function sammelGrund(gruende: readonly Grund[]): { art: QuantenSArt; text: string } {
  const art = sammelArt(gruende.map((g) => g.fehler));
  const g = gruende.find((x) => x.fehler.art === art) ?? gruende[0];
  return { art, text: `Validator ${g.j}: ${g.fehler.message}` };
}

// ------------------------------------------------------------ Oeffnung aus t Anteilen (R9)

export interface AnteilPaket {
  j: number;
  anteile: Map<number, bigint>;
  salz: string;
}

/**
 * quantenSAnteilOeffnungLesen: das Paket, das Praeparator x dem Validator j fuer
 * diese Stelle b mitgab. Streng wie im Knoten: genau diese Felder, Stellen im
 * Abschnitt, Anteile in F_P. Die Meldungen enthalten keinen Text aus dem Paket.
 */
export function anteilPaketLesen(schluesselHex: string, chiffratHex: string, K: string, b: number, x: number, j: number, von: number, bis: number): AnteilPaket {
  if (chiffratHex.length === 0 || chiffratHex.length > PAKET_MAX || !/^[0-9a-f]+$/.test(chiffratHex)) fehler('Paket: Form oder Groesse', 'antwort');
  const roh = mitArt('antwort', () => eciesOeffnen(schluesselHex, chiffratHex));
  let inhalt: any;
  try {
    inhalt = JSON.parse(ethers.toUtf8String(roh));
  } catch {
    fehler('Paket: kein JSON', 'antwort');
  }
  if (!inhalt || typeof inhalt !== 'object' || Array.isArray(inhalt) || Object.keys(inhalt).sort().join(',') !== 'anteile,b,bis,dom,empfaenger,k,praeparator,salz,von') {
    fehler('Paket: Felder', 'antwort');
  }
  if (inhalt.dom !== DOM_ANTEIL_OEFFNUNG || inhalt.k !== K || inhalt.b !== b || inhalt.praeparator !== x || inhalt.empfaenger !== j || inhalt.von !== von || inhalt.bis !== bis) {
    fehler('Paket: passt nicht zu K, Stelle, Praeparator oder Validator', 'pruefung');
  }
  if (typeof inhalt.salz !== 'string' || !HEX64.test(inhalt.salz)) fehler('Paket: Salz', 'antwort');
  if (!inhalt.anteile || typeof inhalt.anteile !== 'object' || Array.isArray(inhalt.anteile)) fehler('Paket: Anteile', 'antwort');
  const anteile = new Map<number, bigint>();
  for (const [si, yh] of Object.entries(inhalt.anteile)) {
    const i = Number(si);
    if (!/^(0|[1-9][0-9]*)$/.test(si) || i < von || i >= bis || typeof yh !== 'string' || !/^[0-9a-f]{1,32}$/.test(yh)) fehler('Paket: Stelle oder Anteil', 'antwort');
    const y = BigInt('0x' + yh);
    if (y >= P) fehler(`Paket: Anteil an Stelle ${i}`, 'antwort');
    anteile.set(i, y);
  }
  return { j, anteile, salz: inhalt.salz };
}

const mod = (a: bigint) => ((a % P) + P) % P;

function hoch(b: bigint, e: bigint): bigint {
  let r = 1n;
  b = mod(b);
  while (e > 0n) {
    if (e & 1n) r = (r * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return r;
}

/** quantenWZusammensetzen: Lagrange an der Stelle 0 ueber F_P. */
export function zusammensetzen(anteile: { x: number; y: bigint }[]): bigint {
  let s = 0n;
  for (let i = 0; i < anteile.length; i++) {
    let z = 1n, n = 1n;
    for (let k = 0; k < anteile.length; k++) {
      if (i === k) continue;
      z = mod(z * BigInt(-anteile[k].x));
      n = mod(n * BigInt(anteile[i].x - anteile[k].x));
    }
    s = mod(s + anteile[i].y * z * hoch(n, P - 2n));
  }
  return s;
}

function teilmengeZusammensetzen(pakete: AnteilPaket[], auswahl: number[]): { werte: Map<number, bigint>; salz: string } {
  const erstes = pakete[auswahl[0]];
  for (const a of auswahl.slice(1)) {
    const p = pakete[a];
    if (p.salz !== erstes.salz || p.anteile.size !== erstes.anteile.size || [...erstes.anteile.keys()].some((i) => !p.anteile.has(i))) {
      fehler(`Pakete von ${erstes.j} und ${p.j} nennen andere Stellen oder ein anderes Salz`, 'pruefung');
    }
  }
  const werte = new Map<number, bigint>();
  for (const i of erstes.anteile.keys()) werte.set(i, zusammensetzen(auswahl.map((a) => ({ x: pakete[a].j, y: pakete[a].anteile.get(i)! }))));
  return { werte, salz: erstes.salz };
}

/**
 * quantenSAusAnteilenZusammensetzen: aus mindestens t Paketen die Werte; pruefen
 * wirft, wenn sie nicht stimmen. Ist ein Paket falsch, weitere Teilmengen,
 * hoechstens VERSUCHE_MAX.
 */
export function ausAnteilenZusammensetzen(pakete: AnteilPaket[], t: number, pruefen: (werte: Map<number, bigint>) => void): { werte: Map<number, bigint>; salz: string } {
  if (t < 1 || pakete.length < t) fehler(`Pakete: ${pakete.length}, verlangt ${t}`, 'netz');
  const p = [...pakete].sort((a, c) => a.j - c.j);
  for (let i = 1; i < p.length; i++) if (p[i].j === p[i - 1].j) fehler(`Pakete: Validator ${p[i].j} doppelt`, 'eingabe');
  const auswahl = Array.from({ length: t }, (_, i) => i);
  let letzter = '';
  for (let versuch = 0; versuch < VERSUCHE_MAX; versuch++) {
    try {
      const r = teilmengeZusammensetzen(p, auswahl);
      pruefen(r.werte);
      return r;
    } catch (e) {
      if (!(e instanceof QuantenSFehler)) throw e;
      letzter = e.message;
    }
    let i = t - 1;
    while (i >= 0 && auswahl[i] === p.length - t + i) i--;
    if (i < 0) break;
    auswahl[i]++;
    for (let k = i + 1; k < t; k++) auswahl[k] = auswahl[k - 1] + 1;
  }
  fehler(`keine Teilmenge von ${t} Paketen ergibt die Stichprobe: ${letzter}`, 'pruefung');
}

/**
 * quantenSAusAnteilenLaden: Praeparator x antwortet nicht -- die Pakete der
 * anderen Validatoren holen, zusammensetzen, jeden Wert gegen sein Blatt und
 * sein Stellen-Bit pruefen. Die Stichprobe als Ganzes prueft der Aufrufer.
 */
export async function ausAnteilenLaden(
  u: Umgebung, validatoren: ValidatorAngabe[], schluesselHex: string, K: string, b: number, x: number, t: number, von: number, bis: number, blaetter: string[],
): Promise<{ werte: Map<number, bigint>; salz: string }> {
  const v = validatoren.length;
  if (t < 1 || v - 1 < t) fehler(`aus Anteilen: ${v - 1} andere Validatoren, Schwelle ${t}`, 'eingabe');
  const pakete: AnteilPaket[] = [];
  const gruende: Grund[] = [];
  for (let j = 1; j <= v; j++) {
    if (j === x) continue;
    try {
      const { status, json } = await holeJson(u, `${apiPruefen(validatoren[j - 1].api)}/quanten-w/validator/anteil-oeffnung?k=${K}&x=${x}&b=${b}`, PAKET_MAX + 4096);
      if (status === 404) fehler('Paket: unter dieser Adresse kein Dienst der Validatoren (HTTP 404)', 'eingabe');
      const c = (json as { paket?: unknown } | null)?.paket;
      if (status !== 200 || typeof c !== 'string') fehler('Paket: keine Antwort', 'antwort');
      pakete.push(anteilPaketLesen(schluesselHex, c, K, b, x, j, von, bis));
    } catch (e) {
      if (!(e instanceof QuantenSFehler)) throw e;
      gruende.push({ j, fehler: e });
    }
  }
  // Gefragt sind mindestens t Validatoren; jeder ohne Paket hat einen Grund.
  if (pakete.length < t) fehler(`aus Anteilen: ${pakete.length} Pakete, verlangt ${t} (${sammelGrund(gruende).text})`, sammelGrund(gruende).art);
  const grenze = 1n << BigInt(SALZ_BITS + 2);
  return ausAnteilenZusammensetzen(pakete, t, (werte) => {
    if (werte.size === 0) fehler('aus Anteilen: keine Stelle', 'pruefung');
    for (const [i, w] of werte) {
      if (i < von || i >= bis || i >= blaetter.length || w >= grenze || pruefsumme(K, i, w) !== blaetter[i]) fehler(`aus Anteilen: Stelle ${i} passt nicht zu ihrem Blatt`, 'pruefung');
      if (Number((w >> 2n) & 1n) !== b) fehler(`aus Anteilen: Stelle ${i} gehoert zur anderen Annahmestelle`, 'pruefung');
    }
  });
}

/** Alle Blaetter von Validator j (R9: wenn einer fuer seinen Abschnitt fehlt; geprueft wird an der Wurzel). Ohne sie ein QuantenSFehler. */
async function alleBlaetterHolen(u: Umgebung, api: string, K: string, n: number): Promise<string[]> {
  const { status, json } = await holeJson(u, `${apiPruefen(api)}/quanten-w/validator/blaetter?k=${K}`, ABSCHNITT_MAX);
  if (status === 404) fehler('Blaetter: unter dieser Adresse kein Dienst der Validatoren (HTTP 404)', 'eingabe');
  const bl = (json as { blaetter?: unknown } | null)?.blaetter;
  if (status !== 200 || !Array.isArray(bl) || bl.length !== n || !bl.every((h) => typeof h === 'string' && HEX64.test(h))) fehler('Blaetter: Form', 'antwort');
  return bl as string[];
}

/**
 * quantenSUrteilLesen: das Urteil aus dem Stand nach der Vorlage. Mit dem
 * Urteil der Kette gilt nur dieses. Ohne: beim letzten Versuch offen (fehler);
 * verschwunden nach 0 oder 1 Fehlversuchen gilt als eingeloest. Tot geht dann
 * nicht, und dass der Token abgelaufen ist, nennt die Kette noch etwa acht Tage
 * als Urteil; so lange wartet hier niemand auf den Stand.
 */
export function urteilLesen(nach: KettenStand | null, fehl: number, letzter: boolean): 'eingeloest' | 'abgewiesen' | 'tot' | 'frist' {
  if (nach != null && nach.tot === true && nach.urteil != null) {
    if (nach.urteil === 'eingeloest' || nach.urteil === 'tot') return nach.urteil;
    if (nach.urteil === 'abgelaufen') fehler('der Token ist abgelaufen, bevor ein Urteil feststand; der Wert ging an die Person zurueck, die ihn ausgegeben hat', 'kette');
    fehler('Urteil der Kette unbekannt', 'antwort');
  }
  if (nach == null || nach.tot === true) {
    if (letzter) fehler('der Token ist beendet, aber die Kette nennt kein Urteil (eingeloest, tot oder abgelaufen ist offen)', 'kette');
    return 'eingeloest'; // fehl+1 < FEHL_MAX: tot ist ausgeschlossen; abgelaufen steht oben als Urteil
  }
  if (zahl(nach.fehl) === fehl + 1) return 'abgewiesen';
  if (zahl(nach.fehl) === fehl) return 'frist';
  fehler('Stand nach der Vorlage unlesbar (fehl)', 'antwort');
}

/** quantenSOeffnungLaden: jede Stelle gegen ihr Blatt, Stellen-Bit = b; Basis und Wert. */
export function oeffnungLaden(b: number, K: string, n: number, wurzel: string, blaetter: string[], oeffnung: Map<number, bigint>, kSoll: number): Map<number, [number, number]> {
  if ((b !== 0 && b !== 1) || blaetter.length !== n || n > N_MAX || mitArt('antwort', () => merkleWurzel(blaetter)) !== wurzel) fehler('Ladung: Blaetter passen nicht zur Wurzel', 'pruefung');
  if (kSoll <= 0 || oeffnung.size < kSoll) fehler(`Ladung: Stichprobe zu klein (${oeffnung.size} Stellen, verlangt ${kSoll})`, 'pruefung');
  const grenze = 1n << BigInt(SALZ_BITS + 2);
  const out = new Map<number, [number, number]>();
  for (const [i, w] of oeffnung) {
    if (i < 0 || i >= n || w < 0n || w >= grenze || pruefsumme(K, i, w) !== blaetter[i]) fehler(`Ladung: Stelle ${i} passt nicht zu ihrem Blatt`, 'pruefung');
    if (Number((w >> 2n) & 1n) !== b) fehler(`Ladung: Stelle ${i} gehoert zur anderen Annahmestelle`, 'pruefung');
    out.set(i, [Number(w & 1n), Number((w >> 1n) & 1n)]);
  }
  return out;
}

// ------------------------------------------------------------ Vorlage und Kennung

/** Die kompakte Vorlage aus dem QR-Code: genau {k, b, x, vorlage}. */
export function vorlageLesen(text: string): Vorlage {
  if (text.length > 64 * 1024) fehler('Vorlage zu gross', 'eingabe');
  let v: any;
  try {
    v = JSON.parse(text);
  } catch {
    fehler('Vorlage: kein JSON', 'eingabe');
  }
  const felder = v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v).sort().join(',') : '';
  // Weg B (B4b-4c-2f-2b): dazu die Gelosten in Losreihenfolge.
  if (felder !== 'b,k,vorlage,x' && felder !== 'b,k,validatoren,vorlage,x') fehler('Vorlage: genau k, b, x, vorlage (Weg B: und validatoren)', 'eingabe');
  if (typeof v.k !== 'string' || !HEX64.test(v.k) || (v.b !== 0 && v.b !== 1) || typeof v.x !== 'string' || !/^[01]+$/.test(v.x) || typeof v.vorlage !== 'string') {
    fehler('Vorlage: Form', 'eingabe');
  }
  if (v.validatoren === undefined) return { k: v.k, b: v.b, x: v.x, vorlage: v.vorlage };
  const val = v.validatoren;
  if (!Array.isArray(val) || val.length < 1 || val.length > V_MAX_STELLE || !val.every((a: unknown) => typeof a === 'string' && ADRESSE.test(a)) || new Set(val).size !== val.length) {
    fehler('Vorlage: Gelosten', 'eingabe');
  }
  return { k: v.k, b: v.b, x: v.x, vorlage: v.vorlage, validatoren: val as string[] };
}

/** Zugang zur Wallet der App (lib/wallet.ts) -- in Tests ersetzbar. */
export interface WalletZugang {
  vorhanden(): Promise<boolean>;
  entsperren(): Promise<{ privateKey: string }>;
}

const N_KURVE = BigInt('0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141');

/**
 * stelleSchluesselHolen: der Schluessel, mit dem dieses Geraet Annahmestelle
 * ist. Hat die App eine eigene Wallet, ist es deren Schluessel (der Wert geht
 * an dieses Konto; entsperrt per Biometrie oder Geraetesperre -- scheitert das,
 * bricht es ab, ohne auf einen anderen Schluessel auszuweichen). Ohne eigene
 * Wallet (etwa nur extern verbunden) legt die App EINMAL einen eigenen
 * Schluessel fuer die Annahmestelle an und bewahrt ihn im sicheren Speicher
 * (sicherSpeicher in lib/quantenSInhaberin.ts): ohne Biometrie-Pflicht, nur
 * auf diesem Geraet, gelesen nur nach der Geraetesperre. Scheitert die
 * Geraetesperre, wirft es und legt keinen an. Einen Schluessel aus der Zeit
 * mit Pflicht zieht das Lesen um. Hat das Geraet einen solchen schon
 * ungueltig gemacht (etwa nach einer Aenderung der Biometrie), wirft das
 * Lesen SCHLUESSEL_WEG, und es legt keinen neuen an, ausser der Aufrufer
 * verlangt es (neuAnlegen genau true, nach einer Rueckfrage bei der Person):
 * Token an den alten Schluessel sind verloren, und eine neue Kennung soll
 * die Person nicht unbemerkt weitergeben.
 */
export async function stelleSchluesselHolen(
  u: Umgebung,
  w: WalletZugang,
  optionen?: { neuAnlegen?: boolean },
): Promise<{ schluessel: string; quelle: 'konto' | 'geraet' }> {
  if (await w.vorhanden()) {
    const k = (await w.entsperren()).privateKey.replace(/^0x/, '').toLowerCase();
    if (!HEX64.test(k)) fehler('Wallet: Schluessel unlesbar', 'geraet');
    return { schluessel: k, quelle: 'konto' };
  }
  let alt: string | null;
  try {
    alt = await u.speicher.lesen(STELLE_SCHLUESSEL);
  } catch (e) {
    if (optionen?.neuAnlegen !== true || !(e instanceof Error) || e.message !== SCHLUESSEL_WEG) throw e;
    alt = null;
  }
  if (alt) {
    if (!HEX64.test(alt)) fehler('Schluessel der Annahmestelle im Geraet unlesbar', 'geraet');
    return { schluessel: alt, quelle: 'geraet' };
  }
  let schl = '';
  for (let i = 0; i < 8 && !schl; i++) {
    const k = BigInt(ethers.hexlify(u.zufall(32)));
    if (k > 0n && k < N_KURVE) schl = k.toString(16).padStart(64, '0');
  }
  if (!schl) fehler('Zufall', 'geraet');
  await u.speicher.schreiben(STELLE_SCHLUESSEL, schl, true);
  return { schluessel: schl, quelle: 'geraet' };
}

/** Wie eine Inhaberin dieses Konto als Annahmestelle eintraegt: "adresse=schluessel". */
export function stelleKennung(schluesselHex: string): string {
  return `${adresseVon(schluesselHex)}=${pubVon(schluesselHex)}`;
}

// ------------------------------------------------------------ Annehmen

export interface AnnahmeErgebnis {
  k: string;
  stelle_nummer: number;
  stelle: string;
  inhaberin: string;
  stichprobe: number;
  treffer: number;
  fehler: number;
  /** eigene Rechnung vor dem Anmelden: "besteht" oder "abgewiesen" */
  vorab: 'besteht' | 'abgewiesen';
  /** Urteil der Kette: "eingeloest", "abgewiesen" oder "frist" */
  urteil?: 'eingeloest' | 'abgewiesen' | 'tot' | 'frist';
  /** Wurzel und Proben der Ausgabe, vor dem Anmelden von der Kette gelesen (fuer den Nachweis nach dem Ende). */
  wurzel: string;
  proben: string[];
  /** P5c: der Stoff fuer einen Nachweis einer Faelschung liegt im Geraet (nachweisSichern). */
  nachweisGesichert?: boolean;
}

export type AnnahmeSchritt = 'pruefen' | 'blaetter' | 'oeffnung' | 'anmelden' | 'urteil';

const zahl = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1e6 ? v : -1);

async function standWarten(u: Umgebung, K: string, fertig: (st: KettenStand | null) => boolean, was: string, maxMs: number): Promise<KettenStand | null> {
  const ende = u.jetzt() + maxMs;
  for (;;) {
    const st = await stand(u, K);
    if (fertig(st)) return st;
    if (u.jetzt() >= ende) fehler(`${was}: nicht in ${Math.round(maxMs / 60_000)} Minuten`, 'kette');
    await u.warten(5_000);
  }
}

/**
 * Die Oeffnung eines Validators, oder der Grund, warum er sie gerade nicht gibt.
 * Vor der Finalitaet antwortet er mit HTTP 409 (Art kette); der Aufrufer fragt nach.
 * Die Meldung des Grundes enthaelt keinen Text des Validators, nur den HTTP-Status.
 */
async function oeffnungEinmal(u: Umgebung, api: string, K: string, b: number): Promise<string | QuantenSFehler> {
  try {
    const { status, json } = await holeJson(u, `${apiPruefen(api)}/quanten-w/validator/oeffnung?k=${K}&b=${b}`, ABSCHNITT_MAX);
    if (status === 404) fehler('unter dieser Adresse kein Dienst der Validatoren (HTTP 404)', 'eingabe');
    const o = (json as { oeffnung?: unknown } | null)?.oeffnung;
    if (status !== 200 || typeof o !== 'string' || !/^[0-9a-f]+$/.test(o)) fehler('Antwort ohne Oeffnung', 'antwort');
    return o;
  } catch (e) {
    if (!(e instanceof QuantenSFehler)) throw e;
    return e;
  }
}

/** Die Validatoren geben die Oeffnung noch nicht heraus (Bindung und Wahl nicht final): spaeter noch einmal. */
export class OeffnungFehltNoch extends QuantenSFehler {}

/** Eine gepruefte Vorlage, bereit zur Anmeldung. */
export interface AnnahmeBereit {
  /** ohne Urteil; `vorab` sagt, wie die Kette urteilen wird */
  erg: AnnahmeErgebnis;
  /** Fehlversuche des Tokens vor dieser Anmeldung; das Urteil liest sich gegen sie (urteilLesen) */
  fehl: number;
  /** meldet die Vorlage auf der Kette an; das Urteil faellt spaeter */
  anmelden: () => Promise<void>;
}

/**
 * Alles bis zur Anmeldung: den Stand der Kette, die Unterschrift der Inhaberin,
 * Blaetter und Oeffnung pruefen und wie die Kette rechnen. Angemeldet wird erst
 * mit `anmelden`. wartenMs: so lange wartet es hoechstens auf die Oeffnung
 * (danach OeffnungFehltNoch, wenn sie nur noch nicht heraus darf).
 * Uebrige Angaben wie bei annehmenAlsStelle.
 */
export async function annahmeVorbereiten(
  u: Umgebung,
  schluesselHex: string,
  vorlageRoh: string,
  validatoren: ValidatorAngabe[],
  fortschritt: (s: AnnahmeSchritt) => void = () => {},
  wartenMs: number = WARTEN_MAX_MS,
): Promise<AnnahmeBereit> {
  const stelle = adresseVon(schluesselHex);
  const vl = vorlageLesen(vorlageRoh);
  const K = vl.k;
  const b = vl.b;
  fortschritt('pruefen');
  const st = await stand(u, K);
  if (!st) fehler('der Token steht nicht (mehr) auf der Kette -- eingeloest, tot oder nie ausgegeben', 'kette');
  beendetAbweisen(st);
  const stellen = st.stellen;
  if (st.art !== 's' || zahl(st.probe_art) !== 2) fehler('auf der Kette kein Token mit Stichprobe v2', 'kette');
  if (st.gebunden !== true || st.gewaehlt !== true) fehler('erst nach Bindung und Wahl der Inhaberin', 'kette');
  if (st.anmeldung != null) fehler('es gibt schon eine offene Anmeldung', 'kette');
  if (!Array.isArray(stellen) || stellen.length !== 2 || stellen[b] !== stelle) fehler(`die Vorlage ist fuer Stelle ${b}, das ist nicht dieses Konto`, 'pruefung');
  const n = zahl(st.n), t = zahl(st.t), v = zahl(st.v), tol = zahl(st.tol), fehl = zahl(st.fehl);
  const kn = kNote(tol, t, v);
  if (n < 2 || n > N_MAX || v !== validatoren.length || kn === 0 || fehl < 0) fehler(`die Kette nennt n = ${n}, t = ${t}, v = ${v}, Toleranz ${tol}; angegeben ${validatoren.length} Validatoren`, 'pruefung');
  // Beim letzten Versuch endet der Token in jedem Fall (eingeloest oder tot):
  // nur anmelden, wenn die Kette das Urteil eindeutig schreibt (Stichtag,
  // quanten_w_urteil.go im Knoten).
  const letzter = fehl + 1 >= FEHL_MAX;
  if (letzter && st.urteil_eindeutig !== true) fehler('zu viele Fehlversuche, um das Urteil eindeutig zu lesen (die Kette schreibt es erst ab dem Stichtag)', 'kette');
  const inhaber = st.inhaber;
  if (typeof inhaber !== 'string' || !ADRESSE.test(inhaber)) fehler('Stand: Inhaberin', 'antwort');
  if (vl.x.length !== n) fehler(`Vorlage: x hat nicht ${n} Bits`, 'pruefung');
  if (!kanonisch(vl.vorlage) || !unterschriftVon(mitArt('eingabe', () => vorlageText(K, b, vl.x)), vl.vorlage, inhaber)) fehler('die Vorlage ist nicht von der Inhaberin auf der Kette unterschrieben', 'pruefung');
  const wurzel = st.wurzel, proben = st.proben;
  if (typeof wurzel !== 'string' || !HEX64.test(wurzel) || !Array.isArray(proben) || proben.length !== 2 || typeof proben[b] !== 'string' || !HEX64.test(proben[b])) {
    fehler('Stand: Wurzel oder Proben', 'antwort');
  }
  const dText = st.d, c = st.c;
  if (typeof dText !== 'string' || dText.length !== n || !/^[01]+$/.test(dText) || (c !== 0 && c !== 1)) fehler('Stand: Bindung oder Wahl', 'antwort');

  // Blaetter von jedem Validator selbst.
  fortschritt('blaetter');
  const adressen = validatoren.map((x) => x.adresse.trim().toLowerCase());
  if (adressen.some((a) => !ADRESSE.test(a)) || new Set(adressen).size !== adressen.length) fehler('Validatoren: Adresse', 'eingabe');
  let blaetter: string[] = new Array(n).fill('');
  const fehlend: number[] = [];
  const gruende: Grund[] = [];
  for (let x = 1; x <= v; x++) {
    let ab;
    try {
      ab = await abschnittHolen(u, validatoren[x - 1].api, K);
    } catch (e) {
      // R9: kein Abschnitt -- ein anderer Validator nennt alle Blaetter.
      if (!(e instanceof QuantenSFehler)) throw e;
      fehlend.push(x);
      gruende.push({ j: x, fehler: e });
      continue;
    }
    abschnittPruefen(ab, K, n, v, x, adressen[x - 1]);
    const a = abschnitt(n, v, x)!;
    ab.blaetter.forEach((h: string, k: number) => (blaetter[a.von + k] = h));
  }
  if (fehlend.length > 0) {
    let voll: string[] | null = null;
    for (let j = 1; j <= v && !voll; j++) {
      if (fehlend.includes(j)) continue;
      let alle: string[];
      try {
        alle = await alleBlaetterHolen(u, validatoren[j - 1].api, K, n);
      } catch (e) {
        if (!(e instanceof QuantenSFehler)) throw e;
        gruende.push({ j, fehler: e });
        continue;
      }
      const kandidat = [...blaetter];
      for (const x of fehlend) {
        const a = abschnitt(n, v, x)!;
        for (let i = a.von; i < a.bis; i++) kandidat[i] = alle[i];
      }
      if (mitArt('antwort', () => merkleWurzel(kandidat)) === wurzel) voll = kandidat;
      else gruende.push({ j, fehler: new QuantenSFehler('Blaetter ergeben nicht die Wurzel', 'pruefung') });
    }
    // Die Meldungen der Gruende (abschnittHolen, alleBlaetterHolen) enthalten keinen Text des Validators.
    if (!voll) fehler(`Validator ${fehlend.join(', ')}: kein Abschnitt, und kein anderer nannte passende Blaetter (${sammelGrund(gruende).text})`, sammelGrund(gruende).art);
    blaetter = voll;
  }
  if (mitArt('antwort', () => merkleWurzel(blaetter)) !== wurzel) fehler('die Blaetter ergeben nicht die Wurzel auf der Kette', 'pruefung');

  // Oeffnung je Validator, erst nach der Finalitaet von Bindung und Wahl.
  fortschritt('oeffnung');
  const ende = u.jetzt() + Math.min(wartenMs, WARTEN_MAX_MS);
  const oe = new Map<number, bigint>();
  const salze: string[] = [];
  for (let x = 1; x <= v; x++) {
    const a = abschnitt(n, v, x)!;
    let o: { werte: Map<number, bigint>; salz: string } | null = null;
    for (;;) {
      const ch = await oeffnungEinmal(u, validatoren[x - 1].api, K, b);
      if (typeof ch === 'string') {
        o = oeffnungLesen(schluesselHex, ch, K, b, x, a.von, a.bis);
        break;
      }
      // R9: der Praeparator gibt sie nicht -- aus t Paketen der anderen. runde
      // haelt nur die Gruende dieses Versuchs, hoechstens zwei: Was frueher
      // scheiterte, zaehlt am Ende nicht mehr.
      const runde = [ch];
      if (v - 1 >= t) {
        try {
          o = await ausAnteilenLaden(u, validatoren, schluesselHex, K, b, x, t, a.von, a.bis, blaetter);
          break;
        } catch (e) {
          if (!(e instanceof QuantenSFehler)) throw e;
          runde.push(e);
        }
      }
      // reihenfolge (nur Weg B): die Antwort fehlt im Geraet. Die gesicherten
      // Antworten aendern sich beim Warten nicht, also sofort melden.
      if (u.jetzt() >= ende || ch.art === 'reihenfolge') {
        // HTTP 409: der Validator antwortet, gibt sie aber (noch) nicht heraus.
        if (ch.art === 'kette') throw new OeffnungFehltNoch('Oeffnung: der Validator gibt sie nicht heraus (Bindung und Wahl noch nicht final?)', 'kette');
        fehler(`Oeffnung: Validator ${x} gibt sie nicht: ${runde.map((g) => g.message).join('; ')}`, sammelArt(runde));
      }
      await u.warten(NACHFRAGEN_MS);
    }
    o.werte.forEach((w, i) => oe.set(i, w));
    salze.push(o.salz);
  }
  const geladen = oeffnungLaden(b, K, n, wurzel, blaetter, oe, kn);
  const probe = [...geladen.keys()].sort((a, c2) => a - c2);
  if (probeV2Pruefen(K, b, n, v, probe, salze) !== proben[b]) fehler('Stichprobe und Salze passen nicht zur Bindung der Ausgabe', 'pruefung');

  // Vorab dieselbe Rechnung wie die Kette.
  const erg: AnnahmeErgebnis = {
    k: K, stelle_nummer: b, stelle, inhaberin: inhaber, stichprobe: probe.length, treffer: 0, fehler: 0, vorab: 'abgewiesen',
    wurzel, proben: [proben[0] as string, proben[1] as string],
  };
  for (const [i, [basis, wert]] of geladen) {
    if ((Number(dText[i]) ^ b ^ c) === basis) {
      erg.treffer++;
      if (Number(vl.x[i]) !== wert) erg.fehler++;
    }
  }
  if (bestuende(erg.treffer, erg.fehler, tol)) erg.vorab = 'besteht';

  // P5c: den Stoff fuer einen Nachweis sichern, BEVOR angemeldet wird. Loest
  // die Inhaberin denselben Token an der anderen Stelle ein, kann diese Stelle
  // damit beweisen, dass die Vorlage ihre Stichprobe bestanden hat
  // (quanten_w_s_faelschung_*). Ein Fehler hier haelt das Einloesen nicht auf:
  // es ist Beweismaterial der Stelle, keine Pruefung.
  try {
    erg.nachweisGesichert = await nachweisSichern(u, schluesselHex, {
      k: K, b: b as 0 | 1, stelle, n, x: vl.x, vorlage: vl.vorlage, probe, d: dText, c: c as 0 | 1, tol, blaetter, wurzel, vorab: erg.vorab,
      werte: probe.map((i) => oe.get(i) as bigint), salze,
    });
  } catch {
    erg.nachweisGesichert = false;
  }

  const anmelden = async (): Promise<void> => {
    const vorher = await stand(u, K);
    if (!vorher || zahl(vorher.fehl) !== fehl || vorher.anmeldung != null) fehler('vor der Anmeldung: der Token hat sich geaendert', 'kette');
    const bs = String(b);
    const sig = unterschreiben(schluesselHex, anmeldenNachricht(stelle, K, bs, vl.x, probe, fehl));
    await einreichen(u, 's_anmelden', stelle, { k: K, b: bs, x: vl.x, probe, vorlage: vl.vorlage, salze, wallet_sig: sig });
  };
  return { erg, fehl, anmelden };
}

/**
 * annehmenAlsStelle: die Vorlage (Text des QR-Codes) an dieser Stelle einloesen
 * und auf das Urteil der Kette warten.
 * schluesselHex: der Schluessel des Kontos, das bei der Bestellung als Stelle
 * genannt ist. validatoren: die Validatoren des Tokens mit ihrer API, in der
 * Reihenfolge der Abschnitte (nennt die Stelle selbst, nie die Vorlage).
 */
export async function annehmenAlsStelle(
  u: Umgebung,
  schluesselHex: string,
  vorlageRoh: string,
  validatoren: ValidatorAngabe[],
  fortschritt: (s: AnnahmeSchritt) => void = () => {},
): Promise<AnnahmeErgebnis> {
  const { erg, fehl, anmelden } = await annahmeVorbereiten(u, schluesselHex, vorlageRoh, validatoren, fortschritt);
  const K = erg.k;
  fortschritt('anmelden');
  await anmelden();
  await standWarten(u, K, (s) => s == null || s.anmeldung != null || zahl(s.fehl) !== fehl, 'Anmeldung', WARTEN_MAX_MS);
  fortschritt('urteil');
  const nach = await standWarten(u, K, (s) => s == null || s.tot === true || s.anmeldung == null, 'Urteil', Math.max(WARTEN_MAX_MS, FRIST_OFFEN_MS + NACHLAUF_MS));
  erg.urteil = urteilLesen(nach, fehl, fehl + 1 >= FEHL_MAX);
  if (erg.urteil !== 'frist' && (erg.vorab === 'besteht') !== (erg.urteil === 'eingeloest')) {
    fehler(`BEFUND: vorab ${erg.vorab}, die Kette urteilt ${erg.urteil}`, 'pruefung');
  }
  // An dieser Stelle eingeloest: einen Nachweis gibt es dann nicht.
  if (erg.urteil === 'eingeloest') await nachweisVergessen(u, K).catch(() => {});
  return erg;
}

// ------------------------------------------------------------ Stoff fuer den Nachweis (P5c)
//
// Loest die Inhaberin einen Token an der ANDEREN Stelle ein, nachdem ihre
// Vorlage hier die Stichprobe bestanden hat, kann diese Stelle es beweisen
// (Knoten quanten_s_faelschung.go, P4b): die Vorlage samt Unterschrift der
// Inhaberin, Stichprobe und Salze, und je Stelle der Stichprobe den Wert w mit
// seinem Merkle-Pfad. Die Werte kennt nur diese Stelle (aus den Oeffnungen);
// sie liegen darum mit ECIES auf ihren eigenen Schluessel verschluesselt in
// der Ablage. Blaetter, Vorlage und Stichprobe sind nicht geheim.
//
// Grenzen: hoechstens NACHWEISE_MAX Eintraege (der aelteste faellt heraus),
// jeder hoechstens NACHWEIS_MAX Zeichen (sonst wird nichts gesichert -- das
// Einloesen laeuft trotzdem). Gelesen wird fail-closed: jeder Wert passt zu
// seinem Blatt, die Blaetter zur Wurzel.

export const NACHWEIS = 'aequitas.quantenS.stelle.nachweis.';
export const NACHWEISE = 'aequitas.quantenS.stelle.nachweise';
export const NACHWEISE_MAX = 32;
export const NACHWEIS_MAX = 1_500_000;

export interface NachweisStoff {
  k: string;
  b: 0 | 1;
  /** Adresse dieser Stelle (der Nachweis wird von ihr unterschrieben) */
  stelle: string;
  n: number;
  x: string;
  /** Unterschrift der Inhaberin ueber vorlageText(K, b, x) */
  vorlage: string;
  /** sortiert */
  probe: number[];
  d: string;
  c: 0 | 1;
  tol: number;
  blaetter: string[];
  wurzel: string;
  vorab: 'besteht' | 'abgewiesen';
  /** geheim: die Werte der Stichprobe, in der Reihenfolge von probe */
  werte: bigint[];
  /** geheim bis zum Ende des Tokens: ein Salz je Abschnitt */
  salze: string[];
}

async function nachweiseListe(ablage: NonNullable<Umgebung['ablage']>): Promise<string[]> {
  const roh = await ablage.lesen(NACHWEISE);
  if (roh === null) return [];
  try {
    const l = JSON.parse(roh) as unknown;
    if (Array.isArray(l)) return l.filter((k): k is string => typeof k === 'string' && HEX64.test(k)).slice(-NACHWEISE_MAX);
  } catch {
    // unlesbar: neu beginnen (der Stoff selbst wird streng gelesen)
  }
  return [];
}

/** Die K, zu denen Stoff fuer einen Nachweis im Geraet liegt (aelteste zuerst). */
export async function nachweiseGesichert(u: Umgebung): Promise<string[]> {
  return u.ablage ? nachweiseListe(u.ablage) : [];
}

/** Den Stoff sichern; false = nicht gesichert (keine Ablage oder zu gross). */
export async function nachweisSichern(u: Umgebung, schluesselHex: string, s: NachweisStoff): Promise<boolean> {
  if (!u.ablage) return false;
  if (!HEX64.test(s.k) || s.werte.length !== s.probe.length || s.stelle !== adresseVon(schluesselHex)) fehler('Nachweis: Stoff', 'eingabe');
  const geheim = mitArt('geraet', () => eciesVerschluesseln(pubVon(schluesselHex), utf8(JSON.stringify({ werte: s.werte.map((w) => w.toString(16)), salze: s.salze })), u.zufall));
  const text = JSON.stringify({
    v: 1, k: s.k, b: s.b, stelle: s.stelle, n: s.n, x: s.x, vorlage: s.vorlage, probe: s.probe, d: s.d, c: s.c, tol: s.tol,
    blaetter: s.blaetter, wurzel: s.wurzel, vorab: s.vorab, geheim,
  });
  if (text.length > NACHWEIS_MAX) return false;
  await u.ablage.schreiben(NACHWEIS + s.k, text, false);
  const liste = (await nachweiseListe(u.ablage)).filter((k) => k !== s.k);
  liste.push(s.k);
  while (liste.length > NACHWEISE_MAX) await u.ablage.loeschen(NACHWEIS + (liste.shift() as string));
  await u.ablage.schreiben(NACHWEISE, JSON.stringify(liste), false);
  return true;
}

export async function nachweisVergessen(u: Umgebung, K: string): Promise<void> {
  if (!u.ablage || !HEX64.test(K)) return;
  await u.ablage.loeschen(NACHWEIS + K);
  const liste = await nachweiseListe(u.ablage);
  if (liste.includes(K)) await u.ablage.schreiben(NACHWEISE, JSON.stringify(liste.filter((k) => k !== K)), false);
}

/** Den Stoff lesen und entschluesseln; null = keiner. Fail-closed: jeder Wert gegen sein Blatt, die Blaetter gegen die Wurzel. */
export async function nachweisLaden(u: Umgebung, schluesselHex: string, K: string): Promise<NachweisStoff | null> {
  if (!u.ablage || !HEX64.test(K)) return null;
  const roh = await u.ablage.lesen(NACHWEIS + K);
  if (roh === null) return null;
  if (roh.length > NACHWEIS_MAX) fehler('Nachweis im Geraet zu gross', 'geraet');
  let o: any;
  try {
    o = JSON.parse(roh);
  } catch {
    fehler('Nachweis im Geraet unlesbar', 'geraet');
  }
  const felder = 'b,blaetter,c,d,geheim,k,n,probe,stelle,tol,v,vorab,vorlage,wurzel,x';
  if (!o || typeof o !== 'object' || Object.keys(o).sort().join(',') !== felder || o.v !== 1 || o.k !== K) fehler('Nachweis im Geraet: Felder', 'geraet');
  const n = o.n;
  if (!Number.isInteger(n) || n < 2 || n > N_MAX || (o.b !== 0 && o.b !== 1) || (o.c !== 0 && o.c !== 1) || o.stelle !== adresseVon(schluesselHex)) fehler('Nachweis im Geraet: Form', 'geraet');
  if (typeof o.x !== 'string' || o.x.length !== n || !/^[01]+$/.test(o.x) || typeof o.d !== 'string' || o.d.length !== n || !/^[01]+$/.test(o.d)) fehler('Nachweis im Geraet: x oder d', 'geraet');
  if (typeof o.vorlage !== 'string' || !kanonisch(o.vorlage) || !Number.isInteger(o.tol) || (o.vorab !== 'besteht' && o.vorab !== 'abgewiesen')) fehler('Nachweis im Geraet: Vorlage', 'geraet');
  if (!Array.isArray(o.blaetter) || o.blaetter.length !== n || typeof o.wurzel !== 'string' || mitArt('geraet', () => merkleWurzel(o.blaetter)) !== o.wurzel) fehler('Nachweis im Geraet: Blaetter passen nicht zur Wurzel', 'geraet');
  const probe = o.probe;
  if (!Array.isArray(probe) || probe.length === 0 || probe.length > n || !probe.every((p: unknown, i: number) => Number.isInteger(p) && (p as number) >= 0 && (p as number) < n && (i === 0 || (p as number) > probe[i - 1]))) {
    fehler('Nachweis im Geraet: Stichprobe', 'geraet');
  }
  let g: any;
  try {
    g = JSON.parse(ethers.toUtf8String(mitArt('geraet', () => eciesOeffnen(schluesselHex, o.geheim))));
  } catch {
    fehler('Nachweis im Geraet: nicht mit dem Schluessel dieser Stelle lesbar', 'geraet');
  }
  if (!g || !Array.isArray(g.werte) || g.werte.length !== probe.length || !Array.isArray(g.salze) || !g.salze.every((z: unknown) => typeof z === 'string' && HEX64.test(z))) {
    fehler('Nachweis im Geraet: Werte oder Salze', 'geraet');
  }
  const grenze = 1n << BigInt(SALZ_BITS + 2);
  const werte = (g.werte as unknown[]).map((w, j) => {
    if (typeof w !== 'string' || !/^[0-9a-f]{1,32}$/.test(w)) fehler('Nachweis im Geraet: Wert', 'geraet');
    const v = BigInt('0x' + w);
    if (v >= grenze || pruefsumme(K, probe[j], v) !== o.blaetter[probe[j]]) fehler(`Nachweis im Geraet: Stelle ${probe[j]} passt nicht zu ihrem Blatt`, 'geraet');
    return v;
  });
  return {
    k: K, b: o.b, stelle: o.stelle, n, x: o.x, vorlage: o.vorlage, probe, d: o.d, c: o.c, tol: o.tol, blaetter: o.blaetter, wurzel: o.wurzel, vorab: o.vorab,
    werte, salze: g.salze,
  };
}

/**
 * validatorKennung: der Validator-Dienst des eigenen Knotens (u.apiBasis) --
 * als Annahmestelle ("adresse=schluessel", fuer die Bestellung) und als
 * Validator ("adresse=api", fuer Abholen und Annehmen). Der Schluessel muss zur
 * gemeldeten Adresse gehoeren.
 */
export async function validatorKennung(u: Umgebung): Promise<{ stelle: string; validator: string }> {
  const { status, json } = await holeJson(u, `${u.apiBasis}/quanten-w/validator/schluessel`, 4096);
  const j = json as { validator?: unknown; schluessel?: unknown } | null;
  // 404: der eigene Knoten (u.apiBasis, beim Bau festgelegt, nicht von der
  // Person eingegeben) bietet keinen Validator-Dienst an (antwort, mit eigener
  // Meldung). Jede andere Antwort ohne diese Felder passt nicht (antwort);
  // Netz, Frist und die uebrigen HTTP-Fehler meldet holeJson mit ihrer Art.
  if (status === 404) fehler('Validator-Dienst: keine Antwort (HTTP 404)', 'antwort');
  if (status !== 200 || !j || typeof j.validator !== 'string' || typeof j.schluessel !== 'string') fehler('Validator-Dienst: keine Antwort', 'antwort');
  const adresse = j.validator.toLowerCase();
  const schluessel = j.schluessel.toLowerCase();
  if (!ADRESSE.test(adresse) || !/^04[0-9a-f]{128}$/.test(schluessel)) fehler('Validator-Dienst: Form', 'antwort');
  let ab: string;
  try {
    ab = ethers.computeAddress('0x' + schluessel).toLowerCase();
  } catch {
    fehler('Validator-Dienst: kein Punkt der Kurve', 'antwort');
  }
  if (ab !== adresse) fehler('Validator-Dienst: Schluessel gehoert nicht zur Adresse', 'pruefung');
  return { stelle: `${adresse}=${schluessel}`, validator: `${adresse}=${apiPruefen(u.apiBasis)}` };
}

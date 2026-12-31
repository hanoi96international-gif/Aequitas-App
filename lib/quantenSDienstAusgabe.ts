// Quantengeld Weg A (QA3a): Die App gibt einen Token von allein aus, ueber den
// Dienst der Validatoren (Aequitas x/humanity/keeper/quanten_s_vormerken.go,
// quanten_s_abschnitt_dienst.go, quanten_w_validator.go). Sie ist Ausgeber
// (Menschen-Wallet, sie gibt die Deckung) und Inhaberin (frischer Schluessel,
// quantenSInhaberin.ts) zugleich auf einem Geraet. Ablauf wie das Werkzeug des
// Knotens (quantenSAusgabeFuerInhaberin), nur mit Stichprobe v2 und mit
// Basen, die an die Validatoren verschluesselt sind:
//
//   angelegt     Die Freigabe der Person ist gesichert: Betrag, Ausgeber,
//                Annahmestellen, Validatoren, Groessen. Dann legt die
//                Inhaberin ihre Bestellung an (neu).
//   vormerken    Jeder Validator misst in den Basen der Inhaberin. Wiederholen
//                fragt nur nach und zaehlt beim Validator nicht. Sind alle
//                gemessen, entsteht K, und K und Zeit sind gesichert, BEVOR der
//                erste Auftrag hinausgeht: Derselbe Auftrag noch einmal bringt
//                dieselben Werte, ein anderer zu demselben K wird abgewiesen.
//   beauftragt   Jeder Validator praepariert seinen Abschnitt; jede Antwort ist
//                geprueft (antwortPruefen) und dann gesichert.
//   beantwortet  Wurzel und Proben aus allen Antworten; die ehrliche Vorlage
//                muss an beiden Annahmestellen bestehen (auswerten). Jeder
//                Validator bestaetigt genau diese Ausgabe.
//   eingereicht  ZUERST gesichert, dann s_ausgeben an die Kette. Ab hier kann
//                die Deckung gebunden sein.
//   ausgegeben   Der Token steht genau so auf der Kette; die Inhaberin holt ihn
//                ab (abholen, prueft alles noch einmal). Danach ist der Zustand
//                der Ausgabe geloescht, der Token gehoert dem Geraet. Steht er
//                beim Abholen doch nicht mehr auf der Kette, geht es zurueck zu
//                `eingereicht`.
//
// ABFRAGE DER GERAETESPERRE: Der Schluessel der Inhaberin liegt im sicheren
// Speicher, und vor jedem Lesen fragt das Geraet nach Biometrie oder Code
// (sicherSpeicher). Gelesen wird er vor dem Einreichen (Ist er noch da?) und
// beim Abholen. Bricht die Person ab, geht nichts verloren; der naechste
// Schritt fragt wieder.
//
// WAS DIE PERSON FREIGIBT: beginnen() bekommt Betrag und Annahmestellen und ist
// der einzige Ort, der sie setzt. Der Zustand liegt in der Ablage
// (unverschluesselt, nichts Geheimes), sein SHA-256 im sicheren Speicher
// (Anker): Ein geaenderter Zustand (anderer Betrag, andere Stelle) wird nicht
// gelesen, und nichts wird unterschrieben.
//
// NUR EIN SCHRITT ZUGLEICH: beginnen, ausgabeSchritt und abbrechen laufen
// nacheinander und lesen den Zustand jedes Mal neu.
//
// Fail-closed und begrenzt: jede Anfrage mit Frist, jede Antwort mit
// Groessengrenze (geprueft, wenn sie geladen ist: fetch gibt den Text nur
// ganz), eine Ausgabe je Geraet, hoechstens V_DIENST_MAX Validatoren, alle
// Antworten zusammen hoechstens ANTWORTEN_MAX. Jeder Fehler nennt seine Art
// (Nr. 140). AusgabeGescheitert heisst: Mit diesem K geht es nicht weiter, und
// es ist nichts gebunden; abbrechen() raeumt auf. AusgabeVerloren heisst: Der
// Zustand ist nicht wiederherzustellen; nur abbrechen() mit
// { verlorenAufraeumen: true } raeumt ihn auf.
import { ethers } from 'ethers';
import {
  CHAIN_ID,
  N_NEU_MAX,
  QuantenSFehler,
  abschnitt,
  adresseVon,
  basenHash,
  fehlerMeldung,
  kNote,
  knotenText,
  mitArt,
  toleranzBekannt,
  unterschreiben,
  unterschriftVon,
  type Bestellung,
  type QuantenSArt,
} from './quantenS';
import { bedarfFuer } from './quantenSDeckung';
import { DECKUNG_MIN, schluesselAus, type AusgeberZustand, type WalletSchluessel } from './quantenSAusgeber';
import {
  ANTWORTEN_MAX,
  ANTWORT_SPEICHER_MAX,
  SENDEN_RESERVE,
  antwortLesen,
  antwortPruefen,
  auftragBauen,
  ausgabeAngabenBauen,
  auswerten,
  bestaetigenAnfrageBauen,
  rahmenPruefen,
  tokenIstDieseAusgabe,
  type Rahmen,
} from './quantenSAusgeberRunde';
import {
  AUSGABE_ANKER as ANKER,
  abholen,
  apiPruefen,
  bestellungAnzeigen,
  chiffrateSichern,
  holeJson,
  neu,
  schluesselFehlt,
  schluesselLesen,
  stand as standAufKette,
  stelleSchluesselPruefen,
  validatorSchluessel,
  vergessen,
  zustandAnzeigen,
  zustandLesen as inhaberinLesen,
  zustandNacheinander,
  type Speicher,
  type Stelle,
  type Umgebung,
  type ValidatorAngabe,
  type Zustand,
} from './quantenSInhaberin';
import { AUFTRAG_ALT, AUFTRAG_VORAUS } from './quantenSPraepAuftrag';
import { holeProbeV2Ab } from './quantenSPraeparator';
import { sBestaetigungNachricht, type Antwort } from './quantenSPraeparieren';

const DOM_VORMERKUNG = 'aequitas-quanten-s-vormerkung-v1';
const ZUSTAND = 'aequitas.quantenS.ausgabe.zustand.';
const ANTWORT = 'aequitas.quantenS.ausgabe.antwort.';
const ZUSTAND_MAX = 256 * 1024;
const FRIST_MS = 30_000;
/**
 * So viele Validatoren nimmt eine Ausgabe hoechstens (der Dienst erlaubt mehr).
 * Bis hier passen die Antworten bei jeder Schwelle mit Toleranz TOL_DIENST
 * zusammen in ANTWORTEN_MAX (groesster Fall v = 5, t = 3: rund 2,8 MB); schon
 * v = 6, t = 4 laege darueber.
 */
export const V_DIENST_MAX = 5;
/** Toleranz in Prozent, wenn nichts anderes gewaehlt ist (wie das Werkzeug im Hauptnetz). */
export const TOL_DIENST = 2;
/** So weit darf die Buchzeit einer Ausgabe vor ihrem Block liegen (quantenWBuchSpiel im Knoten). */
const BUCH_SPIEL = 7 * 86400 + 60;
/**
 * So lange nach der Ausgabezeit kann die Ausgabe noch in einen Block kommen,
 * wie quantenWToteBehalten im Knoten: Der Knoten prueft die Ausgabezeit gegen
 * die Buchzeit (Fenster quantenWAlt und quantenWVoraus), und die darf
 * BUCH_SPIEL vor dem Block liegen; dazu eine Stunde fuer die Uhren. Ob der
 * Token danach wirklich fehlt, sagt der eine Knoten, den die App fragt.
 */
export const NICHT_MEHR = AUFTRAG_ALT + AUFTRAG_VORAUS + BUCH_SPIEL + 3600;
/** So viele lebende Token traegt das Netz (quantenWTokenHoechstens), solange der Knoten keine andere Zahl nennt (token_max). */
const TOKEN_IM_NETZ = 16;
const REGISTER_MAX = 64 * 1024;
/** /api/health/combined: rund 35.000 Zeichen */
const BERICHT_MAX = 1024 * 1024;

const HEX64 = /^[0-9a-f]{64}$/;
const ADRESSE = /^0x[0-9a-f]{40}$/;

/** Mit diesem K geht es nicht weiter; es ist nichts gebunden. abbrechen() raeumt auf, dann geht eine neue Ausgabe. */
export class AusgabeGescheitert extends QuantenSFehler {}

/**
 * Der Zustand der Ausgabe ist nachweislich nicht wiederherzustellen: Der Anker
 * ist beschaedigt, oder der Text, auf den er zeigt, fehlt oder passt nicht zu
 * seinem Hash (etwa unter iOS nach einer Neuinstallation: Anker im
 * Schluesselbund, Ablage leer). Ebenso ein Stand, den diese Fassung der App
 * nicht kennt (etwa nach der Rueckkehr zu einer aelteren). Ein Lesefehler des
 * Speichers selbst ist das nie.
 */
export class AusgabeVerloren extends QuantenSFehler {}

/** Der Token dieser Ausgabe steht auf der Kette, aber das Geraet kann ihn nicht abholen (es haelt schon einen anderen, oder der Schluessel der Inhaberin fehlt): abbrechen() raeumt erst mit { tokenAufgeben: k } auf. */
export class TokenAufKette extends QuantenSFehler {
  /** K ist oeffentlich; die Seite zeigt es vor der Rueckfrage. */
  constructor(readonly k: string) {
    super('der Token dieser Ausgabe steht schon auf der Kette', 'reihenfolge');
  }
}

function fehler(text: string, art: QuantenSArt): never {
  throw new QuantenSFehler(text, art);
}

export type AusgabeStand = 'angelegt' | 'vormerken' | 'beauftragt' | 'beantwortet' | 'eingereicht' | 'ausgegeben';
const STAENDE: AusgabeStand[] = ['angelegt', 'vormerken', 'beauftragt', 'beantwortet', 'eingereicht', 'ausgegeben'];

/** Was die Person freigibt. */
export interface Freigabe {
  /** Mikro-AEQ */
  deckung: number;
  /** Annahmestelle 0 und 1, z. B. die empfangende Person und eine Rueckfall-Stelle */
  stellen: [Stelle, Stelle];
  /** in der Reihenfolge der Abschnitte */
  validatoren: ValidatorAngabe[];
  /** Schwelle: so viele Validatoren zusammen kennen das Geheimnis (Vorgabe: mehr als die Haelfte) */
  t?: number;
  /** Kennung des Auftrags, zu dem sie gehoert (die Zahlung in quantenSZahlung.ts); steht danach in AusgabeZustand.zu */
  zu?: string;
}

/** Zustand der Ausgabe im Geraet (nichts Geheimes). */
export interface AusgabeZustand {
  stand: AusgabeStand;
  ausgeber: string;
  deckung: number;
  n: number;
  t: number;
  tol: number;
  validatoren: ValidatorAngabe[];
  stellen: [Stelle, Stelle];
  zu?: string;
  /** ab `vormerken` */
  bestellung?: Bestellung;
  /** ab `beauftragt`: K, Ausgabezeit (Sekunden) und Schluessel der Validatoren */
  k?: string;
  zeit?: number;
  schluessel?: string[];
  /** ab `beantwortet` */
  wurzel?: string;
  proben?: [string, string];
  bestaetigungen?: (string | null)[];
}

/** Was die Ausgabe ausser dem Netz braucht. */
export interface AusgabeWege {
  /** Menschen-Wallet; in der Automatik eine, die nie selbst nachfragt (walletNurEntsperrt). */
  wallet: WalletSchluessel;
  /** Kontostand einer Adresse in Mikro-AEQ, frisch vom Knoten. */
  kontostand: (adresse: string) => Promise<number>;
  /** Ist die Adresse ein registrierter Mensch (frisch vom Knoten)? Nur fuer sie messen die Validatoren. */
  istMensch: (adresse: string) => Promise<boolean>;
}

// ------------------------------------------------------------ Zustand mit Anker

function ablageVon(u: Umgebung): Speicher {
  if (!u.ablage) fehler('keine Ablage fuer die Ausgabe', 'geraet');
  return u.ablage;
}

function sha(text: string): string {
  return ethers.sha256(ethers.toUtf8Bytes(text)).slice(2);
}

interface Anker {
  platz: 0 | 1;
  hash: string;
}

async function ankerLesen(u: Umgebung): Promise<Anker | null> {
  const roh = await u.speicher.lesen(ANKER);
  if (roh === null) return null;
  let a: Partial<Anker> | null = null;
  try {
    a = JSON.parse(roh) as Partial<Anker> | null;
  } catch {
    // unten: Form
  }
  if (!a || typeof a !== 'object' || (a.platz !== 0 && a.platz !== 1) || typeof a.hash !== 'string' || !HEX64.test(a.hash)) {
    throw new AusgabeVerloren('Ausgabe im Geraet beschaedigt (Anker)', 'geraet');
  }
  return { platz: a.platz, hash: a.hash };
}

/**
 * Der Zustand der laufenden Ausgabe; null = keine. Passt der Text in der
 * Ablage nicht zum Anker im sicheren Speicher, wirft es AusgabeVerloren.
 */
export async function ausgabeLesen(u: Umgebung): Promise<AusgabeZustand | null> {
  const a = await ankerLesen(u);
  if (!a) return null;
  const roh = await ablageVon(u).lesen(ZUSTAND + a.platz);
  if (roh === null || roh.length > ZUSTAND_MAX || sha(roh) !== a.hash) throw new AusgabeVerloren('Ausgabe im Geraet beschaedigt oder ausgetauscht', 'geraet');
  const z = JSON.parse(roh) as AusgabeZustand;
  if (!STAENDE.includes(z.stand)) throw new AusgabeVerloren('Ausgabe im Geraet unlesbar', 'geraet');
  return z;
}

/** Erst der andere Platz, dann der Anker: Bricht es dazwischen ab, gilt der bisherige Zustand weiter. */
async function schreiben(u: Umgebung, z: AusgabeZustand): Promise<AusgabeZustand> {
  const roh = JSON.stringify(z);
  if (roh.length > ZUSTAND_MAX) fehler('Ausgabe zu gross fuer den Speicher', 'geraet');
  const alt = await ankerLesen(u);
  const platz: 0 | 1 = alt?.platz === 0 ? 1 : 0;
  await ablageVon(u).schreiben(ZUSTAND + platz, roh, false);
  await u.speicher.schreiben(ANKER, JSON.stringify({ platz, hash: sha(roh) }), false);
  return z;
}

/** Erst der Anker (ab hier gibt es keine Ausgabe mehr), dann die Reste in der Ablage. */
async function loeschen(u: Umgebung): Promise<void> {
  await u.speicher.loeschen(ANKER);
  await resteLoeschen(u);
}

async function resteLoeschen(u: Umgebung): Promise<void> {
  const ab = ablageVon(u);
  for (let x = 1; x <= V_DIENST_MAX; x++) await ab.loeschen(ANTWORT + x);
  await ab.loeschen(ZUSTAND + 0);
  await ab.loeschen(ZUSTAND + 1);
}

// ------------------------------------------------------------ Netz

/** POST mit Frist und Groessengrenze; jede Ablehnung mit dem Grund des Knotens (knotenText) und ihrer Art. */
export async function senden(u: Pick<Umgebung, 'fetchFn'>, url: string, koerper: unknown, max: number, was: string): Promise<string> {
  const ctrl = new AbortController();
  const uhr = setTimeout(() => ctrl.abort(), FRIST_MS);
  try {
    const r = await u.fetchFn(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(koerper), signal: ctrl.signal, redirect: 'error',
    } as RequestInit);
    const text = await r.text();
    if (r.status === 200) {
      if (text.length > max) fehler(`${was}: Antwort zu gross`, 'antwort');
      return text;
    }
    let grund = '';
    try {
      const j = JSON.parse(text.slice(0, 4000)) as { error?: unknown } | null;
      if (typeof j?.error === 'string') grund = `: ${knotenText(j.error)}`;
    } catch {
      // ohne Grund
    }
    const s = r.status;
    fehler(`${was}: HTTP ${s}${grund}`, s === 409 ? 'kette' : s >= 400 && s < 500 && s !== 408 && s !== 429 ? 'antwort' : 'netz');
  } catch (e) {
    if (e instanceof QuantenSFehler) throw e;
    fehler(`${was}: Netz`, 'netz');
  } finally {
    clearTimeout(uhr);
  }
}

export function objektAus(text: string, was: string): Record<string, unknown> {
  let o: unknown = null;
  try {
    o = JSON.parse(text);
  } catch {
    // unten
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) fehler(`${was}: Antwort nicht lesbar`, 'antwort');
  return o as Record<string, unknown>;
}

interface RegisterStand {
  /** Uhr des Knotens in Sekunden (die Auskunft ist hoechstens Sekunden alt) */
  zeit: number;
  /** Ist noch Platz fuer einen Token? */
  frei: boolean;
}

/** Stand des Registers auf der Kette (/quanten-w/stand). */
export async function registerStand(u: Umgebung): Promise<RegisterStand> {
  const { json } = await holeJson(u, `${u.apiBasis}/quanten-w/stand`, REGISTER_MAX);
  const o = json as { token_s?: unknown; token_max?: unknown; stand?: unknown } | null;
  const max = o?.token_max ?? TOKEN_IM_NETZ;
  if (!o || !Number.isSafeInteger(o.token_s) || !Number.isSafeInteger(max) || !Number.isSafeInteger(o.stand)) fehler('Stand des Registers nicht lesbar', 'antwort');
  return { zeit: o.stand as number, frei: (o.token_s as number) < (max as number) };
}

// ------------------------------------------------------------ Nachricht, Groesse, Rahmen

/** quantenSVormerkNachricht mit verschluesselten Basen: was der Ausgeber unterschreibt. */
export function vormerkNachricht(ausgeber: string, n: number, x: number, validatoren: string[], chiffrat: string, inhaberin: string, zeit: number): string {
  return `${DOM_VORMERKUNG}|chain:${CHAIN_ID}|${ausgeber}|${n}|${x}|${validatoren.join(',')}|${sha('')}|${zeit}|basen:${basenHash(chiffrat)}|inhaberin:${inhaberin}`;
}

/** Kleinstes n, bei dem jede Annahmestelle die Pruefgroesse der Kette erreicht (gleich grosse, gerade Abschnitte); 0 = geht nicht. */
export function groesseFuer(tol: number, t: number, v: number): number {
  if (!toleranzBekannt(tol) || !Number.isInteger(t) || !Number.isInteger(v) || t < 1 || t > v) return 0;
  const k = kNote(tol, t, v);
  const n = 2 * v * Math.ceil(k / v);
  return k > 0 && n <= N_NEU_MAX && abschnitt(n, v, v) ? n : 0;
}

const adressen = (z: AusgabeZustand) => z.validatoren.map((a) => a.adresse);

/** Rahmen und Sicht des Ausgebers fuer die gemeinsamen Schritte mit Weg B (quantenSAusgeberRunde.ts): Statt der Gelosten stehen dort die Validatoren. */
function rahmenAus(z: AusgabeZustand): { r: Rahmen; a: AusgeberZustand } {
  const b = z.bestellung;
  if (!z.k || !z.zeit || !z.schluessel || !b?.basen_verschluesselt) fehler('Ausgabe im Geraet unvollstaendig', 'geraet');
  const r: Rahmen = {
    k: z.k, n: z.n, tol: z.tol, zeit: z.zeit, inhaberin: b.inhaberin, inhaberin_schluessel: b.inhaberin_schluessel,
    stellen: [z.stellen[0].adresse, z.stellen[1].adresse], stellen_schluessel: [z.stellen[0].schluessel, z.stellen[1].schluessel],
    schluessel: z.schluessel, basen_verschluesselt: b.basen_verschluesselt,
  };
  const a: AusgeberZustand = {
    k: z.k, ausgeber: z.ausgeber, v: z.validatoren.length, t: z.t, deckung: z.deckung, zeit: z.zeit, stand: 'gelost', los: adressen(z), wurzel: z.wurzel, proben: z.proben,
  };
  mitArt('pruefung', () => rahmenPruefen(r, a));
  return { r, a };
}

/** Der Schluessel der Menschen-Wallet; wirft, wenn es nicht (mehr) die von `ausgeber` ist. */
export async function schluesselVon(w: { wallet: WalletSchluessel }, ausgeber: string): Promise<string> {
  const s = schluesselAus((await w.wallet.entsperren()).privateKey);
  if (adresseVon(s) !== ausgeber) fehler('die Wallet ist nicht die, mit der die Ausgabe begonnen hat', 'reihenfolge');
  return s;
}

/** Merkmal einer Bestellung: der Hash ueber die Hashes ihrer verschluesselten Basen; undefined, wenn sie offen sind. */
export const bestellungMerkmal = (hashes: string[] | undefined): string | undefined => (hashes ? sha(hashes.join(',')) : undefined);

/** Gehoert die Bestellung i zur Ausgabe z? Ab `vormerken` an den Basen, vorher (die App endete nach neu()) an Groesse, Stellen und Validatoren. */
export function bestellungVon(z: AusgabeZustand, i: Zustand): boolean {
  const soll = bestellungMerkmal(z.bestellung?.basen_verschluesselt?.map(basenHash));
  if (soll) return bestellungMerkmal(i.basenHash) === soll;
  return i.n === z.n && i.stellen.every((s, x) => s === z.stellen[x].adresse) && i.verschluesseltAn?.join(',') === adressen(z).join(',');
}

/**
 * Liegt die Bestellung dieser Ausgabe noch im Geraet, mit genau diesen Basen?
 * Ohne sie kaeme niemand an den Token. Fragt nichts ab.
 */
async function bestellungPasst(u: Umgebung, z: AusgabeZustand): Promise<boolean> {
  const da = await inhaberinLesen(u);
  const soll = z.bestellung?.basen_verschluesselt?.map(basenHash).join(',');
  return !!da && !!soll && da.basenHash?.join(',') === soll && (da.k === undefined || da.k === z.k);
}

/** Vor dem ersten Einreichen: Fehlt die Bestellung, ist die Ausgabe gescheitert und nichts gebunden. */
async function bestellungDa(u: Umgebung, z: AusgabeZustand): Promise<void> {
  if (!(await bestellungPasst(u, z))) throw new AusgabeGescheitert('die Bestellung zu dieser Ausgabe liegt nicht mehr im Geraet', 'reihenfolge');
}

/**
 * Alles, was abholen spaeter zu dieser Bestellung braucht, vor dem ersten
 * Einreichen: der Zustand der Inhaberin (bestellungDa), die Chiffrate der
 * Basen (fehlen sie in der Ablage, kommen sie aus dem Zustand der Ausgabe
 * zurueck) und der Schluessel. Das Geraet fragt dabei die Sperre ab.
 */
async function abholenMoeglich(u: Umgebung, z: AusgabeZustand): Promise<void> {
  await bestellungDa(u, z);
  await chiffrateSichern(u, z.bestellung!.basen_verschluesselt!);
  let s = '';
  try {
    s = await schluesselLesen(u);
  } catch (e) {
    // Kein Schluessel im Geraet; jeder andere Fehler (Abfrage abgebrochen) geht weiter.
    if (!(e instanceof QuantenSFehler)) throw e;
  }
  if (!s || adresseVon(s) !== z.bestellung!.inhaberin) throw new AusgabeGescheitert('der Schluessel der Inhaberin liegt nicht mehr im Geraet', 'reihenfolge');
}

/** Reicht das Guthaben fuer Deckung UND Pfand? Ohne das Pfand liesse sich der Token nie binden, und die Deckung laege fest. */
async function gedeckt(w: AusgabeWege, ausgeber: string, deckung: number): Promise<void> {
  const da = await w.kontostand(ausgeber);
  if (!Number.isSafeInteger(da) || da < bedarfFuer(deckung)) fehler('Guthaben der Wallet reicht nicht fuer Deckung und Pfand', 'kette');
}

// ------------------------------------------------------------ Ablauf

let reihe: Promise<unknown> = Promise.resolve();
/** Die Schritte laufen nacheinander; ein Fehler haelt den naechsten nicht auf. */
function nacheinander<T>(f: () => Promise<T>): Promise<T> {
  const lauf = reihe.then(f, f);
  reihe = lauf.catch(() => undefined);
  return lauf;
}

/**
 * Eine Ausgabe mit der Freigabe der Person beginnen: prueft alles, was sich
 * vorher pruefen laesst (Betrag, Guthaben, Stellen, Validatoren, Stichprobe v2
 * auf der Kette aktiv, keine andere Ausgabe und kein Token im Geraet), und
 * sichert sie. Gesendet wird erst in ausgabeSchritt.
 */
export function beginnen(u: Umgebung, w: AusgabeWege, f: Freigabe): Promise<AusgabeZustand> {
  return nacheinander(async () => {
    if (!Number.isSafeInteger(f.deckung) || f.deckung < DECKUNG_MIN) fehler(`Deckung mindestens ${DECKUNG_MIN} Mikro-AEQ`, 'eingabe');
    const v = f.validatoren.length;
    const t = f.t ?? Math.floor(v / 2) + 1;
    const tol = TOL_DIENST; // eine groessere braucht mehr Stellen; dann passten die Antworten nicht immer in ANTWORTEN_MAX
    const n = v <= V_DIENST_MAX ? groesseFuer(tol, t, v) : 0;
    if (n === 0) fehler('Zahl der Validatoren, Schwelle oder Toleranz', 'eingabe');
    const validatoren = f.validatoren.map((a) => ({ adresse: a.adresse.trim().toLowerCase(), api: apiPruefen(a.api) }));
    if (validatoren.some((a) => !ADRESSE.test(a.adresse)) || new Set(validatoren.map((a) => a.adresse)).size !== v) fehler('Validatoren: Adresse', 'eingabe');
    const stellen: [Stelle, Stelle] = [stelleSchluesselPruefen(f.stellen[0]), stelleSchluesselPruefen(f.stellen[1])];
    if (stellen[0].adresse === stellen[1].adresse) fehler('Annahmestellen: zweimal dieselbe', 'eingabe');
    if (await ausgabeLesen(u)) fehler('es laeuft schon eine Ausgabe', 'reihenfolge');
    if (await zustandAnzeigen(u)) fehler('es gibt schon eine Bestellung oder einen Token auf diesem Geraet', 'reihenfolge');
    const ab = await holeProbeV2Ab(u.fetchFn, u.apiBasis);
    if (ab === null) fehler('Status des Knotens nicht lesbar', 'netz');
    if (Math.floor(u.jetzt() / 1000) < ab) fehler('Stichprobe v2 ist auf der Kette noch nicht aktiv', 'kette');
    const ausgeber = adresseVon(schluesselAus((await w.wallet.entsperren()).privateKey));
    if (validatoren.some((a) => a.adresse === ausgeber)) fehler('die eigene Wallet ist einer der Validatoren', 'eingabe');
    if ((await w.istMensch(ausgeber)) !== true) fehler('die Wallet ist kein registrierter Mensch', 'kette');
    await gedeckt(w, ausgeber, f.deckung);
    await resteLoeschen(u);
    return zustandNacheinander(async () => {
      if (await zustandAnzeigen(u)) fehler('inzwischen gibt es eine Bestellung auf diesem Geraet', 'reihenfolge');
      return schreiben(u, { stand: 'angelegt', ausgeber, deckung: f.deckung, n, t, tol, validatoren, stellen, zu: f.zu });
    });
  });
}

export interface SchrittErgebnis {
  stand: AusgabeStand | 'fertig';
  /** sofort: den naechsten Schritt gleich machen; warten: erst nach einer Pause wieder fragen. */
  weiter: 'sofort' | 'warten' | 'fertig';
  /** in `vormerken`: so viele Validatoren haben noch nicht gemessen */
  offen?: number;
  k?: string;
}

/**
 * Ein Schritt der laufenden Ausgabe. Nach jedem Abbruch (Netz, App beendet)
 * einfach wieder aufrufen: Jeder Schritt laesst sich wiederholen, ohne eine
 * zweite Ausgabe zu erzeugen. nichtSenden: Eine schon eingereichte Ausgabe
 * sendet es nicht noch einmal, sondern sieht nur nach, ob sie gilt (die Freigabe
 * der Person ist abgelaufen).
 */
export function ausgabeSchritt(u: Umgebung, w: AusgabeWege, opt?: { nichtSenden?: boolean }): Promise<SchrittErgebnis> {
  return nacheinander(async () => {
    const z = await ausgabeLesen(u);
    if (!z) fehler('keine laufende Ausgabe', 'reihenfolge');
    switch (z.stand) {
      case 'angelegt':
        return bestellen(u, z);
      case 'vormerken':
        return vormerken(u, w, z);
      case 'beauftragt':
        return abschnitteHolen(u, w, z);
      case 'beantwortet':
        return bestaetigenUndEinreichen(u, w, z);
      case 'eingereicht':
        return einreichen(u, w, z, opt?.nichtSenden);
      case 'ausgegeben':
        return tokenHolen(u, z);
    }
  });
}

async function bestellen(u: Umgebung, z: AusgabeZustand): Promise<SchrittErgebnis> {
  // Vor dem Beginn gab es keine Bestellung (beginnen); eine vorhandene stammt
  // aus einem Versuch, der nach neu() abbrach. Sie muss passen: Groesse,
  // Annahmestellen und die Validatoren, an die sie verschluesselt ist.
  const da = await bestellungAnzeigen(u);
  const b = da ?? (await neu(u, z.n, z.validatoren.length, z.stellen, z.validatoren, true));
  const an = (await inhaberinLesen(u))?.verschluesseltAn?.join(',');
  const passt = an === adressen(z).join(',') && b.n === z.n && b.basen === undefined && b.basen_verschluesselt?.length === z.validatoren.length &&
    b.stellen.every((s, i) => s.adresse === z.stellen[i].adresse && s.schluessel === z.stellen[i].schluessel);
  if (!passt) fehler('die Bestellung im Geraet gehoert nicht zu dieser Ausgabe', 'reihenfolge');
  if (b.inhaberin === z.ausgeber) fehler('Inhaberin und Ausgeber sind dieselbe Adresse', 'pruefung');
  await schreiben(u, { ...z, stand: 'vormerken', bestellung: b });
  return { stand: 'vormerken', weiter: 'sofort' };
}

async function vormerken(u: Umgebung, w: AusgabeWege, z: AusgabeZustand): Promise<SchrittErgebnis> {
  const b = z.bestellung;
  if (!b?.basen_verschluesselt) fehler('Ausgabe im Geraet unvollstaendig', 'geraet');
  const s = await schluesselVon(w, z.ausgeber);
  const an = adressen(z);
  let offen = 0;
  for (let x = 1; x <= an.length; x++) {
    const chiffrat = b.basen_verschluesselt[x - 1];
    const zeit = Math.floor(u.jetzt() / 1000);
    const q = {
      n: z.n, x, validatoren: an, basen: '', zeit, praeger: z.ausgeber, praeger_sig: unterschreiben(s, vormerkNachricht(z.ausgeber, z.n, x, an, chiffrat, b.inhaberin, zeit)),
      basen_verschluesselt: chiffrat, inhaberin: b.inhaberin,
    };
    const was = `Validator ${x}, Vormerken`;
    const o = objektAus(await senden(u, `${z.validatoren[x - 1].api}/quanten-w/validator/vormerken`, q, 4096, was), was);
    if (o.x !== x || typeof o.validator !== 'string' || o.validator.toLowerCase() !== an[x - 1]) fehler(`${was}: Antwort passt nicht`, 'antwort');
    if (o.status === 'vorgemerkt' || o.status === 'wartet') offen++;
    else if (o.status !== 'gemessen') fehler(`${was}: unbekannter Stand`, 'antwort');
  }
  if (offen > 0) return { stand: 'vormerken', weiter: 'warten', offen };
  // Alle haben gemessen: K, Zeit und Schluessel festlegen und sichern, dann erst beauftragen.
  await bestellungDa(u, z);
  const schluessel: string[] = [];
  for (const a of z.validatoren) schluessel.push(await validatorSchluessel(u, a.api));
  const kb = u.zufall(32);
  if (!(kb instanceof Uint8Array) || kb.length !== 32) fehler('Zufall', 'geraet');
  const neuZ: AusgabeZustand = { ...z, stand: 'beauftragt', k: ethers.hexlify(kb).slice(2), zeit: Math.floor(u.jetzt() / 1000), schluessel };
  rahmenAus(neuZ);
  await schreiben(u, neuZ);
  return { stand: 'beauftragt', weiter: 'sofort', k: neuZ.k };
}

/** Bis zum Einreichen ist nichts gebunden: Ist die Ausgabezeit zu alt, geht es nur mit einer neuen Ausgabe. */
function zeitPruefen(u: Umgebung, z: AusgabeZustand): void {
  if (Math.floor(u.jetzt() / 1000) > z.zeit! + AUFTRAG_ALT - SENDEN_RESERVE) throw new AusgabeGescheitert('die Ausgabezeit ist abgelaufen, es ist nichts gebunden', 'kette');
}

/** Die gesicherte Antwort des Validators x, noch einmal streng geprueft, und ihre Laenge (null = noch keine). */
async function antwortAusAblage(u: Umgebung, x: number, a: AusgeberZustand, r: Rahmen): Promise<{ ans: Antwort; laenge: number } | null> {
  const text = await ablageVon(u).lesen(ANTWORT + x);
  if (text === null) return null;
  return { ans: mitArt('geraet', () => antwortAnnehmen(text, x, a, r)), laenge: text.length };
}

function antwortAnnehmen(text: string, x: number, a: AusgeberZustand, r: Rahmen): Antwort {
  const ans = antwortLesen(text);
  if (ans.x !== x) throw new QuantenSFehler(`Antwort ${x}: andere Nummer`);
  antwortPruefen(ans, a.los![x - 1], a, r);
  return ans;
}

async function abschnitteHolen(u: Umgebung, w: AusgabeWege, z: AusgabeZustand): Promise<SchrittErgebnis> {
  zeitPruefen(u, z);
  const { r, a } = rahmenAus(z);
  const alle: Antwort[] = [];
  let summe = 0;
  for (let x = 1; x <= z.validatoren.length; x++) {
    let da = await antwortAusAblage(u, x, a, r);
    if (!da) {
      const q = auftragBauen(await schluesselVon(w, z.ausgeber), a, r, x);
      const text = await senden(u, `${z.validatoren[x - 1].api}/quanten-w/validator/abschnitt`, q, ANTWORT_SPEICHER_MAX, `Validator ${x}, Abschnitt`);
      da = { ans: mitArt('pruefung', () => antwortAnnehmen(text, x, a, r)), laenge: text.length };
      if (summe + da.laenge > ANTWORTEN_MAX) throw new AusgabeGescheitert('Antworten zu gross fuer die Ablage', 'geraet');
      await ablageVon(u).schreiben(ANTWORT + x, text, false);
    }
    summe += da.laenge;
    alle.push(da.ans);
  }
  let e: ReturnType<typeof auswerten>;
  try {
    e = auswerten(alle, a, r);
  } catch (f) {
    // Alle Antworten sind echt, aber die Messung reicht nicht: Mit diesen Werten waere der Token nicht einloesbar.
    throw new AusgabeGescheitert(fehlerMeldung(f) || 'Antworten nicht auswertbar', 'pruefung');
  }
  await schreiben(u, { ...z, stand: 'beantwortet', wurzel: e.wurzel, proben: e.proben, bestaetigungen: z.validatoren.map(() => null) });
  return { stand: 'beantwortet', weiter: 'sofort', k: z.k };
}

async function bestaetigenUndEinreichen(u: Umgebung, w: AusgabeWege, z: AusgabeZustand): Promise<SchrittErgebnis> {
  zeitPruefen(u, z);
  const { r, a } = rahmenAus(z);
  const best = [...(z.bestaetigungen ?? [])];
  const wurzel = z.wurzel;
  const proben = z.proben;
  if (best.length !== z.validatoren.length || !wurzel || !proben) fehler('Ausgabe im Geraet unvollstaendig', 'geraet');
  const nachricht = (x: number) => sBestaetigungNachricht(z.k!, wurzel, z.n, z.t, a.los!, x, proben, z.zeit!, z.tol);
  if (best.some((s) => s === null)) {
    const alle: Antwort[] = [];
    for (let x = 1; x <= best.length; x++) {
      const da = await antwortAusAblage(u, x, a, r);
      if (!da) fehler(`Antwort ${x} fehlt in der Ablage`, 'geraet');
      alle.push(da.ans);
    }
    const s = await schluesselVon(w, z.ausgeber);
    for (let x = 1; x <= best.length; x++) {
      if (best[x - 1] !== null) continue;
      const was = `Validator ${x}, Bestaetigen`;
      const o = objektAus(await senden(u, `${z.validatoren[x - 1].api}/quanten-w/validator/bestaetigen`, bestaetigenAnfrageBauen(s, a, r, alle, x), 4096, was), was);
      const sig = o.bestaetigung;
      if (typeof sig !== 'string' || !unterschriftVon(nachricht(x), sig, a.los![x - 1])) fehler(`${was}: nicht ueber diese Ausgabe unterschrieben`, 'pruefung');
      best[x - 1] = sig;
      await schreiben(u, { ...z, bestaetigungen: best });
    }
  }
  // Alles, was sich vorher pruefen laesst: Wallet entsperrt, Guthaben, Platz im
  // Netz, und im Geraet alles, was das Abholen braucht. Die Kette kann danach
  // immer noch ablehnen (der letzte Platz kann inzwischen weg sein); dann
  // versucht `eingereicht` es weiter.
  await schluesselVon(w, z.ausgeber);
  await gedeckt(w, z.ausgeber, z.deckung);
  if (!(await registerStand(u)).frei) fehler('im Netz ist gerade kein Platz fuer einen weiteren Token', 'kette');
  await abholenMoeglich(u, z);
  // Ab hier kann die Deckung gebunden sein: zuerst sichern, dann einreichen.
  return einreichen(u, w, await schreiben(u, { ...z, stand: 'eingereicht', bestaetigungen: best }));
}

/**
 * Steht K auf der Kette, und zwar genau als diese Ausgabe? Steht dort etwas
 * anderes, wirft es; ist die eigene Ausgabe dann schon abgelaufen (nichtMehr),
 * AusgabeGescheitert, denn neben dem fremden K gibt es sie nicht.
 */
async function aufKette(u: Umgebung, z: AusgabeZustand): Promise<boolean> {
  const { r, a } = rahmenAus(z);
  const st = await standAufKette(u, z.k!);
  if (!st) return false;
  try {
    mitArt('pruefung', () => tokenIstDieseAusgabe(st, a, r));
    if (st.deckung !== z.deckung) fehler('Token auf der Kette hat eine andere Deckung', 'pruefung');
  } catch (e) {
    if (await nichtMehr(u, z)) throw new AusgabeGescheitert(fehlerMeldung(e) || 'K ist fremd belegt', 'pruefung');
    throw e;
  }
  return true;
}

/** Die Uhr des Knotens in Sekunden. */
export const knotenZeit = async (u: Umgebung): Promise<number> => (await registerStand(u)).zeit;

/** Zeit des neuesten Blocks, den der Knoten hat (Sekunden, 0 = keiner). Fehlen ihm noch Bloecke, etwa nach einem Neustart, ist sie alt, auch wenn seine Uhr stimmt. */
async function blockZeit(u: Umgebung): Promise<number> {
  const { json } = await holeJson(u, `${u.apiBasis}/health/combined`, BERICHT_MAX);
  const zeit = (json as { chain?: { neuester_block_zeit?: unknown } } | null)?.chain?.neuester_block_zeit;
  return Number.isSafeInteger(zeit) ? (zeit as number) : fehler('Zeit des neuesten Blocks nicht lesbar', 'antwort');
}

/**
 * Ist die Zeit `bis` (Sekunden) vorbei? Nur wenn die Uhr des Geraets es sagt und der Knoten
 * schon einen Block danach hat: Eine verstellte Uhr allein gibt nichts frei, und ein
 * Knoten, dem noch Bloecke fehlen, auch nicht.
 */
export async function vorbei(u: Umgebung, bis: number): Promise<boolean> {
  return Math.floor(u.jetzt() / 1000) > bis && (await blockZeit(u)) > bis;
}

/**
 * vorbei, gefragt VOR der Frage nach einem Token: Holt der Knoten dazwischen Bloecke nach,
 * kennt er ihn dann; umgekehrt gaelte ein Token als weg, der in einem davon steht. Die
 * Antwort holt erst ab, wer sie braucht, weil der Token fehlt. Bis dahin stoert es nicht,
 * wenn die Blockzeit nicht lesbar ist; dann wirft das Abholen.
 */
export async function vorbeiVorab(u: Umgebung, bis: number): Promise<() => boolean> {
  try {
    const ja = await vorbei(u, bis);
    return () => ja;
  } catch (e) {
    return () => {
      throw e;
    };
  }
}

/** Kann die Ausgabe nicht mehr in einen Block kommen (NICHT_MEHR)? */
const nichtMehr = (u: Umgebung, z: AusgabeZustand): Promise<boolean> => vorbei(u, z.zeit! + NICHT_MEHR);

/** Von Hand schon abgeholt (oder die App endete vor dem Aufraeumen)? Dann ist die Ausgabe fertig, auch wenn der Token inzwischen eingeloest ist. */
async function schonAbgeholt(u: Umgebung, z: AusgabeZustand): Promise<boolean> {
  return (await zustandAnzeigen(u))?.k === z.k;
}

async function fertig(u: Umgebung, z: AusgabeZustand): Promise<SchrittErgebnis> {
  await loeschen(u);
  return { stand: 'fertig', weiter: 'fertig', k: z.k };
}

async function einreichen(u: Umgebung, w: AusgabeWege, z: AusgabeZustand, nichtSenden = false): Promise<SchrittErgebnis> {
  const { r, a } = rahmenAus(z);
  if (await schonAbgeholt(u, z)) return fertig(u, z);
  const zuSpaet = await vorbeiVorab(u, z.zeit! + NICHT_MEHR);
  if (!(await aufKette(u, z))) {
    const alter = Math.floor(u.jetzt() / 1000) - z.zeit!;
    if (zuSpaet()) throw new AusgabeGescheitert('die Kette hat die Ausgabe nicht angenommen, es ist nichts gebunden', 'kette');
    if (nichtSenden || alter > AUFTRAG_ALT - SENDEN_RESERVE) return { stand: 'eingereicht', weiter: 'warten', k: z.k };
    // Vor jedem Senden: Liegen Bestellung und Basen noch da? Sonst wuerde ein
    // Token bezahlt, an den niemand kommt. Kein AusgabeGescheitert, denn ein
    // frueheres Einreichen kann noch gelten. Den Schluessel der Inhaberin prueft
    // nur das erste Einreichen (abholenMoeglich): Jedes Lesen fragt nach
    // Biometrie oder Code, das ginge nicht bei jedem Versuch. Fehlte seither
    // allein er, wuerde die Deckung trotzdem gebunden.
    if (!(await bestellungPasst(u, z))) fehler('die Bestellung zu dieser Ausgabe liegt nicht mehr im Geraet, sie wird nicht noch einmal eingereicht', 'reihenfolge');
    await chiffrateSichern(u, z.bestellung!.basen_verschluesselt!);
    // Dieselbe Ausgabe noch einmal ist harmlos: Zu einem K gibt es auf der Kette hoechstens einen Token.
    const best = z.bestaetigungen as string[];
    best.forEach((sig, i) => {
      if (!unterschriftVon(sBestaetigungNachricht(z.k!, z.wurzel!, z.n, z.t, a.los!, i + 1, z.proben!, z.zeit!, z.tol), sig, a.los![i])) fehler(`Bestaetigung ${i + 1} passt nicht`, 'geraet');
    });
    const q = ausgabeAngabenBauen(await schluesselVon(w, z.ausgeber), a, r, best);
    await senden(u, `${u.apiBasis}/quanten-w/s_ausgeben`, { wallet: z.ausgeber, zeit: z.zeit, quanten_w: q }, 4096, 'Ausgabe');
    if (!(await aufKette(u, z))) return { stand: 'eingereicht', weiter: 'warten', k: z.k };
  }
  await schreiben(u, { ...z, stand: 'ausgegeben' });
  return { stand: 'ausgegeben', weiter: 'sofort', k: z.k };
}

async function tokenHolen(u: Umgebung, z: AusgabeZustand): Promise<SchrittErgebnis> {
  if (await schonAbgeholt(u, z)) return fertig(u, z);
  if (!(await aufKette(u, z))) {
    // Der Block mit der Ausgabe gilt doch nicht (oder ein anderer Knoten antwortet):
    // zurueck, dann reicht `eingereicht` sie noch einmal ein oder wartet.
    await schreiben(u, { ...z, stand: 'eingereicht' });
    return { stand: 'eingereicht', weiter: 'warten', k: z.k };
  }
  await chiffrateSichern(u, z.bestellung!.basen_verschluesselt!);
  await abholen(u, z.k!, z.validatoren);
  return fertig(u, z);
}

/**
 * Ab wann (Sekunden) sich die Ausgabe abbrechen laesst: 0 = sofort, null = der
 * Token stand zuletzt auf der Kette (abbrechen sieht noch einmal nach). Ab dem
 * Einreichen erst, wenn sie nicht mehr in einen Block kommen kann
 * (NICHT_MEHR); vorher waere die Deckung vielleicht gebunden und der Token
 * verloren.
 */
export function abbrechenAb(z: AusgabeZustand): number | null {
  if (z.stand === 'ausgegeben') return null;
  return z.stand === 'eingereicht' ? z.zeit! + NICHT_MEHR + 1 : 0;
}

/**
 * Die Ausgabe aufgeben und die Bestellung der Inhaberin dazu loeschen. Erst die
 * Ausgabe, dann die Bestellung: Endet die App dazwischen, bleibt eine
 * Bestellung ohne Ausgabe, nie eine Ausgabe ohne Bestellung. Gibt es die
 * Bestellung nicht mehr, ist nichts zu schuetzen, und es geht in jedem Stand.
 * Eine Bestellung, die nicht zu dieser Ausgabe gehoert, bleibt.
 * { zu }: nur die Ausgabe mit dieser Kennung; eine andere bleibt unberuehrt.
 * Eine Ausgabe, die zu einer Zahlung gehoert (AusgabeZustand.zu), gibt nur diese
 * auf (lib/quantenSZahlung.ts): Ohne ihre Kennung wirft es.
 *
 * Hat die Person zu dieser Bestellung schon von Hand einen Token abgeholt,
 * bleibt er im Geraet, und nur die Ausgabe geht weg: sofort, wenn es der Token
 * dieser Ausgabe ist oder sie noch nicht eingereicht war, sonst erst, wenn sie
 * nicht mehr in einen Block kommen kann. Steht der eigene Token dann doch auf
 * der Kette, kommt TokenAufKette mit seinem K: Mit der Ausgabe ginge K verloren,
 * und die Deckung bliebe gebunden. Erst nach einer eigenen Rueckfrage, die K
 * zeigt, raeumt { tokenAufgeben: K } auf.
 *
 * Ebenso, wenn der eigene Token auf der Kette steht und der Schluessel der
 * Inhaberin fehlt (Nr. 222, schluesselFehlt): Abholen kann ihn dann niemand
 * mehr. Darauf muss es nicht warten, denn der Token steht schon da.
 *
 * Ist der Zustand der Ausgabe nicht wiederherzustellen (AusgabeVerloren),
 * raeumt es ihn nur mit { verlorenAufraeumen: true } auf (nach einer eigenen
 * Rueckfrage der Seite), und die Bestellung bleibt: Vielleicht steht der Token
 * schon auf der Kette, dann laesst er sich mit K noch von Hand abholen. Was
 * mit ihr geschieht, entscheidet danach vergessen().
 */
export function abbrechen(u: Umgebung, opt?: { verlorenAufraeumen?: boolean; tokenAufgeben?: string; zu?: string }): Promise<void> {
  return nacheinander(async () => {
    let z: AusgabeZustand | null;
    try {
      z = await ausgabeLesen(u);
    } catch (e) {
      if (opt?.verlorenAufraeumen !== true || !(e instanceof AusgabeVerloren)) throw e;
      return loeschen(u);
    }
    if (!z || (opt?.zu !== undefined && z.zu !== opt.zu)) return;
    if (z.zu !== undefined && opt?.zu === undefined) fehler('die Ausgabe gehoert zu einer Zahlung', 'reihenfolge');
    const da = await inhaberinLesen(u);
    const abgeholt = da?.k !== undefined;
    if (da && da.k !== z.k && (z.stand === 'eingereicht' || z.stand === 'ausgegeben')) {
      const frei = await nichtMehr(u, z);
      const steht = (frei || !abgeholt) && (await eigenerAufKette(u, z));
      if (!frei && !steht) fehler('die Ausgabe ist eingereicht und kann noch gelten', 'reihenfolge');
      if (steht) {
        if (!abgeholt && !(await schluesselFehlt(u))) fehler('der Token steht schon auf der Kette', 'reihenfolge');
        if (opt?.tokenAufgeben !== z.k) throw new TokenAufKette(z.k!);
      }
    }
    // Bis die Ausgabe geloescht ist, sperrt ihr Anker eine neue Bestellung von
    // Hand. Danach kann eine mit denselben Angaben entstehen: Nur die von eben geht weg.
    const eigene = da && !abgeholt && bestellungVon(z, da) ? bestellungMerkmal(da.basenHash) : undefined;
    await loeschen(u);
    if (eigene) await vergessen(u, { nur: (i) => i !== null && i.k === undefined && bestellungMerkmal(i.basenHash) === eigene });
  });
}

/**
 * Ist der Token der Ausgabe { zu } auf der Kette beendet? Dann nur ihren Zustand
 * loeschen und true; Bestellung und Token im Geraet bleiben, wie sie sind. Fuer
 * die Zahlung (lib/quantenSZahlung.ts), die K kennt und damit allein zu Ende
 * geht, wenn der Zustand der Inhaberin fehlt.
 */
export function beendeteVergessen(u: Umgebung, zu: string): Promise<boolean> {
  return nacheinander(async () => {
    const z = await ausgabeLesen(u);
    if (z?.zu !== zu || z.k === undefined || (await standAufKette(u, z.k))?.tot !== true) return false;
    await loeschen(u);
    return true;
  });
}

/** Wie aufKette, aber ein K, das fremd belegt ist, ist nicht der eigene Token, auch wenn die Ausgabe noch gelten kann. */
async function eigenerAufKette(u: Umgebung, z: AusgabeZustand): Promise<boolean> {
  rahmenAus(z); // Passt schon der eigene Zustand nicht, sagt das nichts ueber die Kette: Dann wirft es.
  try {
    return await aufKette(u, z);
  } catch (e) {
    if (e instanceof QuantenSFehler && e.art === 'pruefung') return false;
    throw e;
  }
}

/** So viele Schritte macht eine Runde hoechstens am Stueck (es gibt sechs Staende). */
const SCHRITTE_JE_RUNDE = 8;

/** Eine Runde fuer automatikStarten (quantenSAutomatik.ts): Schritte, bis einer warten muss oder die Ausgabe fertig ist. */
export function ausgabeRunde(u: Umgebung, w: AusgabeWege, melden?: (e: SchrittErgebnis) => void): () => Promise<'weiter' | 'fertig'> {
  return async () => {
    for (let i = 0; i < SCHRITTE_JE_RUNDE; i++) {
      const e = await ausgabeSchritt(u, w);
      melden?.(e);
      if (e.weiter !== 'sofort') return e.weiter === 'fertig' ? 'fertig' : 'weiter';
    }
    return 'weiter';
  };
}

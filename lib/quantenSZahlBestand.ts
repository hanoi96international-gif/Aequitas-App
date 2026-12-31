// Quantengeld QK3/QA2: der Vorrat an Token fuer Zahlungen im Geraet, und wie ein
// Token hineinkommt (aequitas forschung/quantengeld/UMSTELLUNG.md 3.4). Bausteine
// ohne Netz und Speicher: quantenSZahlAusgabe.ts.
//
// Die Wallet ist Ausgeber und Inhaberin zugleich. Ein Token durchlaeuft:
//
//   vormerken    Basen y und K stehen fest, y ist an die Validatoren verschluesselt.
//                Jeder Validator misst seinen Abschnitt; Nachfragen kostet nichts.
//   beauftragt   Alle haben gemessen, die Ausgabezeit steht fest. Jeder liefert seine
//                Antwort: Blaetter, Ergebnisse fuer die Inhaberin und die Zaehlung.
//   beantwortet  Die Messung bestuende (zahlAuswerten), x ist gesichert. Jeder
//                Validator bestaetigt genau diese Ausgabe.
//   eingereicht  ZUERST gesichert, dann an die Kette. Ab hier kann der Betrag gebunden
//                sein. Weiter geht es erst, wenn der Knoten bei zwei Fragen, zwischen denen
//                mehr als FEST liegt, dasselbe sagt: Der neueste Block kann zurueckfallen,
//                dann reicht das Geraet noch einmal ein.
//   bereit       Der Token steht genau so auf der Kette und kann bezahlen.
//   vorgelegt    Er bezahlt gerade. Diesen und den naechsten Stand setzt quantenSZahlen.ts.
//   beendet      Die Kette hat geurteilt. y, x und Salz bleiben, bis das Urteil eine Weile
//                steht: Der neueste Block kann zurueckfallen.
//
// WAS GEHEIM IST: y und x. Zusammen mit dem Schluessel der Wallet bezahlt, wer sie
// hat. Darum kommt y aus dem Zufall des Geraets und nicht aus der Wallet: Ein
// gestohlener Schluessel allein genuegt nicht. Der ganze Vorrat liegt verschluesselt in
// der Ablage, sein Schluessel im sicheren Speicher (geheimAblage.ts). Geht das Geraet
// verloren, kommt der Wert am Ende der Laufzeit von selbst in die Wallet zurueck.
//
// Jeder Schritt laesst sich nach einem Abbruch wiederholen, ohne einen zweiten Token
// zu erzeugen: K gehoert der Wallet und steht vor dem ersten Auftrag fest, und die
// Kette gibt jedes K nur einmal aus. Alle Schritte laufen nacheinander.
import {
  QuantenSFehler, abschnitt, adresseVon, basenVerschluesseln, bitsZuHex, fehlerMeldung, hexZuBits, mitArt, unterschreiben, type QuantenSArt,
} from './quantenS';
import { DECKUNG_MIN, schluesselAus } from './quantenSAusgeber';
import { SENDEN_RESERVE, antwortLesen } from './quantenSAusgeberRunde';
import { TOL_DIENST, V_DIENST_MAX, objektAus, registerStand, schluesselVon, senden, vorbei, vorbeiVorab, vormerkNachricht, type AusgabeWege } from './quantenSDienstAusgabe';
import { apiPruefen, holeJson, validatorSchluessel, type Speicher, type Umgebung, type ValidatorAngabe } from './quantenSInhaberin';
import { AUFTRAG_VORAUS } from './quantenSPraepAuftrag';
import { holeZahlungAb } from './quantenSPraeparator';
import type { Antwort } from './quantenSPraeparieren';
import { AblageVerloren, geheimAblage, zufallHex } from './geheimAblage';
import {
  PROBE_KEINE, zahlAntwortPruefen, zahlAuftragBauen, zahlAusgabeAngaben, zahlAuswerten, zahlBestaetigenAnfrage, zahlBestaetigungGueltig, zahlGroesse, zahlRahmenPruefen,
  type ZahlRahmen,
} from './quantenSZahlAusgabe';
import { zahlungK, type ZahlVorlage } from './quantenSVorlage';
import { einheitlich } from './quantenSZahlAblauf';
import { LAEUFT_AB_MAX, LAUFZEIT_MIN } from './quantenSZahlung';

/** So viele Token haelt das Geraet hoechstens: Mehr Eintraege hat ein Mensch im Register nicht (quantenWJeMenschHoechstens). */
export const BESTAND_MAX = 32;
/** So viele Auftraege ohne ausgegebenen Token nimmt ein Validator je Mensch an (offenJePraeger im Knoten). */
export const OFFEN_MAX = 4;
/** Token und Aufgegebene zusammen */
const EINTRAEGE_MAX = BESTAND_MAX + OFFEN_MAX;
/** quantenSZahlungAlt: So lange ab der Ausgabezeit nimmt die Kette die Ausgabe an. */
const AUSGABE_ALT = 3600;
/** quantenSZahlungBehalten: Danach kann die Ausgabe in keinen Block mehr kommen (Fenster, Vorlauf, Buchzeit, eine Stunde fuer die Uhren). So lange merkt sich die Kette auch, dass ein Token beendet ist. */
export const AUSGABE_NICHT_MEHR = AUSGABE_ALT + AUFTRAG_VORAUS + 120 + 3600;
/** Eine Auskunft des Knotens gilt, wenn er sie nach mehr als FEST Sekunden wiederholt; was er dazwischen sagt, zaehlt nur, wenn die App gefragt hat. Endgueltig ist ein Block nach etwa fuenf Minuten. */
export const FEST = 600;
const NOTE_MAX = 65536;
/**
 * Zeichen: eine Antwort eines Validators und alle zu einem Token. Echte sind bei fuenf
 * Validatoren und 1760 Stellen zusammen rund 640.000 lang. Die Ablage fasst unter Android
 * 6 MB fuer alles; OFFEN_MAX Token belegen davon hoechstens gut die Haelfte.
 */
export const ANTWORT_MAX = 250_000;
export const ANTWORTEN_MAX = 800_000;

const BESTAND = geheimAblage('aequitas.quantenS.zahl.bestand', 1024 * 1024);
const ANTWORT = 'aequitas.quantenS.zahl.antwort.';
const ADRESSE = /^0x[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;

/** Aus diesem Token wird nichts mehr, und es ist nichts gebunden: tokenAufgeben, dann neu beginnen. */
export class TokenGescheitert extends QuantenSFehler {}

/** Zu einem eigenen Token steht eine Vorlage auf der Kette, die nicht von diesem Geraet kommt: Jemand hat den Schluessel der Wallet. */
export class FremdeVorlage extends QuantenSFehler {
  constructor(readonly k: string) {
    super('zu diesem Token steht eine fremde Vorlage auf der Kette', 'kette');
  }
}

function fehler(text: string, art: QuantenSArt): never {
  throw new QuantenSFehler(text, art);
}
const jetztSek = (u: Umgebung): number => Math.floor(u.jetzt() / 1000);

export type TokenStand = 'vormerken' | 'beauftragt' | 'beantwortet' | 'eingereicht' | 'bereit' | 'vorgelegt' | 'beendet';
/** Noch kein Token auf der Kette. */
export const UNTERWEGS: readonly TokenStand[] = ['vormerken', 'beauftragt', 'beantwortet', 'eingereicht'];
const STAENDE: readonly TokenStand[] = [...UNTERWEGS, 'bereit', 'vorgelegt', 'beendet'];

export interface ZahlToken {
  stand: TokenStand;
  k: string;
  kZufall: string;
  /** Wallet, Ausgeber und Inhaberin zugleich */
  ausgeber: string;
  n: number;
  t: number;
  tol: number;
  /** Mikro-AEQ */
  deckung: number;
  validatoren: ValidatorAngabe[];
  /** Basen der Inhaberin (hex), geheim; '' nach dem Ende (siehe salz) */
  y: string;
  /** bis `bereit`: Schluessel der Validatoren und y je Abschnitt, an sie verschluesselt */
  schluessel?: string[];
  basen?: string[];
  /** ab `beauftragt`: Ausgabezeit (Sekunden) */
  zeit?: number;
  /** ab `beantwortet`: Wurzel und Ergebnisse der Inhaberin (hex, geheim) */
  wurzel?: string;
  x?: string;
  /** `beantwortet` und `eingereicht` */
  bestaetigungen?: (string | null)[];
  /** `eingereicht`: was der Knoten dazu sagt, und seit wann (Sekunden) */
  sagt?: 'lebt' | 'fehlt' | 'beendet';
  seit?: number;
  /** ab `bereit`: Ende der Laufzeit (Sekunden) */
  laeuftAb?: number;
  /** ab `vorgelegt`: was die Person freigegeben hat, und das Salz der Bindung (geheim). Solange es da ist, kann das Urteil noch zurueckfallen. */
  vorlage?: ZahlVorlage;
  salz?: string;
  /** `vorgelegt`: y und x sind hinausgegangen, oder gleich danach. Der Token wird nie wieder `bereit`. */
  preisgegeben?: boolean;
  /** `vorgelegt`: t Validatoren haben die Messung; die App darf zu. */
  offengelegt?: boolean;
  /** `vorgelegt`: t Validatoren melden, dass die Messung nicht besteht; der Wert kommt am Ende der Laufzeit zurueck. */
  durchgefallen?: boolean;
  /** `beendet`: das Urteil der Kette; `unklar`: Sie hatte den Token schon vergessen, als die App nachsah */
  urteil?: ZahlUrteil;
  /** `beendet`, solange y, x und Salz noch da sind: seit wann das Geraet dieses Urteil sieht (Sekunden) */
  urteilSeit?: number;
}
export type ZahlUrteil = 'bezahlt' | 'zurueck' | 'abgelaufen' | 'unklar';
/** Eine Zahlung, die noch laeuft oder deren Urteil noch zurueckfallen kann. */
export const zahlungOffen = (z: ZahlToken): boolean => z.stand === 'vorgelegt' || (z.stand === 'beendet' && z.salz !== undefined);

/**
 * Aufgegeben, aber bei den Validatoren beauftragt: Dort belegt er seinen Platz (OFFEN_MAX),
 * bis die Ausgabe in keinen Block mehr kommen kann. Gemerkt wird nur das.
 */
interface Aufgegeben {
  stand: 'aufgegeben';
  k: string;
  zeit: number;
}
type Eintrag = ZahlToken | Aufgegeben;
const istToken = (z: Eintrag): z is ZahlToken => z.stand !== 'aufgegeben';

// ------------------------------------------------------------ Speicher

let reihe: Promise<unknown> = Promise.resolve();
/** Alles, was den Vorrat aendert, laeuft nacheinander; ein Fehler haelt das Naechste nicht auf. */
export function bestandNacheinander<T>(f: () => Promise<T>): Promise<T> {
  const lauf = reihe.then(f, f);
  reihe = lauf.catch(() => undefined);
  return lauf;
}

/** Alles im Bestand, auch die Aufgegebenen, solange sie noch einen Platz belegen. */
async function alles(u: Umgebung): Promise<Eintrag[]> {
  const roh = await BESTAND.lesen(u);
  if (roh === null) return [];
  let liste: Eintrag[] | null = null;
  try {
    liste = JSON.parse(roh) as Eintrag[] | null;
  } catch {
    // bleibt null
  }
  const gut = (z: Eintrag | null): boolean => !!z && HEX64.test(z.k) && (z.stand === 'aufgegeben' ? Number.isSafeInteger(z.zeit) : STAENDE.includes(z.stand));
  if (!Array.isArray(liste) || liste.length > EINTRAEGE_MAX || !liste.every(gut)) throw new AblageVerloren('Token im Geraet unlesbar', 'geraet');
  return liste.filter((z) => istToken(z) || jetztSek(u) <= z.zeit + AUSGABE_NICHT_MEHR);
}
const allesSichern = (u: Umgebung, liste: Eintrag[]): Promise<void> => BESTAND.schreiben(u, JSON.stringify(liste));

/** Der Vorrat im Geraet, auch die Token, die noch unterwegs sind. Wirft AblageVerloren, wenn er nicht wiederherzustellen ist. */
export async function bestandLesen(u: Umgebung): Promise<ZahlToken[]> {
  return (await alles(u)).filter(istToken);
}

/** z ablegen: ersetzt den Token mit demselben K, sonst kommt er dazu. Ein beendeter kommt ans Ende: So stehen sie in der Folge, in der sie zu Ende gingen. Nur in bestandNacheinander. */
export async function tokenSichern(u: Umgebung, z: ZahlToken): Promise<ZahlToken> {
  let liste = await alles(u);
  const i = liste.findIndex((x) => x.k === z.k);
  if (i < 0 || z.stand === 'beendet') liste = [...liste.filter((x) => x.k !== z.k), z];
  else liste[i] = z;
  await allesSichern(u, liste);
  return z;
}

function ablageVon(u: Umgebung): Speicher {
  return u.ablage ?? fehler('keine Ablage auf diesem Geraet', 'geraet');
}

const antwortName = (z: ZahlToken, x: number): string => `${ANTWORT}${z.k}.${x}`;

async function antwortenLoeschen(u: Umgebung, z: ZahlToken): Promise<void> {
  for (let x = 1; x <= z.validatoren.length; x++) await ablageVon(u).loeschen(antwortName(z, x));
}

// ------------------------------------------------------------ Beginnen

export interface TokenWunsch {
  /** Diese Wallet soll es sein; ist es inzwischen eine andere, beginnt nichts. */
  ausgeber?: string;
  /** Mikro-AEQ */
  deckung: number;
  /** in der Reihenfolge der Abschnitte */
  validatoren: ValidatorAngabe[];
  /** Schwelle (Vorgabe: mehr als die Haelfte) */
  t?: number;
}

/** Guthaben fuer alles, was noch nicht auf der Kette gebunden ist. */
async function gedeckt(w: AusgabeWege, ausgeber: string, bedarf: number): Promise<void> {
  const da = await w.kontostand(ausgeber);
  if (!Number.isSafeInteger(da) || da < bedarf) fehler('Guthaben der Wallet reicht nicht', 'kette');
}

export const offene = (liste: ZahlToken[]): ZahlToken[] => liste.filter((z) => UNTERWEGS.includes(z.stand));
/** Eingereicht, und der Knoten nennt den Token schon: Sein Betrag steht nicht mehr im Guthaben. */
export const gebucht = (z: ZahlToken): boolean => z.stand === 'eingereicht' && z.sagt === 'lebt';
/** Steht der Betrag noch im Guthaben und kann noch abgehen? Kommt die Ausgabe in keinen Block mehr, ist das entschieden, so oder so. */
export const ausstehend = (z: ZahlToken, jetzt: number): boolean => UNTERWEGS.includes(z.stand) && !gebucht(z) && (z.zeit === undefined || jetzt <= z.zeit + AUSGABE_NICHT_MEHR);

/**
 * Nimmt ein Validator noch einen Auftrag von diesem Geraet an (OFFEN_MAX)? Eingereicht oder
 * aufgegeben belegt ein Token seinen Platz, bis die Ausgabe in keinen Block mehr kommen
 * kann. Davor belegt er ihn, bis er aufgegeben ist, denn so lange koennen seine Antworten
 * in der Ablage liegen (ANTWORTEN_MAX).
 */
export async function platzFrei(u: Umgebung): Promise<boolean> {
  const jetzt = jetztSek(u);
  return (await alles(u)).filter((z) => !istToken(z) || (z.stand === 'eingereicht' ? jetzt <= z.zeit! + AUSGABE_NICHT_MEHR : UNTERWEGS.includes(z.stand))).length < OFFEN_MAX;
}

/**
 * Einen Token beginnen: prueft alles, was sich vorher pruefen laesst, zieht y und den
 * Zufall fuer K, verschluesselt y an die Validatoren und legt alles ab. Bestellt wird
 * erst in tokenSchritt.
 */
export function tokenBeginnen(u: Umgebung, w: AusgabeWege, f: TokenWunsch): Promise<ZahlToken> {
  return bestandNacheinander(async () => {
    if (!Number.isSafeInteger(f.deckung) || f.deckung < DECKUNG_MIN) fehler(`Betrag mindestens ${DECKUNG_MIN} Mikro-AEQ`, 'eingabe');
    const v = f.validatoren.length;
    const t = f.t ?? Math.floor(v / 2) + 1;
    const n = v <= V_DIENST_MAX ? zahlGroesse(TOL_DIENST, t, v) : 0;
    if (n === 0) fehler('Zahl der Validatoren oder Schwelle', 'eingabe');
    const validatoren = f.validatoren.map((a) => ({ adresse: a.adresse.trim().toLowerCase(), api: apiPruefen(a.api) }));
    const an = validatoren.map((a) => a.adresse);
    if (an.some((a) => !ADRESSE.test(a)) || new Set(an).size !== v || new Set(validatoren.map((a) => einheitlich(a.api))).size !== v) fehler('Validatoren: Adresse', 'eingabe');
    const liste = await bestandLesen(u);
    if (liste.length >= BESTAND_MAX) fehler(`hoechstens ${BESTAND_MAX} Token auf einem Geraet`, 'reihenfolge');
    if (!(await platzFrei(u))) fehler(`es sind schon ${OFFEN_MAX} Token unterwegs oder gerade aufgegeben`, 'reihenfolge');
    const ab = await holeZahlungAb(u.fetchFn, u.apiBasis);
    if (ab === null || Math.floor(u.jetzt() / 1000) < ab) fehler('Token fuer Zahlungen sind auf der Kette noch nicht aktiv', 'kette');
    const ausgeber = adresseVon(schluesselAus((await w.wallet.entsperren()).privateKey));
    if (f.ausgeber !== undefined && f.ausgeber.toLowerCase() !== ausgeber) fehler('die Wallet der App ist inzwischen eine andere', 'reihenfolge');
    if (an.includes(ausgeber)) fehler('die eigene Wallet ist einer der Validatoren', 'eingabe');
    if ((await w.istMensch(ausgeber)) !== true) fehler('die Wallet ist kein registrierter Mensch', 'kette');
    await gedeckt(w, ausgeber, liste.reduce((s, z) => (z.ausgeber === ausgeber && ausstehend(z, jetztSek(u)) ? s + z.deckung : s), f.deckung));

    const y = Array.from(zufallBits(u, n), String).join('');
    const kZufall = zufallHex(u, 32);
    const schluessel: string[] = [];
    const basen: string[] = [];
    for (let x = 1; x <= v; x++) {
      const pub = await validatorSchluessel(u, validatoren[x - 1].api);
      const a = abschnitt(n, v, x)!;
      basen.push(mitArt('antwort', () => basenVerschluesseln(pub, an, n, x, ausgeber, y.slice(a.von, a.bis), u.zufall)));
      schluessel.push(pub);
    }
    return tokenSichern(u, { stand: 'vormerken', k: zahlungK(ausgeber, kZufall), kZufall, ausgeber, n, t, tol: TOL_DIENST, deckung: f.deckung, validatoren, y: bitsZuHex(y), schluessel, basen });
  });
}

function zufallBits(u: Umgebung, n: number): Uint8Array {
  const b = u.zufall(n);
  if (!(b instanceof Uint8Array) || b.length !== n || b.every((x) => x === b[0])) fehler('Zufall', 'geraet');
  return b.map((x) => x & 1);
}

// ------------------------------------------------------------ Schritte

export interface TokenErgebnis {
  token: ZahlToken;
  /** sofort: gleich den naechsten Schritt; warten: nach einer Pause wieder fragen; fertig: Der Token ist da (`bereit` oder spaeter). */
  weiter: 'sofort' | 'warten' | 'fertig';
  /** in `vormerken`: so viele Validatoren haben noch nicht gemessen */
  offen?: number;
}

export async function tokenHolen(u: Umgebung, k: string): Promise<ZahlToken> {
  return (await bestandLesen(u)).find((z) => z.k === k) ?? fehler('dieser Token liegt nicht im Geraet', 'reihenfolge');
}

/** Ein Schritt fuer den Token k. Nach jedem Abbruch einfach wieder aufrufen. */
export function tokenSchritt(u: Umgebung, w: AusgabeWege, k: string): Promise<TokenErgebnis> {
  return bestandNacheinander(async () => {
    const z = await tokenHolen(u, k);
    switch (z.stand) {
      case 'vormerken':
        return vormerken(u, w, z);
      case 'beauftragt':
        return antwortenHolen(u, w, z);
      case 'beantwortet':
        return bestaetigen(u, w, z);
      case 'eingereicht':
        return einreichen(u, w, z);
      default:
        return { token: z, weiter: 'fertig' };
    }
  });
}

function rahmenAus(z: ZahlToken): ZahlRahmen {
  if (!z.zeit || !z.schluessel || !z.basen) fehler('Token im Geraet unvollstaendig', 'geraet');
  const r: ZahlRahmen = {
    k: z.k, kZufall: z.kZufall, ausgeber: z.ausgeber, n: z.n, t: z.t, tol: z.tol, zeit: z.zeit, deckung: z.deckung,
    validatoren: z.validatoren.map((a) => a.adresse), schluessel: z.schluessel, basen: z.basen,
  };
  zahlRahmenPruefen(r);
  return r;
}

async function vormerken(u: Umgebung, w: AusgabeWege, z: ZahlToken): Promise<TokenErgebnis> {
  const s = await schluesselVon(w, z.ausgeber);
  const an = z.validatoren.map((a) => a.adresse);
  let offen = 0;
  for (let x = 1; x <= an.length; x++) {
    const chiffrat = z.basen![x - 1];
    const zeit = jetztSek(u);
    const q = {
      n: z.n, x, validatoren: an, basen: '', zeit, praeger: z.ausgeber, praeger_sig: unterschreiben(s, vormerkNachricht(z.ausgeber, z.n, x, an, chiffrat, z.ausgeber, zeit)),
      basen_verschluesselt: chiffrat, inhaberin: z.ausgeber,
    };
    const was = `Validator ${x}, Vormerken`;
    const o = objektAus(await senden(u, `${z.validatoren[x - 1].api}/quanten-w/validator/vormerken`, q, 4096, was), was);
    if (o.x !== x || o.validator !== an[x - 1]) fehler(`${was}: Antwort passt nicht`, 'antwort');
    if (o.status === 'vorgemerkt' || o.status === 'wartet') offen++;
    else if (o.status !== 'gemessen') fehler(`${was}: unbekannter Stand`, 'antwort');
  }
  if (offen > 0) return { token: z, weiter: 'warten', offen };
  // Die Ausgabezeit erst jetzt: Ab ihr hat die Ausgabe eine Stunde.
  return { token: await tokenSichern(u, { ...z, stand: 'beauftragt', zeit: jetztSek(u) }), weiter: 'sofort' };
}

/** Bis zum Einreichen ist nichts gebunden: Ist die Ausgabezeit zu alt, geht es nur mit einem neuen Token. */
function zeitPruefen(u: Umgebung, z: ZahlToken): void {
  if (jetztSek(u) > z.zeit! + AUSGABE_ALT - SENDEN_RESERVE) throw new TokenGescheitert('die Ausgabezeit ist abgelaufen, es ist nichts gebunden', 'kette');
}

function antwortAnnehmen(text: string, x: number, r: ZahlRahmen): Antwort {
  const ans = antwortLesen(text);
  zahlAntwortPruefen(ans, r, x); // auch, dass sie Nummer x traegt: Unterschrieben ist sie von Validator x
  return ans;
}

/** Die gesicherte Antwort des Validators x, noch einmal streng geprueft; null = keine oder eine beschaedigte: Der Validator gibt sie noch einmal her. */
async function antwortAusAblage(u: Umgebung, z: ZahlToken, r: ZahlRahmen, x: number): Promise<{ ans: Antwort; laenge: number } | null> {
  const text = await ablageVon(u).lesen(antwortName(z, x));
  if (text === null) return null;
  try {
    return { ans: antwortAnnehmen(text, x, r), laenge: text.length };
  } catch {
    return null;
  }
}

async function antwortenHolen(u: Umgebung, w: AusgabeWege, z: ZahlToken): Promise<TokenErgebnis> {
  zeitPruefen(u, z);
  const r = rahmenAus(z);
  const s = await schluesselVon(w, z.ausgeber);
  const alle: Antwort[] = [];
  let summe = 0;
  for (let x = 1; x <= z.validatoren.length; x++) {
    let da = await antwortAusAblage(u, z, r, x);
    if (!da) {
      const text = await senden(u, `${z.validatoren[x - 1].api}/quanten-w/validator/abschnitt`, zahlAuftragBauen(s, r, x), ANTWORT_MAX, `Validator ${x}, Abschnitt`);
      da = { ans: mitArt('antwort', () => antwortAnnehmen(text, x, r)), laenge: text.length };
      if (summe + da.laenge > ANTWORTEN_MAX) throw new TokenGescheitert('Antworten zu gross fuer die Ablage', 'geraet');
      await ablageVon(u).schreiben(antwortName(z, x), text, false);
    }
    summe += da.laenge;
    alle.push(da.ans);
  }
  let e: ReturnType<typeof zahlAuswerten>;
  try {
    e = zahlAuswerten(s, alle, r);
  } catch (f) {
    // Alle Antworten sind echt, aber mit dieser Messung bestuende keine Zahlung.
    throw new TokenGescheitert(fehlerMeldung(f) || 'Messung nicht auswertbar', 'pruefung');
  }
  return { token: await tokenSichern(u, { ...z, stand: 'beantwortet', wurzel: e.wurzel, x: bitsZuHex(e.x), bestaetigungen: z.validatoren.map(() => null) }), weiter: 'sofort' };
}

async function bestaetigen(u: Umgebung, w: AusgabeWege, z: ZahlToken): Promise<TokenErgebnis> {
  zeitPruefen(u, z);
  const r = rahmenAus(z);
  const wurzel = z.wurzel!;
  const best = [...z.bestaetigungen!];
  const s = await schluesselVon(w, z.ausgeber);
  if (best.some((sig) => sig === null)) {
    const alle: Antwort[] = [];
    for (let x = 1; x <= best.length; x++) {
      const da = await antwortAusAblage(u, z, r, x);
      if (!da) {
        // Fehlt oder beschaedigt: zurueck, dann holt der naechste Schritt sie neu. Eingereicht ist noch nichts.
        const { wurzel: _w, x: _x, bestaetigungen: _b, ...rest } = z;
        return { token: await tokenSichern(u, { ...rest, stand: 'beauftragt' }), weiter: 'warten' };
      }
      alle.push(da.ans);
    }
    for (let x = 1; x <= best.length; x++) {
      if (best[x - 1] !== null) continue;
      const was = `Validator ${x}, Bestaetigen`;
      const o = objektAus(await senden(u, `${z.validatoren[x - 1].api}/quanten-w/validator/bestaetigen`, zahlBestaetigenAnfrage(s, r, alle, wurzel, x), 4096, was), was);
      if (!zahlBestaetigungGueltig(r, wurzel, x, o.bestaetigung)) fehler(`${was}: nicht ueber diese Ausgabe unterschrieben`, 'pruefung');
      best[x - 1] = o.bestaetigung;
      await tokenSichern(u, { ...z, bestaetigungen: best });
    }
  }
  // Was schon eingereicht ist und noch im Guthaben steht, zaehlt mit: Sonst reichte ein gesunkenes Guthaben fuer einen und die App reichte zwei ein.
  await gedeckt(w, z.ausgeber, (await bestandLesen(u)).reduce((s, x) => (x.ausgeber === z.ausgeber && x.stand === 'eingereicht' && ausstehend(x, jetztSek(u)) ? s + x.deckung : s), z.deckung));
  if (!(await registerStand(u)).frei) fehler('im Netz ist gerade kein Platz fuer einen weiteren Token', 'kette');
  // Ab hier kann der Betrag gebunden sein: zuerst sichern, dann einreichen.
  return einreichen(u, w, await tokenSichern(u, { ...z, stand: 'eingereicht', bestaetigungen: best }));
}

/**
 * `lebt`: genau dieser Token, mit dem Ende seiner Laufzeit, seinem Wert (Mikro-AEQ, die
 * Umlaufabgabe kann ihn senken) und ob er schon eine Vorlage hat; `anders`: K steht dort mit
 * anderen Angaben; `beendet`, mit dem Urteil der Kette; `fehlt`.
 */
export type KettenLage = { lage: 'lebt'; ab: number; wert: number; vorgelegt: boolean } | { lage: 'fehlt' } | { lage: 'beendet'; urteil: unknown } | { lage: 'anders'; feld: string };

export async function tokenAufKette(u: Umgebung, z: ZahlToken): Promise<KettenLage> {
  const { status, json } = await holeJson(u, `${u.apiBasis}/quanten-w/note?k=${z.k}`, NOTE_MAX);
  if (status === 404) return { lage: 'fehlt' };
  const o = json as Record<string, unknown> | null;
  if (!o || typeof o !== 'object' || o.k !== z.k) fehler('Token auf der Kette nicht lesbar', 'antwort');
  if (o.tot === true) return { lage: 'beendet', urteil: o.urteil };
  const soll: Record<string, unknown> = { probe_art: PROBE_KEINE, inhaber: z.ausgeber, n: z.n, t: z.t, v: z.validatoren.length, tol: z.tol, wurzel: z.wurzel, deckung: z.deckung };
  for (const [feld, wert] of Object.entries(soll)) if (o[feld] !== wert) return { lage: 'anders', feld };
  if (!Number.isSafeInteger(o.laeuft_ab) || (o.laeuft_ab as number) < z.zeit! + LAUFZEIT_MIN || (o.laeuft_ab as number) > LAEUFT_AB_MAX) fehler('Token auf der Kette: Laufzeit', 'antwort');
  if (!Number.isSafeInteger(o.wert_mikro) || (o.wert_mikro as number) < 0) fehler('Token auf der Kette ohne Wert', 'antwort');
  return { lage: 'lebt', ab: o.laeuft_ab as number, wert: o.wert_mikro as number, vorgelegt: o.vorlage !== undefined };
}

/**
 * Was wurde aus der eingereichten Ausgabe? `offen`, bis der Knoten seine Auskunft nach mehr
 * als FEST wiederholt; sagt er etwas anderes, beginnt die Frist neu. `nichts` heisst: Es ist
 * nichts gebunden, und das aendert sich nicht mehr. Das gilt nur, wenn der Token fehlt und
 * der Knoten davor schon Bloecke hatte, in die die Ausgabe nicht mehr kam, oder wenn seine
 * Laufzeit vorbei ist. Alles andere passt nicht zu diesem Geraet, das y und x noch nie
 * hergab: Dann wirft es, und der Token bleibt.
 */
async function ausgang(u: Umgebung, z: ZahlToken): Promise<{ token: ZahlToken; ist: 'offen' | 'nichts' } | { token: ZahlToken; ist: 'lebt'; ab: number }> {
  const zuSpaet = await vorbeiVorab(u, z.zeit! + AUSGABE_NICHT_MEHR);
  const wiederholt = z.seit === undefined ? () => false : await vorbeiVorab(u, z.seit + FEST);
  const st = await tokenAufKette(u, z);
  if (st.lage === 'anders') fehler(`Token auf der Kette ist ein anderer (${st.feld})`, 'pruefung');
  if (st.lage === 'beendet' && (st.urteil !== 'abgelaufen' || !(await vorbei(u, z.zeit! + LAUFZEIT_MIN)))) fehler('der Knoten nennt den Token beendet, das kann noch nicht sein', 'antwort');
  const jetzt = jetztSek(u);
  const neu = z.sagt !== st.lage || z.seit === undefined || z.seit > jetzt;
  if (neu) z = await tokenSichern(u, { ...z, sagt: st.lage, seit: jetzt });
  // Erst nach dem Sichern: Gebucht ist der Token auch mit einer fremden Vorlage.
  if (st.lage === 'lebt' && st.vorgelegt) throw new FremdeVorlage(z.k);
  if (neu || !wiederholt()) return { token: z, ist: 'offen' };
  if (st.lage === 'lebt') return { token: z, ist: 'lebt', ab: st.ab };
  return { token: z, ist: st.lage === 'beendet' || zuSpaet() ? 'nichts' : 'offen' };
}

async function einreichen(u: Umgebung, w: AusgabeWege, z: ZahlToken): Promise<TokenErgebnis> {
  await antwortenLoeschen(u, z); // Ab hier braucht sie niemand mehr.
  if (jetztSek(u) <= z.zeit! + AUSGABE_ALT - SENDEN_RESERVE && (await tokenAufKette(u, z)).lage === 'fehlt') {
    // Nannte der Knoten ihn schon, ist der Block zurueckgefallen: Die Frist beginnt neu, auch wenn er ihn gleich wieder nennt.
    if (z.sagt === 'lebt') z = await tokenSichern(u, { ...z, sagt: 'fehlt', seit: jetztSek(u) });
    // Dieselbe Ausgabe noch einmal ist harmlos: Zu einem K gibt es hoechstens einen Token.
    const q = zahlAusgabeAngaben(await schluesselVon(w, z.ausgeber), rahmenAus(z), z.wurzel!, z.bestaetigungen as string[]);
    await senden(u, `${u.apiBasis}/quanten-w/s_ausgeben`, { wallet: z.ausgeber, zeit: z.zeit, quanten_w: q }, 4096, 'Ausgabe');
  }
  const a = await ausgang(u, z);
  if (a.ist === 'nichts') throw new TokenGescheitert('aus der Ausgabe ist nichts geworden, es ist nichts gebunden', 'kette');
  if (a.ist !== 'lebt') return { token: a.token, weiter: 'warten' };
  const { schluessel: _s, basen: _b, bestaetigungen: _g, sagt: _l, seit: _t, ...rest } = a.token;
  return { token: await tokenSichern(u, { ...rest, stand: 'bereit', laeuftAb: a.ab }), weiter: 'fertig' };
}

/** y und x als Bits, wie sie die Offenlegung braucht: ab `bereit`, bis sie geloescht sind. */
export function tokenMessung(z: ZahlToken): { y: string; x: string } {
  if ((z.stand !== 'bereit' && !zahlungOffen(z)) || !z.x) fehler('der Token ist noch nicht oder nicht mehr bereit', 'reihenfolge');
  return { y: hexZuBits(z.y, z.n), x: hexZuBits(z.x, z.n) };
}

/**
 * Einen Token aufgeben, aus dem nichts wird: vor dem Einreichen jederzeit, danach nur,
 * wenn feststeht, dass nichts gebunden ist (ausgang). Einen Token, der lebt, gibt es nicht
 * auf: Ohne y und x laege sein Wert bis zum Ende der Laufzeit fest.
 */
export function tokenAufgeben(u: Umgebung, k: string): Promise<void> {
  return bestandNacheinander(async () => {
    const z = await tokenHolen(u, k);
    if (!UNTERWEGS.includes(z.stand)) fehler('der Token steht schon auf der Kette', 'reihenfolge');
    if (z.stand === 'eingereicht' && (await ausgang(u, z)).ist !== 'nichts') fehler('die Ausgabe ist eingereicht und kann noch gelten', 'reihenfolge');
    await antwortenLoeschen(u, z);
    const rest = (await alles(u)).filter((x) => x.k !== k);
    await allesSichern(u, z.zeit === undefined ? rest : [...rest, { stand: 'aufgegeben', k, zeit: z.zeit }]);
  });
}

/** So viele beendete Token bleiben als Verlauf im Geraet stehen, die neuesten. */
export const BEENDETE_MAX = 10;

/**
 * Den Bestand in Ordnung halten: Ein bereiter Token, dessen Laufzeit vorbei ist und den
 * die Kette beendet nennt oder schon vergessen hat, wird `beendet` (sein Wert ist
 * zurueck). Von den beendeten, die nichts Geheimes mehr halten, bleiben die neuesten
 * BEENDETE_MAX. Fehlt ein Token auf der Kette nur gerade, bleibt er.
 */
export function bestandAufraeumen(u: Umgebung): Promise<void> {
  return bestandNacheinander(async () => {
    for (const z of await bestandLesen(u)) {
      if (z.stand !== 'bereit' || !(await vorbei(u, z.laeuftAb!))) continue;
      const vergessen = await vorbei(u, z.laeuftAb! + AUSGABE_NICHT_MEHR); // vor der Frage nach dem Token, siehe vorbeiVorab
      const { lage } = await tokenAufKette(u, z);
      if (lage !== 'beendet' && !(lage === 'fehlt' && vergessen)) continue;
      const { x: _x, ...rest } = z;
      await tokenSichern(u, { ...rest, stand: 'beendet', y: '', urteil: 'abgelaufen' });
    }
    const liste = await alles(u);
    const zuviel = liste.filter((z) => z.stand === 'beendet' && !zahlungOffen(z)).slice(0, -BEENDETE_MAX);
    if (zuviel.length > 0) await allesSichern(u, liste.filter((z) => !zuviel.includes(z)));
  });
}

/** Ist der Bestand nicht mehr lesbar (AblageVerloren): alles wegraeumen, nach der Bestaetigung der Person. Der Wert der Token kommt am Ende ihrer Laufzeit zurueck. Lesbares raeumt es nicht weg; Antworten zu Token, die noch unterwegs waren, bleiben liegen, an die Wallet verschluesselt. */
export function bestandVerwerfen(u: Umgebung): Promise<void> {
  return bestandNacheinander(async () => {
    const lesbar = await bestandLesen(u).then(() => true, (e: unknown) => {
      if (e instanceof AblageVerloren) return false;
      throw e;
    });
    if (lesbar) fehler('der Vorrat ist lesbar', 'reihenfolge');
    await BESTAND.loeschen(u);
  });
}

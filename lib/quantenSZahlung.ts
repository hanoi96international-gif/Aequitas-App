// Quantengeld, Bezahlen ohne Handarbeit (QA3b, Teil 2): eine ganze Zahlung mit
// EINER Bestaetigung der Person. zahlungFreigeben nimmt Empfaenger und Betrag;
// danach macht zahlungSchritt alles Weitere, bis der Token eingeloest ist:
//
//   ausgabe     Ein Token wird ueber den Dienst der Validatoren ausgegeben
//               (lib/quantenSDienstAusgabe.ts). Annahmestelle 0 ist die
//               empfangende Person, Stelle 1 die eigene Wallet. Scheitert eine
//               Ausgabe, ohne etwas zu binden, beginnt sie neu, zusammen
//               hoechstens VERSUCHE_MAX-mal.
//   bezahlen    Der Token liegt im Geraet. Er wird gebunden (die Kette nimmt das
//               Pfand), Stelle 0 gewaehlt und die Vorlage unterschrieben
//               (einloesen in lib/quantenSInhaberin.ts) und gesichert.
//   zugestellt  Die Vorlage geht ueber den Briefkasten an die empfangende
//               Person (vorlageSenden in lib/quantenSEingang.ts), alle
//               SENDEN_ALLE Sekunden noch einmal, bis die Kette den Token
//               beendet. Kommt keine Antwort, versucht sie es in wachsendem
//               Abstand.
//   zurueckholen Es wird nicht bezahlt, aber der Token ist schon ausgegeben: Die
//               eigene Wallet loest ihn als Stelle 1 selbst ein
//               (zahlungZurueckholen), und die Deckung kommt zurueck.
//   aufgeben    Es wird nichts bezahlt; Ausgabe und Bestellung werden
//               weggeraeumt. Ein eigener Stand, damit eine abgebrochene Zahlung
//               nach einem Absturz nicht weiterlaeuft.
//   beendet     Das Ergebnis, bis die Seite es quittiert (zahlungAbbrechen) oder
//               die naechste Zahlung beginnt.
//
// WAS DIE PERSON FREIGIBT: Empfaenger (Adresse und Schluessel) und Betrag stehen
// nur in zahlungFreigeben fest und liegen im sicheren Speicher (nichts Geheimes,
// darum ohne Abfrage). Vor dem Binden prueft bezahlen, dass der Token genau
// diesen Wert hat, die Stelle 0 diese Person ist und das Pfand das ist, das zu
// diesem Betrag gehoert (pfandFuer). Zahlungen an die eigene Wallet und an
// Adressen, die kein registrierter Mensch sind, lehnt zahlungFreigeben ab.
//
// DIE FREIGABE GILT FREIGABE_GILT SEKUNDEN, nach der Uhr des Geraets oder der des
// Knotens, was zuerst ablaeuft. Danach reicht die App keinen Token mehr ein, auch
// keinen, den sie schon einmal gesendet hat, und einen ausgegebenen gibt sie
// nicht mehr weiter, ohne noch einmal zu fragen (weiter: 'bestaetigen', dann
// zahlungErneuern).
//
// REIHENFOLGE: K des Tokens ist in der Zahlung gesichert, bevor seine Ausgabe
// eingereicht wird, die Vorlage, bevor sie hinausgeht, und jeder Schritt laesst
// sich nach einem Abbruch wiederholen. Eine neue Ausgabe beginnt erst, wenn die
// vorige nachweislich gescheitert ist (AusgabeGescheitert). So gibt es zu einer
// Freigabe hoechstens einen Token, und der geht nur an diese Person.
//
// GEHT NUR DER ZUSTAND DER AUSGABE VERLOREN (AusgabeVerloren), braucht die Zahlung
// ihn nicht mehr, sobald der Token auf der Kette steht: Sie kennt K und die
// Validatoren, bei denen er ausgegeben ist, und mit der Bestellung und dem
// Schluessel der Inhaberin holt sie ihn selbst ab.
//
// WANN EINE AUSGABE ALS GESCHEITERT GILT: Kennt der Knoten den Token einer
// eingereichten Ausgabe nicht, oder nennt er unter K einen anderen, loescht das
// Geraet Ausgabe, Bestellung und Schluessel erst nach dem Fenster der Kette und nur,
// wenn der Knoten es ueber ENDE_PRUEFEN Sekunden hinweg sagt.
//
// WAS DIESER ZAHLUNG GEHOERT, erkennt sie an ihrer Kennung (Ausgabe), am Merkmal
// der Basen (Bestellung) und an K (Token). Anderes im Geraet nimmt sie nie fuer
// sich und raeumt sie nie weg.
//
// WANN EIN TOKEN ALS BEENDET GILT: Erst wenn der Knoten es ueber ENDE_PRUEFEN
// Sekunden hinweg sagt, loescht das Geraet Schluessel und Vorlage; eine einzelne
// falsche Antwort kostet nichts. Hat das Geraet fuer den Token noch keine Maske
// gewuerfelt, ist er sicher nicht gebunden, und die Kette kann ihn nur mit seiner
// Laufzeit beenden (anmelden geht erst nach Bindung und Wahl). Nennt der Knoten ein
// anderes Urteil, oder `abgelaufen` frueher als LAUFZEIT_MIN nach der ersten Freigabe, ist
// das ein Fehler, und nichts wird geloescht. Danach muss das Geraet dem Knoten
// glauben: Verschluckt er eine Bindung und sagt dann ENDE_PRUEFEN lang, der Token
// sei beendet, loescht es den Schluessel eines Tokens, der noch lebt. Ebenso, wenn er
// einen nie gebundenen nach LAUFZEIT_MIN so lange `abgelaufen` nennt: Dessen Wert
// kommt mit dem echten Ende der Laufzeit zurueck, bei einem Token ohne Laufzeit nie.
// Vergisst die Kette den Token, bevor ENDE_PRUEFEN um ist, gilt das Urteil, das die
// Zahlung schon gesehen hat (`urteil`).
//
// DAS PFAND kommt nicht mit dem Ende der Zahlung zurueck, sondern sieben Tage
// spaeter. Sein K steht dann in der Liste der Pfaender
// (lib/quantenSPfandListe.ts), und pfaenderHolen holt es.
//
// LAUFZEIT: Loest niemand den Token ein, geht seine Deckung mit dem Ende seiner
// Laufzeit an den Ausgeber zurueck (quanten_w_laufzeit.go im Knoten). Das ist die
// eigene Wallet, oder nach einem Umzug die heutige Wallet dieses Menschen; die
// Zahlung endet mit `zurueckgeholt`. Ein Token von vor dem Stichtag der Kette laeuft
// nicht ab: Dann bleiben Deckung und Pfand gebunden.
//
// GRENZEN: Eine Zahlung je Geraet zugleich. Sieht das Geraet das Ende nicht, solange
// die Kette es nennt (etwa acht Tage), endet die Zahlung mit `unbekannt`, und ein nie
// gebundener Token bleibt liegen, bis die Person ihn auf der Token-Seite wegraeumt.
// Ebenso, wenn eine Fassung der App ohne `erste` die Freigabe spaeter als LAUFZEIT_MIN
// vor dem Ende erneuert hat: Dann gilt der Token hier als zu jung.
import { ethers } from 'ethers';
import { QuantenSFehler, adresseVon, basenHash, pubVon, unterschreiben, unterschriftVon, vorlageText, type KettenStand, type QuantenSArt } from './quantenS';
import { DECKUNG_MIN, schluesselAus } from './quantenSAusgeber';
import { Hindernis, pfandFuer } from './quantenSDeckung';
import {
  AusgabeGescheitert,
  AusgabeVerloren,
  NICHT_MEHR,
  V_DIENST_MAX,
  abbrechen,
  abbrechenAb,
  ausgabeLesen,
  ausgabeSchritt,
  beendeteVergessen,
  beginnen,
  bestellungMerkmal,
  bestellungVon,
  knotenZeit,
  schluesselVon,
  vorbei,
  type AusgabeWege,
  type AusgabeZustand,
} from './quantenSDienstAusgabe';
import { vorlageSenden } from './quantenSEingang';
import { PFAENDER_MAX, pfaenderLesen, pfandMerken } from './quantenSPfandListe';
import {
  NochNichtAufKette,
  SCHLUESSEL,
  SCHLUESSEL_WEG,
  ZustandVerloren,
  abholen,
  chiffrateLesen,
  chiffrateSichern,
  einloesen,
  pfandVorBindung,
  schluesselFassung,
  schluesselFehlt,
  stand as standAufKette,
  stelleSchluesselPruefen,
  vergessen,
  zustandAnzeigen,
  zustandLesen as inhaberinLesen,
  type Stelle,
  type Umgebung,
  type ValidatorAngabe,
  type Vorlage,
  type Zustand,
} from './quantenSInhaberin';
import { OeffnungFehltNoch, annahmeVorbereiten, nachweisVergessen, vorlageLesen } from './quantenSStelle';

export const ZAHLUNG = 'aequitas.quantenS.zahlung';
export const ZAHLUNG_VORLAGE = 'aequitas.quantenS.zahlung.vorlage';
/** So lange (Sekunden) gilt eine Freigabe, bis der Token bezahlt sein muss. */
export const FREIGABE_GILT = 2 * 86400;
/** So lange (Sekunden) nach der ersten Freigabe laeuft sicher kein Token ab. Die Laufzeit selbst legt die Kette fest (quantenWLaufzeit im Knoten); sie muss deutlich laenger sein, sonst haelt die App jedes echte Ende zuerst fuer falsch. */
export const LAUFZEIT_MIN = 30 * 86400;
/** So viele Ausgaben beginnt eine Zahlung hoechstens; der Dienst misst je Mensch nur wenige am Tag. */
export const VERSUCHE_MAX = 3;
/** Groesste Zeit (Sekunden), die `laeuft_ab` nennen darf: Ende des Jahres 9999, damit sie als Datum darstellbar bleibt. */
export const LAEUFT_AB_MAX = 253_402_300_799;
/** Mit einem Token, dessen Laufzeit so bald (Sekunden) endet, bindet das Zurueckholen kein Pfand mehr: Der Wert kommt dann von allein. */
const EIGEN_REST = 3600;
/** So lange (Sekunden) liegt ein Brief im Briefkasten (briefkasten.go im Knoten). */
const BRIEF_LIEGT = 8 * 86400;
/** Abstand (Sekunden) zwischen zwei Sendungen derselben Vorlage; je Paar liegen hoechstens 64 Briefe (briefkasten.go im Knoten). */
export const SENDEN_ALLE = 12 * 3600;
/** Nach einer Sendung ohne Antwort: der erste Abstand (Sekunden) bis zur naechsten, danach jedes Mal doppelt so lang, hoechstens SENDEN_ALLE. In acht Tagen sind das hoechstens etwa 25 Briefe. */
export const SENDEN_WIEDER = 120;
/** So lange (Sekunden) muss der Knoten den Token beendet nennen (oder in `ausgabe` nicht kennen), bis das Geraet Schluessel und Vorlage loescht. */
export const ENDE_PRUEFEN = 600;
/** So lange (Sekunden) wartet das Zurueckholen still darauf, dass die Validatoren die Oeffnung herausgeben; danach nennt jeder Schritt den Grund und versucht es weiter. */
export const OEFFNUNG_STILL = 3600;
/** So lange wartet ein Schritt hoechstens auf Bindung oder Wahl; danach kommt der naechste, und Abbrechen und Anzeigen kommen dran. */
const BINDEN_WARTEN_MS = 60_000;
const ZAHLUNG_TEXT_MAX = 2048;
/** Beim Sichern von K muss so viel frei bleiben: fuer die Felder, die danach noch dazukommen. */
const ZAHLUNG_RESERVE = 256;
const ID = /^[0-9a-f]{32}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const ADRESSE = /^0x[0-9a-f]{40}$/;

function fehler(text: string, art: QuantenSArt): never {
  throw new QuantenSFehler(text, art);
}

/** Der Zustand der Zahlung ist beschaedigt oder von einer anderen Fassung der App; nur zahlungAbbrechen mit { verlorenAufraeumen: true } raeumt ihn weg. */
export class ZahlungVerloren extends QuantenSFehler {}

/**
 * Der Token dieser Zahlung ist nur noch aufzugeben: Das Geraet kann ihn nicht mehr
 * verwenden. Die Seite nennt K, den Verlust und, wenn er ablaeuft, wann der Wert
 * zurueckkommt, und ruft dann zahlungAbbrechen mit { tokenAufgeben: k }.
 */
export class VerlustBestaetigen extends QuantenSFehler {
  constructor(
    readonly k: string,
    /** Mikro-AEQ, die verloren gehen oder erst mit dem Ende der Laufzeit (laeuftAb) zurueckkommen: der Wert des Tokens */
    readonly deckung: number,
    /** Mikro-AEQ Pfand, das mit ihm gebunden ist; ohne Laufzeit geht es verloren, wenn ihn niemand mehr einloest; 0 = noch keines */
    readonly pfand: number,
    /** Die Vorlage ging schon hinaus: Die empfangende Person kann den Token noch einloesen. */
    readonly gesendet: boolean,
    /** Sekunden: Loest ihn bis dahin niemand ein, geht der Wert an die eigene Wallet zurueck; null = er laeuft nicht ab, oder der Knoten nennt keine glaubhafte Zeit */
    readonly laeuftAb: number | null,
  ) {
    super('der Token dieser Zahlung laesst sich nur noch aufgeben', 'reihenfolge');
  }
}

export type ZahlungStand = 'ausgabe' | 'bezahlen' | 'zugestellt' | 'zurueckholen' | 'aufgeben' | 'beendet';
/**
 * eingeloest: bezahlt. zurueckgeholt: nicht bezahlt, die Deckung ist wieder auf
 * der eigenen Wallet, eingeloest von ihr selbst oder nach dem Ende der Laufzeit.
 * tot: Die Annahme ist endgueltig gescheitert. unbekannt:
 * Der Token ist beendet, aber dieses Geraet weiss nicht, wer die Deckung bekommen
 * hat (die Kette nennt das Urteil nicht mehr, oder jemand hat den Token von Hand
 * vorgelegt). verloren: Das Geraet kann den Token nicht mehr verwenden, die
 * Person hat ihn aufgegeben. Ging die Vorlage vorher schon hinaus (`gesendet`),
 * kann die empfangende Person ihn trotzdem noch einloesen: Dann ist doch bezahlt.
 * Bei den anderen dreien wurde nichts bezahlt.
 */
export type ZahlungErgebnis = 'eingeloest' | 'zurueckgeholt' | 'tot' | 'unbekannt' | 'verloren' | 'gescheitert' | 'abgelaufen' | 'abgebrochen';
/** Die Urteile der Kette, mit denen ein Token endet. */
const URTEILE = ['eingeloest', 'tot', 'abgelaufen'] as const;
type Urteil = (typeof URTEILE)[number];
const STAENDE: ZahlungStand[] = ['ausgabe', 'bezahlen', 'zugestellt', 'zurueckholen', 'aufgeben', 'beendet'];
const ERGEBNISSE: ZahlungErgebnis[] = ['eingeloest', 'zurueckgeholt', 'tot', 'unbekannt', 'verloren', 'gescheitert', 'abgelaufen', 'abgebrochen'];

export interface Zahlung {
  stand: ZahlungStand;
  /** zufaellige Kennung; ihre Ausgabe traegt dieselbe (AusgabeZustand.zu) */
  id: string;
  /** empfangende Person: Annahmestelle 0 */
  an: Stelle;
  /** Mikro-AEQ */
  deckung: number;
  ausgeber: string;
  /** Sekunden: Freigabe durch die Person, nach der Uhr des Geraets und der des Knotens */
  zeit: number;
  knoten: number;
  /** nach zahlungErneuern: `zeit` der ersten Freigabe; aelter ist der Token nie */
  erste?: number;
  /** gescheiterte Ausgaben */
  versuche: number;
  /** Merkmal ihrer letzten Bestellung (bestellungMerkmal), sobald es eine gibt */
  bestellung?: string;
  /** der Token: gesichert, bevor seine Ausgabe eingereicht wird */
  k?: string;
  /** mit K gesichert: die Validatoren seiner Ausgabe, in der Reihenfolge der Abschnitte. Mit ihnen geht es weiter, auch wenn die App heute andere nennt. */
  validatoren?: ValidatorAngabe[];
  /** `zugestellt`: Sekunden, seit die Vorlage gesichert ist, der letzte Versuch, sie zu senden (0 = noch keiner), und wie viele seit der letzten Antwort des Briefkastens; `zurueckholen`: seit wann */
  seit?: number;
  gesendet?: number;
  ohneAntwort?: number;
  /** `zugestellt`: Sekunden der letzten Sendung, die der Briefkasten annahm. Scheitert danach eine, bleibt es, bis der Brief verfallen ist (BRIEF_LIEGT); fehlt es, liegt dort keiner. */
  angekommen?: number;
  /** Die Person will nicht mehr bezahlen. In `ausgabe`: zurueckholen, sobald der Token da ist. In `bezahlen`: Er war schon fuer die empfangende Person gewaehlt; weiter geht es nur mit einer neuen Freigabe. */
  zurueck?: true;
  /** `zurueckholen`: Fehlversuche des Tokens vor der eigenen Anmeldung */
  angemeldet?: number;
  /** `zurueckholen`: Die eigene Rechnung oder die Kette weist den Token ab. offen: So war es beim letzten Schritt, und die App hat ihn nicht angemeldet; der naechste rechnet neu. trotzdem: Die Person will es so, bis die Kette ihn beendet. */
  untauglich?: 'offen' | 'trotzdem';
  /** mit `untauglich: 'offen'`: Sekunden, das Ende der Laufzeit, wie die Kette es zuletzt nannte; danach kommt der Wert von allein. Fehlt es, hat der Token keine. */
  laeuftAb?: number;
  /** Sekunden: Seitdem nennt der Knoten den Token beendet, in `ausgabe`: kennt er ihn nicht (ENDE_PRUEFEN) */
  ende?: number;
  /** nur mit `ende`: das Urteil, das der Knoten dabei zuletzt nannte. Es gilt weiter, wenn die Kette den Token danach vergisst. */
  urteil?: Urteil;
  /** ab `aufgeben` */
  ergebnis?: ZahlungErgebnis;
}

export interface ZahlungWege extends AusgabeWege {
  /** Die heutigen Validatoren fuer eine neue Ausgabe, in der Reihenfolge der Abschnitte (validatorKennung in lib/quantenSStelle.ts). */
  validatoren: () => Promise<ValidatorAngabe[]>;
}

export interface ZahlungSchritt {
  stand: ZahlungStand;
  /**
   * sofort: gleich weiter; warten: nach einer Pause; spaeter: Es ist bezahlt,
   * die empfangende Person ist dran; aufladen: Auf der Wallet fehlt Guthaben fuer
   * das Pfand (`pfand`, Mikro-AEQ); bestaetigen: Die Freigabe ist abgelaufen
   * (zahlungErneuern); fertig: Es gibt nichts mehr zu tun.
   */
  weiter: 'sofort' | 'warten' | 'spaeter' | 'aufladen' | 'bestaetigen' | 'fertig';
  k?: string;
  pfand?: number;
  /** mit `bestaetigen`: Sekunden; dann endet die Laufzeit des Tokens, und sein Wert kommt von allein zurueck. Fehlt es, hat er keine. */
  laeuftAb?: number;
  /** vor `beendet`: vorlaeufig, solange das Ende des Tokens noch geprueft wird (ENDE_PRUEFEN) */
  ergebnis?: ZahlungErgebnis;
}

// ------------------------------------------------------------ Zustand

const jetztSek = (u: Umgebung): number => Math.floor(u.jetzt() / 1000);
const ganz = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;

const validatorenGut = (v: unknown): boolean =>
  Array.isArray(v) && v.length > 0 && v.length <= V_DIENST_MAX && v.every((a) => typeof a?.adresse === 'string' && ADRESSE.test(a.adresse) && typeof a.api === 'string');

/** Die laufende oder zuletzt beendete Zahlung; null = keine. */
export async function zahlungLesen(u: Umgebung): Promise<Zahlung | null> {
  const roh = await u.speicher.lesen(ZAHLUNG);
  if (roh === null) return null;
  let z: Partial<Zahlung> | null = null;
  try {
    z = roh.length <= ZAHLUNG_TEXT_MAX ? (JSON.parse(roh) as Partial<Zahlung> | null) : null;
  } catch {
    // unten: Form
  }
  const nachToken = z?.stand === 'bezahlen' || z?.stand === 'zugestellt' || z?.stand === 'zurueckholen';
  const gut =
    !!z && typeof z === 'object' && STAENDE.includes(z.stand as ZahlungStand) && typeof z.id === 'string' && ID.test(z.id) &&
    typeof z.an?.adresse === 'string' && ADRESSE.test(z.an.adresse) && typeof z.an.schluessel === 'string' &&
    ganz(z.deckung) && typeof z.ausgeber === 'string' && ADRESSE.test(z.ausgeber) && ganz(z.zeit) && ganz(z.knoten) && (z.erste === undefined || ganz(z.erste)) && ganz(z.versuche) &&
    (z.bestellung === undefined || HEX64.test(z.bestellung)) && (z.ende === undefined || ganz(z.ende)) && (z.urteil === undefined || URTEILE.includes(z.urteil)) &&
    (z.k === undefined ? !nachToken : HEX64.test(z.k)) && (z.validatoren === undefined ? !nachToken : validatorenGut(z.validatoren)) && (z.stand !== 'zugestellt' || (ganz(z.seit) && ganz(z.gesendet) && ganz(z.ohneAntwort))) &&
    (z.stand !== 'zurueckholen' || ganz(z.seit)) && (z.angemeldet === undefined || ganz(z.angemeldet)) && (z.zurueck === undefined || z.zurueck === true) && (z.angekommen === undefined || ganz(z.angekommen)) &&
    (z.untauglich === undefined || z.untauglich === 'offen' || z.untauglich === 'trotzdem') && (z.laeuftAb === undefined || (ganz(z.laeuftAb) && z.laeuftAb <= LAEUFT_AB_MAX)) &&
    ((z.stand !== 'aufgeben' && z.stand !== 'beendet') || ERGEBNISSE.includes(z.ergebnis as ZahlungErgebnis));
  if (!gut) throw new ZahlungVerloren('Zahlung im Geraet beschaedigt', 'geraet');
  return z as Zahlung;
}

async function schreiben(u: Umgebung, z: Zahlung, reserve = 0): Promise<Zahlung> {
  const roh = JSON.stringify(z);
  if (roh.length > ZAHLUNG_TEXT_MAX - reserve) fehler('Zahlung zu gross fuer den Speicher', 'geraet');
  await u.speicher.schreiben(ZAHLUNG, roh, false);
  return z;
}

let reihe: Promise<unknown> = Promise.resolve();
/** Freigeben, Schritte und Abbrechen laufen nacheinander; ein Fehler haelt den naechsten nicht auf. */
function nacheinander<T>(f: () => Promise<T>): Promise<T> {
  const lauf = reihe.then(f, f);
  reihe = lauf.catch(() => undefined);
  return lauf;
}

// ------------------------------------------------------------ Freigabe

/** Die Ausgabe zu dieser Zahlung beginnen; s ist der Schluessel der eigenen Wallet (z.ausgeber). */
async function ausgabeBeginnen(u: Umgebung, w: ZahlungWege, z: Zahlung, s: string): Promise<void> {
  await beginnen(u, w, { deckung: z.deckung, stellen: [z.an, { adresse: z.ausgeber, schluessel: pubVon(s) }], validatoren: await w.validatoren(), zu: z.id });
}

export interface Auftrag {
  /** empfangende Person */
  an: Stelle;
  /** Mikro-AEQ */
  deckung: number;
}

const laeuftNoch = (z: Zahlung | null): boolean => z !== null && z.stand !== 'aufgeben' && z.stand !== 'beendet';

/**
 * Vor jedem Schritt von Hand (app/quanten-token.tsx): Laeuft eine Zahlung, sind
 * Bestellung und Token im Geraet ihre. Von Hand abgeholt, vorgelegt oder
 * vergessen, ginge ihr Wert verloren oder an eine andere Stelle. Wirft auch, wenn
 * die Zahlung nicht lesbar ist.
 */
export async function handwegFrei(u: Umgebung): Promise<void> {
  if (laeuftNoch(await zahlungLesen(u))) fehler('auf diesem Geraet laeuft eine Zahlung (Seite Bezahlen); von Hand geht es erst danach', 'reihenfolge');
}

/** Stimmt der Auftrag fuer sich, und laeuft keine andere Zahlung? */
async function auftragPruefen(u: Umgebung, f: Auftrag): Promise<Stelle> {
  const an = stelleSchluesselPruefen(f.an);
  if (!Number.isSafeInteger(f.deckung) || f.deckung < DECKUNG_MIN) fehler(`Betrag mindestens ${DECKUNG_MIN} Mikro-AEQ`, 'eingabe');
  if (laeuftNoch(await zahlungLesen(u))) fehler('es laeuft schon eine Zahlung', 'reihenfolge');
  if ((await pfaenderLesen(ablageVon(u))).length >= PFAENDER_MAX) throw new Hindernis('pfaender', 'zu viele offene Pfaender', 'reihenfolge');
  return an;
}

/** Darf diese Wallet an diese Person bezahlen? */
async function paarPruefen(w: ZahlungWege, an: Stelle, ausgeber: string): Promise<void> {
  if (ausgeber === an.adresse) throw new Hindernis('selbst', 'eine Zahlung an die eigene Wallet', 'eingabe');
  if ((await w.istMensch(an.adresse)) !== true) throw new Hindernis('empfaenger', 'die empfangende Wallet ist kein registrierter Mensch', 'kette');
}

/** Ist das Geraet frei fuer einen Token? Nur zu rufen, wenn keine Zahlung laeuft: Eine Ausgabe, die trotzdem zu einer gehoert, hat ihren Eintrag verloren (zahlungAbbrechen). */
async function geraetFrei(u: Umgebung): Promise<void> {
  const a = await ausgabeLesen(u);
  if (a?.zu !== undefined) throw new ZahlungVerloren('der Eintrag der Zahlung zu einer Ausgabe auf diesem Geraet fehlt', 'geraet');
  if (a || (await zustandAnzeigen(u))) throw new Hindernis('belegt', 'auf diesem Geraet liegt schon ein Token, eine Bestellung oder eine Ausgabe', 'reihenfolge');
}

/**
 * Dieselben Pruefungen vorab, mit der gesperrten Wallet: Der Ablauf ruft es, bevor
 * er der Person die Zahlung vorlegt, und noch einmal, bevor dafuer Geld aus dem
 * Tresor geht. Es aendert nichts und ersetzt nichts: zahlungFreigeben prueft alles
 * noch einmal. Liegt noch der Rest einer aufgegebenen Zahlung da, raeumt ihn erst
 * zahlungFreigeben weg; so lange bleibt nur offen, ob das Geraet danach frei ist.
 */
export function zahlungVorpruefen(u: Umgebung, w: ZahlungWege, f: Auftrag & { ausgeber: string }): Promise<void> {
  return nacheinander(async () => {
    const an = await auftragPruefen(u, f);
    if ((await w.istMensch(f.ausgeber)) !== true) throw new Hindernis('absender', 'die Wallet ist kein registrierter Mensch', 'kette');
    await paarPruefen(w, an, f.ausgeber.toLowerCase());
    if ((await zahlungLesen(u))?.stand !== 'aufgeben') await geraetFrei(u);
  });
}

/**
 * Wartet die Zahlung dieser Wallet ueber diesen Betrag noch auf ihr Pfand? Fragt
 * die Kette. Es laeuft in der Reihe der Schritte: Bindet gerade einer, ist er
 * danach fertig. Beim Zurueckholen kurz vor dem Ende der Laufzeit (EIGEN_REST)
 * wartet sie auf keines mehr, weil dann auch der Schritt nicht mehr bindet.
 */
export function pfandFehlt(u: Umgebung, f: { deckung: number; ausgeber: string }): Promise<boolean> {
  return nacheinander(async () => {
    const z = await zahlungLesen(u);
    if (!z || (z.stand !== 'bezahlen' && z.stand !== 'zurueckholen') || z.deckung !== f.deckung || z.ausgeber !== f.ausgeber.toLowerCase()) return false;
    if ((await inhaberinLesen(u))?.k !== z.k || (await pfandOffen(u, z)) === null) return false;
    const st = z.stand === 'zurueckholen' ? await standAufKette(u, z.k!) : null;
    return st === null || !(await endetBald(u, z, st, EIGEN_REST));
  });
}

/**
 * Die Freigabe der Person: genau diesen Betrag an genau diese Person, von genau
 * dieser Wallet (`ausgeber`; ist gerade eine andere offen, wirft es). Prueft
 * alles, was sich vorher pruefen laesst (dazu beginnen in
 * lib/quantenSDienstAusgabe.ts: Guthaben, eigene Wallet, Validatoren), und
 * sichert die Zahlung. Wirft es oder endet die App dabei, ist nichts
 * freigegeben: Bis alles geprueft ist, steht die Zahlung als `aufgeben` da, und
 * der naechste Schritt raeumt nur auf.
 */
export function zahlungFreigeben(u: Umgebung, w: ZahlungWege, f: Auftrag & { ausgeber: string }): Promise<Zahlung> {
  return nacheinander(async () => {
    const an = await auftragPruefen(u, f);
    const alt = await zahlungLesen(u);
    if (alt?.stand === 'aufgeben') await aufgeben(u, alt);
    const s = schluesselAus((await w.wallet.entsperren()).privateKey);
    const ausgeber = adresseVon(s);
    if (ausgeber !== f.ausgeber.toLowerCase()) fehler('die Wallet hat seit der Bestaetigung gewechselt', 'reihenfolge');
    await paarPruefen(w, an, ausgeber);
    await geraetFrei(u);
    const id = u.zufall(16);
    if (!(id instanceof Uint8Array) || id.length !== 16) fehler('Zufall', 'geraet');
    const z: Zahlung = { stand: 'aufgeben', id: ethers.hexlify(id).slice(2), an, deckung: f.deckung, ausgeber, zeit: jetztSek(u), knoten: await knotenZeit(u), versuche: 0, ergebnis: 'abgebrochen' };
    await schreiben(u, z);
    try {
      await ausgabeBeginnen(u, w, z, s);
    } catch (e) {
      // Scheitert das Aufraeumen, holt es der naechste Schritt nach.
      await abbrechen(u, { zu: z.id }).then(() => u.speicher.loeschen(ZAHLUNG)).catch(() => undefined);
      throw e;
    }
    const frei: Zahlung = { ...z, stand: 'ausgabe', ergebnis: undefined };
    try {
      return await schreiben(u, frei);
    } catch (e) {
      // Steht der Eintrag trotzdem, gilt die Freigabe; sonst zeigte die Seite einen Fehler, und die Zahlung liefe weiter.
      if ((await zahlungLesen(u))?.stand !== 'ausgabe') throw e;
      return frei;
    }
  });
}

/**
 * Wann die Laufzeit des Tokens endet, wie die Kette es nennt (`laeuft_ab`); null =
 * er hat keine. Frueher als LAUFZEIT_MIN nach der ersten Freigabe kann sie nicht
 * enden (wie in ketteFragen): Dann gilt die Angabe nicht.
 */
function laeuftAbVon(z: Zahlung, st: KettenStand): number | null {
  const ab = st.laeuft_ab;
  return ganz(ab) && ab >= (z.erste ?? z.zeit) + LAUFZEIT_MIN && ab <= LAEUFT_AB_MAX ? ab : null;
}

/** Endet die Laufzeit des lebenden Tokens in weniger als `rest` Sekunden, oder ist sie schon vorbei? */
async function endetBald(u: Umgebung, z: Zahlung, st: KettenStand, rest: number): Promise<boolean> {
  const ab = laeuftAbVon(z, st);
  return ab !== null && (await knotenZeit(u)) + rest > ab;
}

/**
 * Die Person bestaetigt eine abgelaufene Freigabe noch einmal: derselbe Betrag,
 * dieselbe Person. Endet die Laufzeit des Tokens, bevor die neue Freigabe
 * (FREIGABE_GILT) und danach die Zeit im Briefkasten (BRIEF_LIEGT) vorbei sind,
 * wirft es Hindernis `laeuftAb`: Die andere Person bekaeme vielleicht nichts mehr.
 * Das gilt auch, wenn das Pfand schon liegt; Zurueckholen geht dann noch. Ist die
 * Person schon gewaehlt, geht nur noch das Bezahlen.
 */
export function zahlungErneuern(u: Umgebung, w: ZahlungWege): Promise<Zahlung> {
  return nacheinander(async () => {
    const z = await zahlungLesen(u);
    if (z?.stand !== 'bezahlen') fehler('keine Zahlung, die eine neue Freigabe braucht', 'reihenfolge');
    await schluesselVon(w, z.ausgeber);
    const st = await standAufKette(u, z.k!);
    if (st && st.gewaehlt !== true && (await endetBald(u, z, st, FREIGABE_GILT + BRIEF_LIEGT))) {
      throw new Hindernis('laeuftAb', 'die Laufzeit des Tokens endet bald, sein Wert kommt dann von allein zurueck', 'reihenfolge');
    }
    return schreiben(u, { ...z, erste: z.erste ?? z.zeit, zeit: jetztSek(u), knoten: await knotenZeit(u), zurueck: undefined });
  });
}

/**
 * Die Person will nicht mehr bezahlen. Ist noch nichts gebunden, raeumt der
 * naechste Schritt auf (Ergebnis `abgebrochen`); sonst holt er den Token zurueck,
 * sobald er da ist: binden (mit Pfand, wie beim Bezahlen), Stelle 1 waehlen,
 * selbst einloesen. Endet die Laufzeit eines ungebundenen Tokens in EIGEN_REST,
 * bindet er nicht mehr und wartet, bis der Wert von allein kommt. Wie zahlungAbbrechen, aber auch nach dem Einreichen. Ist die
 * Vorlage schon unterschrieben (`zugestellt`), wirft es: Dann ist bezahlt.
 * { trotzdem: K }, nach einer eigenen Rueckfrage: Der Token besteht seine
 * Stichprobe nicht (`untauglich`). Die App meldet ihn dann an, bis die Kette ihn
 * nach drei Fehlversuchen beendet. Die Deckung ist verloren (sie geht an das
 * Grundeinkommen), das Pfand kommt nach der Frist zurueck, und das Geraet ist
 * wieder frei. Den dritten Versuch macht die App nur, wenn die Kette das Urteil
 * eindeutig schreibt (annahmeVorbereiten); das tut sie seit dem 22.11.2026.
 */
export function zahlungZurueckholen(u: Umgebung, opt?: { trotzdem?: string }): Promise<Zahlung> {
  return nacheinander(async () => {
    const z = await zahlungLesen(u);
    if (z?.stand === 'ausgabe') return schreiben(u, { ...z, zurueck: true });
    if (z?.stand === 'bezahlen') return zurueckBeginnen(u, z);
    if (z?.stand === 'zurueckholen') {
      if (opt?.trotzdem === undefined) return z;
      if (z.untauglich === undefined || opt.trotzdem !== z.k) fehler('das ist kein Token, den die Kette abweist', 'eingabe');
      return schreiben(u, { ...z, untauglich: 'trotzdem' });
    }
    fehler('keine Zahlung, die sich zurueckholen laesst', 'reihenfolge');
  });
}

const zurueckBeginnen = (u: Umgebung, z: Zahlung): Promise<Zahlung> => schreiben(u, { ...z, stand: 'zurueckholen', seit: jetztSek(u), zurueck: undefined, ende: undefined, urteil: undefined });

/** Ist die Freigabe abgelaufen? Es genuegt, dass eine der beiden Uhren es sagt: Eine verstellte allein verlaengert sie nicht. */
const abgelaufen = async (u: Umgebung, z: Zahlung): Promise<boolean> => jetztSek(u) > z.zeit + FREIGABE_GILT || (await knotenZeit(u)) > z.knoten + FREIGABE_GILT;

/** Ist das die Ausgabe dieser Zahlung, mit genau dem, was die Person freigegeben hat? */
const eigeneAusgabe = (a: AusgabeZustand, z: Zahlung): boolean =>
  a.zu === z.id && a.ausgeber === z.ausgeber && a.deckung === z.deckung && a.stellen[0].adresse === z.an.adresse && a.stellen[1].adresse === z.ausgeber;

/** Ist das die Bestellung dieser Zahlung, oder der Token daraus? Stelle 0 ist die empfangende Person, Stelle 1 die eigene Wallet. */
const gehoertDazu = (i: Zustand, z: Zahlung): boolean =>
  z.bestellung !== undefined && bestellungMerkmal(i.basenHash) === z.bestellung && i.stellen[0] === z.an.adresse && i.stellen[1] === z.ausgeber;

// ------------------------------------------------------------ Schritte

/** Ein Schritt der Zahlung. Nach jedem Abbruch (Netz, App beendet) einfach wieder aufrufen. */
export function zahlungSchritt(u: Umgebung, w: ZahlungWege): Promise<ZahlungSchritt> {
  return nacheinander(async () => {
    const z = await zahlungLesen(u);
    if (!z) fehler('keine laufende Zahlung', 'reihenfolge');
    switch (z.stand) {
      case 'ausgabe':
        return ausgeben(u, w, z);
      case 'bezahlen':
        return bezahlen(u, w, z);
      case 'zugestellt':
        return zustellen(u, w, z);
      case 'zurueckholen':
        return zurueckholen(u, w, z);
      case 'aufgeben':
        return aufgeben(u, z);
      case 'beendet':
        return { stand: 'beendet', weiter: 'fertig', k: z.k, ergebnis: z.ergebnis };
    }
  });
}

/** Was die Zahlung aus ihrer Ausgabe braucht, um ohne sie weiterzukommen: das Merkmal der Bestellung, K und mit K die Validatoren. */
const ausgabeAngaben = (a: AusgabeZustand): Pick<Zahlung, 'bestellung' | 'k' | 'validatoren'> => ({
  bestellung: bestellungMerkmal(a.bestellung?.basen_verschluesselt?.map(basenHash)),
  k: a.k,
  validatoren: a.k === undefined ? undefined : a.validatoren.map(({ adresse, api }) => ({ adresse, api })),
});

/** Diese Angaben in der Zahlung sichern, bevor es weitergeht. Die Frist (ende) beginnt danach neu; ausgeben setzt sie fort, wenn die Ausgabe wieder scheitert. */
async function ausgabeMerken(u: Umgebung, z: Zahlung, a: AusgabeZustand): Promise<Zahlung> {
  const neu = ausgabeAngaben(a);
  neu.bestellung ??= z.bestellung;
  if (neu.bestellung === z.bestellung && neu.k === z.k && z.ende === undefined) return z;
  // Ist K neu, ist noch nichts eingereicht: Reicht der Platz nicht, laesst sich die Zahlung noch abbrechen.
  return schreiben(u, { ...z, ...neu, ende: undefined }, neu.k === z.k ? 0 : ZAHLUNG_RESERVE);
}

/** Sagt der Knoten schon ENDE_PRUEFEN Sekunden lang dasselbe? Der erste Aufruf beginnt die Frist (`ende`), ebenso einer nach einer zurueckgestellten Uhr oder mit einem anderen Urteil. */
async function langGenug(u: Umgebung, z: Zahlung, urteil?: Urteil): Promise<boolean> {
  const jetzt = jetztSek(u);
  const seit = z.ende !== undefined && z.ende <= jetzt && z.urteil === urteil ? z.ende : jetzt;
  if (jetzt >= seit + ENDE_PRUEFEN) return true;
  await schreiben(u, { ...z, ende: seit, urteil });
  return false;
}

/** Soll fuer diese Zahlung nichts mehr eingereicht werden? Dann das Ergebnis, mit dem sie endet, sonst null. */
const willNichtMehr = async (u: Umgebung, z: Zahlung): Promise<'abgebrochen' | 'abgelaufen' | null> => (z.zurueck ? 'abgebrochen' : (await abgelaufen(u, z)) ? 'abgelaufen' : null);

/**
 * Hat das Geraet den Schluessel der Inhaberin und den Token dieser Zahlung, oder
 * alles, um ihn abzuholen? Dazu gehoeren die Chiffrate der Bestellung, es sei
 * denn, die Ausgabe hat noch eine Kopie davon.
 */
async function verwendbar(u: Umgebung, z: Zahlung, kopie: boolean): Promise<boolean> {
  const i = await inhaberinZustand(u);
  if (i === null || !gehoertDazu(i, z)) return false;
  if (i.k === undefined && !kopie && (await chiffrateLesen(u, i)) === null) return false;
  return !(await schluesselFehlt(u));
}

/**
 * Die laufende Ausgabe, wenn es eine gibt. Ist nur ihr Zustand verloren, steht der
 * Token dieser Zahlung aber auf der Kette, und hat das Geraet alles, um ihn
 * abzuholen, braucht es sie nicht mehr: Dann geht sie weg. Ebenso, wenn er schon
 * beendet ist. Sonst wirft es AusgabeVerloren.
 */
async function ausgabeOderWeg(u: Umgebung, z: Zahlung): Promise<AusgabeZustand | null> {
  try {
    return await ausgabeLesen(u);
  } catch (e) {
    if (!(e instanceof AusgabeVerloren) || z.k === undefined) throw e;
    const st = await standAufKette(u, z.k);
    if (!st || (st.tot !== true && !(await verwendbar(u, z, false)))) throw e;
    await abbrechen(u, { verlorenAufraeumen: true });
    return null;
  }
}

async function ausgeben(u: Umgebung, w: ZahlungWege, vorher: Zahlung): Promise<ZahlungSchritt> {
  const a = await ausgabeOderWeg(u, vorher);
  if (a) {
    if (!eigeneAusgabe(a, vorher)) fehler('die laufende Ausgabe gehoert nicht zu dieser Zahlung', 'reihenfolge');
    const z = await ausgabeMerken(u, vorher, a);
    const nichtMehr = await willNichtMehr(u, z);
    if (nichtMehr && abbrechenAb(a) === 0) return aufgebenMit(u, z, nichtMehr);
    try {
      const e = await ausgabeSchritt(u, w, { nichtSenden: nichtMehr !== null });
      return e.weiter === 'fertig' ? await tokenDa(u, z) : { stand: 'ausgabe', weiter: e.weiter, k: e.k };
    } catch (e) {
      // Von Hand abgeholt und verwendet, danach ging der Zustand der Inhaberin ganz oder halb verloren: Fuer das
      // Ergebnis genuegt K. Zuerst geht die Ausgabe weg, den Rest raeumt beenden auf: Endet die App dazwischen, geht es mit K weiter.
      if (z.k !== undefined && !nieGebunden(await inhaberinZustand(u), z) && (await beendeteVergessen(u, z.id))) return tokenDa(u, z);
      if (!(e instanceof AusgabeGescheitert)) throw e;
      if (abbrechenAb(a) !== 0) {
        // Sie war eingereicht: Dass nichts gebunden ist, sagt nur der Knoten. Eine einzelne Antwort genuegt nicht.
        if (!(await langGenug(u, { ...z, ende: vorher.ende }))) return { stand: 'ausgabe', weiter: 'warten', k: z.k };
        // Der eigene Token ist beendet, bevor ihn das Geraet abgeholt hat (seine Laufzeit ist vorbei). Ob das stimmen kann und wie es ausging, entscheidet ketteFragen.
        // Lebt er doch noch, braucht das Abholen die Chiffrate; vielleicht hat nur noch die Ausgabe sie.
        const i = await inhaberinZustand(u);
        if (i !== null && i.k === undefined && gehoertDazu(i, z) && a.bestellung?.basen_verschluesselt) await chiffrateSichern(u, a.bestellung.basen_verschluesselt);
        if (await beendeteVergessen(u, z.id)) return tokenDa(u, z);
      }
      // Mit diesem K geht es nicht weiter, und es ist nichts gebunden.
      await schreiben(u, { ...z, versuche: z.versuche + 1, k: undefined });
      await abbrechen(u, { zu: z.id });
      return { stand: 'ausgabe', weiter: 'warten' };
    }
  }
  const z = vorher;
  // Eine Ausgabe mit K ist fertig geworden (die App endete, bevor das gesichert
  // war), oder jemand hat sie von Hand weggeraeumt. Eine zweite gibt es nicht: Was
  // aus diesem K wurde, sagt die Kette.
  if (z.k !== undefined) return tokenDa(u, z);
  const nichtMehr = await willNichtMehr(u, z);
  if (nichtMehr || z.versuche >= VERSUCHE_MAX) return aufgebenMit(u, z, nichtMehr ?? 'gescheitert');
  if (z.versuche > 0) await resteWeg(u, z);
  await ausgabeBeginnen(u, w, z, await schluesselVon(w, z.ausgeber));
  return { stand: 'ausgabe', weiter: 'sofort' };
}

/** Der Token z.k ist ausgegeben: bezahlen, oder zurueckholen, wenn die Person es sich anders ueberlegt hat. */
async function tokenDa(u: Umgebung, z: Zahlung): Promise<ZahlungSchritt> {
  const neu = z.zurueck ? await zurueckBeginnen(u, z) : await schreiben(u, { ...z, stand: 'bezahlen', ende: undefined });
  return { stand: neu.stand, weiter: 'sofort', k: z.k };
}

/** Das Pfand, das die Kette vor der Bindung des Tokens im Geraet noch nimmt; null = keines (mehr). */
async function pfandOffen(u: Umgebung, z: Zahlung): Promise<number | null> {
  const p = await pfandVorBindung(u);
  if (!p.noetig) return null;
  if (p.betrag !== pfandFuer(z.deckung)) fehler('die Kette verlangt ein anderes Pfand als freigegeben', 'pruefung');
  return p.betrag;
}

/** Binden (mit Pfand der eigenen Wallet), Stelle b waehlen und die Vorlage sichern; ein ZahlungSchritt, wenn fuer das Pfand Guthaben oder noch der Block fehlt. */
async function vorlegen(u: Umgebung, w: ZahlungWege, z: Zahlung, b: 0 | 1): Promise<Vorlage | ZahlungSchritt> {
  let pfand: Parameters<typeof einloesen>[3];
  const betrag = await pfandOffen(u, z);
  if (betrag !== null) {
    const da = await w.kontostand(z.ausgeber);
    if (!Number.isSafeInteger(da) || da < betrag) return { stand: z.stand, weiter: 'aufladen', k: z.k, pfand: betrag };
    const s = await schluesselVon(w, z.ausgeber);
    pfand = { betrag, geber: { adresse: z.ausgeber, unterschreiben: async (m) => unterschreiben(s, m) } };
  }
  try {
    return await vorlageSichern(u, z, await einloesen(u, b, undefined, pfand, BINDEN_WARTEN_MS));
  } catch (e) {
    if (e instanceof NochNichtAufKette) return { stand: z.stand, weiter: 'warten', k: z.k };
    throw e;
  }
}

/** Hat dieses Geraet den Token sicher nie gebunden? Es hat ihn noch nicht abgeholt oder noch keine Maske dafuer. */
const nieGebunden = (i: Zustand | null, z: Zahlung): boolean => i !== null && (i.k === undefined ? gehoertDazu(i, z) : i.k === z.k && i.z === undefined);

/** Die Validatoren des Tokens z.k in der Reihenfolge seiner Abschnitte; nennt die App heute fuer einen eine andere Schnittstelle, gilt die. */
async function validatorenVon(w: ZahlungWege, z: Zahlung): Promise<ValidatorAngabe[]> {
  const heute = await w.validatoren().catch(() => []); // Ohne Antwort gelten die gesicherten Schnittstellen.
  return z.validatoren!.map((v) => heute.find((h) => h.adresse.toLowerCase() === v.adresse) ?? v);
}

/** Der Zustand der Inhaberin zum lebenden Token z.k. Liegt noch seine Bestellung da (der Zustand der Ausgabe ging verloren, bevor er abgeholt war), holt es ihn jetzt ab. */
async function abgeholt(u: Umgebung, w: ZahlungWege, z: Zahlung, i: Zustand | null): Promise<Zustand | null> {
  if (i === null || i.k !== undefined || !gehoertDazu(i, z)) return i;
  await abholen(u, z.k!, await validatorenVon(w, z));
  return inhaberinZustand(u);
}

/** Es geht nur mit einer neuen Freigabe weiter; dazu das Ende der Laufzeit, wenn der Token eines hat. */
const bestaetigen = (z: Zahlung, st: KettenStand): ZahlungSchritt => ({ stand: 'bezahlen', weiter: 'bestaetigen', k: z.k, laeuftAb: laeuftAbVon(z, st) ?? undefined });

async function bezahlen(u: Umgebung, w: ZahlungWege, vorher: Zahlung): Promise<ZahlungSchritt> {
  const da = await inhaberinZustand(u);
  const r = await ketteFragen(u, vorher, vorher.zeit + FREIGABE_GILT, nieGebunden(da, vorher));
  if ('schritt' in r) return r.schritt;
  const { st, z } = r;
  const i = await abgeholt(u, w, z, da);
  if (!i || i.k !== z.k || !gehoertDazu(i, z)) fehler('der Token dieser Zahlung liegt nicht (lesbar) im Geraet', 'geraet');
  if (st.deckung !== z.deckung) fehler('der Token hat einen anderen Wert als freigegeben', 'pruefung');
  if (z.zurueck || (st.gewaehlt !== true && (await abgelaufen(u, z)))) return bestaetigen(z, st);
  const v = await vorlegen(u, w, z, 0);
  if ('weiter' in v) return v;
  await schreiben(u, { ...z, stand: 'zugestellt', seit: jetztSek(u), gesendet: 0, ohneAntwort: 0 });
  return { stand: 'zugestellt', weiter: 'sofort', k: z.k };
}

/**
 * Den Token an Stelle 1 (der eigenen Wallet) einloesen. Angemeldet wird nur, was
 * nach der eigenen Rechnung besteht: Jeder Fehlversuch bringt den Token dem Ende
 * naeher. Auf Oeffnung und Urteil wartet der naechste Schritt.
 */
async function zurueckholen(u: Umgebung, w: ZahlungWege, vorher: Zahlung): Promise<ZahlungSchritt> {
  const da = await inhaberinZustand(u);
  const r = await ketteFragen(u, vorher, vorher.seit!, nieGebunden(da, vorher));
  if ('schritt' in r) return r.schritt;
  const { st, z } = r;
  const warten: ZahlungSchritt = { stand: 'zurueckholen', weiter: 'warten', k: z.k };
  if (st.anmeldung != null) return warten;
  const i = await abgeholt(u, w, z, da);
  const eigen = i !== null && i.k === z.k && gehoertDazu(i, z);
  if (eigen && i.z !== undefined && st.gewaehlt === true && st.c === i.z) {
    // Angemeldet hat dieses Geraet erst, als die Kette Stelle 1 nannte, und eine Wahl aendert sich nie.
    if (z.angemeldet !== undefined) fehler('der Knoten nennt auf einmal eine andere Wahl fuer den Token', 'antwort');
    // Die Wahl der empfangenden Person war schon unterwegs: Zurueck geht es nicht mehr.
    await schreiben(u, { ...z, stand: 'bezahlen', zurueck: true });
    return bestaetigen(z, st);
  }
  const trotzdem = z.untauglich === 'trotzdem';
  const untauglich = async (): Promise<never> => {
    const laeuftAb = laeuftAbVon(z, st) ?? undefined;
    if (!z.untauglich || z.laeuftAb !== laeuftAb) await schreiben(u, { ...z, untauglich: 'offen', laeuftAb });
    fehler('der Token laesst sich nicht zurueckholen: Seine Vorlage besteht die Stichprobe nicht', 'pruefung');
  };
  // Ein Fehlversuch mehr als vor der eigenen Anmeldung: Die Kette hat sie abgewiesen. Weniger werden es nie; dann war die fruehere Angabe falsch.
  if (!trotzdem && z.angemeldet !== undefined && Number(st.fehl) > z.angemeldet) return untauglich();
  let v: Vorlage | ZahlungSchritt | null = st.gewaehlt === true ? await vorlageDa(u, z, st.inhaber) : null;
  if (!v) {
    if (!eigen) fehler('der Token dieser Zahlung liegt nicht (lesbar) im Geraet', 'geraet');
    // Bald kommt der Wert von allein: Dann waere ein Pfand dafuer umsonst gebunden.
    if (st.gebunden !== true && (await endetBald(u, z, st, EIGEN_REST))) return warten;
    v = await vorlegen(u, w, z, 1);
  }
  if ('weiter' in v) return v;
  try {
    const { erg, fehl, anmelden } = await annahmeVorbereiten(u, await schluesselVon(w, z.ausgeber), JSON.stringify(v), await validatorenVon(w, z), undefined, 0);
    if (erg.vorab !== 'besteht' && !trotzdem) return untauglich();
    await schreiben(u, { ...z, angemeldet: fehl, untauglich: trotzdem ? 'trotzdem' : undefined, laeuftAb: undefined });
    await anmelden();
  } catch (e) {
    if (!(e instanceof OeffnungFehltNoch) || jetztSek(u) > z.seit! + OEFFNUNG_STILL) throw e;
  }
  return warten;
}

function ablageVon(u: Umgebung): NonNullable<Umgebung['ablage']> {
  if (!u.ablage) fehler('keine Ablage fuer die Zahlung', 'geraet');
  return u.ablage;
}

/** Die Stelle, fuer die diese Zahlung unterschreibt. */
const stelleVon = (z: Zahlung): 0 | 1 => (z.stand === 'zurueckholen' ? 1 : 0);

async function vorlageSichern(u: Umgebung, z: Zahlung, v: Vorlage): Promise<Vorlage> {
  if (v.k !== z.k || v.b !== stelleVon(z)) fehler('Vorlage gehoert nicht zu dieser Zahlung', 'pruefung');
  await ablageVon(u).schreiben(ZAHLUNG_VORLAGE, JSON.stringify(v), false);
  return v;
}

/** Die gesicherte Vorlage dieser Zahlung; null, wenn sie fehlt oder nicht von der Inhaberin auf der Kette ist. */
async function vorlageDa(u: Umgebung, z: Zahlung, inhaber: unknown): Promise<Vorlage | null> {
  const roh = await ablageVon(u).lesen(ZAHLUNG_VORLAGE);
  if (roh !== null) {
    try {
      const v = vorlageLesen(roh);
      if (v.k === z.k && v.b === stelleVon(z) && typeof inhaber === 'string' && unterschriftVon(vorlageText(v.k, v.b, v.x), v.vorlage, inhaber)) return v;
    } catch {
      // kaputt: wie keine
    }
  }
  return null;
}

/** Die gesicherte Vorlage; ist sie nicht (mehr) da, unterschreibt das Geraet sie noch einmal (dieselbe Wahl, kein zweites Bezahlen). */
async function vorlageHolen(u: Umgebung, z: Zahlung, inhaber: unknown): Promise<Vorlage> {
  return (await vorlageDa(u, z, inhaber)) ?? vorlageSichern(u, z, await einloesen(u, 0));
}

/** Abstand (Sekunden) zum letzten Versuch, wenn seit der letzten Antwort des Briefkastens schon n ohne Antwort blieben. */
const abstand = (n: number): number => (n === 0 ? SENDEN_ALLE : Math.min(SENDEN_ALLE, SENDEN_WIEDER * 2 ** (n - 1)));

/** Liegt ein Brief, den der Briefkasten zu dieser Sekunde annahm, dort noch? Liegt sie in der Zukunft, ging die Uhr falsch, und es ist nicht bekannt. */
export const briefLiegt = (angekommen: number, jetzt: number): boolean => angekommen <= jetzt && jetzt < angekommen + BRIEF_LIEGT;

async function zustellen(u: Umgebung, w: ZahlungWege, vorher: Zahlung): Promise<ZahlungSchritt> {
  // Vor allem, was scheitern kann: Auch ohne Netz und gesperrt gilt ein verfallener Brief nicht als angekommen.
  if (vorher.angekommen !== undefined && !briefLiegt(vorher.angekommen, jetztSek(u))) vorher = await schreiben(u, { ...vorher, angekommen: undefined });
  const r = await ketteFragen(u, vorher, vorher.seit!);
  if ('schritt' in r) return r.schritt;
  const { st, z } = r;
  const jetzt = jetztSek(u);
  if (st.anmeldung != null) {
    // Sie loest schon ein, also kam der Brief an, auch wenn die Antwort darauf ausblieb.
    if (z.angekommen === undefined) await schreiben(u, { ...z, angekommen: jetzt });
    return { stand: 'zugestellt', weiter: 'spaeter', k: z.k };
  }
  // Eine Sendung aus der Zukunft gibt es nicht: Dann ging die Uhr falsch.
  if (jetzt >= z.gesendet! + abstand(z.ohneAntwort!) || z.gesendet! > jetzt) {
    const v = await vorlageHolen(u, z, st.inhaber);
    const s = await schluesselVon(w, z.ausgeber);
    // Der Versuch zaehlt, bevor der Brief hinausgeht: Er kann ankommen, auch wenn die Antwort ausbleibt.
    const versuch = await schreiben(u, { ...z, gesendet: jetzt, ohneAntwort: z.ohneAntwort! + 1 });
    await vorlageSenden(u, s, { adresse: z.an.adresse, pub: z.an.schluessel }, v);
    await schreiben(u, { ...versuch, ohneAntwort: 0, angekommen: jetzt });
    return { stand: 'zugestellt', weiter: 'spaeter', k: z.k };
  }
  return { stand: 'zugestellt', weiter: z.ohneAntwort! > 0 ? 'warten' : 'spaeter', k: z.k };
}

/**
 * Lebt der Token noch? Wenn ja, sein Stand. Wenn nicht, der Schritt dazu: erst
 * ENDE_PRUEFEN lang nachfragen, dann beenden. Kennt der Knoten ihn gar nicht,
 * zaehlt das erst NICHT_MEHR Sekunden nach `ab` (bis dahin lebte er): So lange
 * steht ein beendeter dort noch als tot. Fehlt er frueher, ist der Knoten nicht
 * auf dem Stand, und die Zahlung wartet. nieGebunden: Dieses Geraet hat ihn nie
 * gebunden; dann kann er nur abgelaufen sein. Vor LAUFZEIT_MIN ist auch das falsch.
 */
async function ketteFragen(u: Umgebung, z: Zahlung, ab: number, nieGebunden = false): Promise<{ st: KettenStand; z: Zahlung } | { schritt: ZahlungSchritt }> {
  const zuSpaet = await vorbei(u, ab + NICHT_MEHR); // vor der Frage nach dem Token, siehe vorbei
  const st = await standAufKette(u, z.k!);
  if (st && st.tot !== true) return { st, z: z.ende === undefined ? z : await schreiben(u, { ...z, ende: undefined, urteil: undefined }) };
  // Die Kette vergisst einen beendeten Token nach einigen Tagen: Dann gilt das Urteil, das sie vorher nannte.
  const urteil = st ? URTEILE.find((x) => x === st.urteil) : z.ende === undefined ? undefined : z.urteil;
  const laufzeitVorbei = urteil === 'abgelaufen';
  if (laufzeitVorbei && !(await vorbei(u, (z.erste ?? z.zeit) + LAUFZEIT_MIN))) fehler('der Knoten nennt den Token abgelaufen, aber dafuer ist er zu jung', 'antwort');
  if (st && nieGebunden && !laufzeitVorbei) fehler('der Knoten nennt den Token beendet, aber dieses Geraet hat ihn nie gebunden', 'antwort');
  if (!st && !zuSpaet) fehler('der Token dieser Zahlung steht nicht auf der Kette', 'kette');
  const ergebnis = urteilVon(urteil, z);
  if (await langGenug(u, z, urteil)) return { schritt: await beenden(u, z, ergebnis, laufzeitVorbei, nieGebunden) };
  return { schritt: { stand: z.stand, weiter: 'warten', k: z.k, ergebnis } };
}

/**
 * Bezahlt ist erst, was mit der Vorlage dieser Zahlung eingeloest wurde,
 * zurueckgeholt, was sie selbst angemeldet hat (die Wahl steht dann fest, nur die
 * eigene Stelle kann es gewesen sein). Sonst war es jemand von Hand, und an
 * welcher Stelle, weiss die Zahlung nicht. Laeuft der Token ab, geht die Deckung an
 * den Menschen zurueck, der ihn ausgegeben hat.
 */
function urteilVon(urteil: Urteil | undefined, z: Zahlung): ZahlungErgebnis {
  if (urteil === 'tot') return 'tot';
  if (urteil === 'abgelaufen') return 'zurueckgeholt';
  if (urteil !== 'eingeloest') return 'unbekannt';
  if (z.stand === 'zugestellt') return 'eingeloest';
  return z.stand === 'zurueckholen' && z.angemeldet !== undefined ? 'zurueckgeholt' : 'unbekannt';
}

/** Der Zustand der Inhaberin; null auch dann, wenn er nicht wiederherzustellen ist. */
async function inhaberinZustand(u: Umgebung): Promise<Zustand | null> {
  try {
    return await inhaberinLesen(u);
  } catch (e) {
    if (e instanceof ZustandVerloren) return null;
    throw e;
  }
}

/**
 * Was die Zahlung im Geraet der Inhaberin zurueckliess, wegraeumen: die
 * Bestellung einer Ausgabe, die nichts gebunden hat, oder den Token z.k, der auf
 * der Kette beendet ist (das prueft vergessen noch einmal). Etwas anderes bleibt,
 * auch ein Token, fuer den dieses Geraet noch keine Maske hat, den es also nie
 * gebunden hat: Ist er nicht abgelaufen (laufzeitVorbei), kann er nicht beendet sein,
 * auch wenn der Knoten ihn nicht kennt; was mit ihm geschieht, entscheidet die
 * Person, hier mit { tokenAufgeben: K } (zahlungAbbrechen) oder auf der Token-Seite.
 * i = null: Es gibt keinen lesbaren Zustand. Endete die App mitten in vergessen,
 * liegt noch ein Rest ohne Anker da, der jede neue Bestellung sperrt; nach einer
 * Neuinstallation ist er nicht wiederherzustellen. Hatte diese Zahlung eine
 * Bestellung, gilt er als ihrer und geht ohne Rueckfrage weg: Bei der Freigabe
 * war das Geraet leer. Stammt er doch von einer spaeteren Bestellung von Hand,
 * geht nichts verloren, was noch zu retten waere. rest: Er ist von ihr, auch wenn
 * sie das Merkmal noch nicht gesichert hat: Neben ihrer Ausgabe legt nur diese
 * eine Bestellung an. Entschieden wird in der Reihe (vergessen mit nur): Eine
 * Bestellung, die inzwischen von Hand entstand, bleibt.
 */
async function resteWeg(u: Umgebung, z: Zahlung, { tokenAufgeben, rest, laufzeitVorbei }: { tokenAufgeben?: string; rest?: boolean; laufzeitVorbei?: boolean } = {}): Promise<void> {
  const eigen = (i: Zustand | null): boolean =>
    !i ? rest === true || z.bestellung !== undefined : i.k === undefined ? gehoertDazu(i, z) : i.k === z.k && (laufzeitVorbei === true || i.z !== undefined || i.k === tokenAufgeben);
  await vergessen(u, { verlorenAufraeumen: true, tokenAufgeben, nur: eigen });
}

/** Der Token ist auf der Kette beendet: sein K fuer das Pfand merken (auch wenn vom Token im Geraet nichts mehr zu lesen ist; ein nie gebundener hat keines), das Geraet fuer die naechste Zahlung freimachen, dann das Ergebnis sichern. */
async function beenden(u: Umgebung, z: Zahlung, ergebnis: ZahlungErgebnis, laufzeitVorbei: boolean, nieGebunden: boolean): Promise<ZahlungSchritt> {
  if (!nieGebunden) await pfandMerken(ablageVon(u), z.k!);
  await resteWeg(u, z, { laufzeitVorbei });
  await ablageVon(u).loeschen(ZAHLUNG_VORLAGE);
  if (z.stand === 'zurueckholen') await nachweisVergessen(u, z.k!); // gegen sich selbst braucht die Wallet keinen
  await schreiben(u, { ...z, stand: 'beendet', ergebnis });
  return { stand: 'beendet', weiter: 'fertig', k: z.k, ergebnis };
}

/** Es wird nichts bezahlt: das sichern, dann aufraeumen. k nur bei `verloren`. */
async function aufgebenMit(u: Umgebung, z: Zahlung, ergebnis: ZahlungErgebnis, k?: string): Promise<ZahlungSchritt> {
  return aufgeben(u, await schreiben(u, { ...z, stand: 'aufgeben', k, ergebnis }));
}

async function aufgeben(u: Umgebung, vorher: Zahlung): Promise<ZahlungSchritt> {
  let z = vorher;
  // `verloren` steht nur da, wenn die Person genau das bestaetigt hat (abbruch).
  const verloren = z.ergebnis === 'verloren';
  const k = verloren ? z.k : undefined;
  if (k) await pfandMerken(ablageVon(u), k); // vielleicht loest die empfangende Person ihn noch ein
  let a: AusgabeZustand | null = null;
  try {
    a = await ausgabeLesen(u);
  } catch (e) {
    if (!verloren || !(e instanceof AusgabeVerloren)) throw e;
    await abbrechen(u, { verlorenAufraeumen: true });
  }
  if (a && !eigeneAusgabe(a, z)) a = null;
  const rest = verloren || a !== null;
  if (a) {
    const i = await inhaberinZustand(u);
    if (!i) await resteWeg(u, z, { rest }); // an einem beschaedigten Zustand haelt abbrechen an
    // abbrechen loescht erst die Ausgabe, dann ihre Bestellung. Das Merkmal vorher sichern: Endet die App dazwischen, findet der naechste Schritt sie daran.
    if (i && i.k === undefined && bestellungVon(a, i)) z = await schreiben(u, { ...z, bestellung: bestellungMerkmal(i.basenHash) });
    try {
      await abbrechen(u, { zu: z.id, tokenAufgeben: k });
    } catch (e) {
      // Der Knoten kennt den Token auf einmal doch: Dann ist nichts aufgegeben. Zurueck in die Ausgabe; sie reicht nichts mehr ein und holt ihn auf die eigene Wallet zurueck.
      if (!verloren && e instanceof QuantenSFehler && e.art === 'reihenfolge') {
        const noch = await ausgabeLesen(u);
        if (noch && eigeneAusgabe(noch, z)) await schreiben(u, { ...z, stand: 'ausgabe', k: noch.k, zurueck: true, ende: undefined, ergebnis: undefined });
      }
      throw e;
    }
  }
  await resteWeg(u, z, { tokenAufgeben: k, rest });
  await ablageVon(u).loeschen(ZAHLUNG_VORLAGE);
  await schreiben(u, { ...z, stand: 'beendet' });
  return { stand: 'beendet', weiter: 'fertig', k: z.k, ergebnis: z.ergebnis };
}

interface AbbruchOption {
  verlorenAufraeumen?: boolean;
  tokenAufgeben?: string;
}

/**
 * Die Zahlung aufgeben, solange fuer sie nichts gebunden ist und nichts mehr
 * gebunden werden kann; danach wirft es. Kennt der Knoten den Token einer
 * eingereichten Ausgabe nicht, muss er das wie in ihren Schritten ENDE_PRUEFEN
 * Sekunden lang sagen. Eine beendete Zahlung quittiert es (die Anzeige ist dann leer).
 * Zwei Auswege fuer ein Geraet, das seine Daten verloren hat (Nr. 222), jeder
 * nur nach einer eigenen Rueckfrage der Seite:
 * - { tokenAufgeben: K }: Der Token steht auf der Kette, aber dem Geraet fehlt
 *   der Schluessel oder der Zustand der Inhaberin. Die Rueckfrage nennt K und den
 *   Verlust: die Deckung, nach dem Binden auch das Pfand. Ging die Vorlage schon
 *   hinaus (`gesendet` in der Zahlung), sagt sie auch, dass die empfangende Person
 *   den Token noch einloesen kann. Laesst er sich noch verwenden, wirft es, ebenso
 *   wenn er beendet ist: Dann endet die Zahlung mit ihren Schritten von allein und
 *   mit dem richtigen Ergebnis. Ohne die Option wirft es VerlustBestaetigen mit
 *   allem, was die Rueckfrage braucht.
 * - { verlorenAufraeumen: true }: Der Eintrag der Zahlung ist beschaedigt oder
 *   fehlt, obwohl ihre Ausgabe noch da ist (ZahlungVerloren). Dann bricht es die
 *   Zahlung an der Ausgabe ab oder laesst sie den Token zurueckholen (ausAusgabe).
 *   Oder beschaedigt ist der Zustand einer Ausgabe (AusgabeVerloren), auch ohne
 *   Zahlung: Dann sperrte sie jede neue. Ist beides beschaedigt, geht beides weg.
 *   Eine Bestellung oder ein Token im Geraet bleibt dabei und sperrt weiter, denn
 *   die Zahlung dazu kennt niemand mehr (nochBelegt sagt es). Kennt die Zahlung
 *   einer beschaedigten Ausgabe schon ein K, kann sie eingereicht sein. Hat das
 *   Geraet noch alles, um den Token abzuholen, wirft es, bis sie sicher in keinen
 *   Block mehr kommt und der Knoten den Token ueber ENDE_PRUEFEN Sekunden hinweg
 *   nicht kennt: Der erste Aufruf danach beginnt die Frist, einer nach ihr raeumt
 *   auf (abgebrochen). Steht er auf der Kette, macht der naechste Schritt mit ihm
 *   weiter. Sonst braucht es dazu { tokenAufgeben: K }:
 *   Die Deckung kann verloren sein.
 */
export function zahlungAbbrechen(u: Umgebung, opt?: AbbruchOption): Promise<void> {
  return nacheinander(async () => {
    let z: Zahlung | null = null;
    try {
      z = await zahlungLesen(u);
    } catch (e) {
      if (opt?.verlorenAufraeumen !== true || !(e instanceof ZahlungVerloren)) throw e;
    }
    if (!z) {
      z = await ausAusgabe(u, opt);
      if (!z) return u.speicher.loeschen(ZAHLUNG);
      await schreiben(u, z);
      if (z.k !== undefined) return; // vielleicht eingereicht: Der naechste Schritt holt den Token zurueck
    }
    if (z.stand === 'beendet') return u.speicher.loeschen(ZAHLUNG);
    if (z.stand !== 'aufgeben') {
      const { ergebnis, k } = await abbruch(u, z, opt);
      z = await schreiben(u, { ...z, stand: 'aufgeben', k, ergebnis }); // k nur bei `verloren`
    }
    try {
      await aufgeben(u, z);
    } catch (e) {
      if (opt?.verlorenAufraeumen !== true || !(e instanceof AusgabeVerloren)) throw e;
      await abbrechen(u, { verlorenAufraeumen: true });
      await aufgeben(u, z);
    }
  });
}

/**
 * Es gibt keinen lesbaren Eintrag einer Zahlung, aber vielleicht noch ihre Ausgabe:
 * die Zahlung daraus, als eine, die die Person nicht mehr will. Ihre Schritte
 * raeumen die Ausgabe dann weg oder holen den Token zurueck; sonst bliebe er
 * liegen, und die Ausgabe sperrte jede neue. Als Zeit der Freigabe gilt die der
 * Ausgabe, denn daran haengt, wann sie sicher in keinen Block mehr kommt (abbruch);
 * kennt sie noch keine, ist sie nicht eingereicht, und es gilt jetzt.
 * null: Es gibt keine Ausgabe einer Zahlung. Eine von Hand bleibt, eine, die nicht
 * lesbar ist, geht weg. Aendert etwas nur mit { verlorenAufraeumen: true }, sonst
 * wirft es ZahlungVerloren oder AusgabeVerloren.
 */
async function ausAusgabe(u: Umgebung, opt?: AbbruchOption): Promise<Zahlung | null> {
  let a: AusgabeZustand | null;
  try {
    a = await ausgabeLesen(u);
  } catch (e) {
    if (opt?.verlorenAufraeumen !== true || !(e instanceof AusgabeVerloren)) throw e;
    await abbrechen(u, { verlorenAufraeumen: true });
    return null;
  }
  if (!a || a.zu === undefined || !ID.test(a.zu)) return null;
  if (opt?.verlorenAufraeumen !== true) throw new ZahlungVerloren('der Eintrag der Zahlung zu einer Ausgabe auf diesem Geraet fehlt', 'geraet');
  const zeit = a.zeit ?? jetztSek(u);
  return { stand: 'ausgabe', id: a.zu, an: a.stellen[0], deckung: a.deckung, ausgeber: a.ausgeber, zeit, knoten: zeit, versuche: VERSUCHE_MAX, zurueck: true, ...ausgabeAngaben(a) };
}

/**
 * Was steht auf dem Spiel, wenn zahlungAbbrechen mit { verlorenAufraeumen: true }
 * beschaedigte Daten wegraeumt? Fuer die Rueckfrage davor. verlust: Danach kann
 * ein Token verloren sein, dessen K niemand mehr kennt, mit Wert (deckung in
 * Mikro-AEQ, wenn bekannt) und Pfand. false: Es endet ohne Verlust oder holt den
 * Token zurueck, oder es folgt noch die Rueckfrage zu VerlustBestaetigen mit K.
 */
export async function schadenAnsehen(u: Umgebung): Promise<{ verlust: boolean; deckung?: number }> {
  try {
    if ((await ausgabeLesen(u))?.zu !== undefined) return { verlust: false };
  } catch (e) {
    if (!(e instanceof AusgabeVerloren)) throw e;
  }
  try {
    const z = await zahlungLesen(u);
    if (z) return z.k === undefined ? { verlust: true, deckung: z.deckung } : { verlust: false };
  } catch (e) {
    if (!(e instanceof ZahlungVerloren)) throw e;
  }
  return { verlust: true };
}

/**
 * Sperrt etwas im Geraet jede neue Zahlung, das nicht von allein weggeht: eine
 * Bestellung, ein Token oder eine Ausgabe, die zu keiner Zahlung (mehr) gehoert,
 * auch eine, die nicht lesbar ist? Daran kommt die Person nur auf der Token-Seite.
 */
export function nochBelegt(u: Umgebung): Promise<boolean> {
  return nacheinander(async () => {
    const z = await zahlungLesen(u);
    if (z && z.stand !== 'beendet') return false; // Ihre Schritte raeumen auf.
    try {
      await geraetFrei(u);
      return false;
    } catch (e) {
      if (e instanceof QuantenSFehler) return true;
      throw e;
    }
  });
}

/** Darf diese Zahlung enden, und mit welchem Ergebnis? Sonst wirft es. */
async function abbruch(u: Umgebung, z: Zahlung, opt?: AbbruchOption): Promise<{ ergebnis: ZahlungErgebnis; k?: string }> {
  let a: AusgabeZustand | null = null;
  let ausgabeWeg = false;
  try {
    a = await ausgabeLesen(u);
  } catch (e) {
    if (!(e instanceof AusgabeVerloren) || opt?.verlorenAufraeumen !== true || z.stand !== 'ausgabe') throw e;
    if (z.k === undefined) return { ergebnis: 'verloren' }; // Reichte jemand sie von Hand ein, kennt ihr K niemand mehr.
    ausgabeWeg = true;
  }
  if (a && !eigeneAusgabe(a, z)) a = null;
  // Eingereicht wird erst, wenn K in der Zahlung steht (ausgabeMerken).
  if (z.stand === 'ausgabe' && !ausgabeWeg && (a ? abbrechenAb(a) === 0 : z.k === undefined)) return { ergebnis: 'abgebrochen' };
  const k = (a?.k ?? z.k)!;
  // Ohne den Zustand der Ausgabe ist ihre Zeit unbekannt; nach dem Ende der Freigabe ist keine mehr entstanden.
  const zeit = a ? a.zeit! : ausgabeWeg ? Math.max(z.zeit, z.knoten) + FREIGABE_GILT : null;
  const nichtMehr = zeit !== null && (await vorbei(u, zeit + NICHT_MEHR)); // vor der Frage nach dem Token, siehe vorbei
  const st = await standAufKette(u, k);
  if (!st) {
    const brauchbar = (a !== null || ausgabeWeg) && (await verwendbar(u, z, a !== null));
    // Laesst sich der Token noch abholen, falls es ihn doch gibt, genuegt eine einzelne Antwort nicht (ENDE_PRUEFEN).
    if (nichtMehr && brauchbar && !(await langGenug(u, z))) fehler(`der Knoten kennt den Token dieser Zahlung nicht; sagt er das in ${ENDE_PRUEFEN / 60} Minuten noch, ist sie abgebrochen`, 'reihenfolge');
    if (nichtMehr) return { ergebnis: 'abgebrochen' };
    if (!ausgabeWeg || brauchbar) fehler('der Token dieser Zahlung steht (noch) nicht auf der Kette', 'reihenfolge');
  } else if (st.tot !== true && z.ende !== undefined) {
    await schreiben(u, { ...z, ende: undefined }); // Er steht doch dort und lebt: Die Frist beginnt danach neu.
  }
  if (st?.tot === true) fehler('der Token dieser Zahlung ist beendet; sie endet mit ihren naechsten Schritten von allein', 'reihenfolge');
  if (opt?.tokenAufgeben !== undefined && opt.tokenAufgeben !== k) fehler('das ist nicht der Token dieser Zahlung', 'eingabe');
  const unterschrieben = (z.stand === 'zugestellt' || z.stand === 'zurueckholen') && (await vorlageDa(u, z, st?.inhaber)) !== null;
  if (unterschrieben || (await verwendbar(u, z, a !== null))) fehler('der Token dieser Zahlung laesst sich noch verwenden', 'reihenfolge');
  if (opt?.tokenAufgeben === undefined) {
    // Nennt der Knoten zu einem gebundenen Token kein Pfand oder ein kleineres, gilt das volle: lieber zu viel gesagt als zu wenig.
    const pfand = st?.gebunden !== true ? 0 : Math.max(pfandFuer(z.deckung), ganz(st.pfand_inhaberin) ? st.pfand_inhaberin : 0);
    throw new VerlustBestaetigen(k, z.deckung, pfand, !!z.gesendet, st ? laeuftAbVon(z, st) : null);
  }
  return { ergebnis: 'verloren', k };
}

/** So viele Schritte macht eine Runde hoechstens am Stueck. */
const SCHRITTE_JE_RUNDE = 12;

/**
 * Eine Runde: Schritte, bis einer warten muss, die Person gefragt ist oder nichts
 * mehr zu tun ist. leeren (von mitGemerktemSchluessel) ruft sie nach der Zustellung
 * und am Ende: Dann braucht die Zahlung den Schluessel der Inhaberin nicht mehr.
 * Wartet sie auf die Person ('aufladen', 'bestaetigen'), braucht sie ihn gleich
 * nach deren Antwort wieder, und er bleibt gemerkt.
 */
export function zahlungRunde(u: Umgebung, w: ZahlungWege, melden?: (e: ZahlungSchritt) => void, leeren?: () => void): () => Promise<'weiter' | 'fertig' | 'bestaetigen'> {
  return async () => {
    for (let i = 0; i < SCHRITTE_JE_RUNDE; i++) {
      const e = await zahlungSchritt(u, w);
      melden?.(e);
      if (e.weiter === 'warten') return 'weiter';
      if (e.weiter === 'aufladen' || e.weiter === 'bestaetigen') return 'bestaetigen';
      if (e.weiter !== 'sofort') {
        leeren?.();
        return 'fertig';
      }
    }
    return 'weiter';
  };
}

// ------------------------------------------------------------ Eine Abfrage je Zahlung

/**
 * Braucht diese Zahlung bis zur Zustellung noch den Schluessel der Inhaberin? Danach
 * nur, wenn dem Geraet etwas fehlt (die gesicherte Vorlage, oder beim Aufgeben der
 * Zustand); das zeigt erst der Schritt selbst, mit SchluesselGesperrt.
 */
export function brauchtSchluessel(z: Zahlung | null): boolean {
  return z !== null && ['ausgabe', 'bezahlen', 'zurueckholen'].includes(z.stand);
}

/**
 * Der Schluessel der Inhaberin ist nicht gemerkt; ihn zu lesen, fragte die Person.
 * Kein QuantenSFehler, wie eine abgebrochene Abfrage: Einen solchen naehme die
 * Ausgabe als Nachweis, dass der Schluessel fehlt (abholenMoeglich in
 * lib/quantenSDienstAusgabe.ts).
 */
export class SchluesselGesperrt extends Error {
  constructor() {
    super('Der Schluessel des Tokens ist gesperrt');
  }
}

/** Eine Umgebung fuer einen Lauf im Hintergrund, die die Person nie fragt. */
export interface StilleUmgebung {
  u: Umgebung;
  /** Der Lauf ist zu Ende: u gibt den Schluessel nicht mehr her, und was noch laeuft, merkt sich keinen mehr. */
  ende: () => void;
}

/**
 * u ist dieselbe Umgebung, die den Schluessel der Inhaberin nach dem ersten Lesen
 * oder Anlegen im Arbeitsspeicher behaelt. Sonst fragte das Geraet waehrend einer
 * Zahlung mehrmals nach Biometrie oder Code. leeren() vergisst ihn; die App ruft
 * es, sobald sie den Vordergrund verlaesst, wie lockWallet fuer die Wallet, und
 * zahlungRunde, sobald die Zahlung ihn nicht mehr braucht. Ein Zugriff, der dann
 * noch laeuft, merkt sich nichts mehr. Schreibt oder loescht eine andere Umgebung
 * den Schluessel (schluesselFassung), gilt der gemerkte nicht mehr.
 *
 * still() gibt eine solche Umgebung fuer einen Lauf im Hintergrund. Weiss der
 * Arbeitsspeicher nichts vom Schluessel, wirft sie beim Lesen SchluesselGesperrt.
 * Ergab das letzte Lesen, dass im Geraet keiner (mehr) liegt, sagt sie genau das
 * (null oder SCHLUESSEL_WEG): Entsperren aenderte daran nichts. u liest in diesem
 * Fall noch einmal.
 */
export function mitGemerktemSchluessel(u: Umgebung): { u: Umgebung; still: () => StilleUmgebung; leeren: () => void } {
  // Der Schluessel; null oder SCHLUESSEL_WEG: nachweislich keiner da; undefined: nicht bekannt.
  type Gemerkt = string | null | Error | undefined;
  let wert: Gemerkt;
  let fassung = 0;
  let lauf = 0;
  const s = u.speicher;
  const gemerkt = (): Gemerkt => (fassung === schluesselFassung() ? wert : undefined);
  const merken = async <T>(f: () => Promise<T>, aus: (r: T) => string | null, darf: () => boolean): Promise<T> => {
    wert = undefined;
    const meiner = ++lauf;
    const zuBeginn = schluesselFassung();
    let neu: Gemerkt;
    try {
      const r = await f();
      neu = aus(r);
      return r;
    } catch (e) {
      if (e instanceof Error && e.message === SCHLUESSEL_WEG) neu = e;
      throw e;
    } finally {
      if (meiner === lauf && darf()) [wert, fassung] = [neu, zuBeginn];
    }
  };
  const mit = (lesen: (key: string) => Promise<string | null>, darf: () => boolean): Umgebung => ({
    ...u,
    speicher: {
      lesen: (key) => (key === SCHLUESSEL ? lesen(key) : s.lesen(key)),
      schreiben: (key, w, geheim) => (key === SCHLUESSEL ? merken(() => s.schreiben(key, w, geheim), () => w, darf) : s.schreiben(key, w, geheim)),
      loeschen: (key) => (key === SCHLUESSEL ? merken(() => s.loeschen(key), () => null, darf) : s.loeschen(key)),
    },
  });
  return {
    u: mit(async (key) => {
      const g = gemerkt();
      return typeof g === 'string' ? g : merken(() => s.lesen(key), (r) => r, () => true);
    }, () => true),
    still: () => {
      let an = true;
      const lesen = async (): Promise<string | null> => {
        const g = an ? gemerkt() : undefined;
        if (g === undefined) throw new SchluesselGesperrt();
        if (g instanceof Error) throw g;
        return g;
      };
      return { u: mit(lesen, () => an), ende: () => void (an = false) };
    },
    leeren: () => {
      lauf++;
      wert = undefined;
    },
  };
}

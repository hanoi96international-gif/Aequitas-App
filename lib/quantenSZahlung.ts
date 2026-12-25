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
//               beendet.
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
// Adressen, die kein registrierter Mensch sind, lehnt es ab.
//
// DIE FREIGABE GILT FREIGABE_GILT SEKUNDEN. Danach reicht die App keinen Token
// mehr ein, und einen schon ausgegebenen gibt sie nicht mehr weiter, ohne noch
// einmal zu fragen (weiter: 'bestaetigen', dann zahlungErneuern).
//
// REIHENFOLGE: Die Vorlage ist gesichert, bevor sie hinausgeht, und jeder Schritt
// laesst sich nach einem Abbruch wiederholen: Zu einer Freigabe gibt es
// hoechstens einen Token, und der geht nur an diese Person.
//
// DAS PFAND kommt nicht mit dem Ende der Zahlung zurueck, sondern sieben Tage
// spaeter. Sein K steht dann in der Liste der Pfaender
// (lib/quantenSPfandListe.ts), und pfaenderHolen holt es.
//
// GRENZE: eine Zahlung je Geraet zugleich. Nach der Wahl gibt es auf der Kette
// keine Frist: Loest die empfangende Person nie ein, bleiben Deckung und Pfand
// gebunden.
import { QuantenSFehler, adresseVon, pubVon, unterschreiben, unterschriftVon, vorlageText, type QuantenSArt } from './quantenS';
import { DECKUNG_MIN, schluesselAus } from './quantenSAusgeber';
import { pfandFuer } from './quantenSDeckung';
import { AusgabeGescheitert, NICHT_MEHR, abbrechen, abbrechenAb, ausgabeLesen, ausgabeSchritt, beginnen, schluesselVon, vorbei, type AusgabeWege } from './quantenSDienstAusgabe';
import { vorlageSenden } from './quantenSEingang';
import { PFAENDER_MAX, pfaenderLesen, pfandMerken } from './quantenSPfandListe';
import {
  SCHLUESSEL,
  ZustandVerloren,
  einloesen,
  pfandVorBindung,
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
import { vorlageLesen } from './quantenSStelle';

export const ZAHLUNG = 'aequitas.quantenS.zahlung';
export const ZAHLUNG_VORLAGE = 'aequitas.quantenS.zahlung.vorlage';
/** So lange (Sekunden) gilt eine Freigabe, bis der Token bezahlt sein muss. */
export const FREIGABE_GILT = 2 * 86400;
/** So viele Ausgaben beginnt eine Zahlung hoechstens; der Dienst misst je Mensch nur wenige am Tag. */
export const VERSUCHE_MAX = 3;
/** Abstand (Sekunden) zwischen zwei Sendungen derselben Vorlage; ein Brief liegt acht Tage, je Paar hoechstens 64 (briefkasten.go im Knoten). */
export const SENDEN_ALLE = 12 * 3600;
const ZAHLUNG_TEXT_MAX = 2048;
const HEX64 = /^[0-9a-f]{64}$/;
const ADRESSE = /^0x[0-9a-f]{40}$/;

function fehler(text: string, art: QuantenSArt): never {
  throw new QuantenSFehler(text, art);
}

/** Der Zustand der Zahlung ist beschaedigt oder von einer anderen Fassung der App; nur zahlungAbbrechen mit { verlorenAufraeumen: true } raeumt ihn weg. */
export class ZahlungVerloren extends QuantenSFehler {}

export type ZahlungStand = 'ausgabe' | 'bezahlen' | 'zugestellt' | 'aufgeben' | 'beendet';
/** eingeloest: bezahlt. tot: Die Annahme ist endgueltig gescheitert. unbekannt: beendet, das Urteil hat die Kette nicht mehr. Bei den anderen dreien wurde nichts bezahlt. */
export type ZahlungErgebnis = 'eingeloest' | 'tot' | 'unbekannt' | 'gescheitert' | 'abgelaufen' | 'abgebrochen';
const STAENDE: ZahlungStand[] = ['ausgabe', 'bezahlen', 'zugestellt', 'aufgeben', 'beendet'];
const ERGEBNISSE: ZahlungErgebnis[] = ['eingeloest', 'tot', 'unbekannt', 'gescheitert', 'abgelaufen', 'abgebrochen'];

export interface Zahlung {
  stand: ZahlungStand;
  /** empfangende Person: Annahmestelle 0 */
  an: Stelle;
  /** Mikro-AEQ */
  deckung: number;
  ausgeber: string;
  /** Sekunden: Freigabe durch die Person */
  zeit: number;
  /** gescheiterte Ausgaben */
  versuche: number;
  /** ab `bezahlen`: der Token */
  k?: string;
  /** ab `zugestellt`: Sekunden, seit die Vorlage gesichert ist, und die letzte Sendung (0 = noch keine) */
  seit?: number;
  gesendet?: number;
  /** ab `aufgeben` */
  ergebnis?: ZahlungErgebnis;
}

export interface ZahlungWege extends AusgabeWege {
  /** Die Validatoren in der Reihenfolge der Abschnitte (validatorKennung in lib/quantenSStelle.ts). */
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
  ergebnis?: ZahlungErgebnis;
}

// ------------------------------------------------------------ Zustand

const jetztSek = (u: Umgebung): number => Math.floor(u.jetzt() / 1000);
const ganz = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;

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
  const nachToken = z?.stand === 'bezahlen' || z?.stand === 'zugestellt';
  const gut =
    !!z && typeof z === 'object' && STAENDE.includes(z.stand as ZahlungStand) &&
    typeof z.an?.adresse === 'string' && ADRESSE.test(z.an.adresse) && typeof z.an.schluessel === 'string' &&
    ganz(z.deckung) && typeof z.ausgeber === 'string' && ADRESSE.test(z.ausgeber) && ganz(z.zeit) && ganz(z.versuche) &&
    (z.k === undefined ? !nachToken : HEX64.test(z.k)) && (z.stand !== 'zugestellt' || (ganz(z.seit) && ganz(z.gesendet))) &&
    ((z.stand !== 'aufgeben' && z.stand !== 'beendet') || ERGEBNISSE.includes(z.ergebnis as ZahlungErgebnis));
  if (!gut) throw new ZahlungVerloren('Zahlung im Geraet beschaedigt', 'geraet');
  return z as Zahlung;
}

async function schreiben(u: Umgebung, z: Zahlung): Promise<Zahlung> {
  await u.speicher.schreiben(ZAHLUNG, JSON.stringify(z), false);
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
  await beginnen(u, w, { deckung: z.deckung, stellen: [z.an, { adresse: z.ausgeber, schluessel: pubVon(s) }], validatoren: await w.validatoren() });
}

/**
 * Die Freigabe der Person: genau diesen Betrag an genau diese Person. Prueft
 * alles, was sich vorher pruefen laesst (dazu beginnen in
 * lib/quantenSDienstAusgabe.ts: Guthaben, eigene Wallet, Validatoren), und
 * sichert die Zahlung. Wirft es oder endet die App dabei, ist nichts
 * freigegeben: Bis alles geprueft ist, steht die Zahlung als `aufgeben` da, und
 * der naechste Schritt raeumt nur auf.
 */
export function zahlungFreigeben(u: Umgebung, w: ZahlungWege, f: { an: Stelle; deckung: number }): Promise<Zahlung> {
  return nacheinander(async () => {
    const an = stelleSchluesselPruefen(f.an);
    if (!Number.isSafeInteger(f.deckung) || f.deckung < DECKUNG_MIN) fehler(`Betrag mindestens ${DECKUNG_MIN} Mikro-AEQ`, 'eingabe');
    const alt = await zahlungLesen(u);
    if (alt?.stand === 'aufgeben') await aufgeben(u, alt);
    else if (alt && alt.stand !== 'beendet') fehler('es laeuft schon eine Zahlung', 'reihenfolge');
    if ((await pfaenderLesen(ablageVon(u))).length >= PFAENDER_MAX) fehler('zu viele offene Pfaender', 'reihenfolge');
    const s = schluesselAus((await w.wallet.entsperren()).privateKey);
    const ausgeber = adresseVon(s);
    if (ausgeber === an.adresse) fehler('eine Zahlung an die eigene Wallet', 'eingabe');
    if ((await w.istMensch(an.adresse)) !== true) fehler('die empfangende Wallet ist kein registrierter Mensch', 'kette');
    if ((await ausgabeLesen(u)) || (await zustandAnzeigen(u))) fehler('auf diesem Geraet liegt schon ein Token, eine Bestellung oder eine Ausgabe', 'reihenfolge');
    const z: Zahlung = { stand: 'aufgeben', an, deckung: f.deckung, ausgeber, zeit: jetztSek(u), versuche: 0, ergebnis: 'abgebrochen' };
    await schreiben(u, z);
    try {
      await ausgabeBeginnen(u, w, z, s);
    } catch (e) {
      // Vorher gab es keine Ausgabe. Scheitert das Aufraeumen, holt es der naechste Schritt nach.
      await abbrechen(u).then(() => u.speicher.loeschen(ZAHLUNG)).catch(() => undefined);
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

/** Die Person bestaetigt eine abgelaufene Freigabe noch einmal: derselbe Betrag, dieselbe Person. */
export function zahlungErneuern(u: Umgebung, w: ZahlungWege): Promise<Zahlung> {
  return nacheinander(async () => {
    const z = await zahlungLesen(u);
    if (z?.stand !== 'bezahlen') fehler('keine Zahlung, die eine neue Freigabe braucht', 'reihenfolge');
    await schluesselVon(w, z.ausgeber);
    return schreiben(u, { ...z, zeit: jetztSek(u) });
  });
}

const abgelaufen = (u: Umgebung, z: Zahlung): boolean => jetztSek(u) > z.zeit + FREIGABE_GILT;

/** Ist das die Bestellung oder der Token dieser Zahlung? Stelle 0 ist die empfangende Person, Stelle 1 die eigene Wallet. */
const gehoertDazu = (i: Zustand, z: Zahlung): boolean => i.stellen[0] === z.an.adresse && i.stellen[1] === z.ausgeber;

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
      case 'aufgeben':
        return aufgeben(u, z);
      case 'beendet':
        return { stand: 'beendet', weiter: 'fertig', k: z.k, ergebnis: z.ergebnis };
    }
  });
}

async function ausgeben(u: Umgebung, w: ZahlungWege, z: Zahlung): Promise<ZahlungSchritt> {
  const a = await ausgabeLesen(u);
  if (a) {
    if (a.ausgeber !== z.ausgeber || a.deckung !== z.deckung || a.stellen[0].adresse !== z.an.adresse) fehler('die laufende Ausgabe gehoert nicht zu dieser Zahlung', 'reihenfolge');
    if (abgelaufen(u, z) && abbrechenAb(a) === 0) return aufgeben(u, await schreiben(u, { ...z, stand: 'aufgeben', ergebnis: 'abgelaufen' }));
    try {
      const e = await ausgabeSchritt(u, w);
      if (e.weiter !== 'fertig') return { stand: 'ausgabe', weiter: e.weiter, k: e.k };
      await schreiben(u, { ...z, stand: 'bezahlen', k: e.k });
      return { stand: 'bezahlen', weiter: 'sofort', k: e.k };
    } catch (e) {
      if (!(e instanceof AusgabeGescheitert)) throw e;
      // Mit diesem K geht es nicht weiter, und es ist nichts gebunden.
      await schreiben(u, { ...z, versuche: z.versuche + 1 });
      await abbrechen(u);
      return { stand: 'ausgabe', weiter: 'warten' };
    }
  }
  const i = await inhaberinLesen(u);
  if (i?.k && gehoertDazu(i, z)) {
    // Die Ausgabe war fertig, und die App endete, bevor das gesichert war.
    await schreiben(u, { ...z, stand: 'bezahlen', k: i.k });
    return { stand: 'bezahlen', weiter: 'sofort', k: i.k };
  }
  if (z.versuche >= VERSUCHE_MAX || abgelaufen(u, z)) {
    return aufgeben(u, await schreiben(u, { ...z, stand: 'aufgeben', ergebnis: abgelaufen(u, z) ? 'abgelaufen' : 'gescheitert' }));
  }
  if (z.versuche > 0) await resteWeg(u, z, i);
  await ausgabeBeginnen(u, w, z, await schluesselVon(w, z.ausgeber));
  return { stand: 'ausgabe', weiter: 'sofort' };
}

async function bezahlen(u: Umgebung, w: ZahlungWege, z: Zahlung): Promise<ZahlungSchritt> {
  const i = await inhaberinLesen(u);
  if (!i || i.k !== z.k || !gehoertDazu(i, z)) fehler('der Token dieser Zahlung liegt nicht im Geraet', 'geraet');
  const st = await standAufKette(u, z.k!);
  if (!st) return nichtAufKette(u, z, z.zeit + FREIGABE_GILT);
  if (st.tot === true) return beenden(u, z, urteilVon(st));
  if (st.deckung !== z.deckung) fehler('der Token hat einen anderen Wert als freigegeben', 'pruefung');
  if (st.gewaehlt !== true && abgelaufen(u, z)) return { stand: 'bezahlen', weiter: 'bestaetigen', k: z.k };
  let pfand: Parameters<typeof einloesen>[3];
  const p = await pfandVorBindung(u);
  if (p.noetig) {
    if (p.betrag !== pfandFuer(z.deckung)) fehler('die Kette verlangt ein anderes Pfand als freigegeben', 'pruefung');
    const da = await w.kontostand(z.ausgeber);
    if (!Number.isSafeInteger(da) || da < p.betrag) return { stand: 'bezahlen', weiter: 'aufladen', k: z.k, pfand: p.betrag };
    const s = await schluesselVon(w, z.ausgeber);
    pfand = { betrag: p.betrag, geber: { adresse: z.ausgeber, unterschreiben: async (m) => unterschreiben(s, m) } };
  }
  await vorlageSichern(u, z, await einloesen(u, 0, undefined, pfand));
  await schreiben(u, { ...z, stand: 'zugestellt', seit: jetztSek(u), gesendet: 0 });
  return { stand: 'zugestellt', weiter: 'sofort', k: z.k };
}

function ablageVon(u: Umgebung): NonNullable<Umgebung['ablage']> {
  if (!u.ablage) fehler('keine Ablage fuer die Zahlung', 'geraet');
  return u.ablage;
}

async function vorlageSichern(u: Umgebung, z: Zahlung, v: Vorlage): Promise<Vorlage> {
  if (v.k !== z.k || v.b !== 0) fehler('Vorlage gehoert nicht zu dieser Zahlung', 'pruefung');
  await ablageVon(u).schreiben(ZAHLUNG_VORLAGE, JSON.stringify(v), false);
  return v;
}

/** Die gesicherte Vorlage; fehlt sie oder ist sie nicht von der Inhaberin auf der Kette, unterschreibt das Geraet sie noch einmal (dieselbe Wahl, kein zweites Bezahlen). */
async function vorlageHolen(u: Umgebung, z: Zahlung, inhaber: unknown): Promise<Vorlage> {
  const roh = await ablageVon(u).lesen(ZAHLUNG_VORLAGE);
  if (roh !== null) {
    try {
      const v = vorlageLesen(roh);
      if (v.k === z.k && v.b === 0 && typeof inhaber === 'string' && unterschriftVon(vorlageText(v.k, v.b, v.x), v.vorlage, inhaber)) return v;
    } catch {
      // unten: neu unterschreiben
    }
  }
  return vorlageSichern(u, z, await einloesen(u, 0));
}

async function zustellen(u: Umgebung, w: ZahlungWege, z: Zahlung): Promise<ZahlungSchritt> {
  const st = await standAufKette(u, z.k!);
  if (!st) return nichtAufKette(u, z, z.seit!);
  if (st.tot === true) return beenden(u, z, urteilVon(st));
  const jetzt = jetztSek(u);
  // Eine Sendung aus der Zukunft gibt es nicht: Dann ging die Uhr falsch.
  const faellig = jetzt >= z.gesendet! + SENDEN_ALLE || z.gesendet! > jetzt;
  if (st.anmeldung == null && faellig) {
    const v = await vorlageHolen(u, z, st.inhaber);
    await vorlageSenden(u, await schluesselVon(w, z.ausgeber), { adresse: z.an.adresse, pub: z.an.schluessel }, v);
    await schreiben(u, { ...z, gesendet: jetzt });
  }
  return { stand: 'zugestellt', weiter: 'spaeter', k: z.k };
}

/**
 * Der Knoten kennt den Token nicht. Ein beendeter Token steht dort noch
 * NICHT_MEHR Sekunden als tot; `ab` ist die Zeit, zu der er noch lebte. Fehlt er
 * frueher, ist der Knoten nicht auf dem Stand, und die Zahlung wartet.
 */
async function nichtAufKette(u: Umgebung, z: Zahlung, ab: number): Promise<ZahlungSchritt> {
  if (!(await vorbei(u, ab + NICHT_MEHR))) fehler('der Token dieser Zahlung steht nicht auf der Kette', 'kette');
  return beenden(u, z, 'unbekannt');
}

function urteilVon(st: Record<string, unknown>): ZahlungErgebnis {
  return st.urteil === 'eingeloest' || st.urteil === 'tot' ? st.urteil : 'unbekannt';
}

/**
 * Was die Zahlung im Geraet der Inhaberin zurueckliess, wegraeumen: die
 * Bestellung einer Ausgabe, die nichts gebunden hat, oder den Token z.k, der auf
 * der Kette beendet ist (das prueft vergessen noch einmal). Etwas anderes bleibt.
 * i = null: Es gibt keinen lesbaren Zustand. Endete die App mitten in vergessen,
 * liegt noch ein Rest ohne Anker da, der jede neue Bestellung sperrt. Er kann nur
 * von dieser Zahlung sein, denn bei ihrer Freigabe war das Geraet leer, und
 * solange er liegt, geht keine neue Bestellung. Darum ohne Rueckfrage.
 */
async function resteWeg(u: Umgebung, z: Zahlung, i: Zustand | null): Promise<void> {
  if (!i || (i.k === undefined ? gehoertDazu(i, z) : i.k === z.k)) await vergessen(u, { verlorenAufraeumen: true });
}

/** Der Token ist auf der Kette beendet: sein K fuer das Pfand merken (auch wenn vom Token im Geraet nichts mehr zu lesen ist), das Geraet fuer die naechste Zahlung freimachen, dann das Ergebnis sichern. */
async function beenden(u: Umgebung, z: Zahlung, ergebnis: ZahlungErgebnis): Promise<ZahlungSchritt> {
  await pfandMerken(ablageVon(u), z.k!);
  const i = await inhaberinLesen(u).catch((e) => {
    if (e instanceof ZustandVerloren) return null;
    throw e;
  });
  await resteWeg(u, z, i);
  await ablageVon(u).loeschen(ZAHLUNG_VORLAGE);
  await schreiben(u, { ...z, stand: 'beendet', ergebnis });
  return { stand: 'beendet', weiter: 'fertig', k: z.k, ergebnis };
}

async function aufgeben(u: Umgebung, z: Zahlung): Promise<ZahlungSchritt> {
  await abbrechen(u);
  await resteWeg(u, z, await inhaberinLesen(u));
  await schreiben(u, { ...z, stand: 'beendet' });
  return { stand: 'beendet', weiter: 'fertig', ergebnis: z.ergebnis };
}

/**
 * Die Zahlung aufgeben, solange der Token nicht ausgegeben sein kann; danach
 * wirft es. Eine beendete Zahlung quittiert es (die Anzeige ist dann leer). Ist
 * der Zustand beschaedigt (ZahlungVerloren), loescht es ihn nur mit
 * { verlorenAufraeumen: true }; eine Ausgabe und ein Token im Geraet bleiben.
 */
export function zahlungAbbrechen(u: Umgebung, opt?: { verlorenAufraeumen?: boolean }): Promise<void> {
  return nacheinander(async () => {
    let z: Zahlung | null;
    try {
      z = await zahlungLesen(u);
    } catch (e) {
      if (opt?.verlorenAufraeumen !== true || !(e instanceof ZahlungVerloren)) throw e;
      return u.speicher.loeschen(ZAHLUNG);
    }
    if (!z) return;
    if (z.stand === 'beendet') return u.speicher.loeschen(ZAHLUNG);
    if (z.stand !== 'aufgeben') {
      const a = await ausgabeLesen(u);
      if (z.stand !== 'ausgabe' || (a ? abbrechenAb(a) !== 0 : (await zustandAnzeigen(u))?.k)) fehler('der Token dieser Zahlung ist schon ausgegeben oder kann es noch werden', 'reihenfolge');
      z = await schreiben(u, { ...z, stand: 'aufgeben', ergebnis: 'abgebrochen' });
    }
    await aufgeben(u, z);
  });
}

/** So viele Schritte macht eine Runde hoechstens am Stueck. */
const SCHRITTE_JE_RUNDE = 12;

/** Eine Runde fuer automatikStarten (lib/quantenSAutomatik.ts): Schritte, bis einer warten muss, die Person gefragt ist oder nichts mehr zu tun ist. */
export function zahlungRunde(u: Umgebung, w: ZahlungWege, melden?: (e: ZahlungSchritt) => void): () => Promise<'weiter' | 'fertig' | 'bestaetigen'> {
  return async () => {
    for (let i = 0; i < SCHRITTE_JE_RUNDE; i++) {
      const e = await zahlungSchritt(u, w);
      melden?.(e);
      if (e.weiter === 'warten') return 'weiter';
      if (e.weiter === 'aufladen' || e.weiter === 'bestaetigen') return 'bestaetigen';
      if (e.weiter !== 'sofort') return 'fertig';
    }
    return 'weiter';
  };
}

// ------------------------------------------------------------ Eine Abfrage je Zahlung

/**
 * Dieselbe Umgebung, die den Schluessel der Inhaberin nach dem ersten Lesen oder
 * Anlegen im Arbeitsspeicher behaelt. Sonst fragte das Geraet waehrend einer
 * Zahlung mehrmals nach Biometrie oder Code. leeren() vergisst ihn; die App ruft
 * es, sobald sie den Vordergrund verlaesst, wie lockWallet fuer die Wallet. Ein
 * Lesen, das dann noch laeuft, merkt sich nichts mehr.
 */
export function mitGemerktemSchluessel(u: Umgebung): { u: Umgebung; leeren: () => void } {
  let wert: string | null = null;
  let lauf = 0;
  const s = u.speicher;
  const merken = async <T>(key: string, f: () => Promise<T>, aus: (r: T) => string | null): Promise<T> => {
    if (key !== SCHLUESSEL) return f();
    wert = null;
    const meiner = ++lauf;
    const r = await f();
    if (meiner === lauf) wert = aus(r);
    return r;
  };
  return {
    u: {
      ...u,
      speicher: {
        lesen: async (key) => (key === SCHLUESSEL && wert !== null ? wert : merken(key, () => s.lesen(key), (r) => r)),
        schreiben: (key, w, geheim) => merken(key, () => s.schreiben(key, w, geheim), () => w),
        loeschen: (key) => merken(key, () => s.loeschen(key), () => null),
      },
    },
    leeren: () => {
      lauf++;
      wert = null;
    },
  };
}

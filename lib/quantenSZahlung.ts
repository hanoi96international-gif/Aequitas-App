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
// WAS DIESER ZAHLUNG GEHOERT, erkennt sie an ihrer Kennung (Ausgabe), am Merkmal
// der Basen (Bestellung) und an K (Token). Anderes im Geraet nimmt sie nie fuer
// sich und raeumt sie nie weg.
//
// WANN EIN TOKEN ALS BEENDET GILT: Erst wenn der Knoten es ueber ENDE_PRUEFEN
// Sekunden hinweg sagt, loescht das Geraet Schluessel und Vorlage; eine einzelne
// falsche Antwort kostet nichts. Hat das Geraet fuer den Token noch keine Maske
// gewuerfelt, ist er sicher nicht gebunden, und die Kette kann ihn nicht beenden
// (anmelden geht erst nach Bindung und Wahl). Sagt der Knoten es trotzdem, ist das
// ein Fehler, und nichts wird geloescht. Danach muss das Geraet dem Knoten
// glauben: Verschluckt er eine Bindung und sagt dann ENDE_PRUEFEN lang, der Token
// sei beendet, loescht es den Schluessel eines Tokens, der noch lebt.
//
// DAS PFAND kommt nicht mit dem Ende der Zahlung zurueck, sondern sieben Tage
// spaeter. Sein K steht dann in der Liste der Pfaender
// (lib/quantenSPfandListe.ts), und pfaenderHolen holt es.
//
// GRENZE: eine Zahlung je Geraet zugleich. Nach der Wahl gibt es auf der Kette
// keine Frist: Loest die empfangende Person nie ein, bleiben Deckung und Pfand
// gebunden.
import { ethers } from 'ethers';
import { QuantenSFehler, adresseVon, basenHash, pubVon, unterschreiben, unterschriftVon, vorlageText, type KettenStand, type QuantenSArt } from './quantenS';
import { DECKUNG_MIN, schluesselAus } from './quantenSAusgeber';
import { pfandFuer } from './quantenSDeckung';
import {
  AusgabeGescheitert,
  NICHT_MEHR,
  abbrechen,
  abbrechenAb,
  ausgabeLesen,
  ausgabeSchritt,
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
  ZustandVerloren,
  einloesen,
  pfandVorBindung,
  schluesselFassung,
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
/** Nach einer Sendung ohne Antwort: der erste Abstand (Sekunden) bis zur naechsten, danach jedes Mal doppelt so lang, hoechstens SENDEN_ALLE. In acht Tagen sind das hoechstens etwa 25 Briefe. */
export const SENDEN_WIEDER = 120;
/** So lange (Sekunden) muss der Knoten den Token beendet nennen, bis das Geraet Schluessel und Vorlage loescht. */
export const ENDE_PRUEFEN = 600;
/** So lange wartet ein Schritt hoechstens auf Bindung oder Wahl; danach kommt der naechste, und Abbrechen und Anzeigen kommen dran. */
const BINDEN_WARTEN_MS = 60_000;
const ZAHLUNG_TEXT_MAX = 2048;
const ID = /^[0-9a-f]{32}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const ADRESSE = /^0x[0-9a-f]{40}$/;

function fehler(text: string, art: QuantenSArt): never {
  throw new QuantenSFehler(text, art);
}

/** Der Zustand der Zahlung ist beschaedigt oder von einer anderen Fassung der App; nur zahlungAbbrechen mit { verlorenAufraeumen: true } raeumt ihn weg. */
export class ZahlungVerloren extends QuantenSFehler {}

export type ZahlungStand = 'ausgabe' | 'bezahlen' | 'zugestellt' | 'aufgeben' | 'beendet';
/**
 * eingeloest: bezahlt. tot: Die Annahme ist endgueltig gescheitert. unbekannt:
 * Der Token ist beendet, aber dieses Geraet weiss nicht, wer die Deckung bekommen
 * hat (die Kette nennt das Urteil nicht mehr, oder jemand hat den Token von Hand
 * vorgelegt). Bei den anderen dreien wurde nichts bezahlt.
 */
export type ZahlungErgebnis = 'eingeloest' | 'tot' | 'unbekannt' | 'gescheitert' | 'abgelaufen' | 'abgebrochen';
const STAENDE: ZahlungStand[] = ['ausgabe', 'bezahlen', 'zugestellt', 'aufgeben', 'beendet'];
const ERGEBNISSE: ZahlungErgebnis[] = ['eingeloest', 'tot', 'unbekannt', 'gescheitert', 'abgelaufen', 'abgebrochen'];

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
  /** gescheiterte Ausgaben */
  versuche: number;
  /** Merkmal ihrer letzten Bestellung (bestellungMerkmal), sobald es eine gibt */
  bestellung?: string;
  /** der Token: gesichert, bevor seine Ausgabe eingereicht wird */
  k?: string;
  /** ab `zugestellt`: Sekunden, seit die Vorlage gesichert ist, der letzte Versuch, sie zu senden (0 = noch keiner), und wie viele seit der letzten Antwort des Briefkastens */
  seit?: number;
  gesendet?: number;
  ohneAntwort?: number;
  /** Sekunden: Seitdem nennt der Knoten den Token beendet (ENDE_PRUEFEN) */
  ende?: number;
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
  /** vor `beendet`: vorlaeufig, solange das Ende des Tokens noch geprueft wird (ENDE_PRUEFEN) */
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
    !!z && typeof z === 'object' && STAENDE.includes(z.stand as ZahlungStand) && typeof z.id === 'string' && ID.test(z.id) &&
    typeof z.an?.adresse === 'string' && ADRESSE.test(z.an.adresse) && typeof z.an.schluessel === 'string' &&
    ganz(z.deckung) && typeof z.ausgeber === 'string' && ADRESSE.test(z.ausgeber) && ganz(z.zeit) && ganz(z.knoten) && ganz(z.versuche) &&
    (z.bestellung === undefined || HEX64.test(z.bestellung)) && (z.ende === undefined || ganz(z.ende)) &&
    (z.k === undefined ? !nachToken : HEX64.test(z.k)) && (z.stand !== 'zugestellt' || (ganz(z.seit) && ganz(z.gesendet) && ganz(z.ohneAntwort))) &&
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
  await beginnen(u, w, { deckung: z.deckung, stellen: [z.an, { adresse: z.ausgeber, schluessel: pubVon(s) }], validatoren: await w.validatoren(), zu: z.id });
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

/** Die Person bestaetigt eine abgelaufene Freigabe noch einmal: derselbe Betrag, dieselbe Person. */
export function zahlungErneuern(u: Umgebung, w: ZahlungWege): Promise<Zahlung> {
  return nacheinander(async () => {
    const z = await zahlungLesen(u);
    if (z?.stand !== 'bezahlen') fehler('keine Zahlung, die eine neue Freigabe braucht', 'reihenfolge');
    await schluesselVon(w, z.ausgeber);
    return schreiben(u, { ...z, zeit: jetztSek(u), knoten: await knotenZeit(u) });
  });
}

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
      case 'aufgeben':
        return aufgeben(u, z);
      case 'beendet':
        return { stand: 'beendet', weiter: 'fertig', k: z.k, ergebnis: z.ergebnis };
    }
  });
}

/** Merkmal der Bestellung und K der Ausgabe in der Zahlung sichern, bevor es weitergeht. */
async function ausgabeMerken(u: Umgebung, z: Zahlung, a: AusgabeZustand): Promise<Zahlung> {
  const bestellung = bestellungMerkmal(a.bestellung?.basen_verschluesselt?.map(basenHash)) ?? z.bestellung;
  return bestellung === z.bestellung && a.k === z.k ? z : schreiben(u, { ...z, bestellung, k: a.k });
}

async function ausgeben(u: Umgebung, w: ZahlungWege, vorher: Zahlung): Promise<ZahlungSchritt> {
  const a = await ausgabeLesen(u);
  if (a) {
    if (!eigeneAusgabe(a, vorher)) fehler('die laufende Ausgabe gehoert nicht zu dieser Zahlung', 'reihenfolge');
    const z = await ausgabeMerken(u, vorher, a);
    const vorueber = await abgelaufen(u, z);
    if (vorueber && abbrechenAb(a) === 0) return aufgebenMit(u, z, 'abgelaufen');
    try {
      const e = await ausgabeSchritt(u, w, { nichtSenden: vorueber });
      return e.weiter === 'fertig' ? await tokenDa(u, z) : { stand: 'ausgabe', weiter: e.weiter, k: e.k };
    } catch (e) {
      if (!(e instanceof AusgabeGescheitert)) throw e;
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
  const vorueber = await abgelaufen(u, z);
  if (vorueber || z.versuche >= VERSUCHE_MAX) return aufgebenMit(u, z, vorueber ? 'abgelaufen' : 'gescheitert');
  if (z.versuche > 0) await resteWeg(u, z);
  await ausgabeBeginnen(u, w, z, await schluesselVon(w, z.ausgeber));
  return { stand: 'ausgabe', weiter: 'sofort' };
}

/** Der Token z.k ist ausgegeben: weiter mit dem Bezahlen. */
async function tokenDa(u: Umgebung, z: Zahlung): Promise<ZahlungSchritt> {
  await schreiben(u, { ...z, stand: 'bezahlen' });
  return { stand: 'bezahlen', weiter: 'sofort', k: z.k };
}

async function bezahlen(u: Umgebung, w: ZahlungWege, vorher: Zahlung): Promise<ZahlungSchritt> {
  const i = await inhaberinZustand(u);
  const r = await ketteFragen(u, vorher, vorher.zeit + FREIGABE_GILT, i?.k === vorher.k && i?.z === undefined);
  if ('schritt' in r) return r.schritt;
  const { st, z } = r;
  if (!i || i.k !== z.k || !gehoertDazu(i, z)) fehler('der Token dieser Zahlung liegt nicht (lesbar) im Geraet', 'geraet');
  if (st.deckung !== z.deckung) fehler('der Token hat einen anderen Wert als freigegeben', 'pruefung');
  if (st.gewaehlt !== true && (await abgelaufen(u, z))) return { stand: 'bezahlen', weiter: 'bestaetigen', k: z.k };
  let pfand: Parameters<typeof einloesen>[3];
  const p = await pfandVorBindung(u);
  if (p.noetig) {
    if (p.betrag !== pfandFuer(z.deckung)) fehler('die Kette verlangt ein anderes Pfand als freigegeben', 'pruefung');
    const da = await w.kontostand(z.ausgeber);
    if (!Number.isSafeInteger(da) || da < p.betrag) return { stand: 'bezahlen', weiter: 'aufladen', k: z.k, pfand: p.betrag };
    const s = await schluesselVon(w, z.ausgeber);
    pfand = { betrag: p.betrag, geber: { adresse: z.ausgeber, unterschreiben: async (m) => unterschreiben(s, m) } };
  }
  try {
    await vorlageSichern(u, z, await einloesen(u, 0, undefined, pfand, BINDEN_WARTEN_MS));
  } catch (e) {
    if (e instanceof NochNichtAufKette) return { stand: 'bezahlen', weiter: 'warten', k: z.k };
    throw e;
  }
  await schreiben(u, { ...z, stand: 'zugestellt', seit: jetztSek(u), gesendet: 0, ohneAntwort: 0 });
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

/** Abstand (Sekunden) zum letzten Versuch, wenn seit der letzten Antwort des Briefkastens schon n ohne Antwort blieben. */
const abstand = (n: number): number => (n === 0 ? SENDEN_ALLE : Math.min(SENDEN_ALLE, SENDEN_WIEDER * 2 ** (n - 1)));

async function zustellen(u: Umgebung, w: ZahlungWege, vorher: Zahlung): Promise<ZahlungSchritt> {
  const r = await ketteFragen(u, vorher, vorher.seit!);
  if ('schritt' in r) return r.schritt;
  const { st, z } = r;
  if (st.anmeldung != null) return { stand: 'zugestellt', weiter: 'spaeter', k: z.k };
  const jetzt = jetztSek(u);
  // Eine Sendung aus der Zukunft gibt es nicht: Dann ging die Uhr falsch.
  if (jetzt >= z.gesendet! + abstand(z.ohneAntwort!) || z.gesendet! > jetzt) {
    const v = await vorlageHolen(u, z, st.inhaber);
    const s = await schluesselVon(w, z.ausgeber);
    // Der Versuch zaehlt, bevor der Brief hinausgeht: Er kann ankommen, auch wenn die Antwort ausbleibt.
    const versuch = await schreiben(u, { ...z, gesendet: jetzt, ohneAntwort: z.ohneAntwort! + 1 });
    await vorlageSenden(u, s, { adresse: z.an.adresse, pub: z.an.schluessel }, v);
    await schreiben(u, { ...versuch, ohneAntwort: 0 });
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
 * gebunden; dann ist `tot` falsch.
 */
async function ketteFragen(u: Umgebung, z: Zahlung, ab: number, nieGebunden = false): Promise<{ st: KettenStand; z: Zahlung } | { schritt: ZahlungSchritt }> {
  const st = await standAufKette(u, z.k!);
  if (st && st.tot !== true) return { st, z: z.ende === undefined ? z : await schreiben(u, { ...z, ende: undefined }) };
  if (st && nieGebunden) fehler('der Knoten nennt den Token beendet, aber dieses Geraet hat ihn nie gebunden', 'antwort');
  if (!st && !(await vorbei(u, ab + NICHT_MEHR))) fehler('der Token dieser Zahlung steht nicht auf der Kette', 'kette');
  const ergebnis = st ? urteilVon(st, z) : 'unbekannt';
  const jetzt = jetztSek(u);
  if (z.ende === undefined || z.ende > jetzt) await schreiben(u, { ...z, ende: jetzt });
  else if (jetzt >= z.ende + ENDE_PRUEFEN) return { schritt: await beenden(u, z, ergebnis) };
  return { schritt: { stand: z.stand, weiter: 'warten', k: z.k, ergebnis } };
}

/** Bezahlt ist erst, was mit der Vorlage dieser Zahlung eingeloest wurde. Vorher kann es nur jemand von Hand gewesen sein, vielleicht an der eigenen Stelle. */
function urteilVon(st: KettenStand, z: Zahlung): ZahlungErgebnis {
  if (st.urteil === 'tot') return 'tot';
  return st.urteil === 'eingeloest' && z.stand === 'zugestellt' ? 'eingeloest' : 'unbekannt';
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
 * gebunden hat: Er kann nicht beendet sein, auch wenn der Knoten ihn nicht kennt;
 * was mit ihm geschieht, entscheidet die Person auf der Token-Seite.
 * i = null: Es gibt keinen lesbaren Zustand. Endete die App mitten in vergessen,
 * liegt noch ein Rest ohne Anker da, der jede neue Bestellung sperrt; nach einer
 * Neuinstallation ist er nicht wiederherzustellen. Hatte diese Zahlung eine
 * Bestellung, gilt er als ihrer und geht ohne Rueckfrage weg: Bei der Freigabe
 * war das Geraet leer. Stammt er doch von einer spaeteren Bestellung von Hand,
 * geht nichts verloren, was noch zu retten waere. Entschieden wird in der Reihe
 * (vergessen mit nur): Eine Bestellung, die inzwischen von Hand entstand, bleibt.
 */
async function resteWeg(u: Umgebung, z: Zahlung): Promise<void> {
  const eigen = (i: Zustand | null): boolean => (!i ? z.bestellung !== undefined : i.k === undefined ? gehoertDazu(i, z) : i.k === z.k && i.z !== undefined);
  await vergessen(u, { verlorenAufraeumen: true, nur: eigen });
}

/** Der Token ist auf der Kette beendet: sein K fuer das Pfand merken (auch wenn vom Token im Geraet nichts mehr zu lesen ist), das Geraet fuer die naechste Zahlung freimachen, dann das Ergebnis sichern. */
async function beenden(u: Umgebung, z: Zahlung, ergebnis: ZahlungErgebnis): Promise<ZahlungSchritt> {
  await pfandMerken(ablageVon(u), z.k!);
  await resteWeg(u, z);
  await ablageVon(u).loeschen(ZAHLUNG_VORLAGE);
  await schreiben(u, { ...z, stand: 'beendet', ergebnis });
  return { stand: 'beendet', weiter: 'fertig', k: z.k, ergebnis };
}

/** Es wird nichts bezahlt: das sichern, dann aufraeumen. */
async function aufgebenMit(u: Umgebung, z: Zahlung, ergebnis: ZahlungErgebnis): Promise<ZahlungSchritt> {
  return aufgeben(u, await schreiben(u, { ...z, stand: 'aufgeben', k: undefined, ergebnis }));
}

async function aufgeben(u: Umgebung, vorher: Zahlung): Promise<ZahlungSchritt> {
  let z = vorher;
  const a = await ausgabeLesen(u);
  if (a && eigeneAusgabe(a, z)) {
    // abbrechen loescht erst die Ausgabe, dann ihre Bestellung. Das Merkmal vorher sichern: Endet die App dazwischen, findet der naechste Schritt sie daran.
    const i = await inhaberinLesen(u);
    if (i && i.k === undefined && bestellungVon(a, i)) z = await schreiben(u, { ...z, bestellung: bestellungMerkmal(i.basenHash) });
    await abbrechen(u, { zu: z.id });
  }
  await resteWeg(u, z);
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
      const laeuft = a && eigeneAusgabe(a, z) ? abbrechenAb(a) !== 0 : z.k !== undefined;
      if (z.stand !== 'ausgabe' || laeuft) fehler('der Token dieser Zahlung ist schon ausgegeben oder kann es noch werden', 'reihenfolge');
      await aufgebenMit(u, z, 'abgebrochen');
    } else await aufgeben(u, z);
  });
}

/** So viele Schritte macht eine Runde hoechstens am Stueck. */
const SCHRITTE_JE_RUNDE = 12;

/**
 * Eine Runde fuer automatikStarten (lib/quantenSAutomatik.ts): Schritte, bis einer
 * warten muss, die Person gefragt ist oder nichts mehr zu tun ist. leeren (von
 * mitGemerktemSchluessel) ruft sie, sobald die Zahlung nicht von allein
 * weitergeht: Dann braucht sie den Schluessel der Inhaberin nicht mehr.
 */
export function zahlungRunde(u: Umgebung, w: ZahlungWege, melden?: (e: ZahlungSchritt) => void, leeren?: () => void): () => Promise<'weiter' | 'fertig' | 'bestaetigen'> {
  return async () => {
    for (let i = 0; i < SCHRITTE_JE_RUNDE; i++) {
      const e = await zahlungSchritt(u, w);
      melden?.(e);
      if (e.weiter === 'warten') return 'weiter';
      if (e.weiter !== 'sofort') {
        leeren?.();
        return e.weiter === 'aufladen' || e.weiter === 'bestaetigen' ? 'bestaetigen' : 'fertig';
      }
    }
    return 'weiter';
  };
}

// ------------------------------------------------------------ Eine Abfrage je Zahlung

/**
 * Dieselbe Umgebung, die den Schluessel der Inhaberin nach dem ersten Lesen oder
 * Anlegen im Arbeitsspeicher behaelt. Sonst fragte das Geraet waehrend einer
 * Zahlung mehrmals nach Biometrie oder Code. leeren() vergisst ihn; die App ruft
 * es, sobald sie den Vordergrund verlaesst, wie lockWallet fuer die Wallet, und
 * zahlungRunde, sobald die Zahlung nicht von allein weitergeht. Ein Lesen, das
 * dann noch laeuft, merkt sich nichts mehr. Schreibt oder loescht eine andere
 * Umgebung den Schluessel (schluesselFassung), gilt der gemerkte nicht mehr.
 */
export function mitGemerktemSchluessel(u: Umgebung): { u: Umgebung; leeren: () => void } {
  let wert: string | null = null;
  let fassung = 0;
  let lauf = 0;
  const s = u.speicher;
  const merken = async <T>(key: string, f: () => Promise<T>, aus: (r: T) => string | null): Promise<T> => {
    if (key !== SCHLUESSEL) return f();
    wert = null;
    const meiner = ++lauf;
    const zuBeginn = schluesselFassung();
    const r = await f();
    if (meiner === lauf) [wert, fassung] = [aus(r), zuBeginn];
    return r;
  };
  return {
    u: {
      ...u,
      speicher: {
        lesen: async (key) => (key === SCHLUESSEL && wert !== null && fassung === schluesselFassung() ? wert : merken(key, () => s.lesen(key), (r) => r)),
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

// Quantengeld Weg B (B4b-4b, Teil 3): die Hülle der Nachrichten zwischen
// Präparatorinnen, Ausgeber und Inhaberin über den Briefkasten der Knoten, und
// die Hülle der Vorlage beim Bezahlen (lib/quantenSEingang.ts).
//
// Der Knoten ist nicht vertrauenswürdig: Er sieht nur Chiffrat, und was er
// über den Absender sagt (`von` beim Abholen), zählt nicht. Darum trägt jede
// Hülle selbst, wer sie geschrieben hat:
//
//   1. UNTERSCHREIBEN (EIP-191, Schlüssel der Absenderin) über Art, Absender,
//      EMPFÄNGER, Nachrichten-Kennung, Zeit, Teil, Teilezahl, Hash der ganzen
//      Nutzlast und Hash dieses Teils. Weil der Empfänger in der Unterschrift
//      steht, kann ein Empfänger die Hülle nicht als "an dich" weiterreichen.
//   2. VERSCHLÜSSELN (ECIES wie die Bündel) an den öffentlichen Schlüssel des
//      Empfängers aus dem Register (pubPasst / schluesselPruefen).
//
// Öffnen prüft in fester Reihenfolge: Größe, Entschlüsseln mit dem eigenen
// Schlüssel, strenge Form (genau diese Felder), an = ich, Art bekannt, Zeit im
// Fenster, Hash des Teils, Unterschrift von `von`. Erst dann zählt der Teil.
//
// TEILE: Ein Brief hat höchstens 64 KiB. Eine Nutzlast wird in Teile zu
// höchstens TEIL_NUTZLAST Byte zerlegt (als Hex doppelt, dazu Felder und
// ECIES: unter INHALT_MAX). Höchstens TEILE_MAX Teile. Der Zusammensetzer
// prüft, dass alle Teile einer Kennung dieselbe Art, denselben Absender,
// dieselbe Teilezahl und denselben Gesamt-Hash tragen, und am Ende den Hash.
//
// GRENZEN (Zusammensetzer): höchstens OFFEN_MAX unfertige Nachrichten und
// OFFEN_BYTES_MAX Byte darin; höchstens GESEHEN_MAX erledigte Kennungen
// (Wiederholung). Eine Hülle älter als ALTER_MAX (Verfall im Briefkasten plus
// Spiel) oder weiter als ZEIT_SPIEL in der Zukunft wird abgewiesen, dann kann
// auch eine vergessene Kennung nicht wieder eingespielt werden. Ist die Liste
// der erledigten Kennungen voll, wird abgewiesen (fail-closed), nie eine
// noch gültige Kennung vergessen. Die Liste muss einen Neustart der App
// überleben: `gesehenListe()` speichern, dem Konstruktor wieder übergeben.

import { ethers } from 'ethers';
import { INHALT_MAX, ZEIT_SPIEL } from './briefkasten';
import { CHAIN_ID, QuantenSFehler, adresseVon, eciesOeffnen, eciesVerschluesseln, mitArt, unterschreiben, unterschriftVon, type QuantenSArt } from './quantenS';
import { schluesselPruefen, type Empfaenger, type Zufall } from './quantenSPraeparieren';

const DOM = 'aequitas-quanten-s-huelle-v1';

/** Byte Nutzlast je Teil: 2 × 30.000 Hex + Felder + ECIES (113) < 64 KiB. */
export const TEIL_NUTZLAST = 30_000;
/** Höchstens so viele Teile je Nachricht (≈ 1,9 MB Nutzlast). */
export const TEILE_MAX = 64;
/** Eine Vorlage (Bezahlen) passt immer in einen Brief: So kann keine unfertige das Quittieren aufhalten. */
const teileMax = (art: Art): number => (art === 'vorlage' ? 1 : TEILE_MAX);
/** Briefkasten: 8 Tage, dazu das Spiel der Uhren. */
export const ALTER_MAX = 8 * 86400 + ZEIT_SPIEL;
export const OFFEN_MAX = 32;
export const OFFEN_BYTES_MAX = 8 * 1024 * 1024;
export const GESEHEN_MAX = 16384;

/**
 * Was über die Hülle läuft: nichts sonst wird angenommen. Weg B (B4b-4b): die
 * ersten fünf, `paket` vom Ausgeber an die Inhaberin (B4b-4c-2f). `vorlage`
 * (QA3b): von der Person, die bezahlt, an die, die empfängt.
 */
export const ARTEN = ['auftrag', 'antwort', 'buendel', 'bestaetigung', 'oeffnung', 'paket', 'vorlage'] as const;
export type Art = (typeof ARTEN)[number];

const ADRESSE = /^0x[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const ID = /^[0-9a-f]{32}$/;
const HEX = /^(?:[0-9a-f]{2})+$/;
const SIG = /^0x[0-9a-f]{130}$/;
const FELDER = ['an', 'art', 'gesamt', 'id', 'nutzlast', 'sig', 'teil', 'teile', 'v', 'von', 'zeit'];

/** Die Uhr des Absenders geht gegen diese um mehr als ZEIT_SPIEL vor. Ab `ab` (Sekunden) gilt die Hülle. */
export class HuelleZuFrueh extends QuantenSFehler {
  constructor(readonly ab: number) {
    super('Hülle: Zeit außerhalb des Fensters', 'pruefung');
  }
}

/**
 * Jeder Fehler dieser Datei nennt seine Art (Nr. 140 Teil 2d, Arten in
 * lib/quantenS.ts):
 * - eingabe: ein Argument von einpacken passt nicht, oder der Brief würde zu groß;
 * - geraet: der Zufall des Geräts oder die gespeicherte Liste erledigter Hüllen;
 * - antwort: ein Brief oder eine Hülle in falscher Form, oder zu viele Briefe
 *   für die Grenzen des Zusammensetzers;
 * - pruefung: eine Hülle passt nicht (Empfänger, Zeit außerhalb des Fensters,
 *   Unterschrift, Schlüssel, Wiederholung, Teile, Gesamt-Hash).
 */
function fehler(text: string, art: QuantenSArt): never {
  throw new QuantenSFehler(text, art);
}

function sha(b: Uint8Array): string {
  return ethers.sha256(b).slice(2);
}

/** Was die Absenderin je Teil unterschreibt. */
export function huelleNachricht(art: Art, von: string, an: string, id: string, zeit: number, teil: number, teile: number, gesamt: string, teilHash: string): string {
  return `${DOM}|chain:${CHAIN_ID}|${art}|${von}|${an}|${id}|${zeit}|${teil}|${teile}|${gesamt}|${teilHash}`;
}

/**
 * Eine Nutzlast für einen Empfänger einpacken: je Teil unterschreiben und
 * verschlüsseln. Gibt die Inhalte der Briefe (Hex) in Reihenfolge.
 */
export function einpacken(schluessel: string, an: Empfaenger, art: Art, nutzlast: Uint8Array, jetztSek: number, zufall: Zufall): string[] {
  if (!(ARTEN as readonly string[]).includes(art)) fehler('Art', 'eingabe');
  const von = adresseVon(schluessel);
  const empf = an.adresse.trim().toLowerCase();
  const pub = schluesselPruefen(an.pub, empf);
  if (nutzlast.length === 0) fehler('Nutzlast leer', 'eingabe');
  const teile = Math.ceil(nutzlast.length / TEIL_NUTZLAST);
  if (teile > teileMax(art)) fehler(`Nutzlast: höchstens ${teileMax(art) * TEIL_NUTZLAST} Byte`, 'eingabe');
  if (!Number.isSafeInteger(jetztSek) || jetztSek <= 0) fehler('Zeit', 'eingabe');
  const idRoh = zufall(16);
  if (idRoh.length !== 16) fehler('Zufall', 'geraet');
  const id = ethers.hexlify(idRoh).slice(2);
  const gesamt = sha(nutzlast);
  const out: string[] = [];
  for (let i = 0; i < teile; i++) {
    const stueck = nutzlast.slice(i * TEIL_NUTZLAST, (i + 1) * TEIL_NUTZLAST);
    const sig = unterschreiben(schluessel, huelleNachricht(art, von, empf, id, jetztSek, i, teile, gesamt, sha(stueck)));
    const innen = JSON.stringify({ v: 1, art, von, an: empf, id, zeit: jetztSek, teil: i, teile, gesamt, nutzlast: ethers.hexlify(stueck).slice(2), sig });
    const brief = mitArt('eingabe', () => eciesVerschluesseln(pub, ethers.toUtf8Bytes(innen), zufall));
    if (brief.length / 2 > INHALT_MAX) fehler('Brief zu groß', 'eingabe');
    out.push(brief);
  }
  return out;
}

export interface Teil {
  art: Art;
  von: string;
  /** öffentlicher Schlüssel des Absenders, aus seiner Unterschrift wiederhergestellt (04…, ohne 0x) */
  pub: string;
  id: string;
  zeit: number;
  teil: number;
  teile: number;
  gesamt: string;
  stueck: Uint8Array;
}

function ganz(x: unknown): x is number {
  return typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
}

/**
 * Einen Brief öffnen und ganz prüfen (siehe oben). Wirft QuantenSFehler, wenn
 * irgendetwas nicht stimmt -- nie ein halb geprüfter Teil.
 */
export function oeffnen(schluessel: string, inhaltHex: string, jetztSek: number): Teil {
  if (typeof inhaltHex !== 'string' || !HEX.test(inhaltHex) || inhaltHex.length / 2 > INHALT_MAX) fehler('Brief: Form', 'antwort');
  const ich = adresseVon(schluessel);
  let o: unknown;
  try {
    o = JSON.parse(ethers.toUtf8String(mitArt('antwort', () => eciesOeffnen(schluessel, inhaltHex))));
  } catch (e) {
    if (e instanceof QuantenSFehler) throw e;
    return fehler('Hülle: kein JSON', 'antwort');
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) fehler('Hülle: Form', 'antwort');
  const h = o as Record<string, unknown>;
  if (Object.keys(h).sort().join(',') !== FELDER.join(',')) fehler('Hülle: Felder', 'antwort');
  if (h.v !== 1) fehler('Hülle: Version', 'antwort');
  if (h.an !== ich) fehler('Hülle: nicht an mich', 'pruefung');
  if (typeof h.art !== 'string' || !(ARTEN as readonly string[]).includes(h.art)) fehler('Hülle: Art', 'antwort');
  if (typeof h.von !== 'string' || !ADRESSE.test(h.von)) fehler('Hülle: von', 'antwort');
  if (typeof h.id !== 'string' || !ID.test(h.id)) fehler('Hülle: id', 'antwort');
  if (!ganz(h.zeit) || h.zeit === 0) fehler('Hülle: Zeit', 'antwort');
  if (h.zeit > jetztSek + ZEIT_SPIEL) throw new HuelleZuFrueh(h.zeit - ZEIT_SPIEL);
  if (h.zeit < jetztSek - ALTER_MAX) fehler('Hülle: Zeit außerhalb des Fensters', 'pruefung');
  if (!ganz(h.teile) || h.teile < 1 || h.teile > teileMax(h.art as Art) || !ganz(h.teil) || h.teil >= h.teile) fehler('Hülle: Teil', 'antwort');
  if (typeof h.gesamt !== 'string' || !HEX64.test(h.gesamt)) fehler('Hülle: gesamt', 'antwort');
  if (typeof h.nutzlast !== 'string' || !HEX.test(h.nutzlast) || h.nutzlast.length / 2 > TEIL_NUTZLAST) fehler('Hülle: Nutzlast', 'antwort');
  // Nur der letzte Teil darf kürzer sein: sonst ließe sich dieselbe Nutzlast
  // auf viele Arten zerlegen.
  if (h.teil < h.teile - 1 && h.nutzlast.length / 2 !== TEIL_NUTZLAST) fehler('Hülle: Teilgröße', 'antwort');
  if (typeof h.sig !== 'string' || !SIG.test(h.sig)) fehler('Hülle: sig', 'antwort');
  const stueck = ethers.getBytes('0x' + h.nutzlast);
  const art = h.art as Art;
  const nachricht = huelleNachricht(art, h.von, ich, h.id, h.zeit, h.teil, h.teile, h.gesamt, sha(stueck));
  if (!unterschriftVon(nachricht, h.sig, h.von)) fehler('Hülle: Unterschrift passt nicht zum Absender', 'pruefung');
  // Der Schlüssel des Absenders (für eine Antwort an ihn), aus derselben Unterschrift.
  const pub = ethers.SigningKey.recoverPublicKey(ethers.hashMessage(nachricht), h.sig).slice(2).toLowerCase();
  if (ethers.computeAddress('0x' + pub).toLowerCase() !== h.von) fehler('Hülle: Schlüssel des Absenders', 'pruefung');
  return { art, von: h.von, pub, id: h.id, zeit: h.zeit, teil: h.teil, teile: h.teile, gesamt: h.gesamt, stueck };
}

export interface Nachricht {
  art: Art;
  von: string;
  pub: string;
  id: string;
  zeit: number;
  nutzlast: Uint8Array;
}

interface Offen {
  art: Art;
  von: string;
  pub: string;
  zeit: number;
  teile: number;
  gesamt: string;
  stuecke: (Uint8Array | undefined)[];
  bytes: number;
}

/**
 * Setzt geprüfte Teile zu Nachrichten zusammen, begrenzt (siehe oben).
 * `hinzu` gibt die fertige Nachricht oder null (noch unvollständig); wirft bei
 * Widerspruch, Wiederholung oder voller Grenze.
 */
export class Zusammensetzer {
  private offen = new Map<string, Offen>();
  private offenBytes = 0;
  private gesehen = new Map<string, number>(); // Schlüssel -> Zeit der Hülle

  /**
   * gesehen kommt aus dem Speicher des Geraets (gesehenListe eines frueheren
   * Laufs) und wird so geprueft, als kaeme es von aussen: eine Liste mit
   * hoechstens GESEHEN_MAX Eintraegen, jeder Eintrag eine Liste aus genau zwei
   * Teilen, Schluessel (Absender|Kennung) und Zeit. Alles andere wirft
   * 'gespeicherte Liste: Form' bzw. 'gespeicherte Liste zu lang', beide mit
   * der Art geraet.
   */
  constructor(gesehen: [string, number][] = []) {
    if (!Array.isArray(gesehen)) fehler('gespeicherte Liste: Form', 'geraet');
    if (gesehen.length > GESEHEN_MAX) fehler('gespeicherte Liste zu lang', 'geraet');
    for (const e of gesehen as unknown[]) {
      if (!Array.isArray(e) || e.length !== 2) fehler('gespeicherte Liste: Form', 'geraet');
      const [k, z] = e as unknown[];
      if (typeof k !== 'string' || !/^0x[0-9a-f]{40}\|[0-9a-f]{32}$/.test(k) || !ganz(z)) fehler('gespeicherte Liste: Form', 'geraet');
      this.gesehen.set(k, z);
    }
  }

  /** Die erledigten Kennungen zum Speichern (übersteht so einen Neustart). */
  gesehenListe(): [string, number][] {
    return [...this.gesehen];
  }

  private schluesselVon(von: string, id: string): string {
    return `${von}|${id}`;
  }

  /** Vergisst, was älter als ALTER_MAX ist (danach weist oeffnen es ohnehin ab). */
  aufraeumen(jetztSek: number): void {
    for (const [k, z] of this.gesehen) if (z < jetztSek - ALTER_MAX) this.gesehen.delete(k);
    for (const [k, o] of this.offen) {
      if (o.zeit < jetztSek - ALTER_MAX) {
        this.offenBytes -= o.bytes;
        this.offen.delete(k);
      }
    }
  }

  hinzu(t: Teil, jetztSek: number): Nachricht | null {
    this.aufraeumen(jetztSek);
    const k = this.schluesselVon(t.von, t.id);
    if (this.gesehen.has(k)) fehler('Hülle: schon erhalten', 'pruefung');
    let o = this.offen.get(k);
    if (!o) {
      if (this.offen.size >= OFFEN_MAX) fehler('zu viele unfertige Nachrichten', 'antwort');
      // Platz für die fertige Kennung muss schon jetzt da sein (unfertige mitgezählt).
      if (this.gesehen.size + this.offen.size >= GESEHEN_MAX) fehler('zu viele erledigte Nachrichten', 'antwort');
      o = { art: t.art, von: t.von, pub: t.pub, zeit: t.zeit, teile: t.teile, gesamt: t.gesamt, stuecke: new Array(t.teile).fill(undefined), bytes: 0 };
      this.offen.set(k, o);
    } else if (o.art !== t.art || o.zeit !== t.zeit || o.teile !== t.teile || o.gesamt !== t.gesamt) {
      fehler('Hülle: Teil passt nicht zu den anderen', 'pruefung');
    }
    if (o.stuecke[t.teil]) fehler('Hülle: Teil doppelt', 'pruefung');
    if (this.offenBytes + t.stueck.length > OFFEN_BYTES_MAX) fehler('zu viele Byte in unfertigen Nachrichten', 'antwort');
    o.stuecke[t.teil] = t.stueck;
    o.bytes += t.stueck.length;
    this.offenBytes += t.stueck.length;
    if (o.stuecke.some((s) => !s)) return null;

    this.offen.delete(k);
    this.offenBytes -= o.bytes;
    const nutzlast = ethers.getBytes(ethers.concat(o.stuecke as Uint8Array[]));
    if (sha(nutzlast) !== o.gesamt) fehler('Hülle: Gesamt-Hash passt nicht', 'pruefung');
    this.gesehen.set(k, o.zeit);
    return { art: o.art, von: o.von, pub: o.pub, id: t.id, zeit: o.zeit, nutzlast };
  }

  /** Für Tests und Anzeige: unfertige Nachrichten und ihre Byte. */
  stand(): { offen: number; bytes: number; gesehen: number } {
    return { offen: this.offen.size, bytes: this.offenBytes, gesehen: this.gesehen.size };
  }
}

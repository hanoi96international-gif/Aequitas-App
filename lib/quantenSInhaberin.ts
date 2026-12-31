// Quantengeld S: die App als Inhaberin -- der Ablauf (R4b, Teil 2;
// aequitas forschung/quantengeld/DEZENTRAL.md 17). Die Rechnung steht in
// lib/quantenS.ts; hier: Schluessel und Zustand im Geraet, Abrufe beim Knoten
// und bei den Validatoren, Bindung und Wahl einreichen, Vorlage bauen.
//
// Wie das Werkzeug der Inhaberin im Knoten (quanten_s_rollen.go):
//   neu        Schluessel und Basen y aus dem Zufall des Geraets; heraus kommt
//              die Bestellung (oeffentlich) fuer den Ausgeber. Auf Wunsch (R8)
//              y je Abschnitt an den Validator verschluesselt: dann sieht der
//              Ausgeber nur Chiffrate; ihre Hashes bleiben im Geraet und
//              werden beim Abholen gegen die Unterschrift jedes Validators
//              geprueft.
//   abholen    nur mit K: Stand von der Kette, jeder Abschnitt direkt vom
//              Validator (GET /api/quanten-w/validator/fuer-inhaberin), alles
//              geprueft (quantenS.annehmen), dann x im Geraet.
//   einloesen  Maske z ZUERST speichern, dann binden (d = y XOR z) und
//              waehlen (c = b XOR z), jeweils nur, wenn es noch nicht auf der
//              Kette steht; die Vorlage nur fuer die gewaehlte Stelle.
//
// Fail-closed: jede Abweichung wirft. Antworten sind in der Groesse begrenzt,
// jede Anfrage hat eine Frist, das Warten auf die Kette ist begrenzt. Der
// Schluessel verlaesst das Geraet nie und steht in keiner Meldung.
import * as SecureStore from 'expo-secure-store';
import { getRandomBytes } from 'expo-crypto';
import { gcm } from '@noble/ciphers/aes.js';
import { ethers } from 'ethers';
import { API_BASE } from './config';
import { eigeneAblage } from './eigeneAblage';
import { ensureDeviceAuthentication } from './geraetesperre';
import { geraetLesen, geraetLoeschen } from './geraetSpeicher';
import {
  abschnitt,
  adresseVon,
  annehmen,
  BASEN_CHIFFRAT_MAX,
  basenHash,
  basenVerschluesseln,
  binden,
  bindenNachricht,
  bitsZuHex,
  CHAIN_ID,
  kanonisch,
  unterschriftVon,
  hexZuBits,
  mitArt,
  N_NEU_MAX,
  V_MAX,
  pubVon,
  QuantenSFehler,
  type QuantenSArt,
  type QuantenSCode,
  unterschreiben,
  vorlageText,
  wahlNachricht,
  type Bestellung,
  type KettenStand,
  type PaketAbschnitt,
} from './quantenS';
import { pfaenderLesen, pfandMerken, pfandSetzen, type PfandEintrag } from './quantenSPfandListe';
import { bestellungenLesen } from './quantenSPraepAuftrag';
import { REGISTER_MAX, holePfaenderAb, registerLesen, sigNormal } from './quantenSPraeparator';

/** Der geheime Schluessel der Inhaberin; er liegt nur im sicheren Speicher. */
export const SCHLUESSEL = 'aequitas.quantenS.inhaberin.schluessel';
/** Anker einer laufenden Ausgabe ueber den Validator-Dienst (quantenSDienstAusgabe.ts); solange er steht, loescht vergessen die Bestellung nicht. */
export const AUSGABE_ANKER = 'aequitas.quantenS.ausgabe.anker';
/** Schluessel der Annahmestelle, wenn das Geraet keine eigene Wallet hat (quantenSStelle.ts). */
export const STELLE_SCHLUESSEL = 'aequitas.quantenS.stelle.schluessel';
const ZUSTAND = 'aequitas.quantenS.inhaberin.zustand';
/**
 * B4b-4c-2b′: der Zustand passt nicht immer in SecureStore (2048 Byte je Wert).
 * Mit Ablage liegt er AES-256-GCM-verschlüsselt dort, abwechselnd in zwei
 * Plätzen; im SecureStore nur der ANKER: Schlüssel, gültiger Platz und
 * SHA-256 des Chiffrats (gegen Tausch und Rückspielen eines alten Stands).
 * Geschrieben wird erst der neue Platz, dann der Anker: bricht es dazwischen
 * ab, gilt der alte Stand weiter.
 */
const ANKER = 'aequitas.quantenS.inhaberin.anker';
const ZUSTAND_CT = 'aequitas.quantenS.inhaberin.zustand.';
const DOM_ZUSTAND = 'aequitas-quanten-s-inhaberin-zustand-v1';
/** Ohne Ablage (SecureStore) bzw. mit Ablage (verschlüsselt). */
export const ZUSTAND_MAX_SECURESTORE = 2048;
export const ZUSTAND_MAX = 256 * 1024;
/** Chiffrate der Basen (oeffentlich, zu gross fuer SecureStore); ihre Hashes stehen im Zustand. */
const CHIFFRATE = 'aequitas.quantenS.inhaberin.chiffrate';
/** Abschnitt eines Validators: Blaetter fuer bis zu 16.384 Stellen (~1,1 MB). */
export const ABSCHNITT_MAX = 4 * 1024 * 1024;
/** Stand eines Tokens: d und die Stichprobe einer Anmeldung, je bis 16.384. */
const STAND_MAX = 1024 * 1024;
const FRIST_MS = 30_000;
/** So lange wartet die App hoechstens, bis Bindung oder Wahl auf der Kette stehen. */
export const WARTEN_MAX_MS = 20 * 60_000;
export const TAKT_MS = 5_000;

const K_FORM = /^[0-9a-f]{64}$/;
const ADRESSE = /^0x[0-9a-f]{40}$/;
const PUB = /^04[0-9a-f]{128}$/;
const N_KURVE = BigInt('0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141');

/** Jeder Fehler, den diese Datei wirft, nennt seine Art oder einen festen Code (Nr. 140). */
function fehler(text: string, grund: QuantenSArt | QuantenSCode): never {
  throw new QuantenSFehler(text, grund);
}

/**
 * Der Zustand der Inhaberin ist nachweislich nicht wiederherzustellen: Der
 * Anker ist beschaedigt, oder das Chiffrat, auf das er zeigt, fehlt, passt
 * nicht zu seinem Hash oder laesst sich mit seinem Schluessel nicht
 * entschluesseln. Ein Lesefehler des Speichers selbst (Schluesselbund
 * gesperrt, Ablage wirft) ist das nie. Nur einen solchen Zustand raeumt
 * vergessen mit { verlorenAufraeumen: true } auf.
 */
export class ZustandVerloren extends QuantenSFehler {}

function verloren(text: string, code: QuantenSCode): never {
  throw new ZustandVerloren(text, code);
}

export interface Stelle {
  adresse: string;
  schluessel: string;
}

export interface ValidatorAngabe {
  adresse: string;
  api: string;
}

/** Was die App zu ihrem Token aufbewahrt (ohne Schluessel; hex statt Bits: SecureStore <= 2048 Byte je Wert). */
export interface Zustand {
  n: number;
  v: number;
  y: string;
  stellen: [string, string];
  /** oeffentliche Schluessel der Stellen -- damit die Bestellung jederzeit wieder gezeigt werden kann. */
  stellenSchluessel: [string, string];
  k?: string;
  x?: string;
  z?: 0 | 1;
  validatoren?: string[];
  /** R8: Hashes der Chiffrate je Abschnitt und die Validatoren, an die verschluesselt ist. */
  basenHash?: string[];
  verschluesseltAn?: string[];
  /** Weg B: K der Bestellung, fuer deren Gelosten die Basen verschluesselt sind (4c-2b). */
  wegB?: string;
}

export interface Speicher {
  lesen(key: string): Promise<string | null>;
  schreiben(key: string, wert: string, geheim: boolean): Promise<void>;
  loeschen(key: string): Promise<void>;
}

export interface Umgebung {
  fetchFn: typeof fetch;
  speicher: Speicher;
  /** fuer grosse, oeffentliche Werte (die Chiffrate der Bestellung, R8); ohne sie keine verschluesselte Bestellung. */
  ablage?: Speicher;
  zufall: (n: number) => Uint8Array;
  apiBasis: string;
  warten: (ms: number) => Promise<void>;
  jetzt: () => number;
}

/** expo-crypto liefert hoechstens 1024 Byte je Aufruf (getRandomBytes wirft sonst). */
export const ZUFALL_STUECK = 1024;

/**
 * n Byte Zufall aus der Quelle, in Stuecken von hoechstens ZUFALL_STUECK.
 * Fail-closed: ein Stueck mit falscher Laenge bricht ab, nie wird mit Nullen aufgefuellt.
 */
export function zufallInStuecken(n: number, quelle: (m: number) => Uint8Array): Uint8Array {
  if (!Number.isSafeInteger(n) || n < 0) fehler('Zufall', 'geraet');
  const aus = new Uint8Array(n);
  for (let o = 0; o < n; o += ZUFALL_STUECK) {
    const m = Math.min(ZUFALL_STUECK, n - o);
    const stueck = quelle(m);
    if (!stueck || stueck.length !== m) fehler('Zufall', 'geraet');
    aus.set(stueck, o);
  }
  return aus;
}

// Die beiden geheimen Schluessel: der der Inhaberin und der der Annahmestelle
// (quantenSStelle.ts). Nur unter diesen Namen schreibt sicherSpeicher geheim.
const GEHEIM = new Set<string>([SCHLUESSEL, STELLE_SCHLUESSEL]);
/**
 * Merker je geheimem Namen (Name + BIO_MERK) aus der Zeit vor OHNE_PFLICHT:
 * "1" = unter dem alten Namen mit Biometrie-Pflicht abgelegt. sicherSpeicher
 * setzt ihn nicht mehr und loescht ihn mit dem alten Eintrag.
 */
export const BIO_MERK = '.bio';
/** Der Name des Merkers zum geheimen Namen. Ein eigener Name, kein Eintrag des Schluessels. */
function merker(key: string): string {
  return key + BIO_MERK;
}
/**
 * Endung des Namens, unter dem ein geheimer Schluessel ohne Biometrie-Pflicht
 * liegt (Name + OHNE_PFLICHT). Ein eigener Name, weil expo-secure-store 15
 * unter demselben Namen keinen Umzug erlaubt: Android haelt je Name nur einen
 * Eintrag, und iOS loescht mit deleteItemAsync die Eintraege mit und ohne
 * Pflicht zusammen.
 */
export const OHNE_PFLICHT = '.v2';
function ohnePflicht(key: string): string {
  return key + OHNE_PFLICHT;
}
const FREIGEBEN = 'Quantengeld: Schlüssel freigeben';

/**
 * Der sichere Speicher der Inhaberin und der Annahmestelle (standardUmgebung).
 * Die beiden geheimen Schluessel (GEHEIM) lassen sich nicht aus der Phrase
 * ableiten. Laege einer mit Biometrie-Pflicht, machte das Geraet ihn bei einer
 * Aenderung der Biometrie (neuer Finger, Gesicht neu eingerichtet) ungueltig,
 * und die Token darauf waeren verloren. Darum liegen sie ohne Pflicht unter
 * dem eigenen Namen (Name + OHNE_PFLICHT), nur auf diesem Geraet und nur bei
 * entsperrtem Geraet lesbar (WHEN_UNLOCKED_THIS_DEVICE_ONLY), und vor jedem
 * Lesen fragt die App die Geraetesperre ab (ensureDeviceAuthentication,
 * Biometrie oder Code). Der Wallet-Schluessel und der Seed des Tresors
 * behalten die Pflicht; die Phrase stellt sie wieder her.
 *   lesen      fragt zuerst die Geraetesperre ab; bricht die Person ab oder
 *              scheitert die Abfrage, wirft es und liest nichts. Dann liest
 *              es unter dem neuen Namen. Steht dort nichts, liest es unter dem
 *              alten Namen (ein Schluessel aus der Zeit mit Pflicht; dann
 *              fragt das Geraet nach der Biometrie) und zieht ihn um
 *              (umziehen). Steht auch dort nichts, gibt es null, ausser der Merker
 *              des alten Namens steht noch: dann wirft es SCHLUESSEL_WEG.
 *   schreiben  loescht erst den Merker, dann die Eintraege unter beiden
 *              Namen, und liest jeweils nach (geheimLoeschen); scheitert das,
 *              wirft es und schreibt nichts. Dann legt es den Schluessel unter
 *              dem neuen Namen ohne Pflicht ab. Schreiben ersetzt also den
 *              Schluessel: Es darf nur aufgerufen werden, wenn keiner gebraucht
 *              wird. So rufen es neuMit (nur ohne Zustand, also ohne
 *              Bestellung und ohne Token) und stelleSchluesselHolen
 *              (lib/quantenSStelle.ts, nur wenn das Lesen keinen Schluessel
 *              ergab).
 *   loeschen   loescht den Merker, dann die Eintraege unter beiden Namen, und
 *              liest jeweils nach. Einen Namen, der nicht geheim ist, loescht
 *              es und liest ebenfalls nach (ohne Abfrage); ist er noch da,
 *              wirft es.
 * Lesen, schreiben und loeschen eines geheimen Namens laufen nacheinander
 * (nacheinander), auch ueber verschiedene Speicher hinweg.
 * Ohne jede Bildschirmsperre gibt es nichts abzufragen
 * (ensureDeviceAuthentication). Alle anderen Namen sind nicht geheim: ohne
 * Pflicht, ohne Abfrage, nur dieses Geraet, wie bisher.
 */
export function sicherSpeicher(): Speicher {
  return {
    lesen: async (key) => {
      if (!GEHEIM.has(key)) return SecureStore.getItemAsync(key);
      return nacheinander(key, async () => {
        await ensureDeviceAuthentication(FREIGEBEN);
        const wert = await SecureStore.getItemAsync(ohnePflicht(key));
        if (wert !== null) return wert;
        return umziehen(key);
      });
    },
    schreiben: async (key, wert, geheim) => {
      if (geheim !== GEHEIM.has(key)) fehler('Speicher: geheim nur unter den Namen der Schluessel', 'geraet');
      if (!geheim) return SecureStore.setItemAsync(key, wert, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
      return nacheinander(key, async () => {
        await geraetLoeschen(merker(key));
        await geheimLoeschen(key);
        await geheimLoeschen(ohnePflicht(key));
        await SecureStore.setItemAsync(ohnePflicht(key), wert, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
      });
    },
    loeschen: async (key) => {
      if (!GEHEIM.has(key)) {
        await SecureStore.deleteItemAsync(key);
        if ((await SecureStore.getItemAsync(key)) !== null) fehler('Eintrag im Geraet nicht geloescht', 'geraet');
        return;
      }
      return nacheinander(key, async () => {
        await geraetLoeschen(merker(key));
        await geheimLoeschen(key);
        await geheimLoeschen(ohnePflicht(key));
      });
    },
  };
}

/**
 * Die Zugriffe auf einen geheimen Namen laufen nacheinander, in der
 * Reihenfolge ihres Aufrufs, ueber alle Speicher dieser App (sicherSpeicher
 * legt bei jedem Aufruf einen neuen an). Sonst legte ein Umzug beim Lesen den
 * Schluessel unter dem neuen Namen wieder ab, den ein gleichzeitiges loeschen
 * gerade entfernt hatte, oder er ueberschriebe den, den ein gleichzeitiges
 * schreiben gerade abgelegt hatte. Ein Zugriff, der wirft, haelt die naechsten
 * nicht auf. Die Map haelt je Name hoechstens einen Eintrag (das Ende des
 * letzten Zugriffs), nur fuer die Namen in GEHEIM, und gibt ihn frei, wenn
 * kein Zugriff mehr folgt.
 */
const geheimReihe = new Map<string, Promise<void>>();
function nacheinander<T>(key: string, f: () => Promise<T>): Promise<T> {
  const vorher = geheimReihe.get(key) ?? Promise.resolve();
  const lauf = vorher.then(f);
  const ende = lauf.then(
    () => undefined,
    () => undefined,
  );
  geheimReihe.set(key, ende);
  void ende.then(() => {
    if (geheimReihe.get(key) === ende) geheimReihe.delete(key);
  });
  return lauf;
}

/**
 * Meldung von sicherSpeicher().lesen fuer einen geheimen Schluessel, der mit
 * Biometrie-Pflicht lag und sich nicht mehr lesen laesst (umziehen). Ein
 * fester Text ohne den Namen oder Wert des Schluessels.
 */
export const SCHLUESSEL_WEG = 'Schluessel im Geraet nicht mehr lesbar (etwa nach einer Aenderung der Biometrie)';

/**
 * Liest einen geheimen Schluessel unter dem alten Namen und zieht ihn unter
 * den neuen Namen ohne Pflicht um (sicherSpeicher). Nur nach der
 * Geraetesperre und nur, wenn unter dem neuen Namen nichts steht. Der Eintrag
 * unter dem alten Namen fragt, wenn er mit Pflicht liegt, selbst nach der
 * Biometrie; bricht die Person ab, wirft es, und nichts aendert sich. Gibt es
 * keinen alten Eintrag, gibt es null. Ergibt das Lesen nichts, obwohl der
 * Merker (Name + BIO_MERK) steht (mit jedem Wert), wirft es SCHLUESSEL_WEG:
 * Dann lag der Schluessel mit Biometrie-Pflicht, und das Geraet hat ihn
 * ungueltig gemacht (etwa nach einer Aenderung der Biometrie vor diesem
 * Umzug), oder er wurde geloescht. Laesst sich der Merker nicht lesen, wirft
 * es ebenfalls. So legt niemand still einen neuen Schluessel an seiner Stelle
 * an (stelleSchluesselHolen, Nr. 135).
 *
 * Der Umzug: unter dem neuen Namen ablegen und nachlesen; erst wenn dort
 * derselbe Wert steht, den Merker und den alten Eintrag loeschen. Scheitert
 * ein Schritt, gibt es den Schluessel trotzdem zurueck, und der alte Eintrag
 * bleibt lesbar; das naechste Lesen versucht den Umzug wieder (steht der neue
 * Eintrag schon, liest es nur ihn). Bricht die App zwischen Ablegen und
 * Loeschen ab, stehen beide Eintraege mit demselben Wert; gelesen wird der
 * neue, und schreiben und loeschen entfernen beide. Das Loeschen unter dem
 * alten Namen trifft den neuen Eintrag nicht, auch unter iOS nicht (anderer
 * Name).
 */
async function umziehen(key: string): Promise<string | null> {
  const alt = await SecureStore.getItemAsync(key, {
    requireAuthentication: SecureStore.canUseBiometricAuthentication(),
    authenticationPrompt: FREIGEBEN,
  });
  if (alt === null) {
    if ((await geraetLesen(merker(key))) !== null) throw new Error(SCHLUESSEL_WEG);
    return null;
  }
  try {
    await SecureStore.setItemAsync(ohnePflicht(key), alt, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
    if ((await SecureStore.getItemAsync(ohnePflicht(key))) !== alt) return alt;
    await geraetLoeschen(merker(key));
    await SecureStore.deleteItemAsync(key);
  } catch {
    // Der alte Eintrag bleibt lesbar; das naechste Lesen versucht es wieder.
  }
  return alt;
}

/**
 * Loescht einen geheimen Eintrag und liest nach; ist er noch da, wirft sie
 * (unter iOS meldet expo-secure-store ein gescheitertes Loeschen sonst nicht).
 * Nach einem gelungenen Loeschen fragt das Nachlesen nichts ab. Ist ein
 * Eintrag mit Pflicht geblieben, fragt das Geraet; die Funktion wirft dann in
 * jedem Fall. Die Meldung nennt den Eintrag nicht.
 */
async function geheimLoeschen(key: string): Promise<void> {
  await SecureStore.deleteItemAsync(key);
  if ((await SecureStore.getItemAsync(key)) !== null) fehler('Schluessel im Geraet nicht geloescht', 'geraet');
}

export function standardUmgebung(): Umgebung {
  return {
    fetchFn: fetch,
    speicher: sicherSpeicher(),
    // AsyncStorage, nur mit Schluesseln, die mit "aequitas." beginnen (lib/eigeneAblage.ts).
    ablage: eigeneAblage(),
    zufall: (n) => zufallInStuecken(n, getRandomBytes),
    apiBasis: API_BASE,
    warten: (ms) => new Promise((r) => setTimeout(r, ms)),
    jetzt: () => Date.now(),
  };
}

// ------------------------------------------------------------ Netz

/** QuantenSAPIBasis: nur https (oder http an den eigenen Rechner), ohne Benutzer, Pfad, Abfrage. */
export function apiPruefen(roh: string): string {
  let u: URL;
  try {
    u = new URL(roh);
  } catch {
    fehler('API: keine Adresse', 'eingabe');
  }
  const lokal = u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]');
  if ((u.protocol !== 'https:' && !lokal) || u.username || u.password || u.search || u.hash) fehler('API: nur https, ohne Benutzerangabe', 'eingabe');
  return roh.replace(/\/+$/, '');
}

/**
 * Ein HTTP-Fehler von Knoten oder Validator (Status ausser 2xx; 404 einer
 * Abfrage gibt holeJson vorher an den Aufrufer). Die Art richtet sich nach dem
 * Status: 409 heisst, der Stand laesst den Schritt nicht zu (kette: Weg nicht
 * aktiv, abgewiesen, K unbekannt); 5xx, 408 und 429 heissen, der Knoten ist
 * gerade nicht bereit oder ueberlastet, ein spaeterer Versuch kann helfen
 * (netz); jeder andere Status 4xx heisst, Anfrage und Knoten passen nicht
 * zusammen, ein neuer Versuch hilft nicht (antwort). Ein Status ausserhalb von
 * 4xx und 5xx gilt als netz.
 */
function httpFehler(vorne: string, status: number): never {
  if (status === 409) fehler(`${vorne}HTTP ${status}`, 'kette');
  if (status >= 400 && status < 500 && status !== 408 && status !== 429) fehler(`${vorne}HTTP ${status}`, 'antwort');
  fehler(`${vorne}HTTP ${status}`, 'netz');
}

export async function holeJson(u: Pick<Umgebung, 'fetchFn'>, url: string, max: number): Promise<{ status: number; json: unknown }> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), FRIST_MS);
  try {
    const r = await u.fetchFn(url, { headers: { Accept: 'application/json' }, signal: ctrl.signal, redirect: 'error' } as RequestInit);
    const text = await r.text();
    if (text.length > max) fehler('Antwort zu gross', 'antwort');
    if (r.status === 404) return { status: 404, json: null };
    if (!r.ok) httpFehler('', r.status);
    try {
      return { status: r.status, json: JSON.parse(text) };
    } catch {
      fehler('Antwort nicht lesbar (kein JSON)', 'antwort');
    }
  } catch (e) {
    if (e instanceof QuantenSFehler) throw e;
    fehler('Netz oder Antwort nicht lesbar', 'netz');
  } finally {
    clearTimeout(t);
  }
}

/**
 * Ein beendeter Token steht nur noch als {k, tot, urteil} auf der Kette
 * (quantenWNoteAnsicht im Knoten). Vor allen anderen Feldpruefungen klar
 * melden, dass er schon eingeloest, tot oder abgelaufen ist -- sonst schlaegt eine
 * spaetere Pruefung mit irrefuehrender Meldung an. Bricht in jedem Fall ab.
 */
export function beendetAbweisen(st: KettenStand): void {
  if (st.tot !== true) return;
  if (st.urteil === 'eingeloest') fehler('der Token ist bereits eingeloest -- diese Vorlage gilt nicht mehr', 'kette');
  if (st.urteil === 'tot') fehler('der Token ist tot (Urteil der Kette) -- diese Vorlage gilt nicht mehr', 'kette');
  if (st.urteil === 'abgelaufen') fehler('der Token ist abgelaufen; der Wert ging an die Person zurueck, die ihn ausgegeben hat', 'kette');
  fehler('der Token ist beendet (eingeloest, tot oder abgelaufen) -- diese Vorlage gilt nicht mehr', 'kette');
}

export async function stand(u: Pick<Umgebung, 'fetchFn' | 'apiBasis'>, K: string): Promise<KettenStand | null> {
  const { status, json } = await holeJson(u, `${u.apiBasis}/quanten-w/note?k=${K}`, STAND_MAX);
  if (status === 404) return null;
  if (!json || typeof json !== 'object' || Array.isArray(json) || (json as KettenStand).k !== K) fehler('Stand: fremdes K', 'antwort');
  return json as KettenStand;
}

const ABSCHNITT_FELDER = 'bis,blaetter,buendel_hash,buendel_sig_hash,fuer_inhaberin,sig,teile,von,x,zaehlung';
/** Mit verschluesselten Basen (R8) kommt basen_hash dazu. */
const ABSCHNITT_FELDER_R8 = 'basen_hash,bis,blaetter,buendel_hash,buendel_sig_hash,fuer_inhaberin,sig,teile,von,x,zaehlung';

export async function abschnittHolen(u: Umgebung, api: string, K: string): Promise<PaketAbschnitt> {
  const { status, json } = await holeJson(u, `${apiPruefen(api)}/quanten-w/validator/fuer-inhaberin?k=${K}`, ABSCHNITT_MAX);
  // Ein unbekanntes K meldet der Dienst mit 409 (kette, httpFehler). 404 heisst,
  // unter dieser Adresse gibt es keinen Dienst der Validatoren: Die Adresse
  // stammt aus der Eingabe der Person (validatorenLesen).
  if (status === 404) fehler('Abschnitt: unter dieser Adresse kein Dienst der Validatoren (HTTP 404)', 'eingabe');
  if (!json || typeof json !== 'object' || Array.isArray(json)) fehler('Abschnitt: keine Antwort', 'antwort');
  // Streng wie im Knoten (DisallowUnknownFields): genau diese Felder.
  const felder = Object.keys(json as object).sort().join(',');
  if (felder !== ABSCHNITT_FELDER && felder !== ABSCHNITT_FELDER_R8) fehler('Abschnitt: Felder', 'antwort');
  return json as PaketAbschnitt;
}

const PUB_EINGABE = /^(0x)?04[0-9a-f]{128}$/i;

/** Der oeffentliche Schluessel eines Validators (GET .../validator/schluessel); gegen die Adresse prueft basenVerschluesseln. */
export async function validatorSchluessel(u: Umgebung, api: string): Promise<string> {
  const { status, json } = await holeJson(u, `${apiPruefen(api)}/quanten-w/validator/schluessel`, 4096);
  // Wie bei abschnittHolen: Ein Dienst, der nicht bereit ist, meldet 409; 404
  // heisst, unter der eingegebenen Adresse gibt es keinen Dienst der Validatoren.
  if (status === 404) fehler('Validator: unter dieser Adresse kein Dienst der Validatoren (HTTP 404)', 'eingabe');
  const s = (json as { schluessel?: unknown } | null)?.schluessel;
  if (typeof s !== 'string' || !PUB_EINGABE.test(s)) fehler('Validator: kein Schluessel', 'antwort');
  return s.toLowerCase().replace(/^0x/, '');
}

const SCHRITT_TEXT = { s_binden: 'Bindung', s_waehlen: 'Wahl', s_anmelden: 'Anmeldung', s_ipfand_zurueck: 'Rückgabe des Pfands' } as const;

/**
 * Eine Transaktion einreichen. true = der Knoten hat sie angenommen. Lehnt die
 * Kette sie mit genau der Regel `ablehnung` ab, kommt false; jede andere
 * Ablehnung und jeder Fehler wirft. Der Text des Knotens geht nie in eine Meldung.
 */
export async function einreichen(u: Umgebung, schritt: keyof typeof SCHRITT_TEXT, wallet: string, quantenW: Record<string, unknown>, ablehnung?: string): Promise<boolean> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), FRIST_MS);
  try {
    const r = await u.fetchFn(`${u.apiBasis}/quanten-w/${schritt}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ wallet, zeit: 0, quanten_w: quantenW }),
      signal: ctrl.signal,
      redirect: 'error',
    } as RequestInit);
    if (r.ok) return true;
    if (ablehnung !== undefined && r.status === 409 && (await r.text()).slice(0, 256).includes(`rejected: ${ablehnung}:`)) return false;
    return httpFehler(`${SCHRITT_TEXT[schritt]}: `, r.status);
  } catch (e) {
    if (e instanceof QuantenSFehler) throw e;
    return fehler('Netz', 'netz');
  } finally {
    clearTimeout(t);
  }
}

/** Bindung oder Wahl ist eingereicht, steht aber noch nicht auf der Kette: spaeter noch einmal. */
export class NochNichtAufKette extends QuantenSFehler {}

async function wartenAuf(u: Umgebung, K: string, fertig: (st: KettenStand | null) => boolean, was: string, maxMs: number): Promise<KettenStand> {
  const ende = u.jetzt() + maxMs;
  for (;;) {
    const st = await stand(u, K);
    if (fertig(st)) return st as KettenStand;
    if (u.jetzt() >= ende) throw new NochNichtAufKette(`${was}: nicht in ${Math.round(maxMs / 60_000)} Minuten auf der Kette`, 'kette');
    await u.warten(TAKT_MS);
  }
}

// ------------------------------------------------------------ Speicher

interface Anker {
  key: string;
  platz: 0 | 1;
  hash: string;
}

async function ankerLesen(u: Umgebung): Promise<Anker | null> {
  const roh = await u.speicher.lesen(ANKER);
  if (roh === null) return null;
  let a: unknown;
  try {
    a = JSON.parse(roh);
  } catch {
    return verloren('Zustand im Geraet beschaedigt (Anker)', 'anker_beschaedigt');
  }
  const o = a as Record<string, unknown>;
  if (!o || typeof o !== 'object' || Array.isArray(o) || Object.keys(o).sort().join(',') !== 'hash,key,platz' ||
    typeof o.key !== 'string' || !K_FORM.test(o.key) || (o.platz !== 0 && o.platz !== 1) || typeof o.hash !== 'string' || !K_FORM.test(o.hash)) {
    verloren('Zustand im Geraet beschaedigt (Anker)', 'anker_beschaedigt');
  }
  return o as unknown as Anker;
}

/** Den Zustand lesen: verschluesselt aus der Ablage (Anker im SecureStore), sonst wie frueher aus dem SecureStore. */
export async function zustandLesen(u: Umgebung): Promise<Zustand | null> {
  const anker = await ankerLesen(u);
  let roh: string | null;
  if (anker) {
    if (!u.ablage) fehler('Zustand liegt in der Ablage, aber keine Ablage', 'keine_ablage');
    const ct = await u.ablage.lesen(ZUSTAND_CT + anker.platz);
    // Fehlt das Chiffrat, passt es nicht zum Hash im Anker oder laesst es sich
    // nicht entschluesseln, ist der Zustand nicht wiederherzustellen
    // (ZustandVerloren). Wirft die Ablage selbst, geht ihr Fehler unveraendert
    // weiter.
    if (ct === null || ct.length > 2 * (ZUSTAND_MAX + 64) || !/^[0-9a-f]+$/.test(ct) || ethers.sha256('0x' + ct).slice(2) !== anker.hash) {
      verloren('Zustand im Geraet beschaedigt oder ausgetauscht', 'chiffrat_ausgetauscht');
    }
    const b = ethers.getBytes('0x' + ct);
    try {
      const klar = gcm(ethers.getBytes('0x' + anker.key), b.slice(0, 12), ethers.toUtf8Bytes(`${DOM_ZUSTAND}|${anker.platz}`)).decrypt(b.slice(12));
      roh = ethers.toUtf8String(klar);
    } catch {
      return verloren('Zustand im Geraet beschaedigt oder ausgetauscht', 'chiffrat_ausgetauscht');
    }
  } else {
    roh = await u.speicher.lesen(ZUSTAND);
  }
  if (!roh) return null;
  let z: Zustand;
  try {
    z = JSON.parse(roh) as Zustand;
  } catch {
    return fehler('Zustand im Geraet unlesbar', 'zustand_unlesbar');
  }
  // JSON.parse liefert auch null, eine Zahl, einen Text oder eine Liste. Nur
  // ein Objekt hat die Felder; alles andere ist unlesbar wie eine falsche Form.
  if (
    typeof z !== 'object' ||
    z === null ||
    Array.isArray(z) ||
    !Number.isInteger(z.n) ||
    !Number.isInteger(z.v) ||
    typeof z.y !== 'string' ||
    !Array.isArray(z.stellen) ||
    !Array.isArray(z.stellenSchluessel)
  ) {
    fehler('Zustand im Geraet unlesbar', 'zustand_unlesbar');
  }
  return z;
}

/** Den Zustand schreiben (exportiert fuer Tests). */
export async function zustandSchreiben(u: Umgebung, z: Zustand): Promise<void> {
  const roh = JSON.stringify(z);
  if (!u.ablage) {
    if (roh.length > ZUSTAND_MAX_SECURESTORE) fehler('Zustand zu gross fuer den Speicher', 'geraet');
    await u.speicher.schreiben(ZUSTAND, roh, false);
    return;
  }
  if (roh.length > ZUSTAND_MAX) fehler('Zustand zu gross fuer den Speicher', 'geraet');
  const alt = await ankerLesen(u);
  let key = alt?.key;
  if (!key) {
    const kb = u.zufall(32);
    if (!(kb instanceof Uint8Array) || kb.length !== 32) fehler('Zufall', 'geraet');
    key = ethers.hexlify(kb).slice(2);
  }
  const platz: 0 | 1 = alt ? (alt.platz === 0 ? 1 : 0) : 0;
  const nonce = u.zufall(12);
  if (!(nonce instanceof Uint8Array) || nonce.length !== 12) fehler('Zufall', 'geraet');
  const c = gcm(ethers.getBytes('0x' + key), nonce, ethers.toUtf8Bytes(`${DOM_ZUSTAND}|${platz}`)).encrypt(ethers.toUtf8Bytes(roh));
  const ct = ethers.hexlify(ethers.concat([nonce, c])).slice(2);
  // Erst der neue Platz, dann der Anker (gilt erst ab hier), dann aufraeumen.
  await u.ablage.schreiben(ZUSTAND_CT + platz, ct, false);
  await u.speicher.schreiben(ANKER, JSON.stringify({ key, platz, hash: ethers.sha256('0x' + ct).slice(2) }), false);
  // Der neue Stand gilt schon. Ein Fehler beim Aufraeumen meldet darum keinen
  // gescheiterten Schreibvorgang:
  // - Bleibt der andere Platz liegen, gilt er nicht: Der Anker nennt Platz und
  //   Hash, und das naechste Schreiben ueberschreibt ihn.
  // - Bleibt die alte Form liegen (das Loeschen wirft dann), gilt sie nicht,
  //   solange der Anker steht, und zustandLoeschen loescht sie vor dem Anker.
  try {
    await u.ablage.loeschen(ZUSTAND_CT + (1 - platz));
  } catch {
    // Der andere Platz bleibt liegen; das naechste Schreiben ueberschreibt ihn.
  }
  try {
    await u.speicher.loeschen(ZUSTAND);
  } catch {
    // Die alte Form bleibt liegen; das naechste Schreiben versucht es wieder.
  }
}

/**
 * Zustand ganz loeschen (beide Formen). Erst die alte Form, dann der Anker,
 * dann die Plaetze: Wirft ein Schritt, gilt der bisherige Stand weiter. Ohne
 * Anker gaelte sonst eine liegengebliebene alte Form wieder.
 */
async function zustandLoeschen(u: Umgebung): Promise<void> {
  await u.speicher.loeschen(ZUSTAND);
  await u.speicher.loeschen(ANKER);
  await u.ablage?.loeschen(ZUSTAND_CT + 0);
  await u.ablage?.loeschen(ZUSTAND_CT + 1);
}

/** Schluessel der Inhaberin aus dem SecureStore (auch fuer quantenSInhaberinPaket.ts). */
export async function schluesselLesen(u: Umgebung): Promise<string> {
  const s = await u.speicher.lesen(SCHLUESSEL);
  if (!s || !/^[0-9a-f]{64}$/.test(s)) fehler('kein Schluessel der Inhaberin im Geraet', 'kein_schluessel');
  return s;
}

/**
 * Liegt nachweislich kein Schluessel der Inhaberin (mehr) im Geraet? Fragt die
 * Geraetesperre ab. Jeder andere Fehler beim Lesen (Abfrage abgebrochen,
 * Speicher gesperrt) ist kein Nachweis und geht weiter.
 */
export async function schluesselFehlt(u: Umgebung): Promise<boolean> {
  try {
    await schluesselLesen(u);
    return false;
  } catch (e) {
    if (e instanceof QuantenSFehler && e.code === 'kein_schluessel') return true;
    if (e instanceof Error && e.message === SCHLUESSEL_WEG) return true;
    throw e;
  }
}

/** quantenSSchluesselPruefen: oeffentlicher Schluessel (unkomprimiert) gehoert zur Adresse. */
export function stelleSchluesselPruefen(s: Stelle): Stelle {
  const adresse = s.adresse.trim().toLowerCase();
  const schluessel = s.schluessel.trim().toLowerCase().replace(/^0x/, '');
  if (!ADRESSE.test(adresse) || !PUB.test(schluessel)) fehler('Annahmestelle: Form', 'eingabe');
  let ab: string;
  try {
    ab = ethers.computeAddress('0x' + schluessel).toLowerCase();
  } catch {
    fehler('Annahmestelle: kein Punkt der Kurve', 'eingabe');
  }
  if (ab !== adresse) fehler('Annahmestelle: Schluessel gehoert nicht zur Adresse', 'eingabe');
  return { adresse, schluessel };
}

// ------------------------------------------------------------ neu, abholen, einloesen

let zustandLauf: Promise<unknown> = Promise.resolve();
/**
 * Was den Zustand der Inhaberin liest und danach aendert (neu, abholen,
 * vergessen, die Maske in einloesen, beginnen in quantenSDienstAusgabe.ts),
 * laeuft nacheinander, gleich welche Seite oder Automatik es ruft: Sonst
 * ueberschriebe eine Aenderung die andere. Ein Fehler haelt den naechsten nicht
 * auf. Nie ineinander aufrufen.
 */
export function zustandNacheinander<T>(f: () => Promise<T>): Promise<T> {
  const lauf = zustandLauf.then(f);
  zustandLauf = lauf.catch(() => undefined);
  return lauf;
}

let fassung = 0;
/** Aendert sich, sobald ein Schluessel der Inhaberin geschrieben oder geloescht wird: Ein gemerkter (mitGemerktemSchluessel in quantenSZahlung.ts) gilt dann nicht mehr. */
export const schluesselFassung = (): number => fassung;

/**
 * neu: Schluessel und Basen aus dem Zufall des Geraets; speichert beides und
 * gibt die Bestellung zurueck. Ein angenommener, noch nicht eingeloester Token
 * wird nicht ueberschrieben (er waere sonst verloren). Laeuft eine Ausgabe
 * (AUSGABE_ANKER), legt nur sie selbst eine Bestellung an (fuerAusgabe): Eine
 * Bestellung neben ihr ist darum immer ihre.
 */
export async function neu(u: Umgebung, n: number, v: number, stellen: [Stelle, Stelle], verschluesseln?: ValidatorAngabe[], fuerAusgabe = false): Promise<Bestellung> {
  const an = verschluesseln?.map((x) => x.adresse);
  return zustandNacheinander(() => neuMit(u, n, v, stellen, an, verschluesseln && ((x) => validatorSchluessel(u, verschluesseln[x - 1].api)), undefined, fuerAusgabe));
}

/**
 * Gemeinsamer Teil von neu (Weg A, Schluessel vom Validator-Dienst) und
 * neuWegB (Schluessel aus dem Register): an = Adressen je Abschnitt,
 * pubFuer(x) = oeffentlicher Schluessel fuer Abschnitt x (basenVerschluesseln
 * prueft ihn gegen die Adresse).
 */
async function neuMit(
  u: Umgebung,
  n: number,
  v: number,
  stellen: [Stelle, Stelle],
  verschluesseln: string[] | undefined,
  pubFuer: ((x: number) => Promise<string>) | undefined,
  wegB?: string,
  fuerAusgabe = false,
): Promise<Bestellung> {
  if (!Number.isInteger(n) || !Number.isInteger(v) || n < 2 || v < 1 || v > V_MAX || !abschnitt(n, v, v)) fehler('n oder v', 'eingabe');
  if (n > N_NEU_MAX) fehler('n: mehr Stellen, als die Kette ausgibt', 'eingabe');
  const an = verschluesseln?.map((x) => x.trim().toLowerCase());
  if (verschluesseln && !u.ablage) fehler('keine Ablage fuer die Chiffrate', 'geraet');
  if (verschluesseln && verschluesseln.length !== v) fehler(`v = ${v}, aber ${verschluesseln.length} Validatoren zum Verschluesseln`, 'eingabe');
  if (an && (an.some((a) => !ADRESSE.test(a)) || new Set(an).size !== an.length)) fehler('Validatoren: Adresse', 'eingabe');
  const st = [stelleSchluesselPruefen(stellen[0]), stelleSchluesselPruefen(stellen[1])] as [Stelle, Stelle];
  if (st[0].adresse === st[1].adresse) fehler('Annahmestellen: zweimal dieselbe', 'eingabe');
  // Nie eine bestehende Bestellung ueberschreiben: hat der Ausgeber schon auf
  // sie ausgegeben, waere dieser Token sonst verloren (Schluessel und y weg).
  const alt = await zustandLesen(u);
  if (alt?.k) fehler('es gibt schon einen angenommenen Token -- erst einloesen', 'reihenfolge');
  if (alt) fehler('es gibt schon eine Bestellung -- erst abholen oder vergessen', 'reihenfolge');
  if (!fuerAusgabe && (await u.speicher.lesen(AUSGABE_ANKER)) !== null) fehler('es laeuft eine Ausgabe -- sie legt ihre Bestellung selbst an', 'reihenfolge');
  // Passt der Zustand samt x nach dem Abholen in den Speicher (SecureStore:
  // 2048 Byte je Wert; mit Ablage verschluesselt dort, ZUSTAND_MAX)? Vorher
  // pruefen -- dann erst Zufall ziehen und schreiben.
  const hexLaenge = Math.ceil(n / 4);
  const groesst: Zustand = {
    n, v, y: '0'.repeat(hexLaenge), stellen: [st[0].adresse, st[1].adresse], stellenSchluessel: [st[0].schluessel, st[1].schluessel],
    k: '0'.repeat(64), x: '0'.repeat(hexLaenge), z: 1, validatoren: Array(v).fill('0x' + '0'.repeat(40)),
    ...(wegB ? { wegB } : {}),
    ...(an ? { basenHash: Array(v).fill('0'.repeat(64)), verschluesseltAn: an } : {}),
  };
  if (JSON.stringify(groesst).length > (u.ablage ? ZUSTAND_MAX : ZUSTAND_MAX_SECURESTORE)) fehler('n zu gross fuer den Speicher dieses Geraets', 'eingabe');
  let schl = '';
  for (let i = 0; i < 8 && !schl; i++) {
    const k = BigInt('0x' + ethers.hexlify(u.zufall(32)).slice(2));
    if (k > 0n && k < N_KURVE) schl = k.toString(16).padStart(64, '0');
  }
  if (!schl) fehler('Zufall', 'geraet');
  const inhaberin = adresseVon(schl);
  if (st.some((s) => s.adresse === inhaberin)) fehler('Annahmestelle ist die Inhaberin', 'eingabe');
  const roh = u.zufall(n);
  if (roh.length !== n) fehler('Zufall', 'geraet');
  let y = '';
  for (let i = 0; i < n; i++) y += String(roh[i] & 1);
  const basen: string[] = [];
  for (let x = 1; x <= v; x++) {
    const a = abschnitt(n, v, x)!;
    basen.push(y.slice(a.von, a.bis));
  }
  const zustand: Zustand = {
    n, v, y: bitsZuHex(y), stellen: [st[0].adresse, st[1].adresse], stellenSchluessel: [st[0].schluessel, st[1].schluessel], ...(wegB ? { wegB } : {}),
  };
  if (pubFuer && an) {
    // Erst alle Schluessel holen und verschluesseln, dann schreiben: ein
    // Fehler hier hinterlaesst keine halbe Bestellung.
    const chiffrate: string[] = [];
    for (let x = 1; x <= v; x++) {
      const pub = await pubFuer(x);
      chiffrate.push(mitArt('antwort', () => basenVerschluesseln(pub, an, n, x, inhaberin, basen[x - 1], u.zufall)));
    }
    zustand.basenHash = chiffrate.map(basenHash);
    zustand.verschluesseltAn = an;
    await u.ablage!.schreiben(CHIFFRATE, JSON.stringify(chiffrate), false);
  }
  fassung++;
  await u.speicher.schreiben(SCHLUESSEL, schl, true);
  await zustandSchreiben(u, zustand);
  return bestellungAus(u, zustand, schl);
}

/**
 * neuWegB (B4b-4c-2b): die Bestellung der Inhaberin fuer eine Ausgabe in Weg B.
 * Der Ausgeber hat K bestellt und das Los steht; die Inhaberin verschluesselt
 * y je Abschnitt an den Schluessel der Gelosten aus dem Register (in
 * Losreihenfolge). Sie prueft selbst: Weg B aktiv, K genau einmal bestellt,
 * gelost, nicht verfallen; jeder Geloste steht im Register, und sein Schluessel
 * ergibt genau seine Adresse (registerLesen/pubPasst -- ein Knoten, der einen
 * fremden Schluessel einsetzt, laese sonst y). basenVerschluesseln prueft das
 * noch einmal. v = Zahl der Gelosten.
 */
export async function neuWegB(u: Umgebung, n: number, Kroh: string, stellen: [Stelle, Stelle]): Promise<Bestellung> {
  const K = Kroh.trim().toLowerCase();
  if (!K_FORM.test(K)) fehler('K: 64 Hex-Zeichen', 'eingabe');
  const { status, json } = await holeJson(u, `${u.apiBasis}/quanten-w/praeparatoren`, REGISTER_MAX);
  if (status === 404) fehler('Register: keine Antwort', 'antwort');
  const reg = registerLesen(json);
  const best = bestellungenLesen(json);
  if (!reg || !best) fehler('Register: Form', 'antwort');
  if (!reg.aktiv) fehler('Weg B ist im Knoten nicht aktiv', 'kette');
  const b = best.filter((x) => x.k === K);
  if (b.length !== 1) fehler('K ist nicht bestellt', 'kette');
  const los = b[0].los;
  if (los.length === 0) fehler('noch nicht gelost', 'kette');
  if (Math.floor(u.jetzt() / 1000) > b[0].frist) fehler('Bestellung verfallen', 'kette');
  const pubs = los.map((konto) => {
    const e = reg.eintraege.filter((x) => x.konto === konto);
    if (e.length !== 1) fehler(`Geloste ${konto} nicht (eindeutig) im Register`, 'antwort');
    return e[0].pub;
  });
  return zustandNacheinander(() => neuMit(u, n, los.length, stellen, los, async (x) => pubs[x - 1], K));
}

/**
 * Liegen die Chiffrate der Bestellung noch unveraendert in der Ablage? Wenn
 * nicht, legt es `chiffrate` dort wieder ab, aber nur, wenn jedes davon zum
 * Hash im geschuetzten Zustand passt; sonst wirft es. Ohne sie scheitert
 * abholen. Fuer die Ausgabe (quantenSDienstAusgabe.ts), die eine Kopie hat.
 */
export async function chiffrateSichern(u: Umgebung, chiffrate: string[]): Promise<void> {
  const z = await zustandLesen(u);
  if (!u.ablage || !z?.basenHash || chiffrate.map(basenHash).join(',') !== z.basenHash.join(',')) fehler('Chiffrate passen nicht zur Bestellung im Geraet', 'pruefung');
  const soll = JSON.stringify(chiffrate);
  if ((await u.ablage.lesen(CHIFFRATE)) !== soll) await u.ablage.schreiben(CHIFFRATE, soll, false);
}

/** Die Chiffrate der Bestellung aus der Ablage; null, wenn sie fehlen oder nicht genau zu den Hashes im geschuetzten Zustand passen (sonst haette sie jemand getauscht). */
export async function chiffrateLesen(u: Umgebung, z: Zustand): Promise<string[] | null> {
  const roh = u.ablage ? await u.ablage.lesen(CHIFFRATE) : null;
  let c: unknown;
  try {
    c = roh ? JSON.parse(roh) : null;
  } catch {
    c = null;
  }
  const gut = Array.isArray(c) && c.length === z.v && c.every((e, i) => typeof e === 'string' && e.length <= BASEN_CHIFFRAT_MAX && /^[0-9a-f]+$/.test(e) && basenHash(e) === z.basenHash?.[i]);
  return gut ? (c as string[]) : null;
}

/** Die Bestellung aus dem Zustand (auch fuer quantenSInhaberinPaket.ts). */
export async function bestellungAus(u: Umgebung, z: Zustand, schl: string): Promise<Bestellung> {
  const y = hexZuBits(z.y, z.n);
  const basen: string[] = [];
  for (let x = 1; x <= z.v; x++) {
    const a = abschnitt(z.n, z.v, x)!;
    basen.push(y.slice(a.von, a.bis));
  }
  let teil: Pick<Bestellung, 'basen' | 'basen_verschluesselt'> = { basen };
  if (z.basenHash) {
    const c = await chiffrateLesen(u, z);
    if (!c) fehler('Chiffrate der Bestellung fehlen oder passen nicht', 'pruefung');
    teil = { basen_verschluesselt: c };
  }
  return {
    n: z.n,
    ...teil,
    inhaberin: adresseVon(schl),
    inhaberin_schluessel: pubVon(schl),
    stellen: [
      { adresse: z.stellen[0], schluessel: z.stellenSchluessel[0] },
      { adresse: z.stellen[1], schluessel: z.stellenSchluessel[1] },
    ],
  };
}

/** Die Bestellung noch einmal (z. B. nach einem Neustart), solange kein Token abgeholt ist. */
export async function bestellungAnzeigen(u: Umgebung): Promise<Bestellung | null> {
  const z = await zustandLesen(u);
  if (!z || z.k) return null;
  return bestellungAus(u, z, await schluesselLesen(u));
}

/** abholen: nur mit K -- Stand von der Kette, jeder Abschnitt direkt vom Validator, dann annehmen. */
export async function abholen(u: Umgebung, Kroh: string, validatoren: ValidatorAngabe[]): Promise<{ k: string; n: number }> {
  const K = Kroh.trim().toLowerCase();
  if (!K_FORM.test(K)) fehler('K: 64 Hex-Zeichen', 'eingabe');
  if (validatoren.length < 1 || validatoren.length > V_MAX) fehler('Validatoren', 'eingabe');
  const adressen = validatoren.map((v) => v.adresse.trim().toLowerCase());
  if (adressen.some((a) => !ADRESSE.test(a)) || new Set(adressen).size !== adressen.length) fehler('Validatoren: Adresse', 'eingabe');
  validatoren.forEach((v) => apiPruefen(v.api));
  return zustandNacheinander(() => abholenVon(u, K, validatoren, adressen));
}

async function abholenVon(u: Umgebung, K: string, validatoren: ValidatorAngabe[], adressen: string[]): Promise<{ k: string; n: number }> {
  const z = await zustandLesen(u);
  if (!z) fehler('erst eine Bestellung anlegen', 'reihenfolge');
  if (z.k && z.k !== K) fehler('es gibt schon einen anderen angenommenen Token', 'reihenfolge');
  const schl = await schluesselLesen(u);
  const st = await stand(u, K);
  const abschnitte: PaketAbschnitt[] = [];
  for (const v of validatoren) abschnitte.push(await abschnittHolen(u, v.api, K));
  if (z.verschluesseltAn && z.verschluesseltAn.join(',') !== adressen.join(',')) fehler('die Basen sind an andere Validatoren verschluesselt als angegeben', 'eingabe');
  const best = await bestellungAus(u, z, schl);
  if (z.k === K && st && st.gebunden === true) fehler('der Token ist schon gebunden -- weiter mit Einloesen', 'reihenfolge');
  const erg = annehmen({ schluessel: schl, bestellung: best, validatoren: adressen, K, stand: st, abschnitte });
  await zustandSchreiben(u, { ...z, k: K, x: bitsZuHex(erg.x), validatoren: adressen });
  return { k: K, n: z.n };
}

/** Briefkasten der Inhaberin in Weg B (quantenSInhaberinPaket.ts): Zaehler und erledigte Huellen. */
export const PAKET_NACH = 'aequitas.quantenS.inhaberin.nach';
export const PAKET_GESEHEN = 'aequitas.quantenS.inhaberin.gesehen';

export interface Vorlage {
  k: string;
  b: number;
  x: string;
  vorlage: string;
  /**
   * Nur Weg B (B4b-4c-2f-2b): die Gelosten in Losreihenfolge, damit die
   * Annahmestelle sie fragen kann (die Kette speichert nur ihre Zahl). Nicht
   * unterschrieben und nicht noetig: falsche Namen liefern keine Werte, die zu
   * den Blaettern der Wurzel auf der Kette passen.
   */
  validatoren?: string[];
}

// ------------------------------------------------------------ P3/P5b: Pfand der Inhaberin

const DOM_IPFAND = 'aequitas-quanten-s-ipfand-v1';

/** quantenSIPfandNachricht (Knoten): was der Pfandgeber fuer genau diesen Token unterschreibt. */
export function ipfandNachricht(pfandVon: string, K: string, inhaber: string, betrag: number): string {
  return `${DOM_IPFAND}|chain:${CHAIN_ID}|${pfandVon.toLowerCase()}|${K}|${inhaber.toLowerCase()}|${betrag}`;
}

/** Wer das Pfand der Inhaberin gibt: die Menschen-Wallet der App. */
export interface Pfandgeber {
  adresse: string;
  unterschreiben(nachricht: string): Promise<string>;
}

/** Was vor der Bindung zu sagen ist: braucht sie ein Pfand (Stichtag erreicht), und wie hoch (= Deckung)? */
export interface PfandVorBindung {
  noetig: boolean;
  betrag: number; // Mikro-AEQ (Deckung + 10 %, pfand_bindung der Kette); 0, wenn nicht noetig oder schon gebunden
}

function ganzPositiv(x: unknown): x is number {
  return typeof x === 'number' && Number.isSafeInteger(x) && x > 0;
}

/**
 * pfandVorBindung: ist der Token noch nicht gebunden und gelten die Pfaender
 * (Stichtag des Knotens erreicht), nimmt die Bindung die Deckung D als Pfand.
 * Fail-closed: kann die App das nicht sicher sagen (Status unlesbar, Deckung
 * fehlt), wirft sie -- sie bindet nicht ins Blaue.
 */
export async function pfandVorBindung(u: Umgebung): Promise<PfandVorBindung> {
  const z = await zustandLesen(u);
  if (!z?.k) fehler('noch kein Token abgeholt', 'reihenfolge');
  const st = await stand(u, z.k);
  if (!st) fehler('der Token steht nicht (mehr) auf der Kette -- eingeloest, tot oder abgelaufen', 'kette');
  if (st.gebunden === true) return { noetig: false, betrag: 0 };
  const ab = await holePfaenderAb(u.fetchFn, u.apiBasis);
  if (ab === null || Math.floor(u.jetzt() / 1000) < ab) return { noetig: false, betrag: 0 };
  // Pfand = Deckung + 10 % (Entscheidung 26.11.); die Kette nennt den Betrag.
  if (!ganzPositiv(st.pfand_bindung) || !ganzPositiv(st.deckung) || st.pfand_bindung <= st.deckung) fehler('Pfand: die Kette nennt den Betrag nicht', 'antwort');
  return { noetig: true, betrag: st.pfand_bindung };
}

/**
 * ipfandZurueck: das Pfand der Inhaberin nach dem Ende des Tokens und der
 * Frist zurueckholen (quanten_w_s_ipfand_zurueck, ohne Unterschrift; die
 * Kette zahlt an den Pfandgeber bzw. seine Nullifier-Wallet). false = die
 * Kette kennt zu K kein Pfand (mehr); jede andere Ablehnung (Frist, laufender
 * Token oder Nachweis, Mensch ohne Wallet) wirft, denn dann liegt es noch.
 */
export async function ipfandZurueck(u: Umgebung, K: string): Promise<boolean> {
  if (!/^[0-9a-f]{64}$/.test(K)) fehler('K', 'eingabe');
  return einreichen(u, 's_ipfand_zurueck', '', { k: K }, 'quanten_s_pfand_unbekannt');
}

/** So viele Pfaender fragt eine Runde hoechstens ab, die am laengsten nicht gefragten zuerst. */
export const PFAENDER_JE_RUNDE = 8;
/** An so vielen Tagen muss die Kette ein Pfand nicht mehr kennen, bis das Geraet sein K vergisst. */
export const PFAND_LEER_TAGE = 30;
const TAG = 86400;

/**
 * Weiter als so viele Sekunden nach der Abfrage gilt keine Frist des Knotens:
 * Die Kette nennt nie mehr als sieben Tage nach dem Ende des Tokens. Nennt ein
 * Knoten mehr, fragt das Geraet nach dieser Zeit wieder.
 */
const PFAND_FRIST_MAX = 8 * TAG;

/** Muss die Kette zu diesem Pfand gefragt werden? Vor dem Ende der Frist nicht, und ohne Pfand hoechstens einmal am Tag. */
function pfandFaellig(e: PfandEintrag, jetzt: number): boolean {
  if (e.geholt || e.zuletzt > jetzt) return true; // zuletzt in der Zukunft: Die Uhr ging falsch
  return e.leer > 0 ? jetzt >= e.zuletzt + TAG : jetzt > e.nach;
}

/** Ein Pfand bei der Kette nachsehen und nach der Frist zurueckfordern. null = es ist zurueck oder war lange nicht mehr da. */
async function pfandSchritt(u: Umgebung, alt: PfandEintrag, jetzt: number): Promise<PfandEintrag | null> {
  let e = { ...alt, zuletzt: jetzt };
  const st = await stand(u, e.k);
  if (st && ganzPositiv(st.pfand_inhaberin)) {
    const nach = ganzPositiv(st.pfand_inhaberin_zurueck_nach) ? Math.min(st.pfand_inhaberin_zurueck_nach, jetzt + PFAND_FRIST_MAX) : 0;
    e = { ...e, betrag: st.pfand_inhaberin, nach, leer: 0 };
    if (nach === 0 || jetzt <= nach) return { ...e, geholt: false };
  } else if (st) {
    if (e.geholt) return null;
    // Der Token lebt und ist (noch) nicht mit Pfand gebunden, oder er ist ohne Pfand beendet.
    return st.tot === true || e.betrag > 0 ? pfandLeer(e) : e;
  }
  // Die Frist ist vorbei, oder der Knoten hat den Token schon vergessen, dann
  // vielleicht nur ihn: Ob es das Pfand noch gibt, sagt dann erst die Kette.
  try {
    if (await ipfandZurueck(u, e.k)) return { ...e, geholt: true };
  } catch (f) {
    if (!(f instanceof QuantenSFehler) || f.art !== 'kette') throw f;
    return { ...e, leer: 0, geholt: false }; // abgelehnt, aber es liegt noch
  }
  if (e.geholt) return null;
  return st ? e : pfandLeer(e);
}

const pfandLeer = (e: PfandEintrag): PfandEintrag | null => (e.leer + 1 >= PFAND_LEER_TAGE ? null : { ...e, leer: e.leer + 1 });

/**
 * Die Pfaender der Inhaberin von allein zurueckholen (OFFEN Nr. 224): Jedes
 * gemerkte und das des Tokens im Geraet, sobald seine Frist vorbei ist. Ein K
 * vergisst das Geraet erst, wenn die Kette nach einer angenommenen Rueckgabe
 * kein Pfand mehr dazu kennt, oder nach PFAND_LEER_TAGE Tagen ohne Pfand (eine
 * einzelne Auskunft reicht dafuer nicht: Ein Knoten kann hinterherhinken).
 * `geholt`: Rueckgaben, die der Knoten in dieser Runde angenommen hat; `offen`:
 * was nach der letzten Auskunft der Kette noch liegt.
 */
export function pfaenderHolen(u: Umgebung): Promise<{ geholt: string[]; offen: PfandEintrag[] }> {
  return pfaenderNacheinander(() => pfaenderRunde(u));
}

/** Ein Pfand der Liste von Hand zurueckfordern; warum die Kette ablehnt, sagt der Fehler. Steht es nicht mehr da oder ist es gerade angefordert, geschieht nichts. */
export function pfandHolen(u: Umgebung, K: string): Promise<void> {
  return pfaenderNacheinander(async () => {
    if (!u.ablage) fehler('keine Ablage fuer das Pfand', 'geraet');
    const e = (await pfaenderLesen(u.ablage)).find((x) => x.k === K);
    if (!e || e.geholt) return;
    if (!(await ipfandZurueck(u, K))) fehler('die Kette kennt dieses Pfand nicht mehr', 'kette');
    await pfandSetzen(u.ablage, K, { ...e, geholt: true });
  });
}

/** Runden und Rueckgaben von Hand laufen nacheinander: Zugleich forderten sie dasselbe Pfand zweimal an. */
let pfaenderLauf: Promise<unknown> = Promise.resolve();
function pfaenderNacheinander<T>(f: () => Promise<T>): Promise<T> {
  const lauf = pfaenderLauf.then(f);
  pfaenderLauf = lauf.catch(() => undefined);
  return lauf;
}

async function pfaenderRunde(u: Umgebung): Promise<{ geholt: string[]; offen: PfandEintrag[] }> {
  if (!u.ablage) return { geholt: [], offen: [] };
  const ablage = u.ablage;
  // Ein Token, den eine fruehere Fassung der App gebunden hat, steht noch nicht
  // in der Liste. Ist sie voll, macht erst diese Runde Platz; die naechste merkt ihn.
  const z = await zustandLesen(u).catch(() => null);
  if (z?.k && z.z !== undefined) {
    await pfandMerken(ablage, z.k).catch((f) => {
      if (!(f instanceof QuantenSFehler)) throw f;
    });
  }
  const jetzt = Math.floor(u.jetzt() / 1000);
  const dran = (await pfaenderLesen(ablage)).filter((e) => pfandFaellig(e, jetzt)).sort((a, b) => a.zuletzt - b.zuletzt).slice(0, PFAENDER_JE_RUNDE);
  const geholt: string[] = [];
  for (const e of dran) {
    let neu: PfandEintrag | null;
    try {
      neu = await pfandSchritt(u, e, jetzt);
    } catch (f) {
      if (!(f instanceof QuantenSFehler)) throw f;
      // Der Eintrag bleibt und ist gleich wieder faellig, stellt sich aber
      // hinten an: Sonst kaeme nach einigen, die immer scheitern, keiner mehr dran.
      neu = { ...e, zuletzt: e.leer > 0 ? jetzt - TAG : jetzt };
    }
    await pfandSetzen(ablage, e.k, neu);
    if (neu?.geholt && !e.geholt) geholt.push(e.k);
  }
  return { geholt, offen: (await pfaenderLesen(ablage)).filter((e) => e.betrag > 0 && e.leer === 0 && !e.geholt) };
}

/**
 * einloesen: bindet und waehlt (je nur, wenn es noch nicht auf der Kette
 * steht) und unterschreibt die Vorlage fuer Stelle b. Ist die andere Stelle
 * gewaehlt, unterschreibt die App NICHT (Doppelvorlage = Fehlversuch). Auf
 * Bindung und Wahl wartet es je hoechstens wartenMs, dann wirft es
 * NochNichtAufKette: spaeter noch einmal aufrufen.
 */
export async function einloesen(
  u: Umgebung,
  b: 0 | 1,
  fortschritt: (schritt: 'binden' | 'waehlen' | 'vorlage') => void = () => {},
  pfand?: { betrag: number; geber: Pfandgeber },
  wartenMs: number = WARTEN_MAX_MS,
): Promise<Vorlage> {
  if (b !== 0 && b !== 1) fehler('Stelle 0 oder 1', 'eingabe');
  const z = await zustandLesen(u);
  if (!z?.k || !z.x) fehler('noch kein Token abgeholt', 'reihenfolge');
  const schl = await schluesselLesen(u);
  const inhaberin = adresseVon(schl);
  const K = z.k;
  const y = hexZuBits(z.y, z.n);
  const x = hexZuBits(z.x, z.n);
  let st = await stand(u, K);
  const stellen = st?.stellen as unknown;
  if (!st) fehler('der Token steht nicht (mehr) auf der Kette -- eingeloest, tot oder abgelaufen', 'kette');
  beendetAbweisen(st);
  if (st.inhaber !== inhaberin || !Array.isArray(stellen) || stellen[b] !== z.stellen[b]) fehler('der Token auf der Kette passt nicht zum Geraet', 'pruefung');
  if (st.anmeldung != null) fehler('eine Annahmestelle hat schon angemeldet -- erst ihr Urteil abwarten', 'kette');
  let zustand = z;
  if (st.gebunden !== true) {
    zustand = await maskeFestlegen(u, K);
    fortschritt('binden');
    const d = binden(y, zustand.z!);
    const satz: Record<string, unknown> = { k: K, d, wallet_sig: unterschreiben(schl, bindenNachricht(inhaberin, K, d)) };
    // P3/P5b: das Pfand der Inhaberin gibt die Menschen-Wallet (der Schluessel
    // der Inhaberin ist frisch und hat kein Guthaben). Nur genau die Deckung
    // der Kette, nur mit einer Unterschrift, die die App selbst nachprueft.
    if (pfand) {
      if (!ganzPositiv(pfand.betrag) || pfand.betrag !== st.pfand_bindung) fehler('Pfand: Betrag passt nicht zum Pfand der Kette', 'pruefung');
      const von = pfand.geber.adresse.toLowerCase();
      if (!/^0x[0-9a-f]{40}$/.test(von) || von === inhaberin) fehler('Pfand: Pfandgeber', 'eingabe');
      const nachricht = ipfandNachricht(von, K, inhaberin, pfand.betrag);
      const sig = sigNormal(await pfand.geber.unterschreiben(nachricht));
      if (!kanonisch(sig) || !unterschriftVon(nachricht, sig, von)) fehler('Pfand: Unterschrift passt nicht zur Wallet', 'pruefung');
      satz.pfand_von = von;
      satz.pfand_sig = sig;
      await pfandMerken(u.ablage, K); // ZUERST merken: ohne K kaeme das Pfand nie zurueck (pfaenderHolen)
    }
    await einreichen(u, 's_binden', inhaberin, satz);
    st = await wartenAuf(u, K, (s) => s != null && s.gebunden === true, 'Bindung', wartenMs);
  }
  if (zustand.z === undefined) zustand = (await zustandLesen(u)) ?? zustand; // vielleicht band ihn gerade ein anderer Aufruf
  if (zustand.k !== K || zustand.z === undefined) fehler('BEFUND: der Token ist gebunden, aber im Geraet fehlt die Maske', 'geraet');
  const mz = zustand.z!;
  if (st.d !== binden(y, mz)) fehler('BEFUND: die Bindung auf der Kette passt nicht zum Geraet', 'pruefung');
  if (st.gewaehlt !== true) {
    fortschritt('waehlen');
    const c = String(b ^ mz);
    await einreichen(u, 's_waehlen', inhaberin, { k: K, c, wallet_sig: unterschreiben(schl, wahlNachricht(inhaberin, K, c)) });
    st = await wartenAuf(u, K, (s) => s != null && s.gewaehlt === true, 'Wahl', wartenMs);
  }
  if (st.c !== (b ^ mz)) fehler(`gewaehlt ist die andere Stelle; eine Vorlage fuer Stelle ${b} waere eine Doppelvorlage -- nicht unterschrieben`, 'kette');
  fortschritt('vorlage');
  const vorlage = unterschreiben(schl, mitArt('geraet', () => vorlageText(K, b, x)));
  return z.wegB && z.validatoren ? { k: K, b, x, vorlage, validatoren: [...z.validatoren] } : { k: K, b, x, vorlage };
}

/**
 * Die Maske z des Tokens K, einmal gewuerfelt und gespeichert, BEVOR die Bindung
 * hinausgeht: Ohne sie waere der Token nicht vorlegbar. Zwei Aufrufe zugleich
 * (Automatik und Token-Seite) bekommen dieselbe; mit zwei verschiedenen passte
 * die Bindung auf der Kette vielleicht nicht zum Geraet.
 */
function maskeFestlegen(u: Umgebung, K: string): Promise<Zustand> {
  return zustandNacheinander(async () => {
    const da = await zustandLesen(u);
    if (da?.k !== K) fehler('der Token liegt nicht mehr im Geraet', 'reihenfolge');
    if (da.z !== undefined) return da;
    const mit: Zustand = { ...da, z: (u.zufall(1)[0] & 1) as 0 | 1 };
    await zustandSchreiben(u, mit);
    return mit;
  });
}

/**
 * Der Zustand fuer die Anzeige (ohne Schluessel). null: keine Bestellung auf
 * diesem Geraet. Fehlt der Anker, liegt aber in der Ablage noch ein Chiffrat
 * des Zustands (Platz 0 oder 1), wirft es: Dann ist offen, ob es einen Token
 * gibt. So kommt es etwa auf Android, wo expo-secure-store einen Eintrag, den
 * es nicht mehr entschluesseln kann (nach einer Wiederherstellung aus der
 * Sicherung), loescht und null zurueckgibt, oder wenn beim Vergessen das
 * Loeschen eines Platzes nach dem Anker scheitert. zustandLesen selbst bleibt
 * dabei: null. So koennen neu (ueberschreibt die Plaetze) und vergessen (loescht
 * sie, nur mit { verlorenAufraeumen: true }) einen solchen Rest aufraeumen.
 */
export async function zustandAnzeigen(u: Umgebung): Promise<{ n: number; v: number; k?: string; stellen: [string, string]; gebunden: boolean; wegB: boolean } | null> {
  const z = await zustandLesen(u);
  if (!z) {
    if (await zustandRest(u)) fehler('Zustand im Geraet nicht lesbar: Anker fehlt, Chiffrat liegt noch in der Ablage', 'rest_ohne_anker');
    return null;
  }
  return { n: z.n, v: z.v, k: z.k, stellen: z.stellen, gebunden: z.z !== undefined, wegB: !!z.wegB };
}

/** Liegt in der Ablage ein Chiffrat des Zustands (Platz 0 oder 1)? Ohne Ablage nie. */
async function zustandRest(u: Umgebung): Promise<boolean> {
  if (!u.ablage) return false;
  return (await u.ablage.lesen(ZUSTAND_CT + 0)) !== null || (await u.ablage.lesen(ZUSTAND_CT + 1)) !== null;
}

export interface VergessenOption {
  verlorenAufraeumen?: boolean;
  tokenAufgeben?: string;
  nur?: (z: Zustand | null) => boolean;
}

/**
 * vergessen: nur, wenn kein Token angenommen ist, er nicht mehr auf der Kette
 * steht oder dort beendet ist (tot: eingeloest, tot oder abgelaufen; so steht er noch etwa
 * acht Tage da). War er gebunden, merkt es sich vorher sein K fuer das Pfand
 * (pfaenderHolen). In zwei Faellen laesst sich das nicht pruefen:
 * - Der Anker fehlt, und in der Ablage liegt noch ein Rest des Zustands
 *   (zustandAnzeigen wirft dann).
 * - Der Zustand ist nachweislich nicht wiederherzustellen (ZustandVerloren:
 *   Anker beschaedigt, Chiffrat fehlt, passt nicht zum Hash oder laesst sich
 *   nicht entschluesseln), etwa unter iOS nach einer Neuinstallation, wenn der
 *   Anker im Schluesselbund stehen blieb und die Ablage leer ist.
 * Beides loescht vergessen nur mit { verlorenAufraeumen: true }, ohne die
 * Kette zu fragen. Die Token-Seite uebergibt die Option nur aus ihrer eigenen
 * Rueckfrage fuer einen Zustand, der nicht lesbar ist (app/quanten-token.tsx).
 * Ohne die Option wirft vergessen dann und loescht nichts, auch wenn der
 * Zustand erst nach dem Laden der Seite unlesbar geworden ist. Jeder andere
 * Lesefehler (Schluesselbund gesperrt, Ablage wirft, Zustand liegt in der
 * Ablage, aber keine Ablage) geht auch mit der Option unveraendert weiter, und
 * nichts wird geloescht.
 * Fehlt der Schluessel der Inhaberin (schluesselFehlt), laesst sich ein Token,
 * der noch auf der Kette steht, nie mehr verwenden (Nr. 222). Ihn raeumt
 * vergessen nur mit { tokenAufgeben: K } und seinem K: nach einer eigenen
 * Rueckfrage der Seite, die K und den Verlust (Deckung, dazu das Pfand, wenn er
 * gebunden ist) nennt. Ist der Schluessel da, bleibt der Token auch damit.
 * Laeuft eine Ausgabe fuer diese Bestellung (AUSGABE_ANKER), loescht vergessen
 * sie nicht: Ohne sie waere der Token, den die Ausgabe gerade bezahlt,
 * verloren. Erst abbrechen (quantenSDienstAusgabe.ts) gibt sie frei.
 * nur: Raeumt ein Ablauf ohne Rueckfrage auf, sagt er hier, was ihm gehoert.
 * vergessen fragt es in der Reihe, mit dem Zustand, den es dann vorfindet (null =
 * keiner, oder keiner, der wiederherzustellen ist), und loescht bei false nichts.
 * Vorher entschieden, traefe es eine Bestellung, die inzwischen entstanden ist.
 */
export function vergessen(u: Umgebung, opt?: VergessenOption): Promise<void> {
  return zustandNacheinander(() => vergessenJetzt(u, opt));
}

async function vergessenJetzt(u: Umgebung, opt?: VergessenOption): Promise<void> {
  const aufraeumen = opt?.verlorenAufraeumen === true;
  let z: Zustand | null;
  try {
    z = await zustandLesen(u);
  } catch (e) {
    if (!(aufraeumen && e instanceof ZustandVerloren)) throw e;
    z = null;
  }
  if (opt?.nur && !opt.nur(z)) return;
  const st = z?.k ? await stand(u, z.k) : null;
  if (st && st.tot !== true && (opt?.tokenAufgeben !== z!.k || !(await schluesselFehlt(u)))) fehler('der Token steht noch auf der Kette -- erst einloesen', 'reihenfolge');
  if (z && (await u.speicher.lesen(AUSGABE_ANKER)) !== null) fehler('fuer diese Bestellung laeuft eine Ausgabe -- erst diese abbrechen', 'reihenfolge');
  if (!z && !aufraeumen && (await zustandRest(u))) {
    fehler('Zustand im Geraet nicht lesbar: Anker fehlt, Chiffrat liegt noch in der Ablage', 'rest_ohne_anker');
  }
  if (z?.k && z.z !== undefined && u.ablage) await pfandMerken(u.ablage, z.k);
  fassung++;
  await u.speicher.loeschen(SCHLUESSEL);
  fassung++; // auch was waehrend des Loeschens noch gelesen wurde, gilt nicht mehr
  await zustandLoeschen(u);
  await u.ablage?.loeschen(CHIFFRATE);
  await u.ablage?.loeschen(PAKET_NACH);
  await u.ablage?.loeschen(PAKET_GESEHEN);
}

// ------------------------------------------------------------ Eingaben der Seite

/** "0xadresse=04schluessel" (eine Annahmestelle), so wie die Stelle sie zeigt. */
export function stelleLesen(text: string): Stelle {
  const [a, s, rest] = text.trim().split('=');
  if (!a || !s || rest !== undefined) fehler('Annahmestelle: Form adresse=schluessel', 'eingabe');
  return stelleSchluesselPruefen({ adresse: a, schluessel: s });
}

/** "0xadresse=https://api, ..." (Komma oder neue Zeile), in der Reihenfolge der Abschnitte. */
export function validatorenLesen(text: string): ValidatorAngabe[] {
  const teile = text.split(/[\n,]+/).map((t) => t.trim()).filter(Boolean);
  if (teile.length < 1 || teile.length > V_MAX) fehler('Validatoren: mindestens einer', 'eingabe');
  return teile.map((t) => {
    const i = t.indexOf('=');
    const adresse = t.slice(0, i).trim().toLowerCase();
    const api = t.slice(i + 1).trim();
    if (i < 1 || !ADRESSE.test(adresse)) fehler('Validatoren: Form adresse=api', 'eingabe');
    return { adresse, api: apiPruefen(api) };
  });
}

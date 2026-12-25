// Quantengeld Variante S: die App als INHABERIN eines Tokens (R4b,
// aequitas forschung/quantengeld/DEZENTRAL.md 17).
//
// Genau so wie das Werkzeug der Inhaberin im Knoten
// (aequitas x/humanity/keeper/quanten_s_rollen.go), Zeichen fuer Zeichen
// gegen den Pruefvektor des Knotens getestet
// (lib/__tests__/vektoren/quanten_s_inhaberin_vektor.json):
//
//  - x aus fuer_inhaberin lesen: ECIES wie go-ethereum (secp256k1-ECDH,
//    Concat-KDF mit SHA-256, AES-128-CTR, HMAC-SHA-256 ueber IV und Chiffrat).
//  - jeden Abschnitt gegen die Unterschrift SEINES Validators pruefen (die
//    Validatoren nennt die App selbst, nie ein Paket oder eine Antwort),
//    Blaetter gegen die Wurzel, Proben gegen die Teil-Hashes, alles gegen die
//    Kette; die ehrliche Vorlage aus den unterschriebenen Zaehlungen.
//  - Bindung d = y XOR z, Wahl c = b XOR z und die Vorlage unterschreiben
//    (EIP-191, wie quantenSUnterschreiben).
//  - R8 (quanten_s_basen_chiffrat.go): y je Abschnitt an den Validator
//    verschluesseln (gebunden an Kette, Empfaenger, n, v, Nummer,
//    Validatorenliste und Inhaberin); der Validator unterschreibt den Hash
//    des Chiffrats, die App vergleicht ihn mit ihrem eigenen.
//
// Nichts hier haelt einen Schluessel fest: der Aufrufer gibt ihn herein und
// bewahrt ihn im Geraet (SecureStore, hoechstens 2048 Byte je Wert -- darum
// sind x und y hier hex statt '0'/'1').
import { ctr } from '@noble/ciphers/aes.js';
import { ethers } from 'ethers';

export const CHAIN_ID = 1926; // eingefroreneChainID (chain_id_wechsel.go)
const DOM_ANTWORT = 'aequitas-quanten-s-abschnitt-antwort-v1';
const DOM_FUER_INHABERIN = 'aequitas-quanten-s-fuer-inhaberin-v1';
const DOM_PROBE_V2 = 'aequitas-quanten-s-probe-v2|';
const DOM_BINDEN = 'aequitas-quanten-s-binden-v1';
const DOM_WAHL = 'aequitas-quanten-s-wahl-v1';
const DOM_VORLAGE = 'aequitas-quanten-s-vorlage-v1|';
const DOM_BASEN = 'aequitas-quanten-s-basen-v1';
/** quantenSBasenChiffratMax: Hex-Zeichen eines Chiffrats der Basen. */
export const BASEN_CHIFFRAT_MAX = 2 * (16384 + 1024);

export const N_MAX = 16384;
/**
 * quantenSStellenHoechstens: So viele Stellen hat ein neuer Token hoechstens. Ab
 * dem Stichtag gibt die Kette keinen groesseren aus; das Pfand einer Bestellung
 * verfiele dann. Bei 2 % Toleranz reicht das fuer jede Zahl von Validatoren, wenn
 * hoechstens die Mehrheit fuer sie antworten muss (groesseFuer in
 * lib/quantenSDienstAusgabe.ts).
 */
export const N_NEU_MAX = 4096;
export const V_MAX = 64;
const MIN_TREFFER = 4; // quantenWMinTreffer
/** quantenWKTabelle (quanten_w.go): Toleranz -> k_note je f16. */
const K_TABELLE: Record<number, number[]> = {
  2: [552, 600, 672, 752, 856, 984, 1168, 1408, 1760],
  3: [672, 752, 856, 984, 1144, 1368, 1680, 2144, 2880],
  4: [840, 960, 1112, 1304, 1576, 1960, 2536, 3472, 5200],
  5: [1064, 1240, 1464, 1784, 2240, 2936, 4096, 6264, 0],
  6: [1360, 1632, 2000, 2536, 3360, 4752, 7416, 0, 0],
  8: [2440, 3144, 4256, 6184, 0, 0, 0, 0, 0],
  10: [5240, 7808, 0, 0, 0, 0, 0, 0, 0],
};

const HEX64 = /^[0-9a-f]{64}$/;
const ADRESSE = /^0x[0-9a-f]{40}$/;
const SIG = /^0x[0-9a-f]{128}(1b|1c)$/;
const BITS = /^[01]*$/;

/**
 * Feste Codes fuer Gruende, aus denen der Zustand der Inhaberin oder ihre
 * Bestellung nicht zu lesen ist. Die Token-Seite zeigt zu einem Code den Text
 * in der Sprache der App (app/quanten-token.tsx), sonst den Text der Art oder
 * die Meldung des Fehlers. Jeder Code ist ein Zustand im Geraet, der nicht zu
 * lesen ist, und gehoert darum zur Art geraet.
 */
const CODES = [
  'anker_beschaedigt',
  'chiffrat_ausgetauscht',
  'rest_ohne_anker',
  'zustand_unlesbar',
  'keine_ablage',
  'kein_schluessel',
] as const;
export type QuantenSCode = (typeof CODES)[number];

/**
 * Art eines Fehlers (Nr. 140 Teil 2):
 * - netz: Knoten oder Dienst nicht erreichbar oder gerade nicht bereit (kein
 *   Netz, Frist abgelaufen, HTTP 5xx, 408 oder 429); ein spaeterer Versuch
 *   kann helfen.
 * - antwort: eine Antwort hat nicht die erwartete Form (auch kein lesbares
 *   JSON), oder der Knoten lehnt die Anfrage mit einem anderen HTTP-Fehler 4xx
 *   ab; Anfrage und Knoten passen dann nicht zusammen, ein neuer Versuch hilft
 *   nicht.
 * - eingabe: eine Eingabe hat nicht die erwartete Form oder liegt ausserhalb
 *   des Bereichs, auch eine eingegebene Adresse, unter der kein Dienst der
 *   Validatoren antwortet (HTTP 404).
 * - reihenfolge: der Schritt passt nicht zum Stand im Geraet.
 * - kette: der Stand auf der Kette laesst den Schritt nicht zu, auch wenn
 *   Knoten oder Validator die Anfrage deshalb mit HTTP 409 ablehnen, oder
 *   ein Schritt ist in der Wartezeit nicht auf der Kette erschienen.
 * - pruefung: Daten passen nicht zusammen.
 * - geraet: Speicher, Schluessel oder Zufall des Geraets.
 * Jeder Fehler, den lib/quantenSInhaberin.ts selbst wirft (dort fehler und
 * verloren), nennt seine Art oder einen Code; ebenso jeder Fehler, den
 * lib/quantenSNachweis.ts und lib/quantenSStelleNachweis.ts (Teil 2b-1),
 * lib/quantenSInhaberinPaket.ts (Teil 2b-2), lib/quantenSStelleWegB.ts
 * (Teil 2c), lib/quantenSHuelle.ts (Teil 2d) und lib/quantenSStelle.ts
 * (Teil 2e, auch nachweisLaden) selbst werfen. In dieser Datei (Teil 2f)
 * nennen annehmen, abschnittPruefen, fuerInhaberinOeffnen, bitsZuHex,
 * hexZuBits und binden ihre Art selbst, ebenso der Zufall in
 * eciesVerschluesseln, die Nummer, die Basen und ein Schluessel, der nicht
 * zur Adresse gehoert, in basenVerschluesseln und ein Chiffrat, das nicht
 * zum Schluessel passt (eciesOeffnen). Die uebrigen Formfehler von
 * merkleWurzel, merklePfade, probeHashV2, vorlageText, eciesOeffnen,
 * eciesVerschluesseln und basenVerschluesseln haengen von der Herkunft der
 * Daten ab und haben hier keine Art; jeder Aufruf in den genannten
 * Bibliotheken und in dieser Datei nennt sie mit mitArt. Fremde Fehler,
 * etwa aus SecureStore oder der Ablage, haben keine Art. Die Bibliotheken der
 * uebrigen Schritte folgen in weiteren Teilen von Nr. 140.
 * Die Token-Seite zeigt in jeder Sprache ausser Deutsch den Text der Art und
 * darunter die Meldung als technische Angabe; hat ein Fehler mit Art keine
 * Meldung, zeigt sie in jeder Sprache nur den Text der Art.
 */
const ARTEN = ['netz', 'antwort', 'eingabe', 'reihenfolge', 'kette', 'pruefung', 'geraet'] as const;
export type QuantenSArt = (typeof ARTEN)[number];

/**
 * Fehler des Quantengelds. Das zweite Argument ist eine Art oder ein fester
 * Code; ein Code setzt code und die Art geraet. code und art sind nur
 * gesetzt, wenn der Wert genau eine der Arten oder einer der Codes ist; jeder
 * andere Wert (auch ein Name aus dem Prototyp wie toString oder ein Wert, der
 * kein Text ist) setzt keines von beiden.
 */
export class QuantenSFehler extends Error {
  readonly code?: QuantenSCode;
  readonly art?: QuantenSArt;
  constructor(text: string, grund?: QuantenSCode | QuantenSArt) {
    super(text);
    const art = ARTEN.find((a) => a === grund);
    const code = CODES.find((c) => c === grund);
    if (art !== undefined) {
      this.art = art;
    } else if (code !== undefined) {
      this.code = code;
      this.art = 'geraet';
    }
  }
}
function fehler(text: string, art?: QuantenSArt): never {
  throw new QuantenSFehler(text, art);
}

// Steuerzeichen (auch Zeilenumbrueche), Formatzeichen (auch solche, die die
// Schreibrichtung aendern) und alle Zeichen, die Unicode als unsichtbar fuehrt:
// Cc, Cf, Zl, Zp und Default_Ignorable_Code_Point. Einzeln aufgezaehlt statt mit
// \p{...}, damit es nicht davon abhaengt, ob Hermes diese Namen kennt; der Test
// vergleicht die Liste mit \p{...} von Node. Zeichen ueber U+FFFF stehen als
// Paar da.
const UNSICHTBAR = new RegExp(
  [
    '[\\u0000-\\u001f\\u007f-\\u009f\\u00ad\\u034f\\u0600-\\u0605\\u061c\\u06dd\\u070f\\u0890\\u0891\\u08e2\\u115f\\u1160\\u17b4\\u17b5\\u180b-\\u180f\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u206f\\u3164\\ufe00-\\ufe0f\\ufeff\\uffa0\\ufff0-\\ufffb]',
    '\\ud804[\\udcbd\\udccd]',
    '\\ud80d[\\udc30-\\udc3f]',
    '\\ud82f[\\udca0-\\udca3]',
    '\\ud834[\\udd73-\\udd7a]',
    '[\\udb40-\\udb43][\\udc00-\\udfff]',
  ].join('|'),
  'g',
);

// Ein ganzes Zeichenpaar (etwa ein Emoji) oder eine einzelne Haelfte davon.
const PAAR_ODER_HAELFTE = /[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g;

/**
 * Ein Text des Knotens oder des Coordinators (der Grund einer Ablehnung) fuer
 * eine Meldung: hoechstens max Zeichen (sonst 200) in einer Zeile. Steuerzeichen
 * und unsichtbare Zeichen werden zu Leerzeichen, damit der Text in der Meldung
 * nicht wie eine eigene Zeile der App aussieht und nichts darin umsortiert.
 * Ebenso ein halbes Zeichenpaar, ob vom Absender oder vom Kuerzen.
 */
export function knotenText(text: string, max = 200): string {
  return text.slice(0, max).replace(PAAR_ODER_HAELFTE, (z) => (z.length === 2 ? z : ' ')).replace(UNSICHTBAR, ' ');
}

/**
 * Obergrenze fuer die Meldung einer Wallet. Die laengste eigene (signer.ts,
 * NETZ_NICHT_FREIGEGEBEN) nennt am Ende den Grund der Wallet und hat damit
 * mehr als 200 Zeichen; auch sie soll ganz zu lesen sein.
 */
export const WALLET_MELDUNG_MAX = 400;

// Codes, mit denen ethers einen Wert abweist. Den Wert kann dann auch die
// Kurzfassung wiederholen (getBigInt: "Cannot convert ... to a BigInt").
const WERT_ABGEWIESEN = new Set(['INVALID_ARGUMENT', 'MISSING_ARGUMENT', 'UNEXPECTED_ARGUMENT', 'VALUE_MISMATCH', 'BAD_DATA', 'NUMERIC_FAULT', 'BUFFER_OVERRUN']);

// Ein Fehler des sicheren Speichers nennt den Namen des Eintrags (Android:
// "... for key 'NAME' under keychain 'NAME'", lib/geraetSpeicher.ts:
// "Schluesselbund: NAME nicht geloescht").
const NENNT_EINTRAG = /under keychain|^Schluesselbund: /;

/**
 * Die Meldung eines gefangenen Fehlers fuer die Anzeige oder einen Bericht.
 * Die eigenen Fehler (QuantenSFehler) behalten ihre Meldung. Jeder andere kann
 * Text eines Absenders enthalten: ethers haengt den abgelehnten Wert an seine
 * Meldung, JSON.parse zitiert die Eingabe. Weist ethers einen Wert ab
 * (WERT_ABGEWIESEN), steht darum ein fester Text da, ebenso fuer JSON.parse. Von
 * den uebrigen Fehlern von ethers (Netz, Wallet) gilt nur die Kurzfassung
 * (shortMessage); kennt ethers die Ablehnung des Knotens nicht (UNKNOWN_ERROR),
 * sagt die Kurzfassung nichts, und es gilt der Text des Knotens. Nennt eine
 * Meldung einen Eintrag im sicheren Speicher, steht ein fester Text da. Jeder andere
 * Text geht durch knotenText: hoechstens max Zeichen in einer Zeile, der Inhalt
 * bleibt. '' heisst: Es gibt keine Meldung.
 */
export function fehlerMeldung(e: unknown, max = 200): string {
  if (e instanceof QuantenSFehler) return e.message;
  if (e instanceof SyntaxError) return 'Daten nicht lesbar';
  if (typeof e === 'string') return knotenText(e, max);
  const f = e as { message?: unknown; shortMessage?: unknown; code?: unknown; error?: { message?: unknown } | null } | null | undefined;
  if (typeof f?.shortMessage === 'string') {
    if (typeof f.code === 'string' && WERT_ABGEWIESEN.has(f.code)) return 'Wert hat nicht die erwartete Form';
    const grund = f.code === 'UNKNOWN_ERROR' ? f.error?.message : undefined;
    return knotenText(typeof grund === 'string' && grund ? grund : f.shortMessage, max);
  }
  if (typeof f?.message !== 'string') return '';
  return NENNT_EINTRAG.test(f.message) ? 'sicherer Speicher: Zugriff gescheitert' : knotenText(f.message, max);
}

/**
 * mitArt ruft f und gibt einem Fehler ohne Art und ohne Code, den diese Datei
 * wirft (genau QuantenSFehler, keine Unterklasse), die Art art, mit derselben
 * Meldung. Fuer die Funktionen, deren Formfehler von der Herkunft ihrer
 * Daten abhaengen
 * (merkleWurzel, merklePfade, probeHashV2, vorlageText, eciesOeffnen,
 * eciesVerschluesseln, basenVerschluesseln): die Art nennt der Aufrufer, der
 * die Herkunft kennt. Ein Fehler mit Art oder Code und jeder fremde Fehler
 * gehen unveraendert weiter; nichts wird verschluckt. Nur fuer synchrone
 * Funktionen.
 */
export function mitArt<T>(art: QuantenSArt, f: () => T): T {
  try {
    return f();
  } catch (e) {
    if (e instanceof QuantenSFehler && e.constructor === QuantenSFehler && e.art === undefined && e.code === undefined) {
      throw new QuantenSFehler(e.message, art);
    }
    throw e;
  }
}

const utf8 = (s: string) => ethers.toUtf8Bytes(s);
const hexOhne = (b: ethers.BytesLike) => ethers.hexlify(b).slice(2);
function sha256Hex(...teile: Uint8Array[]): string {
  return hexOhne(ethers.sha256(ethers.concat(teile)));
}

/** Toleranz der Note ist ein Schluessel von quantenWKTabelle. */
export function toleranzBekannt(tol: number): boolean {
  return Object.prototype.hasOwnProperty.call(K_TABELLE, tol);
}

/** quantenSAbschnitt: Abschnitt x (1-basiert) von n Stellen bei v Validatoren. */
export function abschnitt(n: number, v: number, x: number): { von: number; bis: number } | null {
  if (!Number.isInteger(n) || !Number.isInteger(v) || !Number.isInteger(x)) return null;
  if (v < 1 || n < v || x < 1 || x > v || n > N_MAX || v > V_MAX) return null;
  return { von: Math.floor(((x - 1) * n) / v), bis: Math.floor((x * n) / v) };
}

/** quantenWKNote: k je Annahmestelle, 0 = unbekannt. */
export function kNote(tol: number, t: number, v: number): number {
  const z = K_TABELLE[tol];
  if (!z || v <= 0 || t < 1) return 0;
  const f = Math.floor((16 * (t - 1) + v - 1) / v);
  return f >= 0 && f < z.length ? z[f] : 0;
}

/** quantenWUrteil == quantenWEcht. */
export function bestuende(treffer: number, fehlerZahl: number, tol: number): boolean {
  return treffer >= MIN_TREFFER && fehlerZahl * 100 <= tol * treffer;
}

/** quantenSHashListe: SHA-256 der mit ',' verbundenen Liste, hex. */
export function hashListe(l: string[]): string {
  return sha256Hex(utf8(l.join(',')));
}

/** quantenWMerkleWurzel: Knoten = SHA-256(0x01 | a | b), ungerade Ebenen verdoppeln das letzte Blatt. */
export function merkleWurzel(blaetterHex: string[]): string {
  if (blaetterHex.length === 0) fehler('keine Blaetter');
  let ebene = blaetterHex.map((h) => {
    if (!HEX64.test(h)) fehler('Blatt');
    return ethers.getBytes('0x' + h);
  });
  while (ebene.length > 1) {
    if (ebene.length % 2 === 1) ebene.push(ebene[ebene.length - 1]);
    const naechste: Uint8Array[] = [];
    for (let i = 0; i < ebene.length; i += 2) {
      naechste.push(ethers.getBytes(ethers.sha256(ethers.concat([new Uint8Array([1]), ebene[i], ebene[i + 1]]))));
    }
    ebene = naechste;
  }
  return hexOhne(ebene[0]);
}

/**
 * quantenWMerklePfad fuer mehrere Stellen auf einmal: je Stelle die Nachbarn
 * von unten nach oben (hex), wie der Knoten sie in quantenWMerklePruefen
 * erwartet. Die Ebenen werden einmal gebaut.
 */
export function merklePfade(blaetterHex: string[], stellen: number[]): Map<number, string[]> {
  if (blaetterHex.length === 0) fehler('keine Blaetter');
  let ebene = blaetterHex.map((h) => {
    if (!HEX64.test(h)) fehler('Blatt');
    return ethers.getBytes('0x' + h);
  });
  const ebenen: Uint8Array[][] = [];
  while (ebene.length > 1) {
    if (ebene.length % 2 === 1) ebene.push(ebene[ebene.length - 1]);
    ebenen.push(ebene);
    const naechste: Uint8Array[] = [];
    for (let i = 0; i < ebene.length; i += 2) {
      naechste.push(ethers.getBytes(ethers.sha256(ethers.concat([new Uint8Array([1]), ebene[i], ebene[i + 1]]))));
    }
    ebene = naechste;
  }
  const out = new Map<number, string[]>();
  for (const s of stellen) {
    if (!Number.isInteger(s) || s < 0 || s >= blaetterHex.length) fehler('Merkle-Pfad: Stelle');
    const pfad: string[] = [];
    let i = s;
    for (const e of ebenen) {
      pfad.push(hexOhne(e[i ^ 1]));
      i >>= 1;
    }
    out.set(s, pfad);
  }
  return out;
}

/** quantenWMerklePruefen: passt das Blatt mit diesem Pfad zur Wurzel? */
export function merklePruefen(wurzelHex: string, blattHex: string, i: number, pfad: string[], n: number): boolean {
  let tiefe = 0;
  for (let m = n; m > 1; m = Math.floor((m + 1) / 2)) tiefe++;
  if (!Number.isInteger(i) || i < 0 || i >= n || pfad.length !== tiefe || !HEX64.test(blattHex) || !pfad.every((h) => HEX64.test(h))) return false;
  let x = ethers.getBytes('0x' + blattHex);
  for (const h of pfad) {
    const nachbar = ethers.getBytes('0x' + h);
    x = ethers.getBytes(ethers.sha256(ethers.concat([new Uint8Array([1]), i % 2 === 0 ? x : nachbar, i % 2 === 0 ? nachbar : x])));
    i = Math.floor(i / 2);
  }
  return hexOhne(x) === wurzelHex;
}

/** quantenSProbeHashV2: Bindung der Stichprobe von Stelle b aus den Teil-Hashes. */
export function probeHashV2(K: string, b: number, teileHex: string[]): string {
  if (teileHex.length === 0) fehler('keine Teil-Hashes');
  const roh = teileHex.map((h) => {
    if (!HEX64.test(h)) fehler('Teil-Hash');
    return ethers.getBytes('0x' + h);
  });
  return sha256Hex(utf8(DOM_PROBE_V2), utf8(K), utf8('|'), utf8(String(b)), utf8('|'), ethers.concat(roh) as unknown as Uint8Array);
}

/** quantenSAbschnittAntwortNachrichtAus: was der Validator ueber seinen Abschnitt unterschreibt. */
export function antwortNachricht(
  K: string,
  x: number,
  von: number,
  bis: number,
  blaetterHash: string,
  fuerInhaberin: string,
  buendelHash: string,
  buendelSigHash: string,
  teile: string[] | null,
  zaehlung: [number, number][] | null,
  basenHash = '',
): string {
  const hf = sha256Hex(utf8(fuerInhaberin));
  let m = `${DOM_ANTWORT}|chain:${CHAIN_ID}|${K}|${x}|${von}|${bis}|${blaetterHash}|${hf}|${buendelHash}|${buendelSigHash}`;
  if (teile != null || zaehlung != null) {
    const z: string[] = [];
    for (const p of zaehlung ?? []) z.push(String(p[0]), String(p[1]));
    m += `|teile:${(teile ?? []).join(',')}|zaehlung:${z.join(',')}`;
  }
  if (basenHash !== '') m += `|basen:${basenHash}`; // nur bei verschluesselten Basen (R8)
  return m;
}

export function bindenNachricht(wallet: string, K: string, d: string): string {
  return `${DOM_BINDEN}|chain:${CHAIN_ID}|${wallet.toLowerCase()}|${K}|${sha256Hex(utf8(d))}`;
}

export function wahlNachricht(wallet: string, K: string, c: string): string {
  return `${DOM_WAHL}|chain:${CHAIN_ID}|${wallet.toLowerCase()}|${K}|${c}`;
}

/** quantenSVorlageText: Domaene | K | "|" | b | "|" | SHA-256 der x-Bytes (je Stelle ein Byte 0/1). */
export function vorlageText(K: string, b: number, xBits: string): string {
  if (!BITS.test(xBits)) fehler('x');
  const roh = new Uint8Array(xBits.length);
  for (let i = 0; i < xBits.length; i++) roh[i] = xBits.charCodeAt(i) - 48;
  return `${DOM_VORLAGE}${K}|${b}|${sha256Hex(roh)}`;
}

/** quantenSUnterschreiben: EIP-191, v = 27/28, klein geschrieben. */
export function unterschreiben(schluesselHex: string, nachricht: string): string {
  const w = new ethers.Wallet(schluesselHex.startsWith('0x') ? schluesselHex : '0x' + schluesselHex);
  const sig = w.signingKey.sign(ethers.hashMessage(nachricht));
  return sig.serialized.toLowerCase();
}

// Ordnung der Gruppe von secp256k1.
const N_KURVE = BigInt('0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141');

/**
 * kanonischeSignatur (validator_register.go): 0x + 130 Hex-Zeichen klein, v 1b/1c,
 * 1 <= r < N und 1 <= s <= N/2 (crypto.ValidateSignatureValues mit homestead) --
 * die gespiegelte Unterschrift (N - s) nimmt der Knoten nicht, also auch die App nicht.
 */
export function kanonisch(sig: string): boolean {
  if (!SIG.test(sig)) return false;
  const r = BigInt('0x' + sig.slice(2, 66));
  const s = BigInt('0x' + sig.slice(66, 130));
  return r >= 1n && r < N_KURVE && s >= 1n && s <= N_KURVE / 2n;
}

/** kanonischeSignatur + verifyPersonalSign. */
export function unterschriftVon(nachricht: string, sig: string, adresse: string): boolean {
  if (!kanonisch(sig) || !ADRESSE.test(adresse)) return false;
  try {
    return ethers.verifyMessage(nachricht, sig).toLowerCase() === adresse;
  } catch {
    return false;
  }
}

export function adresseVon(schluesselHex: string): string {
  return new ethers.Wallet(schluesselHex.startsWith('0x') ? schluesselHex : '0x' + schluesselHex).address.toLowerCase();
}

export function pubVon(schluesselHex: string): string {
  return new ethers.SigningKey(schluesselHex.startsWith('0x') ? schluesselHex : '0x' + schluesselHex).publicKey.slice(2);
}

// ------------------------------------------------------------ ECIES (go-ethereum)

function gleich(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

/**
 * eciesOeffnen: go-ethereum crypto/ecies, ECIES_AES128_SHA256:
 * R (65) | IV (16) | AES-128-CTR-Chiffrat | Tag (32);
 * z = x(prv * R), K = Concat-KDF-SHA256(z, 32), Ke = K[0:16], Km = SHA-256(K[16:32]),
 * Tag = HMAC-SHA-256(Km, IV | Chiffrat).
 */
export function eciesOeffnen(schluesselHex: string, chiffratHex: string): Uint8Array {
  if (!/^[0-9a-f]+$/.test(chiffratHex) || chiffratHex.length % 2 !== 0) fehler('Chiffrat: Form');
  const c = ethers.getBytes('0x' + chiffratHex);
  if (c.length < 65 + 16 + 32 || c[0] !== 4) fehler('Chiffrat: zu kurz');
  const R = ethers.hexlify(c.slice(0, 65));
  const em = c.slice(65, c.length - 32);
  const tag = c.slice(c.length - 32);
  let geteilt: Uint8Array;
  try {
    geteilt = ethers.getBytes(new ethers.SigningKey(schluesselHex.startsWith('0x') ? schluesselHex : '0x' + schluesselHex).computeSharedSecret(R));
  } catch {
    fehler('Chiffrat: kein Punkt der Kurve');
  }
  const z = geteilt.slice(1, 33); // x-Koordinate, 32 Byte
  const k = ethers.getBytes(ethers.sha256(ethers.concat([new Uint8Array([0, 0, 0, 1]), z])));
  const ke = k.slice(0, 16);
  const km = ethers.getBytes(ethers.sha256(k.slice(16, 32)));
  const soll = ethers.getBytes(ethers.computeHmac('sha256', km, em));
  if (!gleich(soll, tag)) fehler('nicht fuer diesen Schluessel', 'pruefung');
  return ctr(ke, em.slice(0, 16)).decrypt(em.slice(16));
}

/**
 * eciesVerschluesseln: go-ethereum ecies.Encrypt (ECIES_AES128_SHA256), die
 * Umkehrung von eciesOeffnen. Ephemerer Schluessel und IV aus zufall (dem
 * Zufall des Geraets); pubHex unkomprimiert (04...).
 */
export function eciesVerschluesseln(pubHex: string, klar: Uint8Array, zufall: (n: number) => Uint8Array): string {
  const pub = '0x' + pubHex.replace(/^0x/, '');
  let eph = '';
  for (let i = 0; i < 8 && !eph; i++) {
    const r = zufall(32);
    if (r.length !== 32) fehler('Zufall', 'geraet');
    const k = BigInt(ethers.hexlify(r));
    if (k > 0n && k < N_KURVE) eph = ethers.hexlify(r);
  }
  if (!eph) fehler('Zufall', 'geraet');
  const iv = zufall(16);
  if (iv.length !== 16) fehler('Zufall', 'geraet');
  let geteilt: Uint8Array;
  const sk = new ethers.SigningKey(eph);
  try {
    geteilt = ethers.getBytes(sk.computeSharedSecret(pub));
  } catch {
    fehler('Schluessel: kein Punkt der Kurve');
  }
  const z = geteilt.slice(1, 33);
  const k = ethers.getBytes(ethers.sha256(ethers.concat([new Uint8Array([0, 0, 0, 1]), z])));
  const ke = k.slice(0, 16);
  const km = ethers.getBytes(ethers.sha256(k.slice(16, 32)));
  const em = ethers.getBytes(ethers.concat([iv, ctr(ke, iv).encrypt(klar)]));
  const tag = ethers.getBytes(ethers.computeHmac('sha256', km, em));
  return hexOhne(ethers.concat([ethers.getBytes(sk.publicKey), em, tag]));
}

/** quantenSValidatorenHash: woran das Chiffrat der Basen die Validatorenliste bindet. */
export function validatorenHash(validatoren: string[]): string {
  return hashListe(validatoren.map((a) => a.trim().toLowerCase()));
}

/** quantenSBasenHash: was der Validator ueber das geoeffnete Chiffrat unterschreibt. */
export function basenHash(chiffrat: string): string {
  return sha256Hex(utf8(chiffrat));
}

/**
 * quantenSBasenVerschluesseln: y des Abschnitts x an dessen Validator
 * validatoren[x-1]; pubHex muss zu dieser Adresse gehoeren. x und basen
 * berechnet die Inhaberin im Geraet; ihre Formfehler haben die Art geraet.
 * Die Formfehler des Schluessels haben keine Art (der Aufrufer nennt sie).
 */
export function basenVerschluesseln(
  pubHex: string,
  validatoren: string[],
  n: number,
  x: number,
  inhaberin: string,
  basen: string,
  zufall: (n: number) => Uint8Array,
): string {
  const v = validatoren.length;
  if (!Number.isInteger(x) || x < 1 || x > v) fehler(`Nummer ${x} bei ${v} Validatoren`, 'geraet');
  const an = validatoren[x - 1].trim().toLowerCase();
  const pub = pubHex.trim().toLowerCase().replace(/^0x/, '');
  if (!ADRESSE.test(an) || !/^04[0-9a-f]{128}$/.test(pub)) fehler('Validator: Form');
  let ab: string;
  try {
    ab = ethers.computeAddress('0x' + pub).toLowerCase();
  } catch {
    fehler('Validator: kein Punkt der Kurve');
  }
  if (ab !== an) fehler('Validator: Schluessel gehoert nicht zur Adresse', 'pruefung');
  const a = abschnitt(n, v, x);
  if (!a || basen.length !== a.bis - a.von || !BITS.test(basen)) fehler(`Basen: ${a ? a.bis - a.von : 0} Bits verlangt, nur 0 und 1`, 'geraet');
  // Felder wie quantenSBasenInhalt (Go liest streng, die Reihenfolge ist egal).
  const klar = JSON.stringify({
    dom: DOM_BASEN, chain: CHAIN_ID, an, n, v, x, validatoren: validatorenHash(validatoren), inhaberin: inhaberin.toLowerCase(), basen,
  });
  return mitArt('antwort', () => eciesVerschluesseln(pub, utf8(klar), zufall));
}

/** quantenSFuerInhaberinOeffnen: x des Abschnitts [von, bis) als '0'/'1'. */
export function fuerInhaberinOeffnen(schluesselHex: string, chiffratHex: string, K: string, von: number, bis: number): string {
  const roh = mitArt('antwort', () => eciesOeffnen(schluesselHex, chiffratHex));
  let inhalt: any;
  try {
    inhalt = JSON.parse(ethers.toUtf8String(roh));
  } catch {
    fehler('fuer die Inhaberin: kein JSON', 'antwort');
  }
  const schluesselOk =
    inhalt && typeof inhalt === 'object' && !Array.isArray(inhalt) && Object.keys(inhalt).sort().join(',') === 'bis,dom,k,von,x';
  if (!schluesselOk || inhalt.dom !== DOM_FUER_INHABERIN || inhalt.k !== K || inhalt.von !== von || inhalt.bis !== bis) {
    fehler('fuer die Inhaberin: passt nicht', 'pruefung');
  }
  if (typeof inhalt.x !== 'string' || inhalt.x.length !== bis - von || !BITS.test(inhalt.x)) fehler('fuer die Inhaberin: x', 'antwort');
  return inhalt.x;
}

// ------------------------------------------------------------ Abschnitt, Paket, Annahme

export interface PaketAbschnitt {
  x: number;
  von: number;
  bis: number;
  blaetter: string[];
  fuer_inhaberin: string;
  buendel_hash: string;
  buendel_sig_hash: string;
  teile: string[] | null;
  zaehlung: [number, number][] | null;
  sig: string;
  /** nur bei verschluesselten Basen (R8): Hash des geoeffneten Chiffrats. */
  basen_hash?: string;
}

/**
 * quantenSPaketAbschnittPruefen: Form und Unterschrift des Validators (aus der
 * eigenen Liste). Jedes Feld, das in die unterschriebene Nachricht eingeht, hat
 * vorher seine Form: Ein Text, den ethers nicht in UTF-8 wandeln kann, warf
 * sonst einen fremden Fehler, dessen Meldung den ganzen Text enthielt. Ob
 * Teil-Hashes und Zaehlungen fehlen duerfen und welche Werte sie haben, prueft
 * v2Pruefen.
 */
export function abschnittPruefen(ab: PaketAbschnitt, K: string, n: number, v: number, x: number, validator: string): void {
  const a = abschnitt(n, v, x);
  if (
    !a ||
    ab.x !== x ||
    ab.von !== a.von ||
    ab.bis !== a.bis ||
    !Array.isArray(ab.blaetter) ||
    ab.blaetter.length !== a.bis - a.von ||
    !ab.blaetter.every((h) => typeof h === 'string' && HEX64.test(h)) ||
    typeof ab.buendel_hash !== 'string' ||
    !HEX64.test(ab.buendel_hash) ||
    typeof ab.buendel_sig_hash !== 'string' ||
    !HEX64.test(ab.buendel_sig_hash) ||
    typeof ab.fuer_inhaberin !== 'string' ||
    !/^[0-9a-f]+$/.test(ab.fuer_inhaberin) ||
    !(ab.teile == null || (Array.isArray(ab.teile) && ab.teile.every((h) => typeof h === 'string'))) ||
    !(ab.zaehlung == null || (Array.isArray(ab.zaehlung) && ab.zaehlung.every((p) => Array.isArray(p) && p.length === 2 && p.every((z) => typeof z === 'number')))) ||
    typeof ab.sig !== 'string' ||
    (ab.basen_hash !== undefined && (typeof ab.basen_hash !== 'string' || !HEX64.test(ab.basen_hash)))
  ) {
    fehler(`Abschnitt ${x} hat nicht die Form`, 'antwort');
  }
  const m = antwortNachricht(K, x, a.von, a.bis, hashListe(ab.blaetter), ab.fuer_inhaberin, ab.buendel_hash, ab.buendel_sig_hash, ab.teile, ab.zaehlung, ab.basen_hash ?? '');
  if (!unterschriftVon(m, ab.sig, validator)) fehler(`Abschnitt ${x} ist nicht von Validator ${x} unterschrieben`, 'pruefung');
}

/** quantenSAntwortV2Pruefen: zwei Teil-Hashes, zwei Zaehlungen 0 <= Fehler <= Treffer <= Stellen. */
function v2Pruefen(ab: PaketAbschnitt, stellen: number): void {
  if (!ab.teile || !ab.zaehlung || ab.teile.length !== 2 || ab.zaehlung.length !== 2) fehler('Teil-Hashes oder Zaehlung fehlen', 'antwort');
  for (let s = 0; s < 2; s++) {
    const [tr, fe] = ab.zaehlung[s];
    if (!HEX64.test(ab.teile[s]) || !Number.isInteger(tr) || !Number.isInteger(fe) || fe < 0 || fe > tr || tr > stellen) {
      fehler('Teil-Hash oder Zaehlung', 'antwort');
    }
  }
}

/** Was die App zu einem Token aufbewahrt (ohne den Schluessel). x hex (je Stelle ein Bit, MSB zuerst). */
export interface Angenommen {
  k: string;
  n: number;
  x: string;
}

/** Stand eines Tokens wie /api/quanten-w/note (quantenWSTokenAnsichtLocked). */
export type KettenStand = Record<string, unknown>;

export interface Bestellung {
  n: number;
  /** genau eines: Basen im Klartext ODER an die Validatoren verschluesselt (R8). */
  basen?: string[];
  basen_verschluesselt?: string[];
  inhaberin: string;
  inhaberin_schluessel: string;
  stellen: [{ adresse: string; schluessel: string }, { adresse: string; schluessel: string }];
}

/**
 * annehmen: quantenSInhaberinAnnehmen. Die Abschnitte kommen direkt von den
 * Validatoren (abholen) oder aus einem Paket; die Validatoren (Adressen in der
 * Reihenfolge der Abschnitte) nennt die App selbst. Wirft bei jeder Abweichung.
 * Ein Formfehler von K und Validatoren hat die Art eingabe, auch wenn der
 * Aufrufer sie aus dem Zustand im Geraet nimmt (paketAbholen; dort erscheint
 * nur die Meldung, in der Liste der abgewiesenen Pakete).
 */
export function annehmen(o: {
  schluessel: string;
  bestellung: Bestellung;
  validatoren: string[];
  K: string;
  stand: KettenStand | null;
  abschnitte: PaketAbschnitt[];
}): { x: string; treffer: [number, number]; fehler: [number, number] } {
  // Bei verschluesselten Basen muss jeder Validator den Hash GENAU des
  // eigenen Chiffrats unterschrieben haben; bei Klartext darf keiner dastehen.
  const chiffrate = o.bestellung.basen_verschluesselt;
  const { schluessel, bestellung: best, stand: st } = o;
  const K = o.K.toLowerCase();
  if (!HEX64.test(K)) fehler('K', 'eingabe');
  const inhaberin = adresseVon(schluessel);
  if (inhaberin !== best.inhaberin) fehler('Schluessel gehoert nicht zur Bestellung', 'geraet');
  const v = o.validatoren.length;
  const n = best.n;
  if (v < 1 || v > V_MAX || o.validatoren.some((a) => !ADRESSE.test(a))) fehler('Validatoren', 'eingabe');
  if (!st) fehler('der Token steht nicht auf der Kette', 'kette');
  const stellen = st.stellen as unknown;
  const proben = st.proben as unknown;
  if (st.art !== 's' || st.probe_art !== 2) fehler('auf der Kette kein Token mit Stichprobe v2', 'kette');
  if (st.inhaber !== inhaberin) fehler('auf der Kette gehoert der Token jemand anderem', 'kette');
  if (st.n !== n || st.v !== v) fehler('n oder v auf der Kette weichen ab', 'pruefung');
  const t = st.t as number;
  const tol = st.tol as number;
  if (!Number.isInteger(t) || t < 1 || t > v || kNote(tol, t, v) === 0) fehler('Schwelle oder Toleranz', 'antwort');
  if (!Array.isArray(stellen) || stellen.length !== 2 || stellen[0] !== best.stellen[0].adresse || stellen[1] !== best.stellen[1].adresse) {
    fehler('die Annahmestellen auf der Kette weichen von der Bestellung ab', 'pruefung');
  }
  if (!Array.isArray(proben) || proben.length !== 2 || typeof st.wurzel !== 'string' || !HEX64.test(st.wurzel)) fehler('Wurzel oder Proben', 'antwort');
  if (st.tot === true) fehler('der Token ist tot', 'kette');
  if (st.gebunden === true || st.anmeldung != null || st.fehl !== 0) {
    fehler('BEFUND: der Token ist schon gebunden oder angemeldet, bevor die Inhaberin ihn angenommen hat', 'kette');
  }
  if (o.abschnitte.length !== v) fehler(`${o.abschnitte.length} Abschnitte fuer ${v} Validatoren`, 'antwort');
  const blaetter: string[] = [];
  let xBits = '';
  const treffer: [number, number] = [0, 0];
  const fehlerZ: [number, number] = [0, 0];
  const teile: [string[], string[]] = [[], []];
  o.abschnitte.forEach((ab, i) => {
    const xi = i + 1;
    abschnittPruefen(ab, K, n, v, xi, o.validatoren[i]);
    const soll = chiffrate ? basenHash(chiffrate[i] ?? '') : '';
    if ((ab.basen_hash ?? '') !== soll) fehler(`BEFUND: Validator ${xi} hat nicht in den eigenen Basen praepariert (Chiffrat getauscht)`, 'pruefung');
    v2Pruefen(ab, ab.bis - ab.von);
    blaetter.push(...ab.blaetter);
    xBits += fuerInhaberinOeffnen(schluessel, ab.fuer_inhaberin, K, ab.von, ab.bis);
    for (let s = 0; s < 2; s++) {
      teile[s].push(ab.teile![s]);
      treffer[s] += ab.zaehlung![s][0];
      fehlerZ[s] += ab.zaehlung![s][1];
    }
  });
  if (mitArt('antwort', () => merkleWurzel(blaetter)) !== st.wurzel) fehler('die Blaetter ergeben nicht die Wurzel auf der Kette', 'pruefung');
  for (let s = 0; s < 2; s++) {
    if (mitArt('antwort', () => probeHashV2(K, s, teile[s])) !== proben[s]) fehler(`Probe ${s} passt nicht zu den Teil-Hashes der Validatoren`, 'pruefung');
  }
  for (let s = 0; s < 2; s++) {
    if (!bestuende(treffer[s], fehlerZ[s], tol)) {
      fehler(`BEFUND: nach den Zaehlungen der Validatoren bestuende die ehrliche Vorlage an Stelle ${s} nicht`, 'pruefung');
    }
  }
  return { x: xBits, treffer, fehler: fehlerZ };
}

// ------------------------------------------------------------ Bits kompakt

/**
 * '0'/'1' -> hex (4 Stellen je Zeichen, aufgefuellt mit 0); n wird
 * mitgespeichert. bitsZuHex, hexZuBits und binden arbeiten auf den Bits des
 * Zustands im Geraet; ein Formfehler hat darum die Art geraet.
 */
export function bitsZuHex(bits: string): string {
  if (!BITS.test(bits)) fehler('Bits', 'geraet');
  let out = '';
  for (let i = 0; i < bits.length; i += 4) out += parseInt(bits.slice(i, i + 4).padEnd(4, '0'), 2).toString(16);
  return out;
}

export function hexZuBits(h: string, n: number): string {
  if (!/^[0-9a-f]*$/.test(h) || h.length !== Math.ceil(n / 4)) fehler('Bits: Form', 'geraet');
  let out = '';
  for (const c of h) out += parseInt(c, 16).toString(2).padStart(4, '0');
  if (/1/.test(out.slice(n))) fehler('Bits: Rest', 'geraet');
  return out.slice(0, n);
}

/** d = y XOR z (z = 0 oder 1). */
export function binden(yBits: string, z: number): string {
  if (!BITS.test(yBits) || (z !== 0 && z !== 1)) fehler('Bindung', 'geraet');
  let d = '';
  for (const c of yBits) d += c === '1' ? String(1 ^ z) : String(z);
  return d;
}

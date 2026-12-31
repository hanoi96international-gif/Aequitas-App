// Quantengeld Weg B (B4b-4c-2c): der Ausgeber beauftragt die Gelosten und
// sammelt ihre Antworten über den Briefkasten.
//
// Gegenstück zu `auftragBeantworten` der Präparatorin (lib/quantenSPraepAblauf.ts)
// und zu `abschnitteHolen` des Werkzeugs im Knoten (Aequitas
// x/humanity/keeper/quanten_s_ausgabe_abschnitte.go), dort per HTTP an den
// Validator-Dienst, hier als Hülle Art `auftrag` an jede Geloste:
//
//   1. beauftragen: die Bestellung der Inhaberin (neuWegB: y je Abschnitt an
//      die Gelosten verschlüsselt, Inhaberin, Annahmestellen) und die Toleranz.
//      Geprüft wie `auftragPruefen` der Präparatorin, damit keine Geloste für
//      einen Auftrag misst, den sie ablehnt: Größen, Prüfgröße k_note, Schlüssel
//      zu ihren Adressen, Stellen verschieden und nicht die Inhaberin, Inhaberin
//      nicht der Ausgeber selbst (wie quantenSAusgabeFuerInhaberin). Die
//      Schlüssel der Gelosten kommen aus dem Register und müssen genau ihre
//      Adressen ergeben (registerLesen/pubPasst). Der RAHMEN (alles, woraus die
//      Aufträge entstehen, auch die Zeit) wird ZUERST gesichert, dann gesendet.
//   2. auftraegeSenden: je Geloster ohne Antwort ihr Auftrag, vom Ausgeber
//      unterschrieben (auftragNachricht). Die Unterschrift ist deterministisch
//      (RFC 6979), also ist ein wiederholter Auftrag Byte für Byte derselbe --
//      die Präparatorin antwortet dann aus ihrem Tresor dasselbe noch einmal.
//   3. antwortAufnehmen (aus der Runde des Briefkastens, `runde` in
//      lib/quantenSPraepAblauf.ts -- EIN Leser je Wallet, denn Präparatorin und
//      Ausgeber teilen sich den Kasten): Hülle von der Gelosten x, Antwort streng
//      gelesen und geprüft wie abschnitteHolen: K, x, Abschnitt, Längen, eigenes
//      Bündel leer, basen_hash = Hash des Chiffrats, das ihr geschickt wurde,
//      Stichprobe v2 (Teil-Hashes, Zählung möglich), Unterschrift der Gelosten.
//      Gesichert wird nur die erste gültige Antwort je x; eine andere wird
//      abgewiesen (fail-closed, nie überschrieben).
//   4. Sind alle v Antworten da: Wurzel aus allen Blättern, Bindungen der
//      Stichproben v2 aus den Teil-Hashes, Zählungen addiert; die ehrliche
//      Vorlage muss an BEIDEN Stellen bestehen (quantenSEhrlichBesteht), sonst
//      Abbruch, bevor etwas auf die Kette geht. Stand `beantwortet`.
//
//   5. bestaetigungenAnfordern (B4b-4c-2d): je Geloster die Bestätigungs-Anfrage
//      (QuantenWBestaetigenAnfrage, Art "s") als Hülle `bestaetigung`: alle
//      Blätter, Wurzel, Proben und die Bündel der ANDEREN an sie (aus den
//      gesicherten Antworten), vom Ausgeber über den Hash der Bündel
//      unterschrieben (sAuftragNachricht). Die Geloste prüft alles selbst
//      (bestaetigen) und antwortet mit {k, x, sig}.
//   6. bestaetigungAufnehmen (aus der Runde): Hülle von der Gelosten x, ihre
//      Unterschrift über die S-Bestätigung (sBestaetigungNachricht) mit Wurzel,
//      Proben und Zeit DIESER Ausgabe. Nur die erste je x; sind alle da, Stand
//      `bestaetigt` (dann 2e: Ausgabe gegen das Los).
//   7. ausgeben (B4b-4c-2e): `quanten_w_s_ausgeben` gegen das Los -- Validatoren =
//      die Gelosten in Losreihenfolge, ihre Bestätigungen, Deckung wie bestellt,
//      Inhaberin, Annahmestellen, Proben v2, Zeit des Rahmens; unterschrieben
//      wie quantenWSAusgabeNachrichtArt. Vorher noch einmal: Register (gelost,
//      nicht verfallen, Los und Deckung unverändert), jede Bestätigung aus der
//      Ablage gegen genau diese Ausgabe. Steht K schon auf der Kette, wird
//      nicht noch einmal eingereicht. Stand `ausgegeben` erst, wenn der Knoten
//      den Token mit genau dieser Wurzel, diesen Proben, n, t, v, Toleranz,
//      Inhaberin und Annahmestellen zeigt; steht K mit etwas anderem dort, wirft es.
//   8. paketSenden (B4b-4c-2f): nach der Ausgabe das Paket an die Inhaberin und
//      die beiden Annahmestellen (Hülle `paket` an ihre Schlüssel aus der Bestellung): je Abschnitt die
//      unterschriebene Antwort ohne die Bündel (nur deren Hashes, wie
//      quantenSPaketAbschnittAus) -- x für sie liegt verschlüsselt darin. Ob
//      es stimmt, prüft die Inhaberin selbst gegen die Kette (annehmen).
//
// Was der Ausgeber NICHT kann: y lesen (an die Gelosten verschlüsselt) und die
// Bündel öffnen (an die anderen Gelosten). Ob sie stimmen, prüft jede Geloste
// beim Bestätigen (2d), die Annahmestellen beim Laden ihrer Stichprobe.
//
// Grenzen: v ≤ 16 Aufträge je Bestellung. Mit Ablage in Dateien (u.dateien):
// eine Antwort höchstens so groß, wie eine Hülle transportiert (TEILE_MAX ×
// TEIL_NUTZLAST), alle zusammen ≤ ANTWORTEN_MAX_DATEIEN. Ohne: eine Antwort
// ≤ ANTWORT_SPEICHER_MAX Zeichen, alle zusammen ≤ ANTWORTEN_MAX (Android-AsyncStorage: ~2 MB je
// Eintrag, 6 MB gesamt ohne eigene Einstellung). Größere n brauchen eine Ablage
// in Dateien (4c-3).

import { ethers } from 'ethers';
import { ablegen } from './briefkasten';
import {
  BASEN_CHIFFRAT_MAX,
  CHAIN_ID,
  N_MAX,
  N_NEU_MAX,
  QuantenSFehler,
  abschnitt,
  adresseVon,
  antwortNachricht,
  basenHash,
  bestuende,
  hashListe,
  kNote,
  kanonisch,
  merkleWurzel,
  probeHashV2,
  toleranzBekannt,
  unterschreiben,
  unterschriftVon,
  type Bestellung,
  type PaketAbschnitt,
} from './quantenS';
import {
  ANTWORT,
  BESTAETIGUNG,
  antwortAblage,
  RAHMEN,
  anfrage,
  einreichen,
  type AusgeberUmgebung,
  type AusgeberZustand,
  type WalletSchluessel,
  registerBestellungLesen,
  registerHolen,
  rundeLoeschen,
  schluesselAus,
  zustandLesen,
  zustandSchreiben,
} from './quantenSAusgeber';
import { TEILE_MAX, TEIL_NUTZLAST, einpacken, type Nachricht } from './quantenSHuelle';
import { AUFTRAG_ALT, auftragNachricht, type AbschnittAuftrag } from './quantenSPraepAuftrag';
import { registerLesen } from './quantenSPraeparator';
import { BUENDEL_MAX, sAuftragNachricht, sBestaetigungNachricht, schluesselPruefen, type Antwort, type BestaetigenAnfrage } from './quantenSPraeparieren';

/** Eine Antwort, wie sie in der Ablage liegt (JSON). */
export const ANTWORT_SPEICHER_MAX = 1024 * 1024;
/** Alle Antworten einer Bestellung zusammen. */
export const ANTWORTEN_MAX = 4 * 1024 * 1024;
/** Mit Ablage in Dateien: je Antwort, was eine Hülle trägt; zusammen höchstens 16 solche (v ≤ 16). */
export const ANTWORT_DATEI_MAX = TEILE_MAX * TEIL_NUTZLAST;
export const ANTWORTEN_MAX_DATEIEN = 16 * ANTWORT_DATEI_MAX;
/** fuer_inhaberin: x des Abschnitts als JSON, ECIES, Hex. */
export const FUER_INHABERIN_MAX = 2 * (N_MAX + 4096);
/** So lange vor dem Ende des Zeitfensters der Präparatorin wird noch gesendet. */
export const SENDEN_RESERVE = 600;

const ADRESSE = /^0x[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const HEX = /^(?:[0-9a-f]{2})+$/;
const PUB = /^04[0-9a-f]{128}$/;

function fehler(text: string): never {
  throw new QuantenSFehler(text);
}

function ganz(x: unknown): x is number {
  return typeof x === 'number' && Number.isSafeInteger(x);
}

// ------------------------------------------------------------ Rahmen

/** Alles, woraus die Aufträge entstehen (nichts Geheimes; y ist verschlüsselt). */
export interface Rahmen {
  k: string;
  n: number;
  tol: number;
  /** Ausgabezeit, in jedem Auftrag dieselbe */
  zeit: number;
  inhaberin: string;
  inhaberin_schluessel: string;
  stellen: [string, string];
  stellen_schluessel: [string, string];
  /** Schlüssel der Gelosten aus dem Register, in Losreihenfolge */
  schluessel: string[];
  /** y je Abschnitt, an die jeweilige Geloste verschlüsselt */
  basen_verschluesselt: string[];
}

const RAHMEN_FELDER = ['basen_verschluesselt', 'inhaberin', 'inhaberin_schluessel', 'k', 'n', 'schluessel', 'stellen', 'stellen_schluessel', 'tol', 'zeit'];

/**
 * Den Rahmen gegen die eigene, geloste Bestellung prüfen -- dieselben Regeln,
 * nach denen die Präparatorin den Auftrag prüft (auftragPruefen), soweit der
 * Ausgeber sie sehen kann. Wirft bei jeder Abweichung.
 */
export function rahmenPruefen(r: Rahmen, z: AusgeberZustand): void {
  if (!r || typeof r !== 'object' || Array.isArray(r) || Object.keys(r).sort().join(',') !== RAHMEN_FELDER.join(',')) fehler('Rahmen: Felder');
  const los = z.los;
  if (!los || los.length !== z.v) fehler('Rahmen: Bestellung nicht gelost');
  if (los.includes(z.ausgeber)) fehler('Rahmen: der Ausgeber steht im eigenen Los');
  const v = los.length;
  if (r.k !== z.k) fehler('Rahmen: anderes K');
  if (!ganz(r.n) || r.n < 2 || r.n > N_MAX || r.n < v) fehler('Rahmen: n');
  if (!ganz(r.tol) || !toleranzBekannt(r.tol)) fehler('Rahmen: Toleranz unbekannt');
  if (!ganz(r.zeit) || r.zeit <= 0) fehler('Rahmen: Zeit');
  const kn = kNote(r.tol, z.t, v);
  let klein = 0;
  for (let x = 1; x <= v; x++) {
    const a = abschnitt(r.n, v, x);
    if (!a) fehler('Rahmen: Abschnitte');
    klein += Math.floor((a.bis - a.von) / 2);
  }
  if (kn <= 0 || klein < kn) fehler(`Prüfgröße: ${klein} Stellen je Annahmestelle, sicher erst ab ${kn} (Toleranz ${r.tol} %, t=${z.t}, v=${v}) -- größeres n`);
  if (typeof r.inhaberin !== 'string' || !ADRESSE.test(r.inhaberin)) fehler('Rahmen: Inhaberin');
  if (r.inhaberin === z.ausgeber) fehler('die Inhaberin ist der Ausgeber selbst -- das ist keine Trennung der Rollen');
  if (typeof r.inhaberin_schluessel !== 'string' || !PUB.test(r.inhaberin_schluessel)) fehler('Rahmen: Schlüssel der Inhaberin');
  schluesselPruefen(r.inhaberin_schluessel, r.inhaberin);
  if (!Array.isArray(r.stellen) || r.stellen.length !== 2 || !Array.isArray(r.stellen_schluessel) || r.stellen_schluessel.length !== 2) fehler('Rahmen: Annahmestellen');
  for (let b = 0; b < 2; b++) {
    const s = r.stellen[b];
    if (typeof s !== 'string' || !ADRESSE.test(s) || s === r.inhaberin || (b === 1 && s === r.stellen[0])) fehler(`Annahmestelle ${b}`);
    if (typeof r.stellen_schluessel[b] !== 'string' || !PUB.test(r.stellen_schluessel[b])) fehler(`Annahmestelle ${b}: Schlüssel`);
    schluesselPruefen(r.stellen_schluessel[b], s);
  }
  if (!Array.isArray(r.schluessel) || r.schluessel.length !== v) fehler('Rahmen: Schlüssel der Gelosten');
  r.schluessel.forEach((p, j) => {
    if (typeof p !== 'string' || !PUB.test(p)) fehler(`Geloste ${j + 1}: Schlüssel`);
    schluesselPruefen(p, los[j]);
  });
  if (!Array.isArray(r.basen_verschluesselt) || r.basen_verschluesselt.length !== v) fehler(`verschlüsselte Basen: ${v} Abschnitte verlangt`);
  r.basen_verschluesselt.forEach((c, j) => {
    if (typeof c !== 'string' || c.length === 0 || c.length > BASEN_CHIFFRAT_MAX || !HEX.test(c)) fehler(`verschlüsselte Basen, Abschnitt ${j + 1}: Form`);
  });
}

async function rahmenLaden(u: AusgeberUmgebung, z: AusgeberZustand): Promise<Rahmen> {
  const roh = await u.ablage.lesen(RAHMEN);
  if (roh === null) fehler('Rahmen der Aufträge fehlt');
  let r: Rahmen;
  try {
    r = JSON.parse(roh) as Rahmen;
  } catch {
    return fehler('Rahmen der Aufträge unlesbar');
  }
  rahmenPruefen(r, z);
  return r;
}

/** Der Auftrag an die Geloste x, unterschrieben (feste Reihenfolge der Felder). */
export function auftragBauen(schluessel: string, z: AusgeberZustand, r: Rahmen, x: number): AbschnittAuftrag {
  const los = z.los!;
  if (!Number.isInteger(x) || x < 1 || x > los.length) fehler('Nummer');
  if (adresseVon(schluessel) !== z.ausgeber) fehler('Wallet ist nicht die des Ausgebers');
  const q: AbschnittAuftrag = {
    k: r.k, n: r.n, t: z.t, tol: r.tol, x, validatoren: [...los], schluessel: [...r.schluessel], basen: '',
    basen_verschluesselt: r.basen_verschluesselt[x - 1], inhaberin: r.inhaberin, inhaberin_schluessel: r.inhaberin_schluessel,
    stellen: [...r.stellen], stellen_schluessel: [...r.stellen_schluessel], zeit: r.zeit, praeger: z.ausgeber, praeger_sig: '', probe_art: 2,
  };
  q.praeger_sig = unterschreiben(schluessel, auftragNachricht(q));
  return q;
}

// ------------------------------------------------------------ beauftragen, senden

/**
 * Die Gelosten beauftragen: Bestellung der Inhaberin (aus neuWegB) und
 * Toleranz in %. Nur einmal je Bestellung; danach auftraegeSenden für
 * Wiederholungen.
 */
export async function beauftragen(u: AusgeberUmgebung, wallet: WalletSchluessel, best: Bestellung, tol: number): Promise<{ gesendet: number[] }> {
  const z = await zustandLesen(u);
  if (!z) fehler('keine Bestellung');
  if (z.stand !== 'gelost') fehler(z.stand === 'eingereicht' || z.stand === 'bestellt' ? 'noch nicht gelost' : 'schon beauftragt');
  const schluessel = schluesselAus((await wallet.entsperren()).privateKey);
  if (adresseVon(schluessel) !== z.ausgeber) fehler('Wallet ist nicht die des Ausgebers');
  const jetzt = Math.floor(u.jetzt() / 1000);
  if (z.frist === undefined || jetzt > z.frist) fehler('Bestellung verfallen');
  if (!best || typeof best !== 'object' || best.basen !== undefined || !Array.isArray(best.basen_verschluesselt)) fehler('Bestellung der Inhaberin: Basen nur verschlüsselt (Weg B)');
  if (!ganz(best.n) || best.n > N_NEU_MAX) fehler(`Bestellung der Inhaberin: höchstens ${N_NEU_MAX} Stellen`);
  if (!Array.isArray(best.stellen) || best.stellen.length !== 2 || !best.stellen.every((s) => s && typeof s === 'object')) fehler('Bestellung der Inhaberin: Annahmestellen');
  // Register: Weg B aktiv, die Bestellung unverändert gelost, die Schlüssel der Gelosten.
  const roh = await registerHolen(u);
  const reg = registerLesen(roh);
  if (!reg) fehler('Register: Form');
  const b = registerBestellungLesen(roh, z.k);
  if (!b) fehler('Bestellung nicht (mehr) im Register');
  if (b.ausgeber !== z.ausgeber || b.los.join(',') !== z.los!.join(',')) fehler('Register: Bestellung oder Los passt nicht zur eigenen');
  const schl = z.los!.map((konto) => {
    const e = reg.eintraege.filter((x) => x.konto === konto);
    if (e.length !== 1) fehler(`Geloste ${konto} nicht (eindeutig) im Register`);
    return e[0].pub;
  });
  const r: Rahmen = {
    k: z.k,
    n: best.n,
    tol,
    zeit: jetzt,
    inhaberin: typeof best.inhaberin === 'string' ? best.inhaberin.trim().toLowerCase() : '',
    inhaberin_schluessel: typeof best.inhaberin_schluessel === 'string' ? best.inhaberin_schluessel.trim().toLowerCase().replace(/^0x/, '') : '',
    stellen: [String(best.stellen[0].adresse).trim().toLowerCase(), String(best.stellen[1].adresse).trim().toLowerCase()],
    stellen_schluessel: [String(best.stellen[0].schluessel).trim().toLowerCase().replace(/^0x/, ''), String(best.stellen[1].schluessel).trim().toLowerCase().replace(/^0x/, '')],
    schluessel: schl,
    basen_verschluesselt: [...best.basen_verschluesselt],
  };
  rahmenPruefen(r, z);
  // Erst sichern, dann senden: geht das Senden schief, entstehen dieselben Aufträge noch einmal.
  // Reste einer früheren Runde zählen nie als Antwort auf diese.
  await rundeLoeschen(u);
  await u.ablage.schreiben(RAHMEN, JSON.stringify(r), false);
  await zustandSchreiben(u, { ...z, stand: 'beauftragt' });
  return auftraegeSenden(u, wallet);
}

/** Antworten, die schon gesichert sind (x -> Text). */
async function antwortenLaden(u: AusgeberUmgebung, v: number): Promise<(string | null)[]> {
  const out: (string | null)[] = [];
  for (let x = 1; x <= v; x++) out.push(await antwortAblage(u).lesen(ANTWORT + x));
  return out;
}

/**
 * Den Auftrag an jede Geloste senden, deren Antwort noch fehlt (auch noch
 * einmal: derselbe Auftrag, dieselbe Antwort). Gibt die Nummern.
 */
export async function auftraegeSenden(u: AusgeberUmgebung, wallet: WalletSchluessel): Promise<{ gesendet: number[] }> {
  const z = await zustandLesen(u);
  if (!z) fehler('keine Bestellung');
  if (z.stand !== 'beauftragt') fehler(z.stand === 'beantwortet' || z.stand === 'bestaetigt' ? 'alle Antworten sind da' : 'noch nicht beauftragt');
  const r = await rahmenLaden(u, z);
  const schluessel = schluesselAus((await wallet.entsperren()).privateKey);
  if (adresseVon(schluessel) !== z.ausgeber) fehler('Wallet ist nicht die des Ausgebers');
  const jetzt = Math.floor(u.jetzt() / 1000);
  if (z.frist === undefined || jetzt > z.frist) fehler('Bestellung verfallen');
  if (jetzt > r.zeit + AUFTRAG_ALT - SENDEN_RESERVE) fehler('die Aufträge sind zu alt für die Präparatorinnen -- diese Ausgabe neu bestellen');
  const da = await antwortenLaden(u, z.v);
  const signer = { signMessage: async (m: string) => unterschreiben(schluessel, m) };
  const gesendet: number[] = [];
  for (let x = 1; x <= z.v; x++) {
    if (da[x - 1] !== null) continue;
    const q = auftragBauen(schluessel, z, r, x);
    const an = { adresse: z.los![x - 1], pub: r.schluessel[x - 1] };
    for (const brief of einpacken(schluessel, an, 'auftrag', ethers.toUtf8Bytes(JSON.stringify(q)), jetzt, u.zufall)) {
      await ablegen(z.ausgeber, an.adresse, brief, signer, jetzt, u.fetchFn, u.apiBasis);
    }
    gesendet.push(x);
  }
  return { gesendet };
}

// ------------------------------------------------------------ Antworten

const ANTWORT_PFLICHT = ['bis', 'buendel', 'buendel_sig', 'fuer_inhaberin', 'k', 'sig', 'validator', 'von', 'x', 'blaetter'];
const ANTWORT_WAHL = ['basen_hash', 'teile', 'zaehlung'];

/** Die Antwort einer Gelosten aus der Nutzlast, streng (genau diese Felder, Typen, Größen). */
export function antwortLesen(nutzlast: Uint8Array | string, max = ANTWORT_SPEICHER_MAX): Antwort {
  const text = typeof nutzlast === 'string' ? nutzlast : ethers.toUtf8String(nutzlast);
  if (text.length > max) fehler('Antwort zu groß für die Ablage (kleineres n)');
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    return fehler('Antwort: kein JSON');
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) fehler('Antwort: Form');
  const a = o as Record<string, unknown>;
  for (const k of Object.keys(a)) if (!ANTWORT_PFLICHT.includes(k) && !ANTWORT_WAHL.includes(k)) fehler('Antwort: unbekanntes Feld');
  for (const k of ANTWORT_PFLICHT) if (!(k in a)) fehler(`Antwort: ${k} fehlt`);
  for (const k of ['k', 'fuer_inhaberin', 'validator', 'sig']) if (typeof a[k] !== 'string') fehler(`Antwort: ${k}`);
  for (const k of ['x', 'von', 'bis']) if (!ganz(a[k])) fehler(`Antwort: ${k}`);
  for (const k of ['blaetter', 'buendel', 'buendel_sig']) if (!Array.isArray(a[k]) || !(a[k] as unknown[]).every((s) => typeof s === 'string')) fehler(`Antwort: ${k}`);
  if ('basen_hash' in a && typeof a.basen_hash !== 'string') fehler('Antwort: basen_hash');
  if ('teile' in a && (!Array.isArray(a.teile) || !a.teile.every((s) => typeof s === 'string'))) fehler('Antwort: teile');
  if ('zaehlung' in a && (!Array.isArray(a.zaehlung) || !a.zaehlung.every((p) => Array.isArray(p) && p.length === 2 && p.every(ganz)))) fehler('Antwort: zaehlung');
  return a as unknown as Antwort;
}

/**
 * Die Antwort der Gelosten x prüfen wie abschnitteHolen (Weg B: immer
 * verschlüsselte Basen und Stichprobe v2). von = Absender der Hülle.
 */
export function antwortPruefen(ans: Antwort, von: string, z: AusgeberZustand, r: Rahmen): void {
  const x = antwortKernPruefen(ans, von, z.los!, z.k, r.n, r.basen_verschluesselt);
  // Stichprobe v2 (quantenSAntwortV2Pruefen).
  if (!ans.teile || ans.teile.length !== 2 || !ans.teile.every((h) => HEX64.test(h)) || ans.zaehlung?.length !== 2) fehler(`Antwort ${x}: Stichprobe v2 fehlt`);
}

/**
 * Was jede Antwort erfüllen muss, gleich welcher Art: von der Gelosten x (los), zu
 * K und ihrem Abschnitt, mit den Basen ihres Auftrags, mögliche Zählungen (ganze Zahlen), und
 * alles von ihr unterschrieben. Ob Teil-Hashes und Zählungen zur Art passen, prüft
 * der Aufrufer. Gibt x.
 */
export function antwortKernPruefen(ans: Antwort, von: string, los: string[], K: string, n: number, basen: string[]): number {
  const v = los.length;
  const x = ans.x;
  if (!Number.isInteger(x) || x < 1 || x > v) fehler('Antwort: Nummer');
  if (von !== los[x - 1] || ans.validator !== los[x - 1]) fehler(`Antwort ${x}: nicht von der Gelosten ${x}`);
  const a = abschnitt(n, v, x)!;
  if (ans.k !== K || ans.von !== a.von || ans.bis !== a.bis || ans.blaetter.length !== a.bis - a.von) fehler(`Antwort ${x}: K oder Abschnitt passt nicht`);
  if (!ans.blaetter.every((h) => HEX64.test(h))) fehler(`Antwort ${x}: Blatt`);
  if (ans.buendel.length !== v || ans.buendel_sig.length !== v || ans.buendel[x - 1] !== '' || ans.buendel_sig[x - 1] !== '') fehler(`Antwort ${x}: Bündel`);
  for (let e = 0; e < v; e++) {
    if (e === x - 1) continue;
    const c = ans.buendel[e];
    if (c.length === 0 || c.length > BUENDEL_MAX || !HEX.test(c) || !kanonisch(ans.buendel_sig[e])) fehler(`Antwort ${x}: Bündel an ${e + 1}`);
  }
  if (ans.fuer_inhaberin.length === 0 || ans.fuer_inhaberin.length > FUER_INHABERIN_MAX || !HEX.test(ans.fuer_inhaberin)) fehler(`Antwort ${x}: für die Inhaberin`);
  if (ans.basen_hash !== basenHash(basen[x - 1])) fehler(`Antwort ${x}: nicht mit den Basen ihres Auftrags`);
  for (const [tr, fe] of ans.zaehlung ?? []) if (!ganz(tr) || !ganz(fe) || fe < 0 || tr < fe || tr > a.bis - a.von) fehler(`Antwort ${x}: Zählung ${fe}/${tr} unmöglich`);
  const m = antwortNachricht(ans.k, x, ans.von, ans.bis, hashListe(ans.blaetter), ans.fuer_inhaberin, hashListe(ans.buendel), hashListe(ans.buendel_sig), ans.teile ?? null, ans.zaehlung ?? null, ans.basen_hash);
  if (!unterschriftVon(m, ans.sig, los[x - 1])) fehler(`Antwort ${x}: nicht von der Gelosten unterschrieben`);
  return x;
}

/** Wurzel, Bindungen der Stichproben v2 und Zählungen aus allen Antworten. */
export interface Ergebnis {
  wurzel: string;
  proben: [string, string];
  treffer: [number, number];
  fehler: [number, number];
}

/** probenV2 + Wurzel; die ehrliche Vorlage muss an beiden Stellen bestehen. */
export function auswerten(antworten: Antwort[], z: AusgeberZustand, r: Rahmen): Ergebnis {
  if (antworten.length !== z.v) fehler('nicht alle Antworten');
  const blaetter: string[] = [];
  const treffer: [number, number] = [0, 0];
  const fehlerZ: [number, number] = [0, 0];
  antworten.forEach((a, i) => {
    if (a.x !== i + 1) fehler('Antworten: Reihenfolge');
    blaetter.push(...a.blaetter);
    for (let s = 0; s < 2; s++) {
      treffer[s] += a.zaehlung![s][0];
      fehlerZ[s] += a.zaehlung![s][1];
    }
  });
  if (blaetter.length !== r.n) fehler('Antworten: Blätter');
  const wurzel = merkleWurzel(blaetter);
  const proben: [string, string] = [probeHashV2(z.k, 0, antworten.map((a) => a.teile![0])), probeHashV2(z.k, 1, antworten.map((a) => a.teile![1]))];
  for (let s = 0; s < 2; s++) {
    if (!bestuende(treffer[s], fehlerZ[s], r.tol)) {
      fehler(`Annahmestelle ${s}: ${fehlerZ[s]} Fehler bei ${treffer[s]} Treffern -- die ehrliche Vorlage bestünde bei Toleranz ${r.tol} % nicht; abgebrochen, bevor etwas auf die Kette geht`);
    }
  }
  return { wurzel, proben, treffer, fehler: fehlerZ };
}

/**
 * Eine fertige Hülle Art `antwort` aufnehmen (aus der Runde des Briefkastens).
 * Gibt die Nummer und ob damit alle Antworten da sind.
 */
export async function antwortAufnehmen(u: AusgeberUmgebung, m: Nachricht): Promise<{ k: string; x: number; art: 'neu' | 'wiederholt'; ergebnis?: Ergebnis }> {
  if (m.art !== 'antwort') fehler('keine Antwort');
  const z = await zustandLesen(u);
  if (!z) fehler('keine Bestellung');
  if (z.stand !== 'beauftragt' && z.stand !== 'beantwortet' && z.stand !== 'bestaetigt') fehler('keine offenen Aufträge');
  const r = await rahmenLaden(u, z);
  const text = ethers.toUtf8String(m.nutzlast);
  const grenzen = u.dateien ? [ANTWORT_DATEI_MAX, ANTWORTEN_MAX_DATEIEN] : [ANTWORT_SPEICHER_MAX, ANTWORTEN_MAX];
  const ans = antwortLesen(text, grenzen[0]);
  antwortPruefen(ans, m.von, z, r);
  const da = await antwortenLaden(u, z.v);
  const alt = da[ans.x - 1];
  if (alt !== null) {
    if (alt !== text) fehler(`Antwort ${ans.x}: schon eine andere Antwort gesichert`);
    return { k: z.k, x: ans.x, art: 'wiederholt' };
  }
  const summe = da.reduce((s, d) => s + (d?.length ?? 0), 0) + text.length;
  if (summe > grenzen[1]) fehler('Antworten zu groß für die Ablage (kleineres n)');
  await antwortAblage(u).schreiben(ANTWORT + ans.x, text, false);
  da[ans.x - 1] = text;
  if (da.some((d) => d === null)) return { k: z.k, x: ans.x, art: 'neu' };
  // Alle da: noch einmal streng aus der Ablage lesen und auswerten.
  const alle = da.map((d) => {
    const a = antwortLesen(d!, grenzen[0]);
    antwortPruefen(a, z.los![a.x - 1], z, r);
    return a;
  });
  const ergebnis = auswerten(alle, z, r);
  await zustandSchreiben(u, { ...z, stand: 'beantwortet', wurzel: ergebnis.wurzel, proben: ergebnis.proben });
  return { k: z.k, x: ans.x, art: 'neu', ergebnis };
}

/** Welche Gelosten noch nicht geantwortet haben (Nummern) und, wenn alle da sind, Wurzel und Proben. */
export async function antwortenStand(u: AusgeberUmgebung): Promise<{ fehlen: number[]; wurzel?: string; proben?: [string, string] }> {
  const z = await zustandLesen(u);
  if (!z) fehler('keine Bestellung');
  if (z.stand !== 'beauftragt' && z.stand !== 'beantwortet' && z.stand !== 'bestaetigt' && z.stand !== 'ausgegeben') fehler('noch nicht beauftragt');
  const da = await antwortenLaden(u, z.v);
  const fehlen = da.flatMap((d, i) => (d === null ? [i + 1] : []));
  return z.stand === 'beauftragt' ? { fehlen } : { fehlen, wurzel: z.wurzel, proben: z.proben };
}

// ------------------------------------------------------------ Bestätigungen (B4b-4c-2d)

/** Alle gesicherten Antworten, streng gelesen und noch einmal geprüft (in Losreihenfolge). */
async function alleAntworten(u: AusgeberUmgebung, z: AusgeberZustand, r: Rahmen): Promise<Antwort[]> {
  const da = await antwortenLaden(u, z.v);
  return da.map((d, i) => {
    if (d === null) fehler(`Antwort ${i + 1} fehlt`);
    const a = antwortLesen(d, u.dateien ? ANTWORT_DATEI_MAX : ANTWORT_SPEICHER_MAX);
    if (a.x !== i + 1) fehler(`Antwort ${i + 1}: Nummer`);
    antwortPruefen(a, z.los![i], z, r);
    return a;
  });
}

/** Die Bestätigungs-Anfrage an die Geloste x (feste Reihenfolge der Felder, wie bestaetigenAnfrageLesen sie verlangt). */
export function bestaetigenAnfrageBauen(schluessel: string, z: AusgeberZustand, r: Rahmen, antworten: Antwort[], x: number): BestaetigenAnfrage {
  const los = z.los!;
  if (!Number.isInteger(x) || x < 1 || x > los.length) fehler('Nummer');
  if (adresseVon(schluessel) !== z.ausgeber) fehler('Wallet ist nicht die des Ausgebers');
  if (!z.wurzel || !z.proben) fehler('noch keine Wurzel');
  const buendel = antworten.map((a) => a.buendel[x - 1]);
  const buendelSig = antworten.map((a) => a.buendel_sig[x - 1]);
  const q: BestaetigenAnfrage = {
    art: 's', blaetter: antworten.flatMap((a) => a.blaetter), buendel, buendel_sig: buendelSig, k: z.k, n: r.n, praeger: z.ausgeber, praeger_sig: '',
    proben: [...z.proben], t: z.t, tol: r.tol, validatoren: [...los], wurzel: z.wurzel, x, zeit: r.zeit,
  };
  q.praeger_sig = unterschreiben(schluessel, sAuftragNachricht(q.praeger, q.k, q.n, q.t, q.tol, q.x, q.wurzel, q.validatoren, q.proben, q.zeit, hashListe(q.buendel)));
  return q;
}

/** Bestätigungen, die schon gesichert sind (x -> Unterschrift). */
async function bestaetigungenLaden(u: AusgeberUmgebung, v: number): Promise<(string | null)[]> {
  const out: (string | null)[] = [];
  for (let x = 1; x <= v; x++) out.push(await u.ablage.lesen(BESTAETIGUNG + x));
  return out;
}

/**
 * Die Bestätigungs-Anfragen an jede Geloste senden, deren Bestätigung noch
 * fehlt (auch noch einmal: dieselbe Anfrage, dieselbe Bestätigung). Gibt die Nummern.
 */
export async function bestaetigungenAnfordern(u: AusgeberUmgebung, wallet: WalletSchluessel): Promise<{ gesendet: number[] }> {
  const z = await zustandLesen(u);
  if (!z) fehler('keine Bestellung');
  if (z.stand !== 'beantwortet') fehler(z.stand === 'bestaetigt' ? 'alle Bestätigungen sind da' : 'noch nicht alle Antworten da');
  const r = await rahmenLaden(u, z);
  const schluessel = schluesselAus((await wallet.entsperren()).privateKey);
  if (adresseVon(schluessel) !== z.ausgeber) fehler('Wallet ist nicht die des Ausgebers');
  const jetzt = Math.floor(u.jetzt() / 1000);
  if (z.frist === undefined || jetzt > z.frist) fehler('Bestellung verfallen');
  if (jetzt > r.zeit + AUFTRAG_ALT - SENDEN_RESERVE) fehler('die Ausgabezeit ist zu alt für die Kette -- diese Ausgabe neu bestellen');
  const antworten = await alleAntworten(u, z, r);
  // Wurzel und Proben aus den Antworten noch einmal: sie müssen die gespeicherten sein.
  const e = auswerten(antworten, z, r);
  if (e.wurzel !== z.wurzel || e.proben.join() !== z.proben!.join()) fehler('Zustand: Wurzel oder Proben passen nicht zu den Antworten');
  const da = await bestaetigungenLaden(u, z.v);
  const signer = { signMessage: async (m: string) => unterschreiben(schluessel, m) };
  const gesendet: number[] = [];
  for (let x = 1; x <= z.v; x++) {
    if (da[x - 1] !== null) continue;
    const q = bestaetigenAnfrageBauen(schluessel, z, r, antworten, x);
    const an = { adresse: z.los![x - 1], pub: r.schluessel[x - 1] };
    for (const brief of einpacken(schluessel, an, 'bestaetigung', ethers.toUtf8Bytes(JSON.stringify(q)), jetzt, u.zufall)) {
      await ablegen(z.ausgeber, an.adresse, brief, signer, jetzt, u.fetchFn, u.apiBasis);
    }
    gesendet.push(x);
  }
  return { gesendet };
}

/** Ist die Nutzlast einer Hülle `bestaetigung` eine Bestätigung (Antwort einer Gelosten) statt einer Anfrage? Genau die Felder k, sig, x. */
export function istBestaetigung(nutzlast: Uint8Array): boolean {
  if (nutzlast.length > 1024) return false;
  try {
    const o = JSON.parse(ethers.toUtf8String(nutzlast)) as unknown;
    return !!o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).sort().join(',') === 'k,sig,x';
  } catch {
    return false;
  }
}

/**
 * Eine fertige Hülle `bestaetigung` mit {k, x, sig} aufnehmen (aus der Runde):
 * von der Gelosten x, ihre Unterschrift über genau diese Ausgabe.
 */
export async function bestaetigungAufnehmen(u: AusgeberUmgebung, m: Nachricht): Promise<{ k: string; x: number; art: 'neu' | 'wiederholt'; fertig: boolean }> {
  if (m.art !== 'bestaetigung' || !istBestaetigung(m.nutzlast)) fehler('keine Bestätigung');
  const b = JSON.parse(ethers.toUtf8String(m.nutzlast)) as { k: unknown; x: unknown; sig: unknown };
  const z = await zustandLesen(u);
  if (!z) fehler('keine Bestellung');
  if (z.stand !== 'beantwortet' && z.stand !== 'bestaetigt') fehler('keine offenen Bestätigungen');
  const r = await rahmenLaden(u, z);
  const los = z.los!;
  const x = b.x;
  if (b.k !== z.k || typeof x !== 'number' || !Number.isInteger(x) || x < 1 || x > los.length || typeof b.sig !== 'string') fehler('Bestätigung: K oder Nummer');
  if (m.von !== los[x - 1]) fehler(`Bestätigung ${x}: nicht von der Gelosten ${x}`);
  const nachricht = sBestaetigungNachricht(z.k, z.wurzel!, r.n, z.t, los, x, z.proben!, r.zeit, r.tol);
  if (!unterschriftVon(nachricht, b.sig, los[x - 1])) fehler(`Bestätigung ${x}: nicht von der Gelosten über diese Ausgabe unterschrieben`);
  const da = await bestaetigungenLaden(u, z.v);
  const alt = da[x - 1];
  if (alt !== null) {
    if (alt !== b.sig) fehler(`Bestätigung ${x}: schon eine andere gesichert`);
    return { k: z.k, x, art: 'wiederholt', fertig: z.stand === 'bestaetigt' };
  }
  await u.ablage.schreiben(BESTAETIGUNG + x, b.sig, false);
  da[x - 1] = b.sig;
  if (da.some((d) => d === null)) return { k: z.k, x, art: 'neu', fertig: false };
  // Alle da: jede noch einmal aus der Ablage gegen die Ausgabe prüfen.
  da.forEach((sig, i) => {
    if (!unterschriftVon(sBestaetigungNachricht(z.k, z.wurzel!, r.n, z.t, los, i + 1, z.proben!, r.zeit, r.tol), sig!, los[i])) fehler(`Bestätigung ${i + 1} in der Ablage passt nicht`);
  });
  await zustandSchreiben(u, { ...z, stand: 'bestaetigt' });
  return { k: z.k, x, art: 'neu', fertig: true };
}

/** Die Bestätigungen in Losreihenfolge (erst ab `bestaetigt` vollständig); fehlende als Nummern. */
export async function bestaetigungenStand(u: AusgeberUmgebung): Promise<{ fehlen: number[]; bestaetigungen?: string[] }> {
  const z = await zustandLesen(u);
  if (!z) fehler('keine Bestellung');
  if (z.stand !== 'beantwortet' && z.stand !== 'bestaetigt' && z.stand !== 'ausgegeben') fehler('noch nicht alle Antworten da');
  const da = await bestaetigungenLaden(u, z.v);
  const fehlen = da.flatMap((d, i) => (d === null ? [i + 1] : []));
  return z.stand === 'beantwortet' ? { fehlen } : { fehlen, bestaetigungen: da as string[] };
}

// ------------------------------------------------------------ Ausgabe gegen das Los (B4b-4c-2e)

const DOM_S_AUSGABE = 'aequitas-quanten-s-ausgabe-v1';
const NOTE_MAX = 1024 * 1024;

/** quantenWSAusgabeNachrichtArt: was die Wallet des Ausgebers über die S-Ausgabe unterschreibt (probe_art 2). */
export function sAusgabeNachricht(
  wallet: string, K: string, n: number, t: number, wurzel: string, validatoren: string[], proben: string[], stellen: string[],
  inhaber: string, deckung: number, zeit: number, tol: number, probeArt: number,
): string {
  let m = `${DOM_S_AUSGABE}|chain:${CHAIN_ID}|${wallet.toLowerCase()}|${K}|${n}|${t}|${wurzel}|${validatoren.join(',')}|${proben.join(',')}|${stellen.join(',')}|${inhaber.toLowerCase()}|${deckung}|${zeit}|${tol}`;
  if (probeArt !== 0) m += `|probe:${probeArt}`;
  return m;
}

/** Die Angaben der Ausgabe (QuantenWAngaben, feste Reihenfolge der Felder). */
export function ausgabeAngabenBauen(schluessel: string, z: AusgeberZustand, r: Rahmen, bestaetigungen: string[]): Record<string, unknown> {
  if (adresseVon(schluessel) !== z.ausgeber) fehler('Wallet ist nicht die des Ausgebers');
  if (!z.wurzel || !z.proben || bestaetigungen.length !== z.v) fehler('Ausgabe: Wurzel, Proben oder Bestätigungen fehlen');
  const los = z.los!;
  const sig = unterschreiben(schluessel, sAusgabeNachricht(z.ausgeber, z.k, r.n, z.t, z.wurzel, los, z.proben, r.stellen, r.inhaberin, z.deckung, r.zeit, r.tol, 2));
  return {
    k: z.k, n: r.n, t: z.t, wurzel: z.wurzel, validatoren: [...los], bestaetigungen: [...bestaetigungen], deckung: z.deckung, tol: r.tol,
    inhaber: r.inhaberin, annahme: [...r.stellen], proben: [...z.proben], probe_art: 2, wallet_sig: sig,
  };
}

/** Der Token K bei einem Knoten (null = nicht auf der Kette); streng genug für den Vergleich. */
async function tokenAufKette(u: AusgeberUmgebung, K: string): Promise<Record<string, unknown> | null> {
  const r = await anfrage(u, `${u.apiBasis}/quanten-w/note?k=${K}`, { headers: { Accept: 'application/json' } }, NOTE_MAX);
  if (r.status === 404) return null;
  if (r.status !== 200) fehler(`Token: HTTP ${r.status}`);
  let o: unknown;
  try {
    o = JSON.parse(r.text);
  } catch {
    return fehler('Token: kein JSON');
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) fehler('Token: Form');
  return o as Record<string, unknown>;
}

/** Ist der Token auf der Kette genau diese Ausgabe? (sonst wirft es: K ist fremd belegt; auch fuer quantenSDienstAusgabe.ts) */
export function tokenIstDieseAusgabe(o: Record<string, unknown>, z: AusgeberZustand, r: Rahmen): boolean {
  const proben = o.proben;
  const stellen = o.stellen;
  const gleich = o.k === z.k && o.art === 's' && o.wurzel === z.wurzel && o.probe_art === 2 &&
    Array.isArray(proben) && proben.join(',') === z.proben!.join(',') &&
    o.n === r.n && o.t === z.t && o.v === z.v && o.tol === r.tol && o.inhaber === r.inhaberin &&
    Array.isArray(stellen) && stellen.join(',') === r.stellen.join(',');
  if (!gleich) fehler('K steht schon auf der Kette, aber nicht mit dieser Ausgabe');
  return true;
}

/**
 * Die Ausgabe gegen das Los einreichen (ab `bestaetigt`). Gibt `ausgegeben`,
 * sobald der Knoten den Token zeigt, sonst `eingereicht` (später noch einmal
 * aufrufen: dann wird nur nachgesehen, nicht doppelt eingereicht).
 */
export async function ausgeben(u: AusgeberUmgebung, wallet: WalletSchluessel): Promise<{ stand: 'ausgegeben' | 'eingereicht' }> {
  const z = await zustandLesen(u);
  if (!z) fehler('keine Bestellung');
  if (z.stand === 'ausgegeben') return { stand: 'ausgegeben' };
  if (z.stand !== 'bestaetigt') fehler('noch nicht alle Bestätigungen da');
  const r = await rahmenLaden(u, z);
  const schluessel = schluesselAus((await wallet.entsperren()).privateKey);
  if (adresseVon(schluessel) !== z.ausgeber) fehler('Wallet ist nicht die des Ausgebers');
  // Schon auf der Kette (früherer Versuch, Netz abgebrochen)? Dann nur festhalten.
  const vorher = await tokenAufKette(u, z.k);
  if (vorher && tokenIstDieseAusgabe(vorher, z, r)) {
    await zustandSchreiben(u, { ...z, stand: 'ausgegeben' });
    return { stand: 'ausgegeben' };
  }
  const jetzt = Math.floor(u.jetzt() / 1000);
  if (z.frist === undefined || jetzt > z.frist) fehler('Bestellung verfallen');
  if (jetzt > r.zeit + AUFTRAG_ALT - SENDEN_RESERVE) fehler('die Ausgabezeit ist zu alt für die Kette -- diese Ausgabe neu bestellen');
  // Register: gelost, Los und Deckung unverändert.
  const b = registerBestellungLesen(await registerHolen(u), z.k);
  if (!b) fehler('Bestellung nicht (mehr) im Register');
  if (b.ausgeber !== z.ausgeber || b.t !== z.t || b.deckung !== z.deckung || b.los.join(',') !== z.los!.join(',')) fehler('Register: Bestellung passt nicht zur Ausgabe (Ausgeber, t, Deckung oder Los)');
  // Jede Bestätigung noch einmal gegen genau diese Ausgabe (wie quantenSAusgabeGegenLos).
  const best = await bestaetigungenLaden(u, z.v);
  best.forEach((sig, i) => {
    if (sig === null || !unterschriftVon(sBestaetigungNachricht(z.k, z.wurzel!, r.n, z.t, z.los!, i + 1, z.proben!, r.zeit, r.tol), sig, z.los![i])) {
      fehler(`Bestätigung ${i + 1} fehlt oder passt nicht`);
    }
  });
  const q = ausgabeAngabenBauen(schluessel, z, r, best as string[]);
  await einreichen(u, 's_ausgeben', z.ausgeber, r.zeit, q);
  const nach = await tokenAufKette(u, z.k);
  if (nach && tokenIstDieseAusgabe(nach, z, r)) {
    await zustandSchreiben(u, { ...z, stand: 'ausgegeben' });
    return { stand: 'ausgegeben' };
  }
  return { stand: 'eingereicht' };
}

// ------------------------------------------------------------ Paket an die Inhaberin (B4b-4c-2f)

/** Ein Abschnitt für Inhaberin und Annahmestelle: die Antwort ohne Bündel (quantenSPaketAbschnittAus). */
export function paketAbschnittAus(a: Antwort): PaketAbschnitt {
  return {
    x: a.x, von: a.von, bis: a.bis, blaetter: a.blaetter, fuer_inhaberin: a.fuer_inhaberin, buendel_hash: hashListe(a.buendel),
    buendel_sig_hash: hashListe(a.buendel_sig), teile: a.teile ?? null, zaehlung: a.zaehlung ?? null, sig: a.sig,
    ...(a.basen_hash !== undefined ? { basen_hash: a.basen_hash } : {}),
  };
}

/** Das Paket an die Inhaberin, nachdem der Token auf der Kette steht. Gibt die Zahl der Briefe. */
export async function paketSenden(u: AusgeberUmgebung, wallet: WalletSchluessel): Promise<{ briefe: number }> {
  const z = await zustandLesen(u);
  if (!z) fehler('keine Bestellung');
  if (z.stand !== 'ausgegeben') fehler('erst ausgeben');
  const r = await rahmenLaden(u, z);
  const schluessel = schluesselAus((await wallet.entsperren()).privateKey);
  if (adresseVon(schluessel) !== z.ausgeber) fehler('Wallet ist nicht die des Ausgebers');
  const antworten = await alleAntworten(u, z, r);
  const paket = { k: z.k, validatoren: [...z.los!], abschnitte: antworten.map(paketAbschnittAus) };
  const jetzt = Math.floor(u.jetzt() / 1000);
  const signer = { signMessage: async (m: string) => unterschreiben(schluessel, m) };
  // An die Inhaberin und an beide Annahmestellen (B4b-4c-2f-2c): fehlt später eine
  // Geloste, nimmt die Stelle deren Blätter aus diesem Paket (geprüft an der Wurzel).
  const nutzlast = ethers.toUtf8Bytes(JSON.stringify(paket));
  const an = [
    { adresse: r.inhaberin, pub: r.inhaberin_schluessel },
    { adresse: r.stellen[0], pub: r.stellen_schluessel[0] },
    { adresse: r.stellen[1], pub: r.stellen_schluessel[1] },
  ];
  let zahl = 0;
  for (const e of an) {
    for (const brief of einpacken(schluessel, e, 'paket', nutzlast, jetzt, u.zufall)) {
      await ablegen(z.ausgeber, e.adresse, brief, signer, jetzt, u.fetchFn, u.apiBasis);
      zahl++;
    }
  }
  return { briefe: zahl };
}

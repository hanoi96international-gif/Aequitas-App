// Quantengeld QK3: einen Token fuer Zahlungen (probe_art 3) ausgeben, reine
// Bausteine ohne Netz und ohne Speicher (aequitas forschung/quantengeld/
// UMSTELLUNG.md 3.4; x/humanity/keeper/quanten_s_zahlung.go,
// quanten_s_abschnitt_dienst.go).
//
// Anders als bei den bisherigen Token (quantenSAusgeberRunde.ts):
//  - Inhaberin ist der Ausgeber selbst, es gibt keine Annahmestellen und keine
//    geheimen Stichproben.
//  - K kommt aus der Wallet und einem Zufall (zahlungK).
//  - Auftrag, Bestaetigung und Ausgabe nennen die Art ("|probe:3"), die
//    Bestaetigung auch den Ausgeber.
//  - Eine Ausgabe gilt nur eine Stunde ab r.zeit.
//
// zahlAuswerten sagt vor der Ausgabe, ob die Messung nach den Zaehlungen der
// Validatoren bestuende. Bis dahin ist nichts gebunden. Zaehlt einer falsch, faellt
// das hier nicht auf: Die Zahlung faellt spaeter durch, und der Wert kommt erst am Ende
// der Laufzeit zurueck.
import { adresseVon, BASEN_CHIFFRAT_MAX, bestuende, fuerInhaberinOeffnen, hashListe, kNote, merkleWurzel, mitArt, pubVon, QuantenSFehler, unterschreiben, unterschriftVon, V_MAX, type QuantenSArt } from './quantenS';
import { DECKUNG_MIN } from './quantenSAusgeber';
import { antwortKernPruefen, sAusgabeNachricht } from './quantenSAusgeberRunde';
import { auftragNachricht, type AbschnittAuftrag } from './quantenSPraepAuftrag';
import { sAuftragNachricht, sBestaetigungNachricht, schluesselPruefen, type Antwort, type BestaetigenAnfrage } from './quantenSPraeparieren';
import { ZAHLUNG_N_MAX, zahlungK } from './quantenSVorlage';

/** quantenSProbeKeine: die Art dieser Token. */
export const PROBE_KEINE = 3;
/** So steht "keine Stichproben" in der Bestaetigung: zweimal 32 Nullbytes. */
const OHNE_PROBEN: [string, string] = ['0'.repeat(64), '0'.repeat(64)];
/** quantenWTMax */
const T_MAX = 16;
const HEX = /^(?:[0-9a-f]{2})+$/;
const HEX64 = /^[0-9a-f]{64}$/;
const ADRESSE = /^0x[0-9a-f]{40}$/;
const PUB = /^04[0-9a-f]{128}$/;

function fehler(text: string, art: QuantenSArt): never {
  throw new QuantenSFehler(text, art);
}

/** Alles, was eine Ausgabe festlegt, bevor der erste Auftrag hinausgeht. */
export interface ZahlRahmen {
  k: string;
  /** Daraus und aus der Wallet kommt k; die Ausgabe nennt ihn (32 Bytes hex). */
  kZufall: string;
  /** Wallet des Ausgebers, zugleich Inhaberin. */
  ausgeber: string;
  n: number;
  t: number;
  tol: number;
  /** Unix-Sekunden, unterschrieben; die Ausgabe gilt eine Stunde ab hier. */
  zeit: number;
  /** Mikro-AEQ */
  deckung: number;
  validatoren: string[];
  /** Oeffentliche Schluessel der Validatoren, gleiche Reihenfolge. */
  schluessel: string[];
  /** y je Abschnitt, an seinen Validator verschluesselt. */
  basen: string[];
}

/** quantenSZahlungGroesse: das kleinste n fuer t von v Validatoren; 0 = geht nicht. */
export function zahlGroesse(tol: number, t: number, v: number): number {
  if (!Number.isInteger(t) || !Number.isInteger(v) || t > T_MAX || v > V_MAX) return 0;
  const k = kNote(tol, t, v); // 0 auch bei t < 1 oder t > v
  return k > 0 && k <= ZAHLUNG_N_MAX ? Math.max(k, v) : 0;
}

/** Was Dienst und Kette abweisen wuerden, faellt hier auf, bevor eine Messung verbraucht ist. */
export function zahlRahmenPruefen(r: ZahlRahmen): void {
  const v = Array.isArray(r.validatoren) ? r.validatoren.length : 0;
  if (r.k !== zahlungK(r.ausgeber, r.kZufall)) fehler('Ausgabe: K kommt nicht aus Wallet und Zufall', 'pruefung');
  const klein = zahlGroesse(r.tol, r.t, v);
  if (klein === 0 || !Number.isInteger(r.n) || r.n < klein || r.n > ZAHLUNG_N_MAX) fehler('Ausgabe: Zahl der Stellen', 'pruefung');
  if (!Number.isSafeInteger(r.zeit) || r.zeit <= 0) fehler('Ausgabe: Zeit', 'pruefung');
  if (!Number.isSafeInteger(r.deckung) || r.deckung < DECKUNG_MIN) fehler('Ausgabe: Betrag', 'eingabe');
  if (new Set(r.validatoren).size !== v || r.validatoren.includes(r.ausgeber)) fehler('Ausgabe: Validatoren', 'pruefung');
  if (!Array.isArray(r.schluessel) || r.schluessel.length !== v || !Array.isArray(r.basen) || r.basen.length !== v) fehler('Ausgabe: Schluessel oder Basen', 'pruefung');
  r.validatoren.forEach((a, j) => {
    // Genau so, wie der Knoten sie verlangt: schluesselPruefen naehme auch andere Schreibweisen.
    if (typeof a !== 'string' || !ADRESSE.test(a) || typeof r.schluessel[j] !== 'string' || !PUB.test(r.schluessel[j])) fehler(`Ausgabe: Adresse oder Schluessel von Validator ${j + 1}`, 'pruefung');
    mitArt('pruefung', () => schluesselPruefen(r.schluessel[j], a));
    const c = r.basen[j];
    if (typeof c !== 'string' || c.length > BASEN_CHIFFRAT_MAX || !HEX.test(c)) fehler(`Ausgabe: Basen fuer Validator ${j + 1}`, 'pruefung');
  });
}

function schluesselDes(r: ZahlRahmen, schluessel: string): void {
  if (adresseVon(schluessel) !== r.ausgeber) fehler('Ausgabe: der Schluessel gehoert nicht zum Ausgeber', 'geraet');
}

function nummer(r: ZahlRahmen, x: number): void {
  if (!Number.isInteger(x) || x < 1 || x > r.validatoren.length) fehler('Ausgabe: Nummer des Validators', 'pruefung');
}

/** Der Auftrag an Validator x (POST .../validator/abschnitt). */
export function zahlAuftragBauen(schluessel: string, r: ZahlRahmen, x: number): AbschnittAuftrag & { k_zufall: string } {
  zahlRahmenPruefen(r);
  schluesselDes(r, schluessel);
  nummer(r, x);
  const q: AbschnittAuftrag & { k_zufall: string } = {
    k: r.k, n: r.n, t: r.t, tol: r.tol, x, validatoren: [...r.validatoren], schluessel: [...r.schluessel], basen: '', basen_verschluesselt: r.basen[x - 1],
    inhaberin: r.ausgeber, inhaberin_schluessel: pubVon(schluessel), stellen: [], stellen_schluessel: [], zeit: r.zeit, praeger: r.ausgeber, praeger_sig: '',
    probe_art: PROBE_KEINE, k_zufall: r.kZufall,
  };
  q.praeger_sig = unterschreiben(schluessel, auftragNachricht(q));
  return q;
}

/** Die Antwort des Validators x: seine Unterschrift, sein Abschnitt, eine Zaehlung und keine Stichprobe. */
export function zahlAntwortPruefen(ans: Antwort, r: ZahlRahmen, x: number): void {
  nummer(r, x);
  mitArt('antwort', () => antwortKernPruefen(ans, r.validatoren[x - 1], r.validatoren, r.k, r.n, r.basen));
  if (ans.teile !== undefined || ans.zaehlung?.length !== 1) fehler(`Antwort ${x}: genau eine Zaehlung und keine Stichprobe verlangt`, 'antwort');
}

export interface ZahlErgebnis {
  wurzel: string;
  /** Ergebnisse der Inhaberin an allen Stellen, '0'/'1'. */
  x: string;
  treffer: number;
  fehler: number;
}

/**
 * Wurzel und Ergebnisse aus allen Antworten. Wirft (Art `pruefung`), wenn die
 * Messung nach den Zaehlungen der Validatoren nicht bestuende: Dann nicht ausgeben,
 * sondern neu messen lassen.
 */
export function zahlAuswerten(schluessel: string, antworten: Antwort[], r: ZahlRahmen): ZahlErgebnis {
  schluesselDes(r, schluessel);
  if (antworten.length !== r.validatoren.length) fehler('Ausgabe: nicht alle Antworten', 'pruefung');
  let treffer = 0;
  let falsch = 0;
  let x = '';
  antworten.forEach((a, i) => {
    zahlAntwortPruefen(a, r, i + 1);
    treffer += a.zaehlung![0][0];
    falsch += a.zaehlung![0][1];
    x += fuerInhaberinOeffnen(schluessel, a.fuer_inhaberin, r.k, a.von, a.bis);
  });
  if (!bestuende(treffer, falsch, r.tol)) fehler(`Messung zu schlecht: ${falsch} Fehler bei ${treffer} Treffern, erlaubt sind ${r.tol} %`, 'pruefung');
  return { wurzel: merkleWurzel(antworten.flatMap((a) => a.blaetter)), x, treffer, fehler: falsch };
}

/** Die Anfrage an Validator x, diese Ausgabe zu bestaetigen (POST .../validator/bestaetigen). */
export function zahlBestaetigenAnfrage(schluessel: string, r: ZahlRahmen, antworten: Antwort[], wurzel: string, x: number): BestaetigenAnfrage {
  schluesselDes(r, schluessel);
  nummer(r, x);
  if (!HEX64.test(wurzel) || antworten.length !== r.validatoren.length) fehler('Ausgabe: Wurzel oder Antworten', 'pruefung');
  const q: BestaetigenAnfrage = {
    art: 's', blaetter: antworten.flatMap((a) => a.blaetter), buendel: antworten.map((a) => a.buendel[x - 1]), buendel_sig: antworten.map((a) => a.buendel_sig[x - 1]),
    k: r.k, n: r.n, praeger: r.ausgeber, praeger_sig: '', proben: [], t: r.t, tol: r.tol, validatoren: [...r.validatoren], wurzel, x, zeit: r.zeit,
  };
  q.praeger_sig = unterschreiben(schluessel, sAuftragNachricht(q.praeger, q.k, q.n, q.t, q.tol, x, wurzel, q.validatoren, q.proben, q.zeit, hashListe(q.buendel)));
  return q;
}

/** quantenWSBestaetigungNachrichtArt: was Validator x ueber diese Ausgabe unterschreibt. */
export function zahlBestaetigungNachricht(r: ZahlRahmen, wurzel: string, x: number): string {
  return `${sBestaetigungNachricht(r.k, wurzel, r.n, r.t, r.validatoren, x, OHNE_PROBEN, r.zeit, r.tol)}|probe:${PROBE_KEINE}|${r.ausgeber}`;
}

export function zahlBestaetigungGueltig(r: ZahlRahmen, wurzel: string, x: number, sig: unknown): sig is string {
  nummer(r, x);
  return typeof sig === 'string' && unterschriftVon(zahlBestaetigungNachricht(r, wurzel, x), sig, r.validatoren[x - 1]);
}

/**
 * Die Angaben fuer quanten_w_s_ausgeben (zeit der Transaktion = r.zeit), nur mit allen
 * gueltigen Bestaetigungen. Ob die Messung bestuende, prueft vorher der Aufrufer (zahlAuswerten).
 */
export function zahlAusgabeAngaben(schluessel: string, r: ZahlRahmen, wurzel: string, bestaetigungen: string[]): Record<string, unknown> {
  zahlRahmenPruefen(r);
  schluesselDes(r, schluessel);
  if (bestaetigungen.length !== r.validatoren.length || !bestaetigungen.every((s, i) => zahlBestaetigungGueltig(r, wurzel, i + 1, s))) fehler('Ausgabe: eine Bestaetigung fehlt oder gilt nicht', 'pruefung');
  const sig = unterschreiben(schluessel, sAusgabeNachricht(r.ausgeber, r.k, r.n, r.t, wurzel, r.validatoren, [], [], r.ausgeber, r.deckung, r.zeit, r.tol, PROBE_KEINE));
  return {
    k: r.k, k_zufall: r.kZufall, n: r.n, t: r.t, wurzel, validatoren: [...r.validatoren], bestaetigungen: [...bestaetigungen], deckung: r.deckung, tol: r.tol,
    inhaber: r.ausgeber, probe_art: PROBE_KEINE, wallet_sig: sig,
  };
}

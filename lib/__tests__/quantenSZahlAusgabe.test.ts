// QK3: Ausgabe eines Tokens fuer Zahlungen durch die App, gegen den Pruefvektor des
// Knotens (aequitas x/humanity/keeper/testdata/quanten_s_zahlung_ausgabe_vektor.json).
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));

import { ethers } from 'ethers';
import vektor from './vektoren/quanten_s_zahlung_ausgabe_vektor.json';
import { abschnitt, adresseVon, antwortNachricht, basenHash, hashListe, merkleWurzel, pubVon, QuantenSFehler, unterschreiben } from '../quantenS';
import { sAusgabeNachricht } from '../quantenSAusgeberRunde';
import { auftragNachricht } from '../quantenSPraepAuftrag';
import { fuerInhaberin, type Antwort } from '../quantenSPraeparieren';
import {
  zahlAntwortPruefen,
  zahlAuftragBauen,
  zahlAusgabeAngaben,
  zahlAuswerten,
  zahlBestaetigenAnfrage,
  zahlBestaetigungGueltig,
  zahlBestaetigungNachricht,
  zahlGroesse,
  zahlRahmenPruefen,
  type ZahlRahmen,
} from '../quantenSZahlAusgabe';
import { zahlungK } from '../quantenSVorlage';

const SCHL = vektor.ausgeber_schluessel_nur_test;
const VAL = vektor.validatoren_schluessel_nur_test;
const FREMD = '77'.repeat(32);
const A = vektor.auftrag;
const W = vektor.ausgabe.wurzel;
const R: ZahlRahmen = {
  k: A.k, kZufall: A.k_zufall, ausgeber: adresseVon(SCHL), n: A.n, t: A.t, tol: A.tol, zeit: A.zeit, deckung: vektor.ausgabe.deckung,
  validatoren: A.validatoren, schluessel: A.schluessel, basen: vektor.basen,
};
const artVon = (f: () => unknown): string | undefined => {
  try {
    f();
  } catch (e) {
    if (e instanceof QuantenSFehler) return e.art;
    throw e;
  }
  return 'kein Fehler';
};
const zufall = (n: number): Uint8Array => new Uint8Array(n).fill(7);
const h32 = (s: string): string => ethers.id(s).slice(2);
/** Ergebnisse der Inhaberin im Abschnitt x: jede dritte Stelle 1. */
const xAn = (i: number): number => (i % 3 === 0 ? 1 : 0);

function unterschrieben(schl: string, a: Omit<Antwort, 'validator' | 'sig'>): Antwort {
  const m = antwortNachricht(a.k, a.x, a.von, a.bis, hashListe(a.blaetter), a.fuer_inhaberin, hashListe(a.buendel), hashListe(a.buendel_sig), a.teile ?? null, a.zaehlung ?? null, a.basen_hash);
  return { ...a, validator: adresseVon(schl), sig: unterschreiben(schl, m) };
}
/** Antwort des Validators x mit der Zaehlung [treffer, fehler]; `anders` aendert sie vor der Unterschrift. */
function antwort(x: number, zaehlung: [number, number] = [220, 2], anders: Partial<Antwort> = {}): Antwort {
  const { von, bis } = abschnitt(R.n, VAL.length, x)!;
  const stellen = Array.from({ length: bis - von }, (_, i) => von + i);
  return unterschrieben(VAL[x - 1], {
    k: R.k, x, von, bis, blaetter: stellen.map((i) => h32(`blatt ${i}`)),
    fuer_inhaberin: fuerInhaberin({ adresse: R.ausgeber, pub: pubVon(SCHL) }, R.k, von, bis, stellen.map(xAn), zufall),
    buendel: VAL.map((_, e) => (e === x - 1 ? '' : `04${x}${e + 1}`)), buendel_sig: VAL.map((_, e) => (e === x - 1 ? '' : unterschreiben(VAL[x - 1], `b${e}`))),
    zaehlung: [zaehlung], basen_hash: basenHash(R.basen[x - 1]), ...anders,
  });
}
const ALLE = VAL.map((_, i) => antwort(i + 1));

describe('wie der Knoten', () => {
  test('Auftrag Byte fuer Byte, mit Unterschrift', () => {
    const q = zahlAuftragBauen(SCHL, R, A.x);
    expect(q).toEqual(A);
    expect(auftragNachricht(q)).toBe(vektor.auftrag_nachricht);
  });
  test('was der Validator ueber seine Antwort unterschreibt: genau eine Zaehlung, keine Stichprobe', () => {
    const { von, bis } = abschnitt(R.n, VAL.length, A.x)!;
    const m = antwortNachricht(R.k, A.x, von, bis, vektor.blaetter_hash, vektor.fuer_inhaberin, vektor.buendel_hash, vektor.buendel_sig_hash, null, vektor.zaehlung as [number, number][], basenHash(A.basen_verschluesselt));
    expect(m).toBe(vektor.antwort_nachricht);
  });
  test('Auftrag zur Bestaetigung', () => {
    const b = vektor.bestaetigen;
    const antworten = ALLE.map((a, i) => ({ ...a, buendel: VAL.map((_, e) => (e === b.x - 1 ? b.buendel[i] : '')), buendel_sig: VAL.map((_, e) => (e === b.x - 1 ? b.buendel_sig[i] : '')) }));
    const { blaetter, proben, ...q } = zahlBestaetigenAnfrage(SCHL, R, antworten, W, b.x);
    const { blaetter: _b, anteile: _a, ...soll } = b;
    expect(q).toEqual(soll);
    expect(blaetter).toHaveLength(R.n);
    expect(proben).toEqual([]);
  });
  test('Bestaetigungen und Ausgabe', () => {
    VAL.forEach((_, i) => {
      expect(zahlBestaetigungNachricht(R, W, i + 1)).toBe(vektor.bestaetigung_nachrichten[i]);
      expect(zahlBestaetigungGueltig(R, W, i + 1, vektor.ausgabe.bestaetigungen[i])).toBe(true);
    });
    expect(zahlAusgabeAngaben(SCHL, R, W, vektor.ausgabe.bestaetigungen)).toEqual(vektor.ausgabe);
    expect(sAusgabeNachricht(R.ausgeber, R.k, R.n, R.t, W, R.validatoren, [], [], R.ausgeber, R.deckung, R.zeit, R.tol, 3)).toBe(vektor.ausgabe_nachricht);
  });
});

test('Groesse: das kleinste erlaubte n, sonst 0', () => {
  expect([zahlGroesse(2, 3, 4), zahlGroesse(2, 2, 3), zahlGroesse(2, 1, 1)]).toEqual([1760, 1168, 552]);
  // Die Zahl der Stellen je Note waere groesser als erlaubt, unbekannt, oder t und v passen nicht.
  for (const [tol, t, v] of [[4, 3, 4], [7, 2, 3], [2, 4, 3], [2, 0, 3], [2, 1, 0], [2, 3, 65], [2, 1.5, 3], [2, 1, 2.5], [2, 17, 64]]) expect(zahlGroesse(tol, t, v)).toBe(0);
  expect(zahlGroesse(2, 16, 64)).toBeGreaterThan(0);
});

describe('Rahmen: was die Kette abwiese, geht nicht hinaus', () => {
  const gross = (a: string) => '0x' + a.slice(2).toUpperCase();
  const faelle: [string, Partial<ZahlRahmen>][] = [
    ['fremdes K', { k: 'c2'.repeat(32) }],
    ['K aus fremder Wallet', { k: zahlungK(adresseVon(FREMD), R.kZufall) }],
    ['anderer Zufall', { kZufall: '5b'.repeat(32) }],
    ['zu wenige Stellen', { n: R.n - 1 }],
    ['zu viele Stellen', { n: R.n + 1 }],
    ['gebrochene Zahl', { t: 1, n: 1000.5 }],
    ['Toleranz', { tol: 4 }],
    ['Zeit 0', { zeit: 0 }],
    ['Zeit gebrochen', { zeit: R.zeit + 0.5 }],
    ['doppelter Validator', { validatoren: [R.validatoren[0], ...R.validatoren.slice(0, 3)], schluessel: [R.schluessel[0], ...R.schluessel.slice(0, 3)] }],
    ['Ausgeber als Validator', { validatoren: [R.ausgeber, ...R.validatoren.slice(1)], schluessel: [pubVon(SCHL), ...R.schluessel.slice(1)] }],
    ['Validator doppelt, anders geschrieben', { validatoren: [R.validatoren[0], gross(R.validatoren[0]), ...R.validatoren.slice(2)], schluessel: [R.schluessel[0], R.schluessel[0], ...R.schluessel.slice(2)] }],
    ['Ausgeber als Validator, anders geschrieben', { validatoren: [gross(R.ausgeber), ...R.validatoren.slice(1)], schluessel: [pubVon(SCHL), ...R.schluessel.slice(1)] }],
    ['Adresse gross', { validatoren: [gross(R.validatoren[0]), ...R.validatoren.slice(1)] }],
    ['Schluessel gross', { schluessel: [R.schluessel[0].toUpperCase(), ...R.schluessel.slice(1)] }],
    ['Schluessel mit 0x', { schluessel: ['0x' + R.schluessel[0], ...R.schluessel.slice(1)] }],
    ['Schluessel fehlt', { schluessel: R.schluessel.slice(1) }],
    ['Basen fehlen', { basen: R.basen.slice(1) }],
    ['ein Schluessel zu viel', { schluessel: [...R.schluessel, R.schluessel[0]] }],
    ['eine Basis zu viel', { basen: [...R.basen, R.basen[0]] }],
    ['Basen leer', { basen: ['', ...R.basen.slice(1)] }],
    ['Basen mit halbem Byte', { basen: [R.basen[0] + '0', ...R.basen.slice(1)] }],
    ['Basen kein Hex', { basen: ['04zz', ...R.basen.slice(1)] }],
    ['Basen zu gross', { basen: ['04'.repeat(70000), ...R.basen.slice(1)] }],
  ];
  test.each(faelle)('%s', (_, anders) => {
    expect(artVon(() => zahlRahmenPruefen({ ...R, ...anders }))).toBe('pruefung');
    expect(artVon(() => zahlAuftragBauen(SCHL, { ...R, ...anders }, 1))).toBe('pruefung');
  });
  test('fremder Schluessel eines Validators', () => {
    expect(artVon(() => zahlRahmenPruefen({ ...R, schluessel: [R.schluessel[1], R.schluessel[0], ...R.schluessel.slice(2)] }))).toBe('pruefung');
  });
  test('Betrag zu klein', () => {
    expect(artVon(() => zahlRahmenPruefen({ ...R, deckung: 1 }))).toBe('eingabe');
    expect(artVon(() => zahlRahmenPruefen({ ...R, deckung: 999_999 }))).toBe('eingabe');
    expect(artVon(() => zahlRahmenPruefen({ ...R, deckung: 1_000_000 }))).toBe('kein Fehler');
    expect(artVon(() => zahlRahmenPruefen({ ...R, deckung: R.deckung + 0.5 }))).toBe('eingabe');
  });
  test('Rahmen selbst geht', () => expect(artVon(() => zahlRahmenPruefen(R))).toBe('kein Fehler'));
  test('nur mit der Wallet des Ausgebers, nur an einen der Validatoren', () => {
    expect(artVon(() => zahlAuftragBauen(FREMD, R, 1))).toBe('geraet');
    expect(artVon(() => zahlBestaetigenAnfrage(FREMD, R, ALLE, W, 1))).toBe('geraet');
    expect(artVon(() => zahlAuswerten(FREMD, ALLE, R))).toBe('geraet');
    expect(artVon(() => zahlAusgabeAngaben(FREMD, R, W, vektor.ausgabe.bestaetigungen))).toBe('geraet');
    for (const x of [0, 5, 1.5]) expect(artVon(() => zahlAuftragBauen(SCHL, R, x))).toBe('pruefung');
  });
});

describe('Antworten', () => {
  test('Gutfall: Wurzel, Ergebnisse und Summe der Zaehlungen', () => {
    const e = zahlAuswerten(SCHL, ALLE, R);
    expect(e.wurzel).toBe(merkleWurzel(Array.from({ length: R.n }, (_, i) => h32(`blatt ${i}`))));
    expect(e.x).toBe(Array.from({ length: R.n }, (_, i) => xAn(i)).join(''));
    expect([e.treffer, e.fehler]).toEqual([880, 8]);
  });
  test('schlecht gemessen: nicht ausgeben', () => {
    // 2 % von 880 sind 17,6: 17 Fehler gehen noch, 18 nicht mehr.
    const mit = (f: number) => [antwort(1, [220, f]), ...[2, 3, 4].map((x) => antwort(x, [220, 0]))];
    expect(zahlAuswerten(SCHL, mit(17), R).fehler).toBe(17);
    expect(artVon(() => zahlAuswerten(SCHL, mit(18), R))).toBe('pruefung');
    expect(artVon(() => zahlAuswerten(SCHL, VAL.map((_, i) => antwort(i + 1, [0, 0])), R))).toBe('pruefung');
  });
  test('eine Antwort fehlt oder steht am falschen Platz', () => {
    expect(artVon(() => zahlAuswerten(SCHL, ALLE.slice(0, 3), R))).toBe('pruefung');
    expect(artVon(() => zahlAuswerten(SCHL, [ALLE[1], ALLE[0], ALLE[2], ALLE[3]], R))).toBe('antwort');
  });
  const schlecht: [string, () => Antwort][] = [
    ['ohne Zaehlung', () => antwort(2, [1, 0], { zaehlung: undefined })],
    ['leere Zaehlung', () => antwort(2, [1, 0], { zaehlung: [] })],
    ['zwei Zaehlungen', () => antwort(2, [1, 0], { zaehlung: [[220, 0], [220, 0]] })],
    ['mit Stichprobe', () => antwort(2, [220, 0], { teile: ['ab'.repeat(32), 'cd'.repeat(32)] })],
    ['mit leerer Stichprobe', () => antwort(2, [220, 0], { teile: [] })],
    ['mehr Fehler als Treffer', () => antwort(2, [3, 4])],
    ['mehr Treffer als Stellen', () => antwort(2, [441, 0])],
    ['weniger als null Fehler', () => antwort(2, [220, -1])],
    ['Zaehlung als Text', () => antwort(2, ['220', 100] as unknown as [number, number])],
    ['Zaehlung gebrochen', () => antwort(2, [220, 0.5])],
    ['Fehler ohne Zahl', () => antwort(2, [220, undefined as unknown as number])],
    ['anderer Name des Validators', () => ({ ...antwort(2), validator: R.validatoren[0] })],
    ['Blatt gross geschrieben', () => antwort(2, [220, 0], { blaetter: antwort(2).blaetter.map((b, i) => (i ? b : b.toUpperCase())) })],
    ['ein Blatt zu wenig', () => antwort(2, [220, 0], { blaetter: antwort(2).blaetter.slice(1) })],
    ['Zaehlung nach der Unterschrift geaendert', () => ({ ...antwort(2, [220, 9]), zaehlung: [[220, 0]] })],
    ['anderes K', () => antwort(2, [220, 0], { k: 'c2'.repeat(32) })],
    ['andere Basen', () => antwort(2, [220, 0], { basen_hash: basenHash('04ff') })],
    ['Fremder unterschreibt', () => { const { validator: _v, sig: _s, ...a } = antwort(2); return { ...unterschrieben(FREMD, a), validator: R.validatoren[1] }; }],
  ];
  test.each(schlecht)('%s', (_, a) => {
    expect(artVon(() => zahlAntwortPruefen(a(), R, 2))).toBe('antwort');
    expect(artVon(() => zahlAuswerten(SCHL, [ALLE[0], a(), ALLE[2], ALLE[3]], R))).toBe('antwort');
  });
  test('Ergebnisse eines anderen Abschnitts oder nicht fuer diese Wallet', () => {
    const { von, bis } = abschnitt(R.n, VAL.length, 2)!;
    const fremd = fuerInhaberin({ adresse: adresseVon(FREMD), pub: pubVon(FREMD) }, R.k, von, bis, new Array(bis - von).fill(1), zufall);
    for (const fi of [ALLE[0].fuer_inhaberin, fremd]) {
      expect(artVon(() => zahlAuswerten(SCHL, [ALLE[0], antwort(2, [220, 0], { fuer_inhaberin: fi }), ALLE[2], ALLE[3]], R))).toBe('pruefung');
    }
  });
  test('gut am eigenen Platz, nicht an einem anderen', () => {
    expect(artVon(() => zahlAntwortPruefen(ALLE[1], R, 2))).toBe('kein Fehler');
    expect(artVon(() => zahlAntwortPruefen(ALLE[1], R, 3))).toBe('antwort');
  });
});

describe('Bestaetigung und Ausgabe', () => {
  const B = vektor.ausgabe.bestaetigungen;
  test('nur die eigene Unterschrift, nur zu dieser Ausgabe', () => {
    for (const s of [B[1], '', undefined, 5, '0x' + '00'.repeat(65)]) expect(zahlBestaetigungGueltig(R, W, 1, s)).toBe(false);
    expect(zahlBestaetigungGueltig(R, 'e8'.repeat(32), 1, B[0])).toBe(false);
    expect(zahlBestaetigungGueltig({ ...R, zeit: R.zeit + 1 }, W, 1, B[0])).toBe(false);
    expect(zahlBestaetigungGueltig({ ...R, ausgeber: adresseVon(FREMD) }, W, 1, B[0])).toBe(false);
  });
  test('keine Ausgabe ohne alle gueltigen Bestaetigungen', () => {
    for (const b of [B.slice(0, 3), [...B, B[0]], [B[1], B[0], B[2], B[3]], [B[0], B[1], B[2], '']]) expect(artVon(() => zahlAusgabeAngaben(SCHL, R, W, b))).toBe('pruefung');
    // Betrag und Zufall stehen nicht in den Bestaetigungen: die prueft der Rahmen.
    expect(artVon(() => zahlAusgabeAngaben(SCHL, { ...R, deckung: 1 }, W, B))).toBe('eingabe');
    expect(artVon(() => zahlAusgabeAngaben(SCHL, { ...R, kZufall: '5b'.repeat(32) }, W, B))).toBe('pruefung');
    for (const w of ['', W.toUpperCase(), W + '00']) expect(artVon(() => zahlAusgabeAngaben(SCHL, R, w, B))).toBe('pruefung');
  });
  test('Auftrag zur Bestaetigung nur mit Wurzel und allen Antworten', () => {
    expect(artVon(() => zahlBestaetigenAnfrage(SCHL, R, ALLE, 'zz', 1))).toBe('pruefung');
    expect(artVon(() => zahlBestaetigenAnfrage(SCHL, R, ALLE.slice(1), W, 1))).toBe('pruefung');
    expect(artVon(() => zahlBestaetigenAnfrage(SCHL, R, ALLE, W, 5))).toBe('pruefung');
  });
});

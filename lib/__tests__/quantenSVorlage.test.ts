// QK3: Vorlage, Bindung, Offenlegung und K eines Tokens fuer Zahlungen, gegen den
// Pruefvektor des Knotens (aequitas x/humanity/keeper/testdata/quanten_s_zahlung_vektor.json).
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));

import systemAdressen from './vektoren/quanten_s_system_adressen.json';
import vektor from './vektoren/quanten_s_zahlung_vektor.json';
import { adresseVon, merkleWurzel, QuantenSFehler, unterschriftVon } from '../quantenS';
import { pruefsumme } from '../quantenSStelle';
import {
  messungUrteil,
  offenlegungKoerper,
  vorlageBinden,
  vorlageNachricht,
  vorlagePruefen,
  vorlegenAngaben,
  ZAHLUNG_N_MAX,
  zahlungK,
  zahlungStandLesen,
  type Offenlegung,
  type ZahlVorlage,
} from '../quantenSVorlage';

const SCHLUESSEL = '0x' + '11'.repeat(32);
const VALIDATOR = '0x' + 'ab'.repeat(20);
const teile = (f: (typeof vektor.faelle)[number]): [ZahlVorlage, Offenlegung] => [
  { k: f.K, an: f.an, betrag: f.betrag, wechsel: f.wechsel, beginn: f.beginn },
  { y: f.y, x: f.x, salz: f.salz },
];
const [V, O] = teile(vektor.faelle[0]);
const F = vektor.faelle[0];
const artVon = (f: () => unknown): string | undefined => {
  try {
    f();
  } catch (e) {
    if (e instanceof QuantenSFehler) return e.art;
    throw e;
  }
  return 'kein Fehler';
};
const kipp = (s: string, i: number): string => s.slice(0, i) + (s[i] === '0' ? '1' : '0') + s.slice(i + 1);

describe('Pruefvektor des Knotens', () => {
  test.each(vektor.faelle.map((f, i) => [i, f] as const))('Fall %i: K, Bindung, Nachricht und Urteil', (_i, f) => {
    const [v, o] = teile(f);
    expect(zahlungK(f.wallet, f.zufall)).toBe(f.K);
    expect(vorlageBinden(v, o)).toBe(f.bindung);
    expect(vorlageNachricht(v, f.bindung)).toBe(f.nachricht);
    expect(messungUrteil(f.K, f.wurzel, vektor.tol, o, f.werte)).toBe(f.besteht ? 'bestanden' : 'durchgefallen');
  });
  test('beide Urteile kommen vor', () => {
    expect(vektor.faelle.map((f) => f.besteht).sort()).toEqual([false, true]);
  });
});

describe('K', () => {
  test('haengt an Wallet und Zufall', () => {
    expect(zahlungK(F.an, F.zufall)).not.toBe(F.K);
    expect(zahlungK(F.wallet, F.salz)).not.toBe(F.K);
  });
  test('nur in fester Form', () => {
    expect(artVon(() => zahlungK(F.wallet.toUpperCase(), F.zufall))).toBe('eingabe');
    expect(artVon(() => zahlungK(F.wallet, F.zufall.slice(2)))).toBe('geraet');
    expect(artVon(() => zahlungK(F.wallet, ''))).toBe('geraet');
  });
});

describe('Vorlage', () => {
  test('jede Angabe steckt in der Bindung', () => {
    const andere: [Partial<ZahlVorlage>, Partial<Offenlegung>][] = [
      [{ k: vektor.faelle[1].K }, {}],
      [{ an: F.wechsel }, {}],
      [{ betrag: V.betrag + 1 }, {}],
      [{ wechsel: F.an }, {}],
      [{ beginn: V.beginn + 1 }, {}],
      [{}, { y: kipp(O.y, 0) }],
      [{}, { x: kipp(O.x, O.x.length - 1) }],
      [{}, { salz: vektor.faelle[1].salz }],
    ];
    const alle = andere.map(([v, o]) => vorlageBinden({ ...V, ...v }, { ...O, ...o }));
    expect(new Set([...alle, F.bindung]).size).toBe(andere.length + 1);
  });

  test('Angaben fuer die Kette: unterschrieben von der Inhaberin, ohne y, x und Salz', () => {
    const a = vorlegenAngaben(SCHLUESSEL, adresseVon(SCHLUESSEL), O.y.length, V, O);
    expect(Object.keys(a).sort()).toEqual(['an', 'betrag', 'bindung', 'k', 'wallet_sig', 'wechsel']);
    expect(a.bindung).toBe(F.bindung);
    expect(unterschriftVon(F.nachricht, a.wallet_sig, adresseVon(SCHLUESSEL))).toBe(true);
    for (const geheim of [O.y, O.x, O.salz]) expect(JSON.stringify(a)).not.toContain(geheim);
  });

  test('fremder Schluessel wird nicht benutzt', () => {
    expect(artVon(() => vorlegenAngaben(SCHLUESSEL, F.wallet, O.y.length, V, O))).toBe('geraet');
  });

  const system = '0x' + '0'.repeat(38) + '01';
  test.each<[string, Partial<ZahlVorlage>, string]>([
    ['K eines anderen Tokens', { k: 'ab'.repeat(32) }, 'pruefung'],
    ['K zu kurz', { k: V.k.slice(0, 62) }, 'pruefung'],
    ['Empfaenger in Grossbuchstaben', { an: '0x' + V.an.slice(2).toUpperCase() }, 'eingabe'],
    ['Empfaenger mit Trenner', { an: V.an + '|1' }, 'eingabe'],
    ['Empfaenger des Systems', { an: system }, 'eingabe'],
    ['Wechselgeld ans System', { wechsel: system }, 'eingabe'],
    ['Wechselgeld fehlt', { wechsel: '' }, 'eingabe'],
    ['Betrag 0', { betrag: 0 }, 'eingabe'],
    ['Betrag negativ', { betrag: -1 }, 'eingabe'],
    ['Betrag mit Nachkommastellen', { betrag: 1.5 }, 'eingabe'],
    ['Betrag ueber der genauen Grenze', { betrag: 2 ** 53 }, 'eingabe'],
    ['Beginn 0', { beginn: 0 }, 'eingabe'],
    ['Beginn in Bruchteilen', { beginn: 1.5 }, 'eingabe'],
  ])('%s: wird nicht unterschrieben', (_n, v, art) => {
    expect(artVon(() => vorlegenAngaben(SCHLUESSEL, adresseVon(SCHLUESSEL), O.y.length, { ...V, ...v }, O))).toBe(art);
  });

  // Aus istSystemAdresse des Knotens erzeugt: Toepfe des Protokolls und V7-Vertrag.
  test.each(systemAdressen)('an die Systemadresse %s zahlt niemand, auch kein Wechselgeld', (a) => {
    expect(artVon(() => vorlagePruefen({ ...V, an: a }))).toBe('eingabe');
    expect(artVon(() => vorlagePruefen({ ...V, wechsel: a }))).toBe('eingabe');
  });

  test('y und x mit anderer Laenge als der Token: nichts wird unterschrieben', () => {
    for (const n of [O.y.length - 1, O.y.length + 1]) expect(artVon(() => vorlegenAngaben(SCHLUESSEL, adresseVon(SCHLUESSEL), n, V, O))).toBe('geraet');
  });

  test.each<[string, Partial<Offenlegung>]>([
    ['y leer', { y: '', x: '' }],
    ['x kuerzer als y', { x: O.x.slice(1) }],
    ['andere Zeichen', { y: '2' + O.y.slice(1) }],
    ['zu viele Stellen', { y: '0'.repeat(1761), x: '0'.repeat(1761) }],
    ['Salz fehlt', { salz: '' }],
    ['Salz mit Trenner', { salz: O.salz.slice(0, 63) + '|' }],
  ])('Offenlegung, %s: keine Bindung', (_n, o) => {
    expect(artVon(() => vorlageBinden(V, { ...O, ...o }))).toBe('geraet');
  });

  test('der groesste Token geht', () => {
    expect(ZAHLUNG_N_MAX).toBe(1760);
    const lang = '01'.repeat(880);
    expect(vorlageBinden(V, { ...O, y: lang, x: lang })).toMatch(/^[0-9a-f]{64}$/);
  });

  test('Nachricht nur mit einer Bindung in fester Form', () => {
    expect(artVon(() => vorlageNachricht(V, F.bindung + '|'))).toBe('pruefung');
  });
});

describe('Offenlegung', () => {
  test('nur zur eigenen Vorlage auf der Kette', () => {
    expect(JSON.parse(offenlegungKoerper(V, O, F.bindung))).toEqual({ k: F.K, y: F.y, x: F.x, salz: F.salz });
    expect(artVon(() => offenlegungKoerper(V, O, vektor.faelle[1].bindung))).toBe('pruefung');
    expect(artVon(() => offenlegungKoerper({ ...V, betrag: V.betrag + 1 }, O, F.bindung))).toBe('pruefung');
    expect(artVon(() => offenlegungKoerper(V, O, ''))).toBe('pruefung');
  });
});

describe('Stand bei einem Validator', () => {
  const gut = { k: F.K, validator: VALIDATOR, vorlage: F.bindung, endgueltig: true, offengelegt: false, durchgefallen: false };
  test('wird gelesen; Unbekanntes faellt weg', () => {
    expect(zahlungStandLesen({ ...gut, mehr: 1 }, F.K, VALIDATOR)).toEqual({ validator: VALIDATOR, vorlage: F.bindung, endgueltig: true, offengelegt: false, durchgefallen: false });
  });
  test.each<[string, unknown]>([
    ['nichts', null],
    ['Text', 'x'],
    ['Liste', [gut]],
    ['anderer Token', { ...gut, k: vektor.faelle[1].K }],
    ['anderer Validator', { ...gut, validator: F.an }],
    ['Vorlage leer', { ...gut, vorlage: '' }],
    ['Vorlage keine Pruefsumme', { ...gut, vorlage: F.bindung + '0' }],
    ['endgueltig als Text', { ...gut, endgueltig: 'true' }],
    ['offengelegt fehlt', { ...gut, offengelegt: undefined }],
    ['durchgefallen als Zahl', { ...gut, durchgefallen: 1 }],
  ])('%s: abgewiesen', (_n, roh) => {
    expect(artVon(() => zahlungStandLesen(roh, F.K, VALIDATOR))).toBe('antwort');
  });
});

describe('Messung nachrechnen', () => {
  const urteil = (o: Partial<Offenlegung>, werte = F.werte, wurzel = F.wurzel): string => messungUrteil(F.K, wurzel, vektor.tol, { ...O, ...o }, werte);
  test('falsches x faellt durch, falsche Werte sagen nichts ueber die Messung', () => {
    expect(urteil({ x: O.x.replace(/[01]/g, (c) => (c === '0' ? '1' : '0')) })).toBe('durchgefallen');
    const ziffer = F.werte[F.werte.length - 1] === '0' ? '1' : '0';
    expect(urteil({}, F.werte.slice(0, -1) + ziffer)).toBe('wurzel');
    expect(urteil({}, F.werte, vektor.faelle[1].wurzel)).toBe('wurzel');
    expect(urteil({}, F.werte.slice(32))).toBe('wurzel');
    expect(urteil({}, F.werte + '00')).toBe('wurzel');
    expect(urteil({}, 'x' + F.werte.slice(1))).toBe('wurzel');
    expect(urteil({}, 'f' + F.werte.slice(1))).toBe('wurzel');
  });
  test('ein Wert ueber 126 Bit zaehlt nicht, auch wenn die Wurzel dazu passt', () => {
    const mitErstem = (w: bigint): string => {
      const alle = F.werte.match(/.{32}/g)!.map((h, i) => (i === 0 ? w : BigInt('0x' + h)));
      return urteil({}, alle.map((v) => v.toString(16).padStart(32, '0')).join(''), merkleWurzel(alle.map((v, i) => pruefsumme(F.K, i, v))));
    };
    const erster = BigInt('0x' + F.werte.slice(0, 32)) & 3n; // Basis und Bit bleiben gleich
    expect(mitErstem((1n << 126n) - 4n + erster)).toBe('bestanden');
    expect(mitErstem((1n << 126n) + erster)).toBe('wurzel');
  });
  test('unbekannte Toleranz oder Wurzel ohne Form: kein Urteil', () => {
    expect(artVon(() => messungUrteil(F.K, F.wurzel, 7, O, F.werte))).toBe('pruefung');
    expect(artVon(() => messungUrteil(F.K, '', vektor.tol, O, F.werte))).toBe('pruefung');
  });
});

// QA3a (lib/quantenSDienstAusgabe.ts): Die App gibt einen Token ueber den
// Dienst der Validatoren aus. Ende zu Ende gegen einen nachgebauten Dienst, der
// prueft wie der Knoten (Unterschriften, Basen oeffnen, derselbe Auftrag bringt
// dieselben Werte, ein anderer zu demselben K wird abgewiesen), und eine
// nachgebaute Kette. Dazu: Abbruch an jeder Anfrage und an jedem
// Schreibvorgang, und die Angriffe (geaenderte Ablage, falsche Antworten).
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));

import { ethers } from 'ethers';
import { QuantenSFehler, abschnitt, adresseVon, kNote, pubVon, unterschreiben } from '../quantenS';
import { WalletGesperrt, automatikStarten } from '../quantenSAutomatik';
import { ANTWORTEN_MAX } from '../quantenSAusgeberRunde';
import { NICHT_MEHR, AusgabeGescheitert, AusgabeVerloren, TokenAufKette, V_DIENST_MAX, abbrechen, abbrechenAb, ausgabeLesen, ausgabeRunde, ausgabeSchritt, beginnen, groesseFuer, vormerkNachricht } from '../quantenSDienstAusgabe';
import { AUSGABE_ANKER, abholen, chiffrateSichern, neu, vergessen, zustandAnzeigen, zustandLesen, zustandSchreiben, type Stelle, type ValidatorAngabe } from '../quantenSInhaberin';
import { AUFTRAG_ALT } from '../quantenSPraepAuftrag';
import { AUSGEBER, BEDARF, DECKUNG, JETZT, STELLEN, VAL, stelle, welt, type Welt } from './hilfe/dienstWelt';

/** Schritte bis fertig; ein Fehler zaehlt wie ein Neustart der App (hoechstens drei). */
async function durch(w: Welt): Promise<number> {
  let fehler = 0;
  for (let i = 0; i < 40; i++) {
    try {
      if (!(await ausgabeLesen(w.u))) {
        if ((await zustandAnzeigen(w.u))?.k) return fehler;
        await beginnen(w.u, w.w, w.f);
      }
      if ((await ausgabeSchritt(w.u, w.w)).weiter === 'fertig') return fehler;
    } catch (e) {
      if (++fehler > 3) throw e;
    }
  }
  throw new Error('kein Ende');
}

async function bis(w: Welt, stand: string): Promise<void> {
  if (!(await ausgabeLesen(w.u))) await beginnen(w.u, w.w, w.f);
  for (let i = 0; i < 10 && (await ausgabeLesen(w.u))!.stand !== stand; i++) await ausgabeSchritt(w.u, w.w);
  expect((await ausgabeLesen(w.u))!.stand).toBe(stand);
}

/** Genau ein Token auf der Kette, genau wie freigegeben, und im Geraet abgeholt; nichts von der Ausgabe bleibt liegen. */
async function genauEiner(w: Welt): Promise<void> {
  expect(w.ausgaben).toHaveLength(1);
  const { wallet, quanten_w: q } = w.ausgaben[0];
  expect([wallet, q.deckung, q.annahme]).toEqual([adresseVon(AUSGEBER), DECKUNG, STELLEN.map((s) => s.adresse)]);
  expect(w.messungen).toBe(w.f.validatoren.length);
  const i = await zustandLesen(w.u);
  expect(i?.k).toBe(q.k);
  expect(i?.x).toMatch(/^[0-9a-f]+$/);
  expect(await ausgabeLesen(w.u)).toBeNull();
  expect([...w.u.ablage.daten.keys(), ...w.u.speicher.daten.keys()].filter((k) => k.includes('.ausgabe.'))).toEqual([]);
}

/** Es ist nichts gebunden, und nach dem Abbrechen geht eine neue Ausgabe. */
async function nichtsGebunden(w: Welt): Promise<void> {
  expect(w.ausgaben).toHaveLength(0);
  await abbrechen(w.u);
  expect(await ausgabeLesen(w.u)).toBeNull();
  expect(await zustandAnzeigen(w.u)).toBeNull();
}

const art = async (p: Promise<unknown>): Promise<string | undefined> => p.then(() => 'kein Fehler', (e) => (e instanceof QuantenSFehler ? e.art : `fremd: ${e}`));

describe('Ablauf', () => {
  test('Ein Validator: wartet auf die Messung, dann laeuft alles von allein durch', async () => {
    const w = welt();
    w.gemessen = false;
    await beginnen(w.u, w.w, w.f);
    const meldungen: string[] = [];
    const runde = ausgabeRunde(w.u, w.w, (e) => meldungen.push(`${e.stand}:${e.weiter}`));
    expect(await runde()).toBe('weiter');
    expect(await runde()).toBe('weiter');
    expect(meldungen).toEqual(['vormerken:sofort', 'vormerken:warten', 'vormerken:warten']);
    expect(w.messungen).toBe(0);
    w.gemessen = true;
    expect(await runde()).toBe('fertig');
    expect(meldungen.slice(3)).toEqual(['beauftragt:sofort', 'beantwortet:sofort', 'ausgegeben:sofort', 'fertig:fertig']);
    await genauEiner(w);
  });

  test('Drei Validatoren, zwei davon noetig', async () => {
    const w = welt(3);
    expect(await durch(w)).toBe(0);
    await genauEiner(w);
    expect(w.ausgaben[0].quanten_w).toMatchObject({ n: 2340, t: 2, tol: 2 });
  });

  test('Vormerkung: Nachricht und Unterschrift wie im Knoten (quantenSVormerkNachricht, dort erzeugt)', () => {
    const m = vormerkNachricht(adresseVon(AUSGEBER), 1104, 1, ['0x3066639af1653325100c1074a9696612dbdc42dc'], '0a0b0c', '0x' + '11'.repeat(20), 1800000000);
    expect(m).toBe('aequitas-quanten-s-vormerkung-v1|chain:1926|0x0d8e461687b7d06f86ec348e0c270b0f279855f0|1104|1|0x3066639af1653325100c1074a9696612dbdc42dc|' +
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855|1800000000|basen:f13ce41c44f9234dea9cab3f0d64ebcb3b110f9b35ade36918ea76cfe108ea5f|inhaberin:0x1111111111111111111111111111111111111111');
    expect(unterschreiben(AUSGEBER, m)).toBe('0x8a154b4523ecca1f6fac1eff3cab6cdadf5670a9d802ce2c7c247d635b48ea3e3a8eec8ebbcfbc64f54d4008cf0afcae830ba57023d8b7f86476c701ac49f8b31c');
  });

  test('Groesse: wie im Hauptnetz bei einem Validator, sonst reicht jede Annahmestelle an die Pruefgroesse', () => {
    expect([2, 3, 4].map((tol) => groesseFuer(tol, 1, 1))).toEqual([1104, 1344, 1680]);
    for (let v = 1; v <= 16; v++) {
      for (let t = 1; t <= v; t++) {
        const n = groesseFuer(2, t, v);
        // Bis zur Mehrheit passt ein Token immer unter die Grenze der Kette (N_NEU_MAX).
        if (t <= Math.floor(v / 2) + 1) {
          expect([v, t, n > 0 && n <= 3540]).toEqual([v, t, true]);
        }
        if (n === 0) continue;
        let klein = 0;
        for (let x = 1; x <= v; x++) {
          const a = abschnitt(n, v, x)!;
          klein += Math.floor((a.bis - a.von) / 2);
        }
        expect(klein).toBeGreaterThanOrEqual(kNote(2, t, v));
      }
    }
    expect([groesseFuer(7, 1, 1), groesseFuer(2, 2, 1), groesseFuer(2, 0, 1), groesseFuer(2, 1, 0)]).toEqual([0, 0, 0, 0]);
    // Bei 3 % und t = v = 2 waeren es 5.760 Stellen: Die Kette gibt hoechstens 4.096 aus.
    expect([groesseFuer(4, 3, 7), groesseFuer(3, 2, 2)]).toEqual([3920, 0]);
  });
});

describe('Abbruch und Wiederholung', () => {
  const ANFRAGEN = 13;
  test('ohne Stoerung sind es genau so viele Anfragen (sonst prueft die Reihe unten zu wenig)', async () => {
    const w = welt();
    await durch(w);
    expect(w.anfragen).toHaveLength(ANFRAGEN);
  });

  test.each(['davor', 'danach'] as const)('Netz bricht %s ab, an jeder Anfrage: am Ende genau ein Token', async (wo) => {
    for (let nr = 1; nr <= ANFRAGEN; nr++) {
      const w = welt();
      w.stoeren = (i) => (i === nr ? wo : null);
      expect(await durch(w)).toBe(1);
      await genauEiner(w);
    }
  });

  test('Die App endet an jedem Schreibvorgang: am Ende genau ein Token', async () => {
    const zahl = welt();
    await durch(zahl);
    expect(zahl.schreibzahl).toBeGreaterThan(12);
    for (let nr = 1; nr <= zahl.schreibzahl; nr++) {
      const w = welt();
      w.schreibfehler = nr;
      expect([nr, await durch(w)]).toEqual([nr, 1]);
      await genauEiner(w);
    }
  });

  test('Die App endet an jedem Loeschen: am Ende genau ein Token, und Reste raeumt die naechste Ausgabe weg', async () => {
    const zahl = welt();
    await durch(zahl);
    expect(zahl.loeschzahl).toBeGreaterThan(15);
    // Die Loeschungen je Platz sind gleichartig; jede dritte und die letzten drei genuegen.
    const letzte = zahl.loeschzahl - 2;
    for (let nr = 1; nr <= zahl.loeschzahl; nr = nr >= letzte ? nr + 1 : Math.min(nr + 3, letzte)) {
      const w = welt();
      w.loeschfehler = nr;
      expect(await durch(w)).toBeLessThanOrEqual(1);
      expect([nr, w.ausgaben.length, w.messungen]).toEqual([nr, 1, 1]);
      expect(await ausgabeLesen(w.u)).toBeNull();
      expect((await zustandLesen(w.u))?.k).toBe(w.ausgaben[0].quanten_w.k);
      // Der Token ist fort (eingeloest): Eine neue Ausgabe geht, und danach liegt nichts mehr da.
      w.kette.clear();
      w.ausgaben = [];
      w.messungen = 0;
      await vergessen(w.u);
      await durch(w);
      await genauEiner(w);
    }
  });

  test('Abgeholt, dann endet die App vor dem Aufraeumen, und der Token wird gebunden: Die Ausgabe endet trotzdem', async () => {
    const w = welt();
    await bis(w, 'ausgegeben');
    const z = (await ausgabeLesen(w.u))!;
    await abholen(w.u, z.k!, z.validatoren);
    w.kette.get(w.ausgaben[0].quanten_w.k)!.gebunden = true;
    expect((await ausgabeSchritt(w.u, w.w)).stand).toBe('fertig');
    await genauEiner(w);
  });

  test('Zwei Schritte zugleich: nur ein K, eine Messung, ein Token', async () => {
    const w = welt();
    await bis(w, 'vormerken');
    const drei = await Promise.all([1, 2, 3].map(() => ausgabeSchritt(w.u, w.w)));
    // Jeder Aufruf macht den naechsten Schritt, keiner denselben noch einmal.
    expect(drei.map((e) => e.stand)).toEqual(['beauftragt', 'beantwortet', 'ausgegeben']);
    expect(new Set(drei.map((e) => e.k)).size).toBe(1);
    await durch(w);
    await genauEiner(w);
  });

  test('Abbrechen waehrend des Einreichens: wartet darauf und laesst den Token stehen', async () => {
    const w = welt();
    await bis(w, 'beantwortet');
    const schritt = ausgabeSchritt(w.u, w.w);
    expect(await art(abbrechen(w.u))).toBe('reihenfolge');
    expect((await schritt).stand).toBe('ausgegeben');
    await durch(w);
    await genauEiner(w);
  });

  test('Eingereicht und die Antwort verloren: Abbrechen erst, wenn die Kette sie sicher nicht mehr annimmt', async () => {
    const w = welt();
    w.annahme = () => 503;
    await bis(w, 'beantwortet');
    expect(await art(ausgabeSchritt(w.u, w.w))).toBe('netz');
    expect((await ausgabeLesen(w.u))!.stand).toBe('eingereicht');
    expect(await art(abbrechen(w.u))).toBe('reihenfolge');
    const { zeit } = (await ausgabeLesen(w.u))!;
    // Zu alt zum Einreichen, aber noch im Fenster der Kette: nur noch nachsehen.
    w.zeit = zeit! + AUFTRAG_ALT;
    const vorher = w.anfragen.filter((a) => a.endsWith('s_ausgeben')).length;
    expect((await ausgabeSchritt(w.u, w.w)).weiter).toBe('warten');
    expect(w.anfragen.filter((a) => a.endsWith('s_ausgeben'))).toHaveLength(vorher);
    w.zeit = zeit! + NICHT_MEHR;
    expect(await art(abbrechen(w.u))).toBe('reihenfolge');
    w.zeit++;
    await expect(ausgabeSchritt(w.u, w.w)).rejects.toThrow(AusgabeGescheitert);
    await nichtsGebunden(w);
  });

  test('Eingereicht, spaet doch auf der Kette: kein Abbrechen, der Token wird abgeholt', async () => {
    const w = welt();
    await bis(w, 'beantwortet');
    let stoerung: 'danach' | 'davor' = 'danach';
    w.stoeren = (_, url) => (url.endsWith('s_ausgeben') ? stoerung : null);
    expect(await art(ausgabeSchritt(w.u, w.w))).toBe('netz');
    stoerung = 'davor';
    w.zeit += NICHT_MEHR + 10;
    // Der Schluessel ist da, der Token laesst sich abholen: Auch wer sein K nennt, raeumt ihn nicht weg.
    const k = (await ausgabeLesen(w.u))!.k!;
    for (const opt of [undefined, { tokenAufgeben: k }, { tokenAufgeben: k, verlorenAufraeumen: true }]) {
      const e = await abbrechen(w.u, opt).then(() => null, (x: unknown) => x);
      expect([e instanceof TokenAufKette, (e as QuantenSFehler | null)?.art]).toEqual([false, 'reihenfolge']);
    }
    await durch(w);
    await genauEiner(w);
  });

  test.each(['beauftragt', 'beantwortet'])('Ausgabezeit abgelaufen in %s: gescheitert, nichts gebunden, neue Ausgabe geht', async (stand) => {
    const w = welt();
    await bis(w, stand);
    w.zeit += AUFTRAG_ALT;
    await expect(ausgabeSchritt(w.u, w.w)).rejects.toThrow(AusgabeGescheitert);
    await nichtsGebunden(w);
    w.messungen = 0;
    await durch(w);
    await genauEiner(w);
  });

  test('Wallet gesperrt: vor dem Einreichen bleibt alles abbrechbar', async () => {
    const w = welt();
    await bis(w, 'beantwortet');
    w.gesperrt = true;
    await expect(ausgabeSchritt(w.u, w.w)).rejects.toThrow(WalletGesperrt);
    expect((await ausgabeLesen(w.u))!.stand).toBe('beantwortet');
    await nichtsGebunden(w);
  });

  test('Wallet gesperrt, wenn nur noch das Einreichen fehlt: bleibt abbrechbar', async () => {
    const w = welt();
    await bis(w, 'beantwortet');
    // Alle Bestaetigungen sind da und gesichert, nur das Guthaben fehlt noch.
    w.guthaben = 0;
    expect(await art(ausgabeSchritt(w.u, w.w))).toBe('kette');
    expect((await ausgabeLesen(w.u))!.bestaetigungen).toEqual([expect.stringMatching(/^(0x)?[0-9a-f]{130}$/)]);
    w.guthaben = 10_000_000;
    w.gesperrt = true;
    await expect(ausgabeSchritt(w.u, w.w)).rejects.toThrow(WalletGesperrt);
    expect((await ausgabeLesen(w.u))!.stand).toBe('beantwortet');
    await nichtsGebunden(w);
  });
});

describe('Angriffe und Fehlerfaelle: nie etwas anderes als freigegeben', () => {
  test('Geaenderte Ablage (Betrag, Annahmestelle, alter Zustand): nichts wird unterschrieben', async () => {
    for (const aendern of [
      (t: string) => t.replace(`"deckung":${DECKUNG}`, '"deckung":9000000'),
      (t: string) => t.split(STELLEN[0].adresse).join(stelle('77').adresse),
      () => null,
    ]) {
      const w = welt();
      await bis(w, 'beantwortet');
      const [platz] = [...w.u.ablage.daten.keys()].filter((k) => k.includes('.ausgabe.zustand.') && w.u.ablage.daten.get(k)!.includes('"stand":"beantwortet"'));
      const neuText = aendern(w.u.ablage.daten.get(platz)!);
      if (neuText === null) w.u.ablage.daten.set(platz, w.u.ablage.daten.get(platz.endsWith('0') ? platz.slice(0, -1) + '1' : platz.slice(0, -1) + '0')!);
      else w.u.ablage.daten.set(platz, neuText);
      const vorher = w.anfragen.length;
      expect(await art(ausgabeSchritt(w.u, w.w))).toBe('geraet');
      expect(w.anfragen).toHaveLength(vorher);
      expect(w.ausgaben).toHaveLength(0);
    }
  });

  test.each<[string, string, (o: any) => unknown, string]>([
    ['Vormerken: Antwort eines anderen', 'vormerken', (o) => ({ ...o, validator: adresseVon(VAL[1]) }), 'antwort'],
    ['Vormerken: unbekannter Stand', 'vormerken', (o) => ({ ...o, status: 'fertig' }), 'antwort'],
    ['Schluessel eines anderen', 'validator/schluessel', (o) => ({ ...o, schluessel: pubVon(VAL[1]) }), 'antwort|pruefung'],
    ['Abschnitt: ein Blatt geaendert', 'abschnitt', (o) => ({ ...o, blaetter: ['0'.repeat(64), ...o.blaetter.slice(1)] }), 'pruefung'],
    ['Abschnitt: Zaehlung geschoent', 'abschnitt', (o) => ({ ...o, zaehlung: o.zaehlung.map(([t]: number[]) => [t, 0].map((x, i) => (i ? 0 : x + 1))) }), 'pruefung'],
    ['Abschnitt: fremde Basen', 'abschnitt', (o) => ({ ...o, basen_hash: '0'.repeat(64) }), 'pruefung'],
    ['Abschnitt: anderes K', 'abschnitt', (o) => ({ ...o, k: '0'.repeat(64) }), 'pruefung'],
    ['Bestaetigung ueber etwas anderes', 'bestaetigen', (o) => ({ ...o, bestaetigung: unterschreiben(VAL[0], 'anderes') }), 'pruefung'],
    ['Bestaetigung ohne Unterschrift', 'bestaetigen', () => ({}), 'pruefung'],
  ])('%s: abgewiesen, nichts gebunden', async (_, weg, aendern, soll) => {
    const w = welt();
    w.stoeren = (_nr, url) => (url.endsWith(weg) && w.kette.size === 0 && (weg !== 'validator/schluessel' || w.anfragen.some((a) => a.endsWith('vormerken'))) ? aendern : null);
    await beginnen(w.u, w.w, w.f);
    let a: string | undefined = 'kein Fehler';
    for (let i = 0; i < 8 && a === 'kein Fehler'; i++) a = await art(ausgabeSchritt(w.u, w.w));
    expect(soll.split('|')).toContain(a);
    await nichtsGebunden(w);
  });

  test.each<[string, (o: any) => unknown]>([
    ['anderer Betrag', (o) => (o.k ? { ...o, deckung: 1 } : o)],
    ['andere Annahmestelle', (o) => (o.k ? { ...o, stellen: [...o.stellen].reverse() } : o)],
  ])('Die Kette zeigt K mit %s: nicht als eigene Ausgabe angenommen', async (_, aendern) => {
    const w = welt();
    await bis(w, 'beantwortet');
    w.stoeren = (_nr, url) => (url.includes('/note?k=') ? aendern : null);
    expect(await art(ausgabeSchritt(w.u, w.w))).toBe('pruefung');
    expect((await ausgabeLesen(w.u))!.stand).toBe('eingereicht');
  });

  test('Messung zu schlecht: gescheitert, bevor etwas gebunden ist; die Automatik endet gleich', async () => {
    const w = welt();
    w.kaputt = true;
    await beginnen(w.u, w.w, w.f);
    const gewartet: number[] = [];
    const a = automatikStarten({ schritt: ausgabeRunde(w.u, w.w), warten: async (ms) => void gewartet.push(ms) });
    expect(await a.fertig).toBe('fehler');
    expect(gewartet).toEqual([]);
    await nichtsGebunden(w);
  });

  test('Guthaben inzwischen zu klein: nicht eingereicht, abbrechbar; mit Guthaben geht es weiter', async () => {
    const w = welt();
    await bis(w, 'beantwortet');
    w.guthaben = BEDARF - 1; // die Deckung allein reicht nicht: Ohne Pfand waere der Token nie zu binden
    expect(await art(ausgabeSchritt(w.u, w.w))).toBe('kette');
    expect((await ausgabeLesen(w.u))!.stand).toBe('beantwortet');
    w.guthaben = BEDARF;
    await durch(w);
    await genauEiner(w);
  });

  test('Eine andere Wallet im Geraet: nichts wird mit ihr unterschrieben', async () => {
    const w = welt();
    await bis(w, 'vormerken');
    w.schluessel = '88'.repeat(32);
    const vorher = w.anfragen.length;
    expect(await art(ausgabeSchritt(w.u, w.w))).toBe('reihenfolge');
    expect(w.anfragen).toHaveLength(vorher);
  });

  test('Vergessen waehrend der Ausgabe geht nicht; fehlt die Bestellung doch, wird nichts gebunden', async () => {
    const w = welt();
    await bis(w, 'beantwortet');
    expect(await art(vergessen(w.u))).toBe('reihenfolge');
    expect(await zustandAnzeigen(w.u)).not.toBeNull();
    for (const s of [w.u.speicher, w.u.ablage]) for (const k of [...s.daten.keys()]) if (!k.includes('.ausgabe.')) s.daten.delete(k);
    await expect(ausgabeSchritt(w.u, w.w)).rejects.toThrow(AusgabeGescheitert);
    await nichtsGebunden(w);
  });

  test('Fehlt die Bestellung schon vor dem Auftrag, wird auch nicht gemessen', async () => {
    const w = welt();
    await bis(w, 'vormerken');
    for (const s of [w.u.speicher, w.u.ablage]) for (const k of [...s.daten.keys()]) if (!k.includes('.ausgabe.')) s.daten.delete(k);
    await expect(ausgabeSchritt(w.u, w.w)).rejects.toThrow(AusgabeGescheitert);
    expect((await ausgabeLesen(w.u))!.k).toBeUndefined();
    expect(w.messungen).toBe(0);
    await nichtsGebunden(w);
  });

  test('Bestellung nicht mehr lesbar: nichts wird gebunden; aufraeumen und abbrechen fuehren heraus', async () => {
    const w = welt();
    await bis(w, 'beantwortet');
    for (const k of [...w.u.ablage.daten.keys()]) if (!k.includes('.ausgabe.')) w.u.ablage.daten.set(k, '00');
    expect(await art(ausgabeSchritt(w.u, w.w))).toBe('geraet');
    expect(await art(abbrechen(w.u))).toBe('geraet');
    expect((await ausgabeLesen(w.u))!.stand).toBe('beantwortet');
    await vergessen(w.u, { verlorenAufraeumen: true });
    await nichtsGebunden(w);
  });

  test('Eine fremde Bestellung im Geraet wird nicht verwendet', async () => {
    const w = welt();
    await beginnen(w.u, w.w, w.f);
    // Von Hand geht neben einer Ausgabe keine mehr (Pruefung von #250, M3).
    expect(await art(neu(w.u, 1104, 1, [stelle('41'), stelle('42')], w.f.validatoren))).toBe('reihenfolge');
    expect(await zustandAnzeigen(w.u)).toBeNull();
    await neu(w.u, 1104, 1, [stelle('41'), stelle('42')], w.f.validatoren, true);
    expect(await art(ausgabeSchritt(w.u, w.w))).toBe('reihenfolge');
    expect(w.anfragen.some((a) => a.endsWith('vormerken'))).toBe(false);
    // Und abbrechen raeumt sie nicht weg.
    await abbrechen(w.u);
    expect([await ausgabeLesen(w.u), (await zustandAnzeigen(w.u))?.stellen[0]]).toEqual([null, stelle('41').adresse]);
  });

  test('Pruefung von #250, M3: abbrechen loescht nur die Bestellung dieser Ausgabe', async () => {
    const mit = (o: Partial<{ n: number; stellen: [Stelle, Stelle]; validatoren: ValidatorAngabe[] }>) => async (w: Welt) => {
      await beginnen(w.u, w.w, w.f);
      await neu(w.u, o.n ?? 1104, 1, o.stellen ?? STELLEN, o.validatoren ?? w.f.validatoren, true);
    };
    const v2 = [{ adresse: adresseVon(VAL[1]), api: 'https://v2.test/api' }];
    for (const [fremd, bleibt] of [[mit({}), false], [mit({ n: 1096 }), true], [mit({ stellen: [STELLEN[0], stelle('42')] }), true], [mit({ stellen: [stelle('42'), STELLEN[1]] }), true], [mit({ validatoren: v2 }), true]] as const) {
      const w = welt(2);
      w.f.validatoren = [w.f.validatoren[0]];
      await fremd(w);
      await abbrechen(w.u);
      expect([await ausgabeLesen(w.u), (await zustandAnzeigen(w.u)) !== null]).toEqual([null, bleibt]);
    }
    // Ab `vormerken` zaehlen die Basen: dieselben Stellen, aber eine andere Bestellung.
    const w = welt();
    w.gemessen = false;
    await beginnen(w.u, w.w, w.f);
    await ausgabeSchritt(w.u, w.w);
    const anker = w.u.speicher.daten.get(AUSGABE_ANKER)!;
    w.u.speicher.daten.delete(AUSGABE_ANKER);
    await vergessen(w.u);
    await neu(w.u, 1104, 1, STELLEN, w.f.validatoren);
    w.u.speicher.daten.set(AUSGABE_ANKER, anker);
    await abbrechen(w.u);
    expect([await ausgabeLesen(w.u), (await zustandAnzeigen(w.u)) !== null]).toEqual([null, true]);
  });

  test.each([
    ['ohne eigene Bestellung, gleich angelegt', false, true],
    ['mit eigener Bestellung, gleich angelegt', true, true],
    ['ohne eigene Bestellung, mit offenen Basen', false, false],
  ])('Pruefung von #250, P1: Vor dem Vormerken abgebrochen (%s): Eine Bestellung von Hand, sobald der Anker weg ist, bleibt', async (_, eigene, gleich) => {
    const w = welt();
    await beginnen(w.u, w.w, w.f);
    if (eigene) await neu(w.u, 1104, 1, STELLEN, w.f.validatoren, true);
    const alte = (await zustandLesen(w.u))?.basenHash;
    const { loeschen } = w.u.speicher;
    let neue: Awaited<ReturnType<typeof zustandLesen>> = null;
    w.u.speicher.loeschen = async (key) => {
      await loeschen(key);
      if (key !== AUSGABE_ANKER) return;
      w.u.speicher.loeschen = loeschen;
      if (eigene) await vergessen(w.u);
      await neu(w.u, 1104, 1, STELLEN, gleich ? w.f.validatoren : undefined);
      neue = await zustandLesen(w.u);
    };
    await abbrechen(w.u);
    expect(neue).not.toBeNull();
    expect(neue!.basenHash?.length).toBe(gleich ? 1 : undefined);
    if (eigene) expect(neue!.basenHash).not.toEqual(alte);
    expect([await ausgabeLesen(w.u), await zustandLesen(w.u)]).toEqual([null, neue]);
  });

  test('Pruefung von #250, M3: { zu } bricht nur die Ausgabe mit dieser Kennung ab', async () => {
    const w = welt();
    await beginnen(w.u, w.w, { ...w.f, zu: 'eine' });
    await abbrechen(w.u, { zu: 'andere' });
    // Ohne Kennung (von Hand) auch mit den Optionen fuer Verlorenes nicht: Sie gehoert der Zahlung.
    for (const opt of [undefined, {}, { verlorenAufraeumen: true }, { tokenAufgeben: 'ab'.repeat(32) }]) expect(await art(abbrechen(w.u, opt))).toBe('reihenfolge');
    expect((await ausgabeLesen(w.u))?.zu).toBe('eine');
    await abbrechen(w.u, { zu: 'eine' });
    expect(await ausgabeLesen(w.u)).toBeNull();
    await beginnen(w.u, w.w, w.f); // ohne Kennung
    await abbrechen(w.u, { zu: 'eine' });
    expect(await ausgabeLesen(w.u)).not.toBeNull();
  });

  test('Pruefung von #250, M3: Entsteht eine Bestellung, waehrend beginnen noch prueft, beginnt keine Ausgabe', async () => {
    const w = welt();
    const { istMensch } = w.w;
    w.w.istMensch = async (a) => {
      await neu(w.u, 1104, 1, STELLEN, w.f.validatoren);
      return istMensch(a);
    };
    expect(await art(beginnen(w.u, w.w, w.f))).toBe('reihenfolge');
    expect([await ausgabeLesen(w.u), (await zustandAnzeigen(w.u)) !== null]).toEqual([null, true]);
  });

  test('Pruefung von #250, N1: nichtSenden sieht nur nach, ob die eingereichte Ausgabe gilt', async () => {
    const w = welt();
    w.annahme = () => 503;
    await beginnen(w.u, w.w, w.f);
    await expect(ausgabeRunde(w.u, w.w)()).rejects.toThrow();
    const gesendet = () => w.anfragen.filter((a) => a.endsWith('/s_ausgeben')).length;
    expect([(await ausgabeLesen(w.u))?.stand, gesendet()]).toEqual(['eingereicht', 1]);
    w.annahme = () => 200;
    expect(await ausgabeSchritt(w.u, w.w, { nichtSenden: true })).toMatchObject({ stand: 'eingereicht', weiter: 'warten' });
    expect([gesendet(), w.ausgaben.length]).toEqual([1, 0]);
    // Gilt sie doch, geht es weiter; ohne die Angabe sendet es wieder.
    expect((await ausgabeSchritt(w.u, w.w)).stand).toBe('ausgegeben');
    expect([gesendet(), w.ausgaben.length]).toEqual([2, 1]);
  });
});

describe('Beginnen', () => {
  test.each<[string, (w: Welt) => void, string]>([
    ['zu wenig Deckung', (w) => void (w.f.deckung = 999_999), 'eingabe'],
    ['Deckung keine ganze Zahl', (w) => void (w.f.deckung = 1_000_000.5), 'eingabe'],
    ['kein registrierter Mensch', (w) => void (w.mensch = false), 'kette'],
    ['mehr Validatoren, als die Ablage traegt', (w) => void (w.f.validatoren = Array.from({ length: V_DIENST_MAX + 1 }, (_, i) => ({ adresse: '0x' + String(i + 1).repeat(40), api: 'https://v1.test/api' }))), 'eingabe'],
    ['Guthaben zu klein', (w) => void (w.guthaben = DECKUNG - 1), 'kette'],
    ['Guthaben reicht fuer die Deckung, nicht fuer das Pfand', (w) => void (w.guthaben = BEDARF - 1), 'kette'],
    ['zweimal dieselbe Annahmestelle', (w) => void (w.f.stellen = [STELLEN[0], STELLEN[0]]), 'eingabe'],
    ['Schluessel einer anderen Annahmestelle', (w) => void (w.f.stellen = [{ ...STELLEN[0], schluessel: STELLEN[1].schluessel }, STELLEN[1]]), 'eingabe'],
    ['kein Validator', (w) => void (w.f.validatoren = []), 'eingabe'],
    ['derselbe Validator zweimal', (w) => void (w.f.validatoren = [w.f.validatoren[0], w.f.validatoren[0]]), 'eingabe'],
    ['Validator ohne https', (w) => void (w.f.validatoren[0].api = 'http://v1.test/api'), 'eingabe'],
    ['die eigene Wallet als Validator', (w) => void (w.schluessel = VAL[0]), 'eingabe'],
    ['Schwelle groesser als die Zahl', (w) => void (w.f.t = 2), 'eingabe'],
    ['Stichprobe v2 nicht aktiv', (w) => void (w.zeit = JETZT - 11), 'kette'],
    ['Status nicht lesbar', (w) => void (w.stoeren = () => 'davor'), 'netz'],
  ])('%s: abgelehnt, nichts gesichert', async (_, aendern, soll) => {
    const w = welt();
    aendern(w);
    expect(await art(beginnen(w.u, w.w, w.f))).toBe(soll);
    expect(w.schreibzahl).toBe(0);
  });

  test('Nur eine Ausgabe zugleich, und nie ueber einen Token oder eine Bestellung hinweg', async () => {
    const w = welt();
    await beginnen(w.u, w.w, w.f);
    expect(await art(beginnen(w.u, w.w, w.f))).toBe('reihenfolge');
    await durch(w);
    expect(await art(beginnen(w.u, w.w, w.f))).toBe('reihenfolge');
    await genauEiner(w);
  });
});

describe('Pruefung von #245', () => {
  const CHIFFRATE = 'aequitas.quantenS.inhaberin.chiffrate';
  const SCHLUESSEL = 'aequitas.quantenS.inhaberin.schluessel';

  /** Eingereicht, aber die Kette hat (noch) nichts davon. */
  async function eingereicht(): Promise<{ w: Welt; zeit: number }> {
    const w = welt();
    w.annahme = () => 503;
    await bis(w, 'beantwortet');
    expect(await art(ausgabeSchritt(w.u, w.w))).toBe('netz');
    const z = (await ausgabeLesen(w.u))!;
    expect(z.stand).toBe('eingereicht');
    return { w, zeit: z.zeit! };
  }

  // M1 ----------------------------------------------------------------
  test('M1: NICHT_MEHR ist das Fenster des Knotens (quantenWToteBehalten = quantenWAlt + quantenWVoraus + quantenWBuchSpiel + 3600)', () => {
    expect(NICHT_MEHR).toBe(86400 + 300 + (7 * 86400 + 60) + 3600);
  });

  test('M1: Die Ausgabe kommt erst nach 7 Tagen in einen Block: Schluessel noch da, der Token wird abgeholt', async () => {
    const { w, zeit } = await eingereicht();
    w.zeit = zeit + 7 * 86400;
    expect(await art(abbrechen(w.u))).toBe('reihenfolge');
    expect((await ausgabeSchritt(w.u, w.w)).weiter).toBe('warten');
    // Der spaete Block: dieselbe Ausgabe, wie eingereicht.
    w.annahme = () => 200;
    w.zeit = zeit + 100;
    await ausgabeSchritt(w.u, w.w);
    w.zeit = zeit + 8 * 86400;
    await durch(w);
    await genauEiner(w);
  });

  // M2 ----------------------------------------------------------------
  test.each(['fehlen', 'geaendert'])('M2: Die Chiffrate %s vor dem Einreichen: aus dem Zustand der Ausgabe wiederhergestellt', async (wie) => {
    const w = welt();
    await bis(w, 'beantwortet');
    if (wie === 'fehlen') w.u.ablage.daten.delete(CHIFFRATE);
    else w.u.ablage.daten.set(CHIFFRATE, '["00"]');
    // Schon vor dem Einreichen, nicht erst beim Abholen.
    expect((await ausgabeSchritt(w.u, w.w)).stand).toBe('ausgegeben');
    expect(JSON.parse(w.u.ablage.daten.get(CHIFFRATE)!)).toEqual((await ausgabeLesen(w.u))!.bestellung!.basen_verschluesselt);
    await durch(w);
    await genauEiner(w);
  });

  test('M2: Die Chiffrate fehlen erst nach der Ausgabe: das Abholen stellt sie wieder her', async () => {
    const w = welt();
    await bis(w, 'ausgegeben');
    expect(w.u.ablage.daten.delete(CHIFFRATE)).toBe(true);
    await durch(w);
    await genauEiner(w);
  });

  test('M2, Missbrauch: chiffrateSichern legt nur ab, was zum geschuetzten Zustand passt', async () => {
    const w = welt();
    await bis(w, 'vormerken');
    const echt = w.u.ablage.daten.get(CHIFFRATE)!;
    const fremd = (JSON.parse(echt) as string[]).map((c) => c.slice(0, -2) + (c.endsWith('00') ? '01' : '00'));
    expect(await art(chiffrateSichern(w.u, fremd))).toBe('pruefung');
    expect(await art(chiffrateSichern(w.u, []))).toBe('pruefung');
    expect(w.u.ablage.daten.get(CHIFFRATE)).toBe(echt);
  });

  test.each<[string, (w: Welt) => void]>([
    ['fehlt', (w) => void expect(w.u.speicher.daten.delete(SCHLUESSEL)).toBe(true)],
    ['ist ein anderer', (w) => void w.u.speicher.daten.set(SCHLUESSEL, '77'.repeat(32))],
  ])('M2: Der Schluessel der Inhaberin %s: gescheitert, bevor etwas gebunden ist', async (_, aendern) => {
    const w = welt();
    await bis(w, 'beantwortet');
    aendern(w);
    await expect(ausgabeSchritt(w.u, w.w)).rejects.toThrow(AusgabeGescheitert);
    expect((await ausgabeLesen(w.u))!.stand).toBe('beantwortet');
    await nichtsGebunden(w);
  });

  test('M2, H1: Die Person bricht die Abfrage der Geraetesperre ab: nichts gebunden, der naechste Schritt macht weiter', async () => {
    const w = welt();
    await bis(w, 'beantwortet');
    const lesen = w.u.speicher.lesen;
    w.u.speicher.lesen = async (k) => {
      if (k === SCHLUESSEL) throw new Error('abgebrochen');
      return lesen(k);
    };
    await expect(ausgabeSchritt(w.u, w.w)).rejects.toThrow('abgebrochen');
    expect(w.ausgaben).toHaveLength(0);
    expect((await ausgabeLesen(w.u))!.stand).toBe('beantwortet');
    w.u.speicher.lesen = lesen;
    await durch(w);
    await genauEiner(w);
  });

  // M4 ----------------------------------------------------------------
  test.each<[string, (w: Welt) => Promise<unknown>]>([
    ['ist beschaedigt', async (w) => {
      for (const k of [...w.u.ablage.daten.keys()]) if (k.includes('.inhaberin.zustand')) w.u.ablage.daten.set(k, 'kaputt');
    }],
    ['ist geloescht', async (w) => {
      for (const k of [...w.u.ablage.daten.keys()]) if (k.includes('.inhaberin.zustand')) w.u.ablage.daten.set(k, 'kaputt');
      await vergessen(w.u, { verlorenAufraeumen: true });
    }],
  ])('M4: Das erste Einreichen kam nicht an, und die Bestellung %s: nicht noch einmal eingereicht, nicht „gescheitert“', async (_, aendern) => {
    const { w } = await eingereicht();
    w.annahme = () => 200;
    await aendern(w);
    const vorher = w.anfragen.filter((a) => a.endsWith('s_ausgeben')).length;
    const e = await ausgabeSchritt(w.u, w.w).catch((f) => f);
    expect([e instanceof QuantenSFehler, e instanceof AusgabeGescheitert]).toEqual([true, false]);
    expect(w.anfragen.filter((a) => a.endsWith('s_ausgeben'))).toHaveLength(vorher);
    expect((await ausgabeLesen(w.u))!.stand).toBe('eingereicht');
    expect(w.ausgaben).toHaveLength(0);
    // Der Ausweg: erst die unlesbare Bestellung aufraeumen, dann die Ausgabe.
    await vergessen(w.u, { verlorenAufraeumen: true });
    await abbrechen(w.u);
    expect(await ausgabeLesen(w.u)).toBeNull();
    expect(await zustandAnzeigen(w.u)).toBeNull();
  });

  test('M4: Fehlen beim erneuten Einreichen nur die Chiffrate, sind sie davor wieder da', async () => {
    const { w } = await eingereicht();
    w.u.ablage.daten.delete(CHIFFRATE);
    // Die Kette lehnt weiter ab: Wiederhergestellt ist es schon vor dem Senden.
    expect(await art(ausgabeSchritt(w.u, w.w))).toBe('netz');
    expect(JSON.parse(w.u.ablage.daten.get(CHIFFRATE)!)).toEqual((await ausgabeLesen(w.u))!.bestellung!.basen_verschluesselt);
    w.annahme = () => 200;
    await durch(w);
    await genauEiner(w);
  });

  // N4 ----------------------------------------------------------------
  /** Von Hand abgeholt: Zu dieser Bestellung liegt schon der Token k im Geraet. */
  async function abgeholt(w: Welt, k: string): Promise<void> {
    const i = (await zustandLesen(w.u))!;
    await zustandSchreiben(w.u, { ...i, k, x: i.y });
  }
  const FREMD = 'ab'.repeat(32);

  test('N4: Ein anderer Token zu dieser Bestellung von Hand abgeholt: gescheitert, abbrechbar, der Token bleibt', async () => {
    const w = welt();
    await bis(w, 'beantwortet');
    await abgeholt(w, FREMD);
    await expect(ausgabeSchritt(w.u, w.w)).rejects.toThrow(AusgabeGescheitert);
    expect(w.ausgaben).toHaveLength(0);
    await abbrechen(w.u);
    expect(await ausgabeLesen(w.u)).toBeNull();
    expect((await zustandAnzeigen(w.u))?.k).toBe(FREMD);
  });

  test('Pruefung von #250, P1: Holt die Person zu der eigenen Bestellung einen Token ab, sobald der Anker weg ist, bleibt er', async () => {
    const w = welt();
    await beginnen(w.u, w.w, w.f);
    await ausgabeSchritt(w.u, w.w);
    const { loeschen } = w.u.speicher;
    w.u.speicher.loeschen = async (key) => {
      await loeschen(key);
      if (key !== AUSGABE_ANKER) return;
      w.u.speicher.loeschen = loeschen;
      await abgeholt(w, FREMD);
    };
    await abbrechen(w.u);
    expect([await ausgabeLesen(w.u), (await zustandAnzeigen(w.u))?.k]).toEqual([null, FREMD]);
  });

  test('N4: Ebenso nach dem Einreichen, aber erst, wenn die Ausgabe nicht mehr gelten kann', async () => {
    const { w, zeit } = await eingereicht();
    await abgeholt(w, FREMD);
    w.annahme = () => 200;
    expect(await art(ausgabeSchritt(w.u, w.w))).toBe('reihenfolge');
    expect(w.ausgaben).toHaveLength(0);
    expect(await art(abbrechen(w.u))).toBe('reihenfolge');
    w.zeit = zeit + NICHT_MEHR + 1;
    await abbrechen(w.u);
    expect(await ausgabeLesen(w.u)).toBeNull();
    expect((await zustandAnzeigen(w.u))?.k).toBe(FREMD);
  });

  test('N6: Steht der eigene Token doch auf der Kette, nennt Abbrechen sein K und raeumt erst nach eigener Rueckfrage auf', async () => {
    const { w, zeit } = await eingereicht();
    const k = (await ausgabeLesen(w.u))!.k!;
    w.annahme = () => 200;
    await ausgabeSchritt(w.u, w.w);
    expect(w.kette.has(k)).toBe(true);
    await abgeholt(w, FREMD);
    // Vor dem Fenster hilft auch die Rueckfrage nicht.
    expect(await art(abbrechen(w.u, { tokenAufgeben: k }))).toBe('reihenfolge');
    w.zeit = zeit + NICHT_MEHR + 1;
    for (const opt of [undefined, { tokenAufgeben: FREMD }, { tokenAufgeben: '' }, { verlorenAufraeumen: true }]) {
      const e = await abbrechen(w.u, opt).then(() => null, (x: unknown) => x);
      expect(e).toBeInstanceOf(TokenAufKette);
      expect((e as TokenAufKette).k).toBe(k);
      expect((await ausgabeLesen(w.u))!.k).toBe(k);
    }
    await abbrechen(w.u, { tokenAufgeben: k });
    expect(await ausgabeLesen(w.u)).toBeNull();
    expect((await zustandAnzeigen(w.u))?.k).toBe(FREMD);
  });

  test('N6: Liegt kein anderer Token im Geraet, gibt auch die Rueckfrage den eigenen nicht auf: Er laesst sich noch abholen', async () => {
    const { w, zeit } = await eingereicht();
    const k = (await ausgabeLesen(w.u))!.k!;
    w.annahme = () => 200;
    await ausgabeSchritt(w.u, w.w);
    w.zeit = zeit + NICHT_MEHR + 1;
    const e = await abbrechen(w.u, { tokenAufgeben: k }).then(() => null, (x: unknown) => x);
    expect((e as QuantenSFehler).art).toBe('reihenfolge');
    expect(e).not.toBeInstanceOf(TokenAufKette);
    await durch(w);
    await genauEiner(w);
  });

  test('Nr. 222: Fehlt der Schluessel der Inhaberin, nennt Abbrechen K sofort und raeumt erst nach eigener Rueckfrage auf', async () => {
    const { w } = await eingereicht();
    const k = (await ausgabeLesen(w.u))!.k!;
    w.u.speicher.daten.delete(SCHLUESSEL);
    // Noch nicht auf der Kette, und die Ausgabe kann noch gelten: warten.
    expect(await art(abbrechen(w.u, { tokenAufgeben: k }))).toBe('reihenfolge');
    w.annahme = () => 200;
    await ausgabeSchritt(w.u, w.w);
    expect(w.kette.has(k)).toBe(true);
    for (const opt of [undefined, { tokenAufgeben: FREMD }, { verlorenAufraeumen: true }]) {
      const e = await abbrechen(w.u, opt).then(() => null, (x: unknown) => x);
      expect(e).toBeInstanceOf(TokenAufKette);
      expect((e as TokenAufKette).k).toBe(k);
    }
    expect(await zustandAnzeigen(w.u)).not.toBeNull();
    await abbrechen(w.u, { tokenAufgeben: k });
    expect([await ausgabeLesen(w.u), await zustandAnzeigen(w.u)]).toEqual([null, null]);
  });

  test('N6: Ohne Antwort der Kette raeumt Abbrechen nichts weg', async () => {
    const { w, zeit } = await eingereicht();
    await abgeholt(w, FREMD);
    w.zeit = zeit + NICHT_MEHR + 1;
    w.stoeren = (_nr, url) => (url.includes('/note?k=') ? 'davor' : null);
    expect(await art(abbrechen(w.u))).toBe('netz');
    expect(await ausgabeLesen(w.u)).not.toBeNull();
  });

  test.each(['Schritt', 'Abbrechen'])('N4: Der eigene Token von Hand abgeholt und schon eingeloest: %s beendet die Ausgabe, der Token bleibt im Geraet', async (wie) => {
    const { w } = await eingereicht();
    const k = (await ausgabeLesen(w.u))!.k!;
    await abgeholt(w, k);
    const vorher = w.anfragen.length;
    if (wie === 'Schritt') expect(await ausgabeSchritt(w.u, w.w)).toEqual({ stand: 'fertig', weiter: 'fertig', k });
    else await abbrechen(w.u);
    expect(w.anfragen).toHaveLength(vorher);
    expect(await ausgabeLesen(w.u)).toBeNull();
    expect((await zustandAnzeigen(w.u))?.k).toBe(k);
  });

  // H7 ----------------------------------------------------------------
  test('H7: Ein Stand, den diese Fassung nicht kennt, laesst sich mit eigener Rueckfrage aufraeumen', async () => {
    const w = welt();
    await bis(w, 'vormerken');
    const text = JSON.stringify({ ...(await ausgabeLesen(w.u))!, stand: 'morgen' });
    const anker = [...w.u.speicher.daten.keys()].find((k) => k.endsWith('ausgabe.anker'))!;
    w.u.ablage.daten.set('aequitas.quantenS.ausgabe.zustand.0', text);
    w.u.speicher.daten.set(anker, JSON.stringify({ platz: 0, hash: ethers.sha256(ethers.toUtf8Bytes(text)).slice(2) }));
    await expect(abbrechen(w.u)).rejects.toThrow(AusgabeVerloren);
    await abbrechen(w.u, { verlorenAufraeumen: true });
    expect(await ausgabeLesen(w.u)).toBeNull();
    expect((await zustandAnzeigen(w.u))?.n).toBe(1104);
  });

  // M3 ----------------------------------------------------------------
  test('M3: Ablage leer, Anker noch da (Neuinstallation unter iOS): nur mit eigener Rueckfrage aufzuraeumen, danach geht eine neue Ausgabe', async () => {
    const w = welt();
    await bis(w, 'vormerken');
    w.u.ablage.daten.clear();
    await expect(ausgabeSchritt(w.u, w.w)).rejects.toThrow(AusgabeVerloren);
    await expect(abbrechen(w.u)).rejects.toThrow(AusgabeVerloren);
    await expect(beginnen(w.u, w.w, w.f)).rejects.toThrow(AusgabeVerloren);
    await abbrechen(w.u, { verlorenAufraeumen: true });
    expect(await ausgabeLesen(w.u)).toBeNull();
    await vergessen(w.u, { verlorenAufraeumen: true });
    await durch(w);
    await genauEiner(w);
  });

  test('M3: Anker beschaedigt: ebenso', async () => {
    const w = welt();
    await bis(w, 'vormerken');
    const anker = [...w.u.speicher.daten.keys()].find((k) => k.includes('ausgabe'))!;
    w.u.speicher.daten.set(anker, '{"platz":2}');
    await expect(abbrechen(w.u)).rejects.toThrow(AusgabeVerloren);
    await abbrechen(w.u, { verlorenAufraeumen: true });
    expect(await ausgabeLesen(w.u)).toBeNull();
  });

  test('M3: Aufraeumen laesst die Bestellung liegen: Steht der Token schon auf der Kette, holt ihn K von Hand ab', async () => {
    const w = welt();
    await bis(w, 'ausgegeben');
    const z = (await ausgabeLesen(w.u))!;
    for (const k of [...w.u.ablage.daten.keys()]) if (k.includes('.ausgabe.')) w.u.ablage.daten.delete(k);
    await abbrechen(w.u, { verlorenAufraeumen: true });
    expect(await ausgabeLesen(w.u)).toBeNull();
    await abholen(w.u, z.k!, z.validatoren);
    await genauEiner(w);
  });

  test('M3, Missbrauch: Ein lesbarer Zustand und ein Lesefehler des Speichers werden auch mit der Option nicht weggeraeumt', async () => {
    const { w } = await eingereicht();
    expect(await art(abbrechen(w.u, { verlorenAufraeumen: true }))).toBe('reihenfolge');
    const lesen = w.u.ablage.lesen;
    w.u.ablage.lesen = async () => {
      throw new Error('Ablage gesperrt');
    };
    await expect(abbrechen(w.u, { verlorenAufraeumen: true })).rejects.toThrow('Ablage gesperrt');
    w.u.ablage.lesen = lesen;
    expect((await ausgabeLesen(w.u))!.stand).toBe('eingereicht');
  });

  test('M3: Der ausgegebene Token steht doch nicht auf der Kette: zurueck zu eingereicht, noch einmal eingereicht, ein Token', async () => {
    const w = welt();
    await bis(w, 'ausgegeben');
    w.kette.clear();
    w.ausgaben = [];
    expect(await ausgabeSchritt(w.u, w.w)).toMatchObject({ stand: 'eingereicht', weiter: 'warten' });
    expect((await ausgabeLesen(w.u))!.stand).toBe('eingereicht');
    await durch(w);
    await genauEiner(w);
  });

  test('M3: Fehlt er auch nach dem Fenster der Kette, laesst sich die Ausgabe abbrechen, vorher nicht', async () => {
    const w = welt();
    await bis(w, 'ausgegeben');
    const z = (await ausgabeLesen(w.u))!;
    expect(abbrechenAb(z)).toBeNull();
    expect(await art(abbrechen(w.u))).toBe('reihenfolge');
    w.zeit = z.zeit! + NICHT_MEHR + 1;
    // Steht er dort noch, bleibt es dabei.
    expect(await art(abbrechen(w.u))).toBe('reihenfolge');
    w.kette.clear();
    w.ausgaben = [];
    await nichtsGebunden(w);
  });

  test('K ist fremd belegt: vor dem Ende des Fensters bleibt alles stehen, danach laesst es sich abbrechen', async () => {
    const { w, zeit } = await eingereicht();
    const k = (await ausgabeLesen(w.u))!.k!;
    w.kette.set(k, { k, art: 's', deckung: 1 });
    // Ein Fehler, aber nicht „gescheitert“: Der eigene Token kann noch kommen.
    const e = await ausgabeSchritt(w.u, w.w).catch((f) => f);
    expect([e.art, e instanceof AusgabeGescheitert]).toEqual(['pruefung', false]);
    expect(await art(abbrechen(w.u))).toBe('reihenfolge');
    w.zeit = zeit + NICHT_MEHR + 1;
    await expect(ausgabeSchritt(w.u, w.w)).rejects.toThrow(AusgabeGescheitert);
    await nichtsGebunden(w);
  });

  // N1 ----------------------------------------------------------------
  test('N1: Der groesste Fall (5 Validatoren, 3 noetig) passt in die Ablage', async () => {
    const w = welt(V_DIENST_MAX);
    // Mehr Validatoren brauchen mehr Schluessel in VAL und eine neue Rechnung (v = 6, t = 4 passt nicht).
    expect(w.f.validatoren).toHaveLength(V_DIENST_MAX);
    expect(await durch(w)).toBe(0);
    await genauEiner(w);
    expect(w.ausgaben[0].quanten_w).toMatchObject({ n: 2820, t: 3 });
  }, 60_000);

  test('N1, Missbrauch: Aufgeblaehte Antworten sprengen die Grenze zusammen: gescheitert, nichts gebunden', async () => {
    const w = welt(V_DIENST_MAX);
    w.f.t = 1;
    w.stoeren = (_nr, url) => (url.endsWith('/abschnitt') ? (o) => JSON.stringify(o) + ' '.repeat(1024 * 1024 - JSON.stringify(o).length) : null);
    await bis(w, 'beauftragt');
    await expect(ausgabeSchritt(w.u, w.w)).rejects.toThrow(AusgabeGescheitert);
    const summe = [...w.u.ablage.daten].filter(([k]) => k.includes('.ausgabe.antwort.')).reduce((s, [, t]) => s + t.length, 0);
    expect(summe).toBeLessThanOrEqual(ANTWORTEN_MAX);
    // Auch nach einem Neustart zaehlen die schon abgelegten mit.
    await expect(ausgabeSchritt(w.u, w.w)).rejects.toThrow(AusgabeGescheitert);
    await nichtsGebunden(w);
  }, 60_000);

  // N3 ----------------------------------------------------------------
  test('N3: Kein Platz im Netz: nicht eingereicht und abbrechbar; mit Platz geht es weiter', async () => {
    const w = welt();
    await bis(w, 'beantwortet');
    w.andere = 16;
    expect(await art(ausgabeSchritt(w.u, w.w))).toBe('kette');
    expect((await ausgabeLesen(w.u))!.stand).toBe('beantwortet');
    // Nennt der Knoten eine andere Grenze, gilt seine.
    let grenze: unknown = 16;
    w.stoeren = (_nr, url) => (url.endsWith('/quanten-w/stand') ? (o) => ({ ...o, token_max: grenze }) : null);
    expect(await art(ausgabeSchritt(w.u, w.w))).toBe('kette');
    grenze = 'viele';
    expect(await art(ausgabeSchritt(w.u, w.w))).toBe('antwort');
    expect((await ausgabeLesen(w.u))!.stand).toBe('beantwortet');
    grenze = 17;
    await durch(w);
    await genauEiner(w);
  });

  // H2, H3 --------------------------------------------------------------
  test('H2: Eine verstellte Uhr gibt das Abbrechen nicht frei, weder die des Geraets noch die des Knotens', async () => {
    const { w, zeit } = await eingereicht();
    w.zeit = zeit + NICHT_MEHR + 1;
    w.knotenUhr = -2;
    expect(await art(abbrechen(w.u))).toBe('reihenfolge');
    expect((await ausgabeSchritt(w.u, w.w)).weiter).toBe('warten');
    w.zeit = zeit + 60;
    w.knotenUhr = NICHT_MEHR;
    expect(await art(abbrechen(w.u))).toBe('reihenfolge');
    w.zeit = zeit + NICHT_MEHR + 1;
    w.knotenUhr = 0;
    // Beide Uhren stimmen, aber dem Knoten fehlen noch Bloecke: Vielleicht steht der Token in einem davon.
    w.rueckstand = 1;
    expect(await art(abbrechen(w.u))).toBe('reihenfolge');
    expect((await ausgabeSchritt(w.u, w.w)).weiter).toBe('warten');
    w.rueckstand = 0;
    await nichtsGebunden(w);
  });

  test('Missbrauch: Der Knoten holt genau bei der Frage nach der Blockzeit auf: Der Token geht nicht verloren', async () => {
    const w = welt();
    await bis(w, 'beantwortet');
    w.stoeren = (_, url) => (url.endsWith('s_ausgeben') ? 'danach' : null);
    expect(await art(ausgabeSchritt(w.u, w.w))).toBe('netz');
    const { k, zeit } = (await ausgabeLesen(w.u))!;
    const token = w.kette.get(k!)!;
    w.kette.delete(k!);
    w.zeit = zeit! + NICHT_MEHR + 1;
    let nr = 0;
    w.stoeren = (_, url) => {
      if (url.endsWith('/health/combined') && ++nr === 1) w.kette.set(k!, token);
      return null;
    };
    expect(await ausgabeSchritt(w.u, w.w)).toMatchObject({ stand: 'ausgegeben', weiter: 'sofort' });
    expect(nr).toBe(1);
    w.stoeren = () => null;
    await durch(w);
    await genauEiner(w);
  });

  test('Blockzeit nicht lesbar: Ein Token, der auf der Kette steht, geht trotzdem weiter; fehlt er, wartet die Ausgabe', async () => {
    const w = welt();
    await bis(w, 'beantwortet');
    w.stoeren = (_, url) => (url.endsWith('s_ausgeben') ? 'danach' : null);
    expect(await art(ausgabeSchritt(w.u, w.w))).toBe('netz');
    const { k, zeit } = (await ausgabeLesen(w.u))!;
    const token = w.kette.get(k!)!;
    w.kette.delete(k!);
    w.zeit = zeit! + NICHT_MEHR + 1;
    w.stoeren = (_, url) => (url.endsWith('/health/combined') ? 'davor' : null);
    expect([await art(ausgabeSchritt(w.u, w.w)), (await ausgabeLesen(w.u))!.stand]).toEqual(['netz', 'eingereicht']);
    w.kette.set(k!, token);
    await durch(w);
    await genauEiner(w);
  });

  test('H3: Eine vorhandene Bestellung, die an andere Validatoren verschluesselt ist, wird nicht verwendet', async () => {
    const w = welt(2);
    w.f.validatoren = [w.f.validatoren[0]];
    await beginnen(w.u, w.w, w.f);
    await neu(w.u, 1104, 1, STELLEN, [{ adresse: adresseVon(VAL[1]), api: 'https://v2.test/api' }], true);
    expect(await art(ausgabeSchritt(w.u, w.w))).toBe('reihenfolge');
    expect(w.anfragen.some((a) => a.endsWith('vormerken'))).toBe(false);
  });
});

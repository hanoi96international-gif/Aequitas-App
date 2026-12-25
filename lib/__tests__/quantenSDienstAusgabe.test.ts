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
import { QuantenSFehler, abschnitt, adresseVon, basenHash, kNote, pubVon, unterschreiben, unterschriftVon } from '../quantenS';
import { WalletGesperrt, automatikStarten } from '../quantenSAutomatik';
import { paketAbschnittAus, sAusgabeNachricht } from '../quantenSAusgeberRunde';
import { NICHT_MEHR, AusgabeGescheitert, abbrechen, ausgabeLesen, ausgabeRunde, ausgabeSchritt, beginnen, groesseFuer, vormerkNachricht, type AusgabeWege, type Freigabe } from '../quantenSDienstAusgabe';
import { abholen, neu, vergessen, zustandAnzeigen, zustandLesen, type Speicher, type Umgebung } from '../quantenSInhaberin';
import { AUFTRAG_ALT, auftragNachricht, basenOeffnen } from '../quantenSPraepAuftrag';
import { drbg } from '../quantenSPraepTresor';
import { antwortBauen, bestaetigen, type AbschnittTresor, type Antwort } from '../quantenSPraeparieren';

const API = 'https://knoten.test/api';
const JETZT = 1_800_000_000;
const AUSGEBER = '99'.repeat(32);
const VAL = ['61', '62', '63'].map((b) => b.repeat(32));
const DECKUNG = 3_000_000;
const stelle = (b: string) => ({ adresse: adresseVon(b.repeat(32)), schluessel: pubVon(b.repeat(32)) });
const STELLEN: Freigabe['stellen'] = [stelle('31'), stelle('32')];

type Merkspeicher = Speicher & { daten: Map<string, string> };

interface Welt {
  u: Umgebung & { speicher: Merkspeicher; ablage: Merkspeicher };
  w: AusgabeWege;
  f: Freigabe;
  zeit: number;
  gemessen: boolean;
  /** Fehler der Messung: jede passende Stelle falsch */
  kaputt: boolean;
  guthaben: number;
  gesperrt: boolean;
  schluessel: string;
  kette: Map<string, Record<string, any>>;
  ausgaben: Record<string, any>[];
  /** verbrauchte Messungen (je K und Validator hoechstens eine) */
  messungen: number;
  anfragen: string[];
  /** faengt eine Anfrage ab: vor dem Dienst (davor), nach ihm (danach) oder aendert die Antwort */
  stoeren: (nr: number, url: string) => 'davor' | 'danach' | ((o: any) => unknown) | null;
  /** wirft beim Schreiben oder Loeschen Nr. n (jeweils gezaehlt ueber beide Speicher) */
  schreibfehler: number;
  schreibzahl: number;
  loeschfehler: number;
  loeschzahl: number;
  annahme: (q: any) => number;
}

function welt(v = 1): Welt {
  const w = { zeit: JETZT, gemessen: true, kaputt: false, guthaben: 10_000_000, gesperrt: false, schluessel: AUSGEBER, kette: new Map(), ausgaben: [], messungen: 0,
    anfragen: [], stoeren: () => null, schreibfehler: 0, schreibzahl: 0, loeschfehler: 0, loeschzahl: 0, annahme: () => 200 } as unknown as Welt;
  const speicher = (): Merkspeicher => {
    const daten = new Map<string, string>();
    return {
      daten,
      lesen: async (k) => daten.get(k) ?? null,
      schreiben: async (k, x) => {
        if (++w.schreibzahl === w.schreibfehler) throw new Error('App beendet');
        daten.set(k, x);
      },
      loeschen: async (k) => {
        if (++w.loeschzahl === w.loeschfehler) throw new Error('App beendet');
        daten.delete(k);
      },
    };
  };
  const schluessel = VAL.slice(0, v);
  const eintraege = new Map<string, { auftrag: string; q: any; antwort: Antwort; tresor: AbschnittTresor }>();
  const dienst = (i: number, weg: string, q: any): { status: number; o: unknown } => {
    const ich = schluessel[i];
    const nein = (error: string) => ({ status: 409, o: { error: `rejected: ${error}` } });
    if (weg === 'schluessel') return { status: 200, o: { validator: adresseVon(ich), schluessel: pubVon(ich) } };
    if (weg === 'vormerken') {
      if (Object.keys(q).sort().join() !== 'basen,basen_verschluesselt,inhaberin,n,praeger,praeger_sig,validatoren,x,zeit' || q.basen !== '') return nein('Form');
      if (!unterschriftVon(vormerkNachricht(q.praeger, q.n, q.x, q.validatoren, q.basen_verschluesselt, q.inhaberin, q.zeit), q.praeger_sig, q.praeger)) return nein('Unterschrift');
      if (Math.abs(q.zeit - w.zeit) > 600) return nein('Zeit');
      basenOeffnen(ich, q.basen_verschluesselt, q.n, q.validatoren, q.x, q.inhaberin);
      return { status: 200, o: { validator: adresseVon(ich), x: q.x, status: w.gemessen ? 'gemessen' : 'wartet' } };
    }
    const id = `${q.k}|${i}`;
    const e = eintraege.get(id);
    if (weg === 'abschnitt') {
      const m = auftragNachricht(q);
      if (!unterschriftVon(m, q.praeger_sig, q.praeger) || q.probe_art !== 2) return nein('Auftrag');
      if (q.zeit < w.zeit - AUFTRAG_ALT) return nein('Zeit');
      if (e) return e.auftrag === m ? { status: 200, o: e.antwort } : nein('schon ein anderer Auftrag fuer dieses K');
      const y = [...basenOeffnen(ich, q.basen_verschluesselt, q.n, q.validatoren, q.x, q.inhaberin)].map(Number);
      const z = drbg(ethers.sha256(ethers.toUtf8Bytes(id)).slice(2));
      w.messungen++;
      const bits = (n: number) => Array.from(z(n), (b) => b & 1);
      const uu = bits(y.length);
      const t = bits(y.length);
      const x = uu.map((b, j) => (b === y[j] ? (w.kaputt ? 1 - t[j] : t[j]) : (j * 7) % 2));
      const a = abschnitt(q.n, q.validatoren.length, q.x)!;
      const st = (b: number) => ({ adresse: q.stellen[b], pub: q.stellen_schluessel[b] });
      const g = antwortBauen(ich, { K: q.k, x: q.x, t: q.t, von: a.von, bis: a.bis, schluessel: q.schluessel, stellen: [st(0), st(1)],
        inhaberin: { adresse: q.inhaberin, pub: q.inhaberin_schluessel }, basenHash: basenHash(q.basen_verschluesselt) }, { y, u: uu, t, x }, z);
      eintraege.set(id, { auftrag: m, q, ...g });
      return { status: 200, o: g.antwort };
    }
    if (weg === 'bestaetigen') {
      if (!e) return nein('kein Abschnitt zu diesem K');
      const b = bestaetigen(q, { schluessel: ich, k: q.k, n: e.q.n, t: e.q.t, tol: e.q.tol, x: e.q.x, zeit: e.q.zeit, praeger: e.q.praeger, validatoren: e.q.validatoren, werte: e.tresor.werte, koeff: e.tresor.koeff, probeV2: true });
      return { status: 200, o: { validator: adresseVon(ich), anker: '', bestaetigung: b.sig } };
    }
    throw new Error(`Dienst ${weg}`);
  };
  const kette = (url: string, koerper: any): { status: number; o: unknown } => {
    if (url === `${API}/status`) return { status: 200, o: { quanten_w: { probe_v2_ab: JETZT - 10 } } };
    const note = url.match(/\/note\?k=([0-9a-f]{64})$/);
    if (note) return w.kette.has(note[1]) ? { status: 200, o: w.kette.get(note[1]) } : { status: 404, o: {} };
    if (url === `${API}/quanten-w/s_ausgeben`) {
      const q = koerper.quanten_w;
      const m = sAusgabeNachricht(koerper.wallet, q.k, q.n, q.t, q.wurzel, q.validatoren, q.proben, q.annahme, q.inhaber, q.deckung, koerper.zeit, q.tol, q.probe_art);
      if (!unterschriftVon(m, q.wallet_sig, koerper.wallet)) return { status: 409, o: { error: 'Unterschrift' } };
      const status = w.annahme(q);
      if (status !== 200) return { status, o: { error: 'abgelehnt' } };
      if (w.kette.has(q.k)) return { status: 409, o: { error: 'quanten_w_doppelt' } };
      w.ausgaben.push(koerper);
      w.kette.set(q.k, { k: q.k, art: 's', n: q.n, t: q.t, v: q.validatoren.length, tol: q.tol, inhaber: q.inhaber, stellen: q.annahme, gebunden: false, gewaehlt: false, fehl: 0,
        probe_art: q.probe_art, wurzel: q.wurzel, proben: q.proben, deckung: q.deckung });
      return { status: 200, o: { ok: true } };
    }
    throw new Error(`Kette ${url}`);
  };
  const fetchFn = (async (url: string, init?: RequestInit) => {
    w.anfragen.push(url);
    const st = w.stoeren(w.anfragen.length, url);
    if (st === 'davor') throw new Error('Netz');
    const koerper = init?.body ? JSON.parse(init.body as string) : null;
    const val = url.match(/^https:\/\/v(\d)\.test\/api\/quanten-w\/validator\/([a-z-]+)(?:\?k=([0-9a-f]{64}))?$/);
    let a: { status: number; o: unknown };
    if (val?.[2] === 'fuer-inhaberin') {
      const e = eintraege.get(`${val[3]}|${Number(val[1]) - 1}`);
      a = e && w.kette.has(val[3]) ? { status: 200, o: paketAbschnittAus(e.antwort) } : { status: 409, o: {} };
    } else a = val ? dienst(Number(val[1]) - 1, val[2], koerper) : kette(url, koerper);
    if (st === 'danach') throw new Error('Netz');
    const o = typeof st === 'function' ? st(JSON.parse(JSON.stringify(a.o))) : a.o;
    return { ok: a.status === 200, status: a.status, text: async () => JSON.stringify(o) } as unknown as Response;
  }) as unknown as typeof fetch;
  w.u = { fetchFn, speicher: speicher(), ablage: speicher(), zufall: drbg('1a'.repeat(32)), apiBasis: API, warten: async () => {}, jetzt: () => w.zeit * 1000 };
  w.w = {
    wallet: { entsperren: async () => {
      if (w.gesperrt) throw new WalletGesperrt();
      return { privateKey: '0x' + w.schluessel };
    } },
    kontostand: async () => w.guthaben,
  };
  w.f = { deckung: DECKUNG, stellen: STELLEN, validatoren: schluessel.map((s, i) => ({ adresse: adresseVon(s), api: `https://v${i + 1}.test/api` })) };
  return w;
}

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
  });
});

describe('Abbruch und Wiederholung', () => {
  const ANFRAGEN = 11;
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
    expect(zahl.loeschzahl).toBeGreaterThan(20);
    // Die Loeschungen je Platz sind gleichartig; jede sechste und die letzten drei genuegen.
    const letzte = zahl.loeschzahl - 2;
    for (let nr = 1; nr <= zahl.loeschzahl; nr = nr >= letzte ? nr + 1 : Math.min(nr + 6, letzte)) {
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
    expect(await art(abbrechen(w.u))).toBe('reihenfolge');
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
    w.guthaben = DECKUNG - 1;
    expect(await art(ausgabeSchritt(w.u, w.w))).toBe('kette');
    expect((await ausgabeLesen(w.u))!.stand).toBe('beantwortet');
    w.guthaben = DECKUNG;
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
    await neu(w.u, 1104, 1, [stelle('41'), stelle('42')], w.f.validatoren);
    expect(await art(ausgabeSchritt(w.u, w.w))).toBe('reihenfolge');
    expect(w.anfragen.some((a) => a.endsWith('vormerken'))).toBe(false);
  });
});

describe('Beginnen', () => {
  test.each<[string, (w: Welt) => void, string]>([
    ['zu wenig Deckung', (w) => void (w.f.deckung = 999_999), 'eingabe'],
    ['Deckung keine ganze Zahl', (w) => void (w.f.deckung = 1_000_000.5), 'eingabe'],
    ['Guthaben zu klein', (w) => void (w.guthaben = DECKUNG - 1), 'kette'],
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

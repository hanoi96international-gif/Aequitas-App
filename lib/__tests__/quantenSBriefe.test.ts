/**
 * lib/quantenSBriefe.ts: Der Briefkasten der eigenen Wallet leert sich von allein
 * in den Eingang, ohne Weg B einen Brief wegzunehmen. Kasten und Knoten im
 * Speicher; Huellen und Unterschriften sind echt.
 */
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));
import { ethers } from 'ethers';
import { abholenNachricht, quittierenNachricht } from '../briefkasten';
import { adresseVon, pubVon, unterschriftVon } from '../quantenS';
import { ZUSTAND as AUSGEBER_ZUSTAND } from '../quantenSAusgeber';
import { WalletGesperrt } from '../quantenSAutomatik';
import { BRIEFE_NACH, SEITEN_MAX, VON_VORN, briefeHolen } from '../quantenSBriefe';
import { EINGANG, eingangLesen } from '../quantenSEingang';
import { OFFEN_MAX, TEIL_NUTZLAST, einpacken, type Art } from '../quantenSHuelle';
import type { Speicher } from '../quantenSInhaberin';
import { drbg } from '../quantenSPraepTresor';
import { ANNAHME } from '../quantenSStelleWegB';

const API = 'https://knoten.test/api';
const ZAHLT = '11'.repeat(32);
const ICH = '22'.repeat(32);
const AN = adresseVon(ICH);
const kNr = (i: number) => i.toString(16).padStart(64, '0');
const JE_SEITE = 32;

/** Der Kasten eines Knotens: Er loescht beim Quittieren und prueft die Unterschriften der Empfaengerin. */
function welt() {
  const daten = new Map<string, string>();
  const w = {
    zeit: 1_800_000_000,
    id: 0,
    kasten: [] as { id: number; an: string; von: string; inhalt: string; zeit: number }[],
    rufe: [] as string[],
    /** Konten im Register der Praeparatorinnen; null = der Knoten antwortet nicht */
    register: [] as string[] | null,
    stoeren: (_ruf: string): 'davor' | 'danach' | null => null,
    schreibfehler: '',
    daten,
    ablage: {
      lesen: async (k) => daten.get(k) ?? null,
      schreiben: async (k, v) => {
        if (k === w.schreibfehler) throw new Error('App beendet');
        daten.set(k, v);
      },
      loeschen: async (k) => void daten.delete(k),
    } as Speicher,
    schluessel: ICH,
    gesperrt: false,
    wallet: { entsperren: async () => {
      if (w.gesperrt) throw new WalletGesperrt();
      return { privateKey: '0x' + w.schluessel };
    } },
  };
  const zufall = drbg('5e'.repeat(32));
  const antwort = (url: string, k: any): unknown => {
    if (url === '/quanten-w/praeparatoren') {
      if (w.register === null) throw new Error('Netz');
      return { aktiv: true, vorlauf: 1, nachlauf: 1, praeparatoren: w.register.map((s) => ({ konto: adresseVon(s), pub: pubVon(s), gemeldet: 1, im_los_ab: 1 })) };
    }
    if (url === '/briefkasten/abholen') {
      if (!unterschriftVon(abholenNachricht(k.an, k.nach, k.zeit), k.sig, k.an)) throw new Error('Unterschrift');
      const da = w.kasten.filter((b) => b.an === k.an && b.id > k.nach);
      return { briefe: da.slice(0, JE_SEITE).map(({ id, von, inhalt, zeit }) => ({ id, von, inhalt, zeit })), mehr: da.length > JE_SEITE };
    }
    if (!unterschriftVon(quittierenNachricht(k.an, k.bis, k.zeit), k.sig, k.an)) throw new Error('Unterschrift');
    const vor = w.kasten.length;
    w.kasten = w.kasten.filter((b) => b.an !== k.an || b.id > k.bis);
    return { ok: true, geloescht: vor - w.kasten.length };
  };
  const u = {
    apiBasis: API,
    ablage: w.ablage,
    jetzt: () => w.zeit * 1000,
    fetchFn: (async (url: string, init?: RequestInit) => {
      const wo = url.replace(API, '');
      const k = init?.body ? JSON.parse(init.body as string) : null;
      const ruf = wo.split('/').pop()! + (k ? ` ${k.nach ?? k.bis}` : '');
      w.rufe.push(ruf);
      const st = w.stoeren(ruf);
      if (st === 'davor') throw new Error('Netz');
      const text = JSON.stringify(antwort(wo, k));
      if (st === 'danach') throw new Error('Netz');
      return { ok: true, status: 200, text: async () => text } as unknown as Response;
    }) as unknown as typeof fetch,
  };
  const einwerfen = (inhalt: string, von = ZAHLT, an = AN) => void w.kasten.push({ id: ++w.id, an, von: adresseVon(von), inhalt, zeit: w.zeit });
  return Object.assign(w, {
    u,
    einwerfen,
    huelle: (art: Art, inhalt: string | Uint8Array, von = ZAHLT, an = ICH) =>
      einpacken(von, { adresse: adresseVon(an), pub: pubVon(an) }, art, typeof inhalt === 'string' ? ethers.toUtf8Bytes(inhalt) : inhalt, w.zeit, zufall).forEach((b) => einwerfen(b, von, adresseVon(an))),
    holen: () => {
      w.rufe.length = 0;
      return briefeHolen(u, w.wallet);
    },
    eingang: async () => (await eingangLesen(w.ablage)).map((e) => Number('0x' + e.k)),
    ids: () => w.kasten.map((b) => b.id),
  });
}
type Welt = ReturnType<typeof welt>;
const vorlage = (w: Welt, k: number, von = ZAHLT, an = ICH) => w.huelle('vorlage', JSON.stringify({ k: kNr(k), b: 0, x: '0110', vorlage: '0x' + '5c'.repeat(64) + '1b' }), von, an);

describe('Vorlagen', () => {
  test('Sie liegen im Eingang, und der Kasten ist leer; ohne andere Briefe fragt es nicht nach dem Register', async () => {
    const w = welt();
    vorlage(w, 1);
    vorlage(w, 2);
    expect(await w.holen()).toEqual({ neu: [1, 2].map((k) => ({ k: kNr(k), von: adresseVon(ZAHLT) })), mehr: false, abgelehnt: [] });
    expect([await w.eingang(), w.ids(), w.rufe]).toEqual([[1, 2], [], ['abholen 0', 'quittieren 2']]);
    expect(w.daten.has(BRIEFE_NACH)).toBe(false);
    // Leer: nichts zu quittieren. Zaehlt der Knoten danach neu, geht nichts verloren.
    expect(await w.holen()).toEqual({ neu: [], mehr: false, abgelehnt: [] });
    expect(w.rufe).toEqual(['abholen 0']);
    w.id = 0;
    vorlage(w, 3, '44'.repeat(32));
    await w.holen();
    expect([await w.eingang(), w.ids()]).toEqual([[1, 2, 3], []]);
  });

  test('Die App endet vor dem Eingang, oder das Netz bricht beim Quittieren ab: Die Vorlage liegt am Ende genau einmal da', async () => {
    for (const [stoerung, neu] of [
      [(w: Welt) => (w.schreibfehler = EINGANG), 1],
      [(w: Welt) => (w.stoeren = (r) => (r.startsWith('quittieren') ? 'davor' : null)), 0],
      [(w: Welt) => (w.stoeren = (r) => (r.startsWith('quittieren') ? 'danach' : null)), 0],
      [(w: Welt) => (w.stoeren = (r) => (r.startsWith('abholen') ? 'danach' : null)), 1],
    ] as const) {
      const w = welt();
      vorlage(w, 1);
      stoerung(w);
      await expect(w.holen()).rejects.toThrow();
      expect(w.kasten.length + (await w.eingang()).length).toBeGreaterThan(0);
      w.schreibfehler = '';
      w.stoeren = () => null;
      expect((await w.holen()).neu).toHaveLength(neu);
      expect([await w.eingang(), w.ids()]).toEqual([[1], []]);
    }
  });

  test('Mehr Briefe, als ein Aufruf liest: Er sagt es, und der naechste liest weiter', async () => {
    const w = welt();
    for (let i = 0; i < SEITEN_MAX * JE_SEITE + 1; i++) w.einwerfen('00');
    vorlage(w, 1);
    expect(await w.holen()).toMatchObject({ neu: [], mehr: true });
    expect(w.rufe.filter((r) => r.startsWith('abholen'))).toHaveLength(SEITEN_MAX);
    expect(w.kasten).toHaveLength(2);
    expect(await w.holen()).toMatchObject({ neu: [{ k: kNr(1) }], mehr: false });
    expect([await w.eingang(), w.ids()]).toEqual([[1], []]);
  });

  test('Zwei Aufrufe zugleich laufen nacheinander', async () => {
    const w = welt();
    vorlage(w, 1);
    const [a, b] = await Promise.all([w.holen(), w.holen()]);
    expect([a.neu.length, b.neu.length, w.rufe]).toEqual([1, 0, ['abholen 0', 'quittieren 1', 'abholen 0']]);
  });

  test('Ist die Wallet gesperrt, geht nichts hinaus', async () => {
    const w = welt();
    vorlage(w, 1);
    w.gesperrt = true;
    await expect(w.holen()).rejects.toBeInstanceOf(WalletGesperrt);
    expect([w.rufe, w.ids()]).toEqual([[], [1]]);
  });
});

describe('Weg B behaelt seine Briefe', () => {
  const rollen: [string, (w: Welt) => void, (w: Welt) => void][] = [
    ['Praeparatorin', (w) => (w.register = [ZAHLT, ICH]), (w) => (w.register = [ZAHLT])],
    ['Ausgeber', (w) => void w.daten.set(AUSGEBER_ZUSTAND, '{}'), (w) => void w.daten.delete(AUSGEBER_ZUSTAND)],
    ['Annahmestelle', (w) => void w.daten.set(ANNAHME, 'kaputt'), (w) => void w.daten.delete(ANNAHME)],
    ['Der Knoten antwortet nicht', (w) => (w.register = null), (w) => (w.register = [])],
  ];

  test.each(rollen)('%s: Der fremde Brief und alles dahinter bleibt, die Vorlagen kommen trotzdem an; danach geht alles weg', async (_, an, aus) => {
    const w = welt();
    an(w);
    vorlage(w, 1);
    w.huelle('auftrag', '{}');
    vorlage(w, 2);
    expect((await w.holen()).neu).toHaveLength(2);
    expect([w.ids(), w.rufe.filter((r) => r.startsWith('quittieren'))]).toEqual([[2, 3], ['quittieren 1']]);
    // Weiter hinten: nur das Neue lesen, nichts quittieren. Die Frist laeuft vom ersten Mal an, sonst begaenne es nie wieder vorn.
    w.zeit += 100;
    vorlage(w, 3, '44'.repeat(32));
    expect((await w.holen()).neu).toHaveLength(1);
    expect([w.rufe, w.ids(), await w.eingang()]).toEqual([['abholen 3'], [2, 3, 4], [1, 2, 3]]);
    // Arbeitet niemand mehr in Weg B, geht nach VON_VORN alles weg.
    aus(w);
    w.zeit += VON_VORN - 101;
    await w.holen();
    expect([w.rufe, w.ids()]).toEqual([['abholen 4'], [2, 3, 4]]);
    w.zeit += 1;
    expect((await w.holen()).neu).toEqual([]);
    expect([w.rufe[0], w.ids(), await w.eingang()]).toEqual(['abholen 0', [], [1, 2, 3]]);
  });

  test.each(['auftrag', 'antwort', 'buendel', 'bestaetigung', 'oeffnung', 'paket'] as const)('%s: ohne Weg B wartet niemand darauf, er geht mit weg', async (art) => {
    const w = welt();
    w.register = [ZAHLT];
    w.huelle(art, '{}');
    vorlage(w, 1);
    expect(await w.holen()).toMatchObject({ neu: [{ k: kNr(1) }], abgelehnt: [] });
    expect([w.ids(), w.rufe]).toEqual([[], ['abholen 0', 'praeparatoren', 'quittieren 2']]);
  });

  test('Unlesbares gehoert niemandem: Es geht weg, auch wenn dieses Geraet in Weg B arbeitet', async () => {
    const w = welt();
    w.daten.set(AUSGEBER_ZUSTAND, '{}');
    w.einwerfen('00ff');
    vorlage(w, 1);
    expect(await w.holen()).toMatchObject({ neu: [{ k: kNr(1) }] });
    expect([w.ids(), w.rufe]).toEqual([[], ['abholen 0', 'quittieren 2']]);
  });

  test('Der Zaehler gilt nur fuer seine Wallet und nur mit gueltiger Uhr; beschaedigt zaehlt er nicht', async () => {
    const w = welt();
    const zaehler = (o: unknown) => w.daten.set(BRIEFE_NACH, typeof o === 'string' ? o : JSON.stringify(o));
    const gut = { an: AN, nach: 7, seit: w.zeit };
    zaehler(gut);
    await w.holen();
    expect(w.rufe).toEqual(['abholen 7']);
    for (const f of [{ ...gut, an: adresseVon(ZAHLT) }, { ...gut, nach: -1 }, { ...gut, nach: '7' }, { ...gut, nach: 1.5 }, { ...gut, seit: w.zeit + 1 }, { ...gut, seit: undefined }, { ...gut, seit: String(w.zeit) }, { ...gut, seit: w.zeit - 0.5 }, { ...gut, seit: w.zeit - VON_VORN }, 'x', '', 'null', '[]', '7']) {
      zaehler(f);
      await w.holen();
      expect([f, w.rufe]).toEqual([f, ['abholen 0']]);
    }
  });
});

describe('Angriffe', () => {
  test('Unlesbares, Fremdes und eine kaputte Vorlage halten die echte nicht auf und gehen weg', async () => {
    const w = welt();
    w.einwerfen('00ff');
    w.huelle('vorlage', '{}');
    w.huelle('vorlage', new Uint8Array([0xff, 0xfe]));
    vorlage(w, 5, ZAHLT, ZAHLT); // an eine andere Wallet, in diesen Kasten gelegt
    w.kasten[3].an = AN;
    vorlage(w, 1);
    const echt = w.kasten[4].inhalt;
    w.einwerfen(echt.replace(/.$/, (c) => (c === '0' ? '1' : '0')));
    w.einwerfen(echt); // derselbe Brief noch einmal
    const r = await w.holen();
    expect([r.neu.map((v) => v.k), r.abgelehnt.length]).toEqual([[kNr(1)], 6]);
    expect([w.ids(), await w.eingang()]).toEqual([[], [1]]);
  });

  test('Ein Absender fuellt den Eingang nicht: Seine uebrigen Vorlagen gehen weg, die eines anderen kommt an', async () => {
    const w = welt();
    for (let i = 1; i <= 10; i++) vorlage(w, i);
    vorlage(w, 99, '44'.repeat(32));
    const r = await w.holen();
    expect([r.neu.map((v) => Number('0x' + v.k)), r.abgelehnt.length, w.ids()]).toEqual([[1, 2, 99], 8, []]);
  });

  test('Unfertige Nachrichten anderer Art nehmen der Vorlage keinen Platz weg', async () => {
    const w = welt();
    for (let i = 0; i < OFFEN_MAX; i++) {
      w.huelle('antwort', new Uint8Array(TEIL_NUTZLAST + 1));
      w.kasten.pop(); // Der zweite Teil kommt nie.
    }
    vorlage(w, 1);
    expect(await w.holen()).toEqual({ neu: [{ k: kNr(1), von: adresseVon(ZAHLT) }], mehr: false, abgelehnt: [] });
    expect(w.ids()).toEqual([]);
  });

  test('Eine falsche Antwort des Knotens quittiert nichts', async () => {
    const w = welt();
    vorlage(w, 1);
    const innen = w.u.fetchFn;
    for (const falsch of ['{}', '[]', 'x', JSON.stringify({ briefe: [], mehr: true }), JSON.stringify({ briefe: [{ id: 0 }], mehr: false })]) {
      w.u.fetchFn = (async () => ({ ok: true, status: 200, text: async () => falsch })) as unknown as typeof fetch;
      await expect(w.holen()).rejects.toThrow();
    }
    w.u.fetchFn = innen;
    expect((await w.holen()).neu).toHaveLength(1);
  });
});

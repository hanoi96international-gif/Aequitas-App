// Der Ablauf der App als Inhaberin (lib/quantenSInhaberin.ts) gegen eine
// Schein-Kette und Schein-Validatoren aus dem Pruefvektor des Knotens: die
// App schickt genau die Bindung und Wahl, die der Knoten erwartet, und
// unterschreibt genau seine Vorlage.
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));

import { ethers } from 'ethers';
import vektor from './vektoren/quanten_s_inhaberin_vektor.json';
import { abholen, apiPruefen, einloesen, ipfandNachricht, ipfandZurueck, neu, pfandVorBindung, stelleSchluesselPruefen, vergessen, WARTEN_MAX_MS, zustandAnzeigen, zustandLesen, zustandNacheinander, zustandSchreiben, type Speicher, type Umgebung } from '../quantenSInhaberin';
import { N_MAX, unterschriftVon, vorlageText } from '../quantenS';
import { pfaenderLesen } from '../quantenSPfandListe';
import { drbg } from '../quantenSPraepTresor';

const V = vektor as any;
const API = 'https://knoten.test/api';
const VAL = V.abschnitte.map((a: any, i: number) => ({ adresse: a.validator, api: `https://v${i + 1}.test/api` }));

function stelle(seed: number) {
  const w = new ethers.Wallet('0x' + seed.toString(16).padStart(2, '0').repeat(32));
  return { adresse: w.address.toLowerCase(), schluessel: w.signingKey.publicKey.slice(2) };
}

interface Welt {
  u: Umgebung;
  kette: Record<string, any> | null;
  posts: { url: string; body: any }[];
  speicher: Map<string, string>;
  zeit: number;
  antwort: (url: string) => { status: number; text: string } | null;
}

function welt(): Welt {
  const st = [stelle(0x31), stelle(0x32)];
  const w: Welt = {
    kette: {
      k: V.k, art: 's', n: V.n, t: 1, v: V.v, tol: 2, inhaber: V.inhaberin, stellen: [st[0].adresse, st[1].adresse],
      gebunden: false, gewaehlt: false, fehl: 0, probe_art: 2, wurzel: V.wurzel, proben: V.proben,
    },
    posts: [],
    speicher: new Map(),
    zeit: 0,
    antwort: () => null,
    u: undefined as unknown as Umgebung,
  };
  // Zufall: erst der Schluessel (0x51...), dann die Basen y des Vektors, dann z.
  const zufall = [ethers.getBytes('0x' + V.inhaberin_schluessel_nur_test), Uint8Array.from(V.y.split('').map(Number)), Uint8Array.from([V.z])];
  const fetchFn = (async (url: string, init?: any) => {
    const sonder = w.antwort(url);
    if (sonder) return { status: sonder.status, ok: sonder.status < 300, text: async () => sonder.text } as any;
    if (init?.method === 'POST') {
      const body = JSON.parse(init.body);
      w.posts.push({ url, body });
      if (url === `${API}/quanten-w/s_binden`) w.kette = { ...w.kette!, gebunden: true, d: body.quanten_w.d };
      if (url === `${API}/quanten-w/s_waehlen`) w.kette = { ...w.kette!, gewaehlt: true, c: Number(body.quanten_w.c) };
      return { status: 200, ok: true, text: async () => '{}' } as any;
    }
    if (url === `${API}/quanten-w/note?k=${V.k}`) {
      return w.kette ? ({ status: 200, ok: true, text: async () => JSON.stringify(w.kette) } as any) : ({ status: 404, ok: false, text: async () => '' } as any);
    }
    const i = VAL.findIndex((v: any) => url === `${v.api}/quanten-w/validator/fuer-inhaberin?k=${V.k}`);
    if (i >= 0) return { status: 200, ok: true, text: async () => JSON.stringify(V.abschnitte[i].abschnitt) } as any;
    return { status: 404, ok: false, text: async () => '' } as any;
  }) as unknown as typeof fetch;
  w.u = {
    fetchFn,
    speicher: {
      lesen: async (k) => w.speicher.get(k) ?? null,
      schreiben: async (k, v) => void w.speicher.set(k, v),
      loeschen: async (k) => void w.speicher.delete(k),
    },
    zufall: (n) => {
      const z = zufall.shift();
      if (!z || z.length !== n) throw new Error(`Zufall ${n}`);
      return z;
    },
    apiBasis: API,
    warten: async (ms) => void (w.zeit += ms),
    jetzt: () => w.zeit,
  };
  (w as any).stellen = st;
  return w;
}

async function bestellt(w: Welt) {
  return neu(w.u, V.n, V.v, (w as any).stellen);
}

// Zwei Seiten oder eine Seite und die Automatik rufen zugleich. Was den Zustand
// liest und danach aendert, wartet, bis der vorige Aufruf fertig ist; erst dann
// liest es (Pruefung von App #250, M4 und N6).
describe('Die Reihe des Zustands', () => {
  const rufe: [string, (w: Welt) => Promise<unknown>, (w: Welt) => Promise<unknown>][] = [
    ['neu', async () => {}, (w) => bestellt(w)],
    ['abholen', (w) => bestellt(w), (w) => abholen(w.u, V.k, VAL)],
    ['vergessen', (w) => bestellt(w), (w) => vergessen(w.u)],
    ['vergessen mit nur', (w) => bestellt(w), (w) => vergessen(w.u, { nur: () => true })],
  ];
  test.each(rufe)('%s beginnt erst, wenn der vorige Aufruf fertig ist', async (_, vorher, ruf) => {
    const w = welt();
    await vorher(w);
    let zugriffe = 0;
    for (const was of ['lesen', 'schreiben', 'loeschen'] as const) {
      const innen = w.u.speicher[was] as (...a: unknown[]) => Promise<any>;
      (w.u.speicher as any)[was] = (...a: unknown[]) => (zugriffe++, innen(...a));
    }
    let weiter!: () => void;
    const voriger = zustandNacheinander(() => new Promise<void>((r) => (weiter = r)));
    const lauf = ruf(w);
    for (let i = 0; i < 100; i++) await Promise.resolve();
    const zuFrueh = zugriffe;
    weiter(); // vor der Pruefung: Sonst bliebe die Reihe bei einem Fehler fuer alle Tests danach stehen.
    await Promise.all([voriger, lauf]);
    expect(zuFrueh).toBe(0);
    expect(zugriffe).toBeGreaterThan(0);
  });

  test('Scheitert ein Aufruf, geht der naechste trotzdem', async () => {
    const w = welt();
    const einer = zustandNacheinander(async () => { throw new Error('gescheitert'); });
    const naechster = bestellt(w);
    await expect(einer).rejects.toThrow('gescheitert');
    expect((await naechster).inhaberin).toBe(V.inhaberin);
  });
});

describe('App als Inhaberin: Ablauf', () => {
  test('neu, abholen, einloesen: genau die Bindung, Wahl und Vorlage des Knotens', async () => {
    const w = welt();
    const best = await bestellt(w);
    expect(best.inhaberin).toBe(V.inhaberin);
    expect(best.inhaberin_schluessel).toBe(V.inhaberin_pub);
    expect(best.basen!.join('')).toBe(V.y);
    expect(JSON.stringify(best)).not.toContain(V.inhaberin_schluessel_nur_test);
    expect(await abholen(w.u, V.k.toUpperCase(), VAL)).toEqual({ k: V.k, n: V.n });
    const schritte: string[] = [];
    const vl = await einloesen(w.u, V.stelle, (s) => schritte.push(s));
    expect(schritte).toEqual(['binden', 'waehlen', 'vorlage']);
    expect(w.posts.map((p) => p.url)).toEqual([`${API}/quanten-w/s_binden`, `${API}/quanten-w/s_waehlen`]);
    expect(w.posts[0].body).toEqual({ wallet: V.inhaberin, zeit: 0, quanten_w: { k: V.k, d: V.d, wallet_sig: V.binden_sig } });
    expect(w.posts[1].body).toEqual({ wallet: V.inhaberin, zeit: 0, quanten_w: { k: V.k, c: V.c, wallet_sig: V.wahl_sig } });
    expect(vl).toEqual(V.vorlage);
    // Dieselbe Stelle noch einmal: nichts Neues auf der Kette, dieselbe Vorlage.
    expect(await einloesen(w.u, V.stelle)).toEqual(V.vorlage);
    expect(w.posts.length).toBe(2);
    // Zustand: kompakt, ohne Schluessel.
    const roh = w.speicher.get('aequitas.quantenS.inhaberin.zustand')!;
    expect(roh.length).toBeLessThan(2048);
    expect(roh).not.toContain(V.inhaberin_schluessel_nur_test);
    expect(await zustandAnzeigen(w.u)).toEqual({ n: V.n, v: V.v, k: V.k, stellen: w.kette!.stellen, gebunden: true, wegB: false });
  });

  test('Ein vorhandener Token mit mehr Stellen, als neue haben duerfen, bleibt lesbar und laesst sich bezahlen', async () => {
    const w = welt();
    await bestellt(w);
    await abholen(w.u, V.k, VAL);
    const ablage = new Map<string, string>();
    w.u.ablage = { lesen: async (k) => ablage.get(k) ?? null, schreiben: async (k, v) => void ablage.set(k, v), loeschen: async (k) => void ablage.delete(k) };
    w.u.zufall = drbg('4d'.repeat(32));
    // Wie ihn eine fruehere Fassung der App gesichert hat.
    const gross = 'a5'.repeat(N_MAX / 8);
    await zustandSchreiben(w.u, { ...(await zustandLesen(w.u))!, n: N_MAX, y: gross, x: gross });
    w.kette!.n = N_MAX;
    expect(await zustandAnzeigen(w.u)).toMatchObject({ n: N_MAX, k: V.k });
    const vl = await einloesen(w.u, V.stelle);
    expect([vl.x.length, w.kette!.d.length, w.posts.length]).toEqual([N_MAX, N_MAX, 2]);
    expect(unterschriftVon(vorlageText(V.k, V.stelle, vl.x), vl.vorlage, V.inhaberin)).toBe(true);
  });

  test('keine Doppelvorlage: fuer die nicht gewaehlte Stelle keine Unterschrift', async () => {
    const w = welt();
    await bestellt(w);
    await abholen(w.u, V.k, VAL);
    await einloesen(w.u, V.stelle);
    await expect(einloesen(w.u, (1 - V.stelle) as 0 | 1)).rejects.toThrow('Doppelvorlage');
  });

  test('die Maske wird VOR der Bindung gespeichert; ein Fehler beim Einreichen verliert sie nicht', async () => {
    const w = welt();
    await bestellt(w);
    await abholen(w.u, V.k, VAL);
    w.antwort = (url) => (url.endsWith('/s_binden') ? { status: 503, text: '' } : null);
    await expect(einloesen(w.u, V.stelle)).rejects.toThrow('Bindung: HTTP 503');
    expect(JSON.parse(w.speicher.get('aequitas.quantenS.inhaberin.zustand')!).z).toBe(V.z);
    w.antwort = () => null;
    expect(await einloesen(w.u, V.stelle)).toEqual(V.vorlage); // dieselbe Maske, kein neuer Zufall
  });

  test('Warten auf die Kette ist begrenzt', async () => {
    const w = welt();
    await bestellt(w);
    await abholen(w.u, V.k, VAL);
    w.antwort = (url) => (url.endsWith('/s_binden') ? { status: 200, text: '{}' } : null); // angenommen, aber nie auf der Kette
    await expect(einloesen(w.u, V.stelle)).rejects.toThrow('Bindung: nicht in 20 Minuten');
    expect(w.zeit).toBeGreaterThanOrEqual(WARTEN_MAX_MS);
    expect(w.zeit).toBeLessThanOrEqual(WARTEN_MAX_MS + 5_000); // hoechstens ein Takt darueber
  });
});

describe('App als Inhaberin: Missbrauch', () => {
  test('vergessen waehrend des Abholens wartet und loescht den abgeholten Token nicht', async () => {
    const w = welt();
    await bestellt(w);
    let weg: Promise<unknown> | null = null;
    w.antwort = (url) => {
      if (url.includes('/validator/fuer-inhaberin')) weg ??= vergessen(w.u).then(() => 'geloescht', (e: Error) => e.message);
      return null;
    };
    await abholen(w.u, V.k, VAL);
    expect(await weg).toContain('steht noch auf der Kette');
    expect(await einloesen(w.u, V.stelle)).toEqual(V.vorlage); // Schluessel und Basen sind noch da
  });

  test('Bestellung: falscher Schluessel der Stelle, dieselbe Stelle zweimal, Groessen', async () => {
    const w = welt();
    const [a, b] = (w as any).stellen;
    await expect(neu(w.u, V.n, V.v, [{ ...a, schluessel: b.schluessel }, b])).rejects.toThrow('gehoert nicht zur Adresse');
    await expect(neu(w.u, V.n, V.v, [a, a])).rejects.toThrow('zweimal');
    await expect(neu(w.u, 1, 1, [a, b])).rejects.toThrow('n oder v');
    await expect(neu(w.u, 16385, 1, [a, b])).rejects.toThrow('n oder v');
    expect(() => stelleSchluesselPruefen({ adresse: a.adresse, schluessel: 'zz' })).toThrow('Form');
  });

  test('neu ueberschreibt keine offene Bestellung (der Ausgeber koennte schon ausgegeben haben)', async () => {
    const w = welt();
    const best = await bestellt(w);
    await expect(neu(w.u, V.n, V.v, (w as any).stellen)).rejects.toThrow('schon eine Bestellung');
    const { bestellungAnzeigen } = require('../quantenSInhaberin');
    expect(await bestellungAnzeigen(w.u)).toEqual(best); // nach einem Neustart wieder zu zeigen
    await abholen(w.u, V.k, VAL);
    expect(await bestellungAnzeigen(w.u)).toBeNull();
  });

  test('zu grosses n fuer den Speicher oder die Kette: nichts geschrieben', async () => {
    const w = welt();
    await expect(neu(w.u, 4096, 1, (w as any).stellen)).rejects.toThrow('zu gross fuer den Speicher');
    await expect(neu(w.u, 4097, 1, (w as any).stellen)).rejects.toThrow('mehr Stellen');
    expect(w.speicher.size).toBe(0);
  });

  test('neu ueberschreibt keinen angenommenen Token; vergessen nicht, solange er auf der Kette steht', async () => {
    const w = welt();
    await bestellt(w);
    await abholen(w.u, V.k, VAL);
    await expect(neu(w.u, V.n, V.v, (w as any).stellen)).rejects.toThrow('schon einen angenommenen Token');
    await expect(vergessen(w.u)).rejects.toThrow('noch auf der Kette');
    w.kette = null; // eingeloest oder tot
    await vergessen(w.u);
    expect(w.speicher.size).toBe(0);
  });

  test('abholen: nur https, strenge Felder, Groesse, fremdes K, schon gebunden', async () => {
    const bereit = async () => {
      const w = welt();
      await bestellt(w);
      return w;
    };
    let w = await bereit();
    await expect(abholen(w.u, V.k, [{ ...VAL[0], api: 'http://v1.test/api' }, VAL[1]])).rejects.toThrow('nur https');
    await expect(abholen(w.u, V.k, [{ ...VAL[0], api: 'https://x@v1.test/api' }, VAL[1]])).rejects.toThrow('nur https');
    await expect(abholen(w.u, 'kein K', VAL)).rejects.toThrow('K');
    await expect(abholen(w.u, V.k, [VAL[0], VAL[0]])).rejects.toThrow('Validatoren');
    w.antwort = (url) => (url.includes('v2.test') ? { status: 200, text: JSON.stringify({ ...V.abschnitte[1].abschnitt, extra: 1 }) } : null);
    await expect(abholen(w.u, V.k, VAL)).rejects.toThrow('Felder');
    w.antwort = (url) => (url.includes('v1.test') ? { status: 200, text: 'x'.repeat(4 * 1024 * 1024 + 1) } : null);
    await expect(abholen(w.u, V.k, VAL)).rejects.toThrow('zu gross');
    w.antwort = (url) => (url.includes('/note') ? { status: 200, text: JSON.stringify({ ...w.kette, k: '0'.repeat(64) }) } : null);
    await expect(abholen(w.u, V.k, VAL)).rejects.toThrow('fremdes K');
    w.antwort = () => null;
    w.kette = { ...w.kette!, gebunden: true };
    await expect(abholen(w.u, V.k, VAL)).rejects.toThrow('BEFUND');
    // Abschnitte in falscher Reihenfolge: schon die Form passt nicht.
    w = await bereit();
    await expect(abholen(w.u, V.k, [VAL[1], VAL[0]])).rejects.toThrow('Abschnitt 1 hat nicht die Form');
    // Die App vertraut anderen Validatoren als denen, die unterschrieben haben.
    await expect(
      abholen(w.u, V.k, [
        { adresse: VAL[1].adresse, api: VAL[0].api },
        { adresse: VAL[0].adresse, api: VAL[1].api },
      ]),
    ).rejects.toThrow('nicht von Validator 1');
    expect(JSON.parse(w.speicher.get('aequitas.quantenS.inhaberin.zustand')!).k).toBeUndefined();
  });

  test('einloesen: Bindung auf der Kette passt nicht, Token fremd oder angemeldet', async () => {
    const w = welt();
    await bestellt(w);
    await abholen(w.u, V.k, VAL);
    const gut = { ...w.kette! };
    w.kette = { ...gut, gebunden: true, d: '0'.repeat(V.n) };
    await expect(einloesen(w.u, V.stelle)).rejects.toThrow('BEFUND: der Token ist gebunden, aber im Geraet fehlt die Maske');
    w.kette = { ...gut, inhaber: VAL[0].adresse };
    await expect(einloesen(w.u, V.stelle)).rejects.toThrow('passt nicht zum Geraet');
    w.kette = { ...gut, anmeldung: { b: 0 } };
    await expect(einloesen(w.u, V.stelle)).rejects.toThrow('schon angemeldet');
    // Nach dem Einloesen nochmal eine Stelle waehlen: so steht der Token wirklich auf der Kette.
    w.kette = { k: V.k, tot: true, urteil: 'eingeloest' };
    await expect(einloesen(w.u, V.stelle)).rejects.toThrow('bereits eingeloest');
    w.kette = { k: V.k, tot: true, urteil: 'tot' };
    await expect(einloesen(w.u, V.stelle)).rejects.toThrow('Urteil der Kette');
    w.kette = { k: V.k, tot: true, urteil: 'abgelaufen' };
    await expect(einloesen(w.u, V.stelle)).rejects.toThrow('abgelaufen; der Wert ging');
    w.kette = { k: V.k, tot: true };
    await expect(einloesen(w.u, V.stelle)).rejects.toThrow('beendet');
    w.kette = { ...gut, tot: true };
    await expect(einloesen(w.u, V.stelle)).rejects.toThrow('beendet');
    w.kette = null;
    await expect(einloesen(w.u, V.stelle)).rejects.toThrow('nicht (mehr) auf der Kette');
    expect(w.posts.length).toBe(0);
  });

  test('einloesen: die Bindung auf der Kette weicht von der Maske im Geraet ab', async () => {
    const w = welt();
    await bestellt(w);
    await abholen(w.u, V.k, VAL);
    await einloesen(w.u, V.stelle);
    w.kette = { ...w.kette!, d: V.d.replace(/^./, (c: string) => (c === '0' ? '1' : '0')) };
    await expect(einloesen(w.u, V.stelle)).rejects.toThrow('BEFUND: die Bindung auf der Kette passt nicht zum Geraet');
  });

  test('API-Adresse', () => {
    expect(apiPruefen('https://knoten.test/api/')).toBe('https://knoten.test/api');
    expect(apiPruefen('http://localhost:8080/api')).toBe('http://localhost:8080/api');
    for (const roh of ['http://knoten.test/api', 'ftp://x', 'https://u:p@x', 'https://x/api?k=1', 'kein']) {
      expect(() => apiPruefen(roh)).toThrow();
    }
  });
});

describe('App als Inhaberin: Eingaben der Seite', () => {
  test('Stelle und Validatoren lesen', () => {
    const { stelleLesen, validatorenLesen } = require('../quantenSInhaberin');
    const s = stelle(0x31);
    expect(stelleLesen(` ${s.adresse.toUpperCase().replace('0X', '0x')}=0x${s.schluessel} `)).toEqual(s);
    expect(() => stelleLesen(s.adresse)).toThrow('Form');
    expect(() => stelleLesen(`${s.adresse}=${s.schluessel}=x`)).toThrow('Form');
    expect(() => stelleLesen(`${stelle(0x32).adresse}=${s.schluessel}`)).toThrow('gehoert nicht zur Adresse');
    expect(validatorenLesen(`${VAL[0].adresse}=${VAL[0].api}\n${VAL[1].adresse}=${VAL[1].api}/`)).toEqual(VAL);
    expect(validatorenLesen(`${VAL[0].adresse}=${VAL[0].api}, ${VAL[1].adresse}=${VAL[1].api}`)).toEqual(VAL);
    expect(() => validatorenLesen('')).toThrow('mindestens einer');
    expect(() => validatorenLesen(`${VAL[0].adresse}`)).toThrow('Form');
    expect(() => validatorenLesen(`kein=https://v.test`)).toThrow('Form');
    expect(() => validatorenLesen(`${VAL[0].adresse}=http://v.test`)).toThrow('nur https');
  });
});

// P3/P5b: Pfand der Inhaberin -- die Menschen-Wallet gibt es (Knoten #675).
describe('App als Inhaberin: Pfand bei der Bindung', () => {
  const mensch = new ethers.Wallet('0x' + '77'.repeat(32));
  const geber = { adresse: mensch.address, unterschreiben: (m: string) => mensch.signMessage(m) };
  const D = 10_000_000;
  const P = 11_000_000; // pfand_bindung = D + 10 %

  test('Nachricht wie im Knoten (quantenSIPfandNachricht)', () => {
    expect(ipfandNachricht('0xAB' + '00'.repeat(19), 'a'.repeat(64), '0xCD' + '00'.repeat(19), D)).toBe(
      `aequitas-quanten-s-ipfand-v1|chain:1926|0xab${'00'.repeat(19)}|${'a'.repeat(64)}|0xcd${'00'.repeat(19)}|10000000`,
    );
  });

  test('bindet mit Pfandgeber: genau die Deckung der Kette, Unterschrift der Menschen-Wallet', async () => {
    const w = welt();
    await bestellt(w);
    await abholen(w.u, V.k, VAL);
    w.kette = { ...w.kette!, deckung: D, pfand_bindung: P };
    // Ohne einen Ort, an dem das Geraet das K des Pfands behaelt, wird nichts gebunden (Nr. 224).
    await expect(einloesen(w.u, V.stelle, () => {}, { betrag: P, geber })).rejects.toThrow('keine Ablage');
    const m = new Map<string, string>();
    const ablage: Speicher = { lesen: async (k) => m.get(k) ?? null, schreiben: async (k, v) => void m.set(k, v), loeschen: async (k) => void m.delete(k) };
    w.u.ablage = { ...ablage, schreiben: async () => { throw new Error('Ablage voll'); } };
    await expect(einloesen(w.u, V.stelle, () => {}, { betrag: P, geber })).rejects.toThrow('Ablage voll');
    expect(w.posts).toHaveLength(0);
    w.u.ablage = ablage;
    // Gemerkt ist es, bevor die Bindung hinausgeht: auch wenn das Netz sie verschluckt.
    w.antwort = (url) => (url.endsWith('/s_binden') ? { status: 503, text: '' } : null);
    await expect(einloesen(w.u, V.stelle, () => {}, { betrag: P, geber })).rejects.toThrow('503');
    expect((await pfaenderLesen(ablage)).map((e) => e.k)).toEqual([V.k]);
    w.antwort = () => null;
    await einloesen(w.u, V.stelle, () => {}, { betrag: P, geber });
    const q = w.posts[0].body.quanten_w;
    expect(q.pfand_von).toBe(mensch.address.toLowerCase());
    expect(ethers.verifyMessage(ipfandNachricht(mensch.address, V.k, V.inhaberin, P), q.pfand_sig).toLowerCase()).toBe(mensch.address.toLowerCase());
    expect(q.wallet_sig).toBe(V.binden_sig); // die Bindung selbst unveraendert
  });

  test('bindet nicht, wenn Betrag, Pfandgeber oder Unterschrift nicht passen', async () => {
    const fall = async (kette: Record<string, unknown>, pfand: any, grund: string) => {
      const w = welt();
      await bestellt(w);
      await abholen(w.u, V.k, VAL);
      w.kette = { ...w.kette!, ...kette };
      await expect(einloesen(w.u, V.stelle, () => {}, pfand)).rejects.toThrow(grund);
      expect(w.posts).toHaveLength(0);
    };
    await fall({ deckung: D, pfand_bindung: P }, { betrag: D, geber }, 'Betrag passt nicht'); // ohne Aufschlag
    await fall({ deckung: D }, { betrag: P, geber }, 'Betrag passt nicht'); // Kette nennt keinen Betrag
    const fremd = new ethers.Wallet('0x' + '78'.repeat(32));
    await fall({ deckung: D, pfand_bindung: P }, { betrag: P, geber: { adresse: mensch.address, unterschreiben: (m: string) => fremd.signMessage(m) } }, 'Unterschrift passt nicht');
    await fall({ deckung: D, pfand_bindung: P }, { betrag: P, geber: { adresse: V.inhaberin, unterschreiben: (m: string) => mensch.signMessage(m) } }, 'Pfandgeber');
    await fall({ deckung: D, pfand_bindung: P }, { betrag: P, geber: { adresse: '0x12', unterschreiben: (m: string) => mensch.signMessage(m) } }, 'Pfandgeber');
  });

  test('pfandVorBindung: nur ab dem Stichtag, nur ungebunden, fail-closed ohne Deckung', async () => {
    const w = welt();
    await bestellt(w);
    await abholen(w.u, V.k, VAL);
    const status = (ab: unknown) => (w.antwort = (url) => (url === `${API}/status` ? { status: 200, text: JSON.stringify({ quanten_w: ab === undefined ? {} : { pfaender_ab: ab } }) } : null));
    status(undefined);
    expect(await pfandVorBindung(w.u)).toEqual({ noetig: false, betrag: 0 });
    status(5); // w.zeit = 0 ms -> 0 s < 5: noch nicht
    expect(await pfandVorBindung(w.u)).toEqual({ noetig: false, betrag: 0 });
    w.zeit = 5000;
    w.kette = { ...w.kette!, deckung: D, pfand_bindung: P };
    expect(await pfandVorBindung(w.u)).toEqual({ noetig: true, betrag: P });
    w.kette = { ...w.kette!, pfand_bindung: undefined };
    await expect(pfandVorBindung(w.u)).rejects.toThrow('Betrag');
    w.kette = { ...w.kette!, pfand_bindung: D }; // ohne Aufschlag: unplausibel
    await expect(pfandVorBindung(w.u)).rejects.toThrow('Betrag');
    w.kette = { ...w.kette!, deckung: D, pfand_bindung: P, gebunden: true };
    expect(await pfandVorBindung(w.u)).toEqual({ noetig: false, betrag: 0 });
  });

  test('ipfandZurueck: ohne Wallet und Unterschrift, nur K', async () => {
    const w = welt();
    await ipfandZurueck(w.u, V.k);
    expect(w.posts[0]).toEqual({ url: `${API}/quanten-w/s_ipfand_zurueck`, body: { wallet: '', zeit: 0, quanten_w: { k: V.k } } });
    await expect(ipfandZurueck(w.u, 'xyz')).rejects.toThrow('K');
  });
});

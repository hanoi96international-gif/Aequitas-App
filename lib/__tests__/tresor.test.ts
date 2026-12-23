// Tresor (lib/tresor.ts): Adresse und Satz byte-gleich mit der Kette
// (pq_ueberweisung_test.go), Senden mit genau dem, was die Kette prueft, und
// die Missbrauchsfaelle: fremde Phrase, falsche Adresse, Betrag ausser Bereich,
// an sich selbst, Fehlantwort, doppeltes Zahlen nach "unklar", ein Seed auf
// dem Geraet, der zu einem anderen Tresor gehoert als dem angezeigten, der
// Seed ohne Geraetesperre (ohne Biometrie, ohne Biometrie abgelegt, ohne
// gueltigen Merker, unter iOS ein alter Eintrag ohne Biometrie-Pflicht neben
// dem neuen), das Entfernen der Wallet, die Spur des Tresors in der eigenen
// Ablage (Nr. 137: fehlende Adresse bei stehender Spur ist "nicht lesbar").
jest.mock('expo-secure-store', () => {
  const m = new Map<string, string>();
  return {
    canUseBiometricAuthentication: jest.fn(() => false),
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
    setItemAsync: jest.fn(async (k: string, v: string) => void m.set(k, v)),
    getItemAsync: jest.fn(async (k: string) => m.get(k) ?? null),
    deleteItemAsync: jest.fn(async (k: string) => void m.delete(k)),
    __speicher: m,
  };
});
// Die eigene Ablage der App (lib/eigeneAblage.ts) haelt die Spur des Tresors
// (Nr. 137); hier ein Ersatz fuer AsyncStorage je Name.
const mockAsyncAblage = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (k: string) => mockAsyncAblage.get(k) ?? null),
    setItem: jest.fn(async (k: string, v: string) => void mockAsyncAblage.set(k, v)),
    removeItem: jest.fn(async (k: string) => void mockAsyncAblage.delete(k)),
    getAllKeys: jest.fn(async () => [...mockAsyncAblage.keys()]),
  },
}));
// Ohne Biometrie (wie in diesem Ersatz) fragt seedLaden erst die
// Geraetesperre ab (ensureDeviceAuthentication in lib/geraetesperre.ts). Hier ist sie
// eingerichtet und bestaetigt; die Tests zur Abfrage aendern das.
jest.mock('expo-local-authentication', () => ({
  getEnrolledLevelAsync: jest.fn(async () => 1),
  authenticateAsync: jest.fn(async () => ({ success: true })),
  SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC_WEAK: 2, BIOMETRIC_STRONG: 3 },
}));
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { ethers } from 'ethers';
import { geraetLesen, geraetSchreiben } from '../geraetSpeicher';
import { pqSeed } from '../pq';
import { tresorFehler } from '../tresorSenden';
import {
  TRESOR_ENTFERNT,
  TRESOR_WARTET,
  ausTresorSenden,
  prueferPQNachricht,
  prueferPQTeil,
  tresorAdresse,
  tresorAdresseAusSchluessel,
  tresorAdresseGelesen,
  tresorAndererWallet,
  tresorEinrichten,
  tresorNachricht,
  tresorSchluessel,
  tresorStand,
  tresorTxHash,
  tresorUnterzeichner,
  tresorUnterzeichnerFuer,
  tresorVergessen,
  verifierSatz,
} from '../tresor';

const SEED = new Uint8Array(32).fill(0x11);
const ADRESSE = '0x6b2b299810ed00feb61d8a1cc5b91b5caa93926b';
const PHRASE = 'test test test test test test test test test test test junk';
const WALLET = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266';
const AN = '0x00000000000000000000000000000000000000b2';

function antwort(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as any;
}

// Enger als die 120 s aus jest.config.js: Kein Test rechnet hier lange, und
// bliebe ein Einrichten oder Entfernen haengen, warteten viele Tests bis zur
// Grenze.
jest.setTimeout(10_000);

// Jeder Test beginnt mit leerem sicherem Speicher (kein offenes Senden).
beforeEach(() => {
  require('expo-secure-store').__speicher.clear();
  mockAsyncAblage.clear();
});

describe('wie die Kette', () => {
  it('Adresse zu Seed 0x11*32 (Go und Python rechnen dieselbe)', () => {
    expect(tresorAdresseAusSchluessel(tresorSchluessel(SEED).publicKey)).toBe(ADRESSE);
  });
  it('Satz wie pqUeberweisungNachricht', () => {
    expect(tresorNachricht('0xA', '0xB', '5', '7')).toBe('aequitas-pq-ueberweisung-v1|chain:1926|0xa|0xb|5|7');
  });
  it('Unterschrift wie im Pruefvektor des Knotens (deterministisch)', () => {
    const text = tresorNachricht(ADRESSE, AN, '1000000000000000000', '0');
    const sig = ml_dsa65.sign(ethers.toUtf8Bytes(text), tresorSchluessel(SEED).secretKey, { extraEntropy: false });
    expect(ethers.hexlify(sig).slice(2, 66)).toBe('6df4adaca42e6f0f8eaeb1a8f5e69cafa0f3b6ec379c2a2d0ca4d015f569e78a');
  });
});

describe('Senden', () => {
  it('schickt genau, was die Kette prueft', async () => {
    const f = jest.fn(async (url: string) =>
      url.includes('/pq/stand') ? antwort(200, { ueberweisung_ab: 1794938400, nonce: '3', guthaben: 50 }) : antwort(200, { ok: true }),
    );
    const r = await ausTresorSenden(AN, 2n * 10n ** 18n, { von: ADRESSE, seed: SEED, fetchFn: f as any });
    expect(r.ok).toBe(true);
    const [, init] = (f as jest.Mock).mock.calls[1];
    const b = JSON.parse(init.body);
    expect(b.von).toBe(ADRESSE);
    expect(b.an).toBe(AN);
    expect(b.wei).toBe('2000000000000000000');
    expect(b.nonce).toBe(3);
    const text = tresorNachricht(ADRESSE, AN, b.wei, '3');
    expect(ml_dsa65.verify(ethers.getBytes('0x' + b.sig), ethers.toUtf8Bytes(text), ethers.getBytes('0x' + b.pub))).toBe(true);
    expect(r.txHash).toBe(tresorTxHash(text));
    expect(typeof r.erledigt).toBe('function');
  });
  it('Unsinn wird nicht gesendet', async () => {
    const f = jest.fn();
    expect((await ausTresorSenden('0x123', 1n, { von: ADRESSE, seed: SEED, fetchFn: f as any })).meldung).toBe('adresse');
    expect((await ausTresorSenden(AN, 0n, { von: ADRESSE, seed: SEED, fetchFn: f as any })).meldung).toBe('betrag');
    expect((await ausTresorSenden(AN, 10n ** 30n + 1n, { von: ADRESSE, seed: SEED, fetchFn: f as any })).meldung).toBe('betrag');
    expect((await ausTresorSenden(ADRESSE, 1n, { von: ADRESSE, seed: SEED, fetchFn: f as any })).meldung).toBe('selbst');
    expect(f).not.toHaveBeenCalled();
  });
  it('Ablehnung der Kette kommt an', async () => {
    const f = jest.fn(async (url: string) =>
      url.includes('/pq/stand') ? antwort(200, { ueberweisung_ab: 1, nonce: '0', guthaben: 1 }) : antwort(409, { error: 'transfer failed: insufficient balance' }),
    );
    const r = await ausTresorSenden(AN, 10n ** 18n, { von: ADRESSE, seed: SEED, fetchFn: f as any });
    expect(r).toEqual({ ok: false, meldung: 'abgelehnt', grund: 'transfer failed: insufficient balance' });
  });
  it('Missbrauch: lehnt der Knoten mit dem Text einer Meldung der App ab, bleibt es seine Ablehnung', async () => {
    for (const text of ['offen_gebucht', 'offen_unklar', 'unklar', 'abgebrochen', 'zeit', 'netz']) {
      const f = jest.fn(async (url: string) =>
        url.includes('/pq/stand') ? antwort(200, { ueberweisung_ab: 1, nonce: '0', guthaben: 9 }) : antwort(400, { error: text }),
      );
      const r = await ausTresorSenden(AN, 10n ** 18n, { von: ADRESSE, seed: SEED, fetchFn: f as any });
      expect(r).toEqual({ ok: false, meldung: 'abgelehnt', grund: text });
      expect(tresorFehler(r)).toEqual({ key: 'tresor.fehler', grund: text });
    }
    const ohneText = jest.fn(async (url: string) => (url.includes('/pq/stand') ? antwort(200, { ueberweisung_ab: 1, nonce: '0', guthaben: 9 }) : antwort(400, null)));
    expect(await ausTresorSenden(AN, 10n ** 18n, { von: ADRESSE, seed: SEED, fetchFn: ohneText as any })).toEqual({ ok: false, meldung: 'abgelehnt', grund: 'HTTP 400' });
    const lang = jest.fn(async (url: string) =>
      url.includes('/pq/stand') ? antwort(200, { ueberweisung_ab: 1, nonce: '0', guthaben: 9 }) : antwort(400, { error: 'y'.repeat(5000) }),
    );
    expect((await ausTresorSenden(AN, 10n ** 18n, { von: ADRESSE, seed: SEED, fetchFn: lang as any })).grund).toHaveLength(200);
  });
  it('Frist vorbei: nach Biometrie und Unterschrift wird nichts mehr eingereicht', async () => {
    const f = jest.fn(async () => antwort(200, { ueberweisung_ab: 1, nonce: '0', guthaben: 9 }));
    const r = await ausTresorSenden(AN, 10n ** 18n, { von: ADRESSE, seed: SEED, fetchFn: f as any, bis: 1000, jetzt: () => 1001 });
    expect(r).toEqual({ ok: false, meldung: 'zeit' });
    expect(f).toHaveBeenCalledTimes(1);
    expect(String((f as jest.Mock).mock.calls[0][0])).toContain('/pq/stand');
    const g = jest.fn(async (url: string) => (url.includes('/pq/stand') ? antwort(200, { ueberweisung_ab: 1, nonce: '0', guthaben: 9 }) : antwort(200, { ok: true })));
    expect((await ausTresorSenden(AN, 10n ** 18n, { von: ADRESSE, seed: SEED, fetchFn: g as any, bis: 1000, jetzt: () => 1000 })).ok).toBe(true);
  });
  it('ohne sichere Antwort heisst es unklar, nie "nicht gesendet"', async () => {
    const text = tresorNachricht(ADRESSE, AN, '1000000000000000000', '4');
    const mit = (post: () => Promise<any>) =>
      jest.fn(async (url: string) => (url.includes('/pq/stand') ? antwort(200, { ueberweisung_ab: 1, nonce: '4', guthaben: 9 }) : post()));
    const unklar = { ok: false, meldung: 'unklar', txHash: tresorTxHash(text) };
    const netzfehler = mit(async () => {
      throw new Error('Network request failed');
    });
    expect(await ausTresorSenden(AN, 10n ** 18n, { von: ADRESSE, seed: SEED, fetchFn: netzfehler as any })).toEqual(unklar);
    for (const status of [502, 504]) {
      const f = mit(async () => antwort(status, { error: 'upstream timed out' }));
      expect(await ausTresorSenden(AN, 10n ** 18n, { von: ADRESSE, seed: SEED, fetchFn: f as any })).toEqual(unklar);
    }
    for (const body of [{}, { ok: 'true' }, null]) {
      const f = mit(async () => antwort(200, body));
      expect(await ausTresorSenden(AN, 10n ** 18n, { von: ADRESSE, seed: SEED, fetchFn: f as any })).toEqual(unklar);
    }
  });
  it('Knoten schickt Kopfzeilen, aber nie den Koerper: nach 20 s weiter, gebucht heisst das nicht', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    try {
      const nie = () => new Promise(() => {});
      const ohneKoerper = { ok: true, status: 200, json: nie } as any;
      const stand = tresorStand(ADRESSE, (async () => ohneKoerper) as any);
      await jest.advanceTimersByTimeAsync(20_000);
      expect(await stand).toBeNull();
      const f = jest.fn(async (url: string) => (url.includes('/pq/stand') ? antwort(200, { ueberweisung_ab: 1, nonce: '0', guthaben: 9 }) : ohneKoerper));
      const r = ausTresorSenden(AN, 10n ** 18n, { von: ADRESSE, seed: SEED, fetchFn: f as any });
      await jest.advanceTimersByTimeAsync(20_000);
      expect((await r).meldung).toBe('unklar');
    } finally {
      jest.useRealTimers();
    }
  });
  it('Biometrie abgebrochen: nichts gesendet', async () => {
    const SecureStore = require('expo-secure-store');
    SecureStore.getItemAsync.mockImplementationOnce(async () => {
      throw new Error('User canceled the authentication');
    });
    const f = jest.fn();
    expect(await ausTresorSenden(AN, 10n ** 18n, { von: ADRESSE, fetchFn: f as any })).toEqual({ ok: false, meldung: 'abgebrochen' });
    expect(f).not.toHaveBeenCalled();
  });
  it('Stand: Nonce und Guthaben muessen gueltig sein, ein fehlendes ueberweisung_ab heisst 0', async () => {
    const stand = (body: unknown) => tresorStand(ADRESSE, (async () => antwort(200, body)) as any);
    expect(await stand({ ueberweisung_ab: -5, nonce: '7', guthaben: 1.5 })).toEqual({ ab: 0, nonce: '7', guthaben: 1.5 });
    for (const nonce of ['01', '-1', '1e3', 7, null, undefined, '12345678901234567890']) {
      expect(await stand({ ueberweisung_ab: 1, nonce, guthaben: 1 })).toBeNull();
    }
    for (const guthaben of [-1, NaN, Infinity, '5', null, undefined]) {
      expect(await stand({ ueberweisung_ab: 1, nonce: '0', guthaben })).toBeNull();
    }
    expect(await stand(null)).toBeNull();
    expect(await tresorStand('kaputt', jest.fn() as any)).toBeNull();
  });
});

// Nach "unklar" darf ein erneutes Senden nicht doppelt zahlen (Pruefung von
// App #182, Mittel 1): Das offene Senden steht mit seiner Nonce im sicheren
// Speicher, bis die Person eine bestaetigte Buchung oder 'offen_gebucht'
// sieht. Erst dann ruft die Seite erledigt(); sieht sie es nicht, weil das
// Ergebnis zu spaet kam oder die Seite zu ist, bleibt der Eintrag.
describe('kein doppeltes Zahlen nach "unklar"', () => {
  const SecureStore = require('expo-secure-store');
  // Knoten mit Nonce-Zaehler: bucht, wenn die Nonce stimmt. Nach dem Buchen
  // antwortet er je nach k.antwort: 'ok' bestaetigt, 'weg' verliert die
  // Antwort, 'ohne' schickt 200 ohne {"ok":true}, 'fehler' meldet einen
  // Fehler (wie ein Knoten, der an den Leiter weiterleitet, obwohl der Leiter
  // gebucht hat).
  function knoten(start: number) {
    const k = { nonce: start, posts: [] as any[], antwort: 'ok' as 'ok' | 'weg' | 'ohne' | 'fehler' };
    const fetchFn = jest.fn(async (url: string, init?: any) => {
      if (url.includes('/pq/stand')) return antwort(200, { ueberweisung_ab: 1, nonce: String(k.nonce), guthaben: 50 });
      const b = JSON.parse(init.body);
      k.posts.push(b);
      if (b.nonce !== k.nonce) return antwort(409, { error: 'transfer failed: wrong nonce' });
      k.nonce += 1;
      if (k.antwort === 'weg') throw new Error('Network request failed');
      if (k.antwort === 'ohne') return antwort(200, {});
      if (k.antwort === 'fehler') return antwort(503, { error: 'Leiter nicht erreichbar' });
      return antwort(200, { ok: true });
    });
    return { k, fetchFn };
  }
  const sende = (fetchFn: any) => ausTresorSenden(AN, 10n ** 18n, { von: ADRESSE, seed: SEED, fetchFn });
  const OFFEN_GEBUCHT = { ok: false, meldung: 'offen_gebucht', erledigt: expect.any(Function) };
  const OFFEN_UNKLAR = { ok: false, meldung: 'offen_unklar', erledigt: expect.any(Function) };
  const EINTRAG = 'aequitas_pq_offen_' + ADRESSE;

  it('gebucht, aber die Antwort ging verloren: das zweite Senden reicht nichts ein', async () => {
    const { k, fetchFn } = knoten(4);
    k.antwort = 'weg';
    expect((await sende(fetchFn)).meldung).toBe('unklar');
    k.antwort = 'ok';
    const r = await sende(fetchFn);
    expect(r).toEqual(OFFEN_GEBUCHT);
    expect(k.posts).toHaveLength(1);
    expect(k.nonce).toBe(5);
    // Hat die Person das gesehen (erledigt) und will wirklich noch einmal
    // zahlen, kann sie es.
    await r.erledigt!();
    expect((await sende(fetchFn)).ok).toBe(true);
    expect(k.posts).toHaveLength(2);
    expect(k.posts[1].nonce).toBe(5);
  });

  it('gebucht, die Antwort ohne Bestaetigung: das zweite Senden reicht nichts ein', async () => {
    const { k, fetchFn } = knoten(4);
    k.antwort = 'ohne';
    expect((await sende(fetchFn)).meldung).toBe('unklar');
    k.antwort = 'ok';
    expect(await sende(fetchFn)).toEqual(OFFEN_GEBUCHT);
    expect(k.posts).toHaveLength(1);
  });

  it('abgelehnt, obwohl gebucht ist: der Eintrag bleibt, das zweite Senden reicht nichts ein', async () => {
    const { k, fetchFn } = knoten(4);
    k.antwort = 'fehler';
    expect(await sende(fetchFn)).toEqual({ ok: false, meldung: 'abgelehnt', grund: 'Leiter nicht erreichbar' });
    k.antwort = 'ok';
    expect(await sende(fetchFn)).toEqual(OFFEN_GEBUCHT);
    expect(k.posts).toHaveLength(1);
    expect(k.nonce).toBe(5);
  });

  it('nicht angekommen: das zweite Senden nimmt dieselbe Nonce, die Kette bucht hoechstens eines', async () => {
    const { k, fetchFn } = knoten(4);
    const verloren = jest.fn(async (url: string, init?: any) => (url.includes('/pq/stand') ? fetchFn(url, init) : Promise.reject(new Error('offline'))));
    expect((await sende(verloren)).meldung).toBe('unklar');
    expect(k.nonce).toBe(4);
    const r = await sende(fetchFn);
    expect(r.ok).toBe(true);
    expect(k.posts.map((b) => b.nonce)).toEqual([4]);
  });

  it('nach einer bestaetigten Buchung, die die Person sieht (erledigt), bleibt nichts offen', async () => {
    const { k, fetchFn } = knoten(0);
    const r = await sende(fetchFn);
    expect(r.ok).toBe(true);
    await r.erledigt!();
    expect(await geraetLesen(EINTRAG)).toBeNull();
    expect((await sende(fetchFn)).ok).toBe(true);
    expect(k.posts.map((b) => b.nonce)).toEqual([0, 1]);
  });

  it('bestaetigt, aber nach der Frist der Seite (erledigt nie gerufen): das naechste Senden reicht nichts ein', async () => {
    const { k, fetchFn } = knoten(7);
    // Die Bestaetigung kam erst, als die Seite schon "unklar" zeigte.
    expect((await sende(fetchFn)).ok).toBe(true);
    expect(await sende(fetchFn)).toEqual(OFFEN_GEBUCHT);
    expect(k.posts.map((b) => b.nonce)).toEqual([7]);
    expect(k.nonce).toBe(8);
  });

  it("'offen_gebucht', das die Person nicht sieht: der Eintrag bleibt, erst nach erledigt geht ein neues Senden", async () => {
    const { k, fetchFn } = knoten(2);
    k.antwort = 'weg';
    expect((await sende(fetchFn)).meldung).toBe('unklar');
    k.antwort = 'ok';
    // Die Seite war zu, als 'offen_gebucht' kam.
    expect(await sende(fetchFn)).toEqual(OFFEN_GEBUCHT);
    const r = await sende(fetchFn);
    expect(r).toEqual(OFFEN_GEBUCHT);
    expect(k.posts).toHaveLength(1);
    await r.erledigt!();
    expect((await sende(fetchFn)).ok).toBe(true);
    expect(k.posts.map((b) => b.nonce)).toEqual([2, 3]);
  });

  it('erledigt loescht nur den eigenen Eintrag, nicht den eines spaeteren Sendens', async () => {
    const { fetchFn } = knoten(0);
    const r = await sende(fetchFn);
    expect(r.ok).toBe(true);
    // Ein spaeteres Senden hat inzwischen seine Nonce gemerkt.
    await geraetSchreiben(EINTRAG, '{"nonce":"1"}');
    await r.erledigt!();
    expect(await geraetLesen(EINTRAG)).toBe('{"nonce":"1"}');
  });

  it('erledigt wirft nie; scheitert das Loeschen, bleibt der Eintrag', async () => {
    const { k, fetchFn } = knoten(0);
    const r = await sende(fetchFn);
    expect(r.ok).toBe(true);
    SecureStore.deleteItemAsync.mockImplementationOnce(async () => {
      throw new Error('Schluesselbund gesperrt');
    });
    await expect(r.erledigt!()).resolves.toBeUndefined();
    expect(await sende(fetchFn)).toEqual(OFFEN_GEBUCHT);
    expect(k.posts).toHaveLength(1);
  });

  it('abgelehnt: der Eintrag bleibt, bei gleicher Nonce wird erneut gesendet', async () => {
    const f = jest.fn(async (url: string) =>
      url.includes('/pq/stand') ? antwort(200, { ueberweisung_ab: 1, nonce: '2', guthaben: 1 }) : antwort(409, { error: 'transfer failed: insufficient balance' }),
    );
    const abgelehnt = { ok: false, meldung: 'abgelehnt', grund: 'transfer failed: insufficient balance' };
    expect(await sende(f)).toEqual(abgelehnt);
    expect(await sende(f)).toEqual(abgelehnt);
    expect(f.mock.calls.filter(([u]) => String(u).includes('/pq/ueberweisung'))).toHaveLength(2);
  });

  it('Speicher nicht les- oder schreibbar: nichts eingereicht', async () => {
    const { k, fetchFn } = knoten(0);
    SecureStore.getItemAsync.mockImplementationOnce(async () => {
      throw new Error('Schluesselbund gesperrt');
    });
    expect(await sende(fetchFn)).toEqual({ ok: false, meldung: 'speicher' });
    SecureStore.setItemAsync.mockImplementationOnce(async () => {
      throw new Error('Schluesselbund gesperrt');
    });
    expect(await sende(fetchFn)).toEqual({ ok: false, meldung: 'speicher' });
    expect(k.posts).toHaveLength(0);
  });

  it('Missbrauch: gebucht, dann ist der Eintrag unlesbar: kein zweites Einreichen ohne erledigt()', async () => {
    const { k, fetchFn } = knoten(4);
    k.antwort = 'weg';
    expect((await sende(fetchFn)).meldung).toBe('unklar');
    expect(k.nonce).toBe(5);
    await geraetSchreiben(EINTRAG, '{kaputt');
    k.antwort = 'ok';
    const aufrufe = fetchFn.mock.calls.length;
    const r = await sende(fetchFn);
    expect(r).toEqual(OFFEN_UNKLAR);
    // Die Person hat es nicht gesehen (Seite zu): wieder nichts.
    expect(await sende(fetchFn)).toEqual(OFFEN_UNKLAR);
    expect(fetchFn.mock.calls.length).toBe(aufrufe);
    expect(k.posts).toHaveLength(1);
    // Hat sie es gesehen (erledigt) und will wirklich noch einmal zahlen,
    // kann sie es.
    await r.erledigt!();
    expect(await geraetLesen(EINTRAG)).toBeNull();
    expect((await sende(fetchFn)).ok).toBe(true);
    expect(k.posts.map((b) => b.nonce)).toEqual([4, 5]);
  });

  it.each(['{"nonce":"x"}', '{"nonce":5}', '{"nonce":"01"}', '{"nonce":"12345678901234567890"}', 'null', '[]', '{kaputt', ''])(
    'unlesbarer Eintrag %j: offen_unklar, nichts eingereicht, der Eintrag bleibt bis erledigt()',
    async (roh) => {
      const { k, fetchFn } = knoten(0);
      await geraetSchreiben(EINTRAG, roh);
      expect(await sende(fetchFn)).toEqual(OFFEN_UNKLAR);
      expect(k.posts).toHaveLength(0);
      expect(await geraetLesen(EINTRAG)).toBe(roh);
    },
  );

  it('erledigt von offen_unklar loescht nur genau den unlesbaren Eintrag', async () => {
    const { fetchFn } = knoten(0);
    await geraetSchreiben(EINTRAG, '{kaputt');
    const r = await sende(fetchFn);
    expect(r).toEqual(OFFEN_UNKLAR);
    // Inzwischen steht ein anderer Eintrag da (lesbar oder nicht).
    for (const anderer of ['{"nonce":"1"}', '{kaputt2']) {
      await geraetSchreiben(EINTRAG, anderer);
      await r.erledigt!();
      expect(await geraetLesen(EINTRAG)).toBe(anderer);
    }
  });

  it('Frist vorbei nach dem Merken: nichts eingereicht, der Eintrag stoert das naechste Senden nicht', async () => {
    const { k, fetchFn } = knoten(3);
    expect(await ausTresorSenden(AN, 10n ** 18n, { von: ADRESSE, seed: SEED, fetchFn: fetchFn as any, bis: 1000, jetzt: () => 1001 })).toEqual({ ok: false, meldung: 'zeit' });
    expect(k.posts).toHaveLength(0);
    expect((await sende(fetchFn)).ok).toBe(true);
    expect(k.posts[0].nonce).toBe(3);
  });
});

describe('Einrichten', () => {
  it('nur mit der Phrase genau dieser Wallet', async () => {
    expect(await tresorEinrichten(PHRASE, '0x00000000000000000000000000000000000000a1')).toBeNull();
    expect(await tresorEinrichten('unsinn', WALLET)).toBeNull();
    expect(await tresorAdresse(WALLET)).toBeNull();
    const a = await tresorEinrichten(PHRASE, WALLET);
    expect(a).toMatch(/^0x[0-9a-f]{40}$/);
    expect(await tresorAdresse(WALLET)).toBe(a);
  });
});

// Der Wallet-Tab muss wissen, ob es einen Tresor gibt (lib/walletFaecher.ts):
// Ein unlesbarer Speicher oder ein kaputter Eintrag ist nie "keiner", sonst
// saehe der Tab eine Wallet mit Tresor als eine ohne und raete, einen neuen
// einzurichten.
describe('Tresor-Adresse lesen', () => {
  const SecureStore = require('expo-secure-store');
  const merk = 'aequitas_pq_tresor_' + WALLET;

  it('null ohne Eintrag, die Adresse nach dem Einrichten, auch mit grossgeschriebener Wallet', async () => {
    expect(await tresorAdresseGelesen(WALLET)).toBeNull();
    const a = await tresorEinrichten(PHRASE, WALLET);
    expect(await tresorAdresseGelesen(WALLET.toUpperCase().replace('0X', '0x'))).toBe(a);
  });

  it('wirft, wenn der Speicher nicht lesbar ist; tresorAdresse gibt dann null', async () => {
    await tresorEinrichten(PHRASE, WALLET);
    SecureStore.getItemAsync.mockImplementationOnce(async () => {
      throw new Error('Schluesselbund gesperrt');
    });
    await expect(tresorAdresseGelesen(WALLET)).rejects.toThrow();
    SecureStore.getItemAsync.mockImplementationOnce(async () => {
      throw new Error('Schluesselbund gesperrt');
    });
    expect(await tresorAdresse(WALLET)).toBeNull();
  });

  it.each(['', 'unsinn', '0x' + 'AB'.repeat(20), '0x' + 'ab'.repeat(19), ' 0x' + 'ab'.repeat(20)])('wirft bei einem Eintrag, der keine Adresse ist: %j', async (roh) => {
    await geraetSchreiben(merk, roh);
    await expect(tresorAdresseGelesen(WALLET)).rejects.toThrow('tresor_adresse_unlesbar');
    expect(await tresorAdresse(WALLET)).toBeNull();
  });
});

// Nr. 137: Unter Android gibt expo-secure-store einen Eintrag, den es nicht
// mehr entschluesseln kann, als null zurueck und loescht ihn. Ohne eine Spur
// ausserhalb des sicheren Speichers saehe der Wallet-Tab dann "kein Tresor".
// Die Spur liegt in der eigenen Ablage (AsyncStorage), ohne Adresse und ohne
// Geheimnis.
describe('Nr. 137: Spur des Tresors in der eigenen Ablage', () => {
  const SecureStore = require('expo-secure-store');
  const AsyncStorage = require('@react-native-async-storage/async-storage').default;
  const SPUR = /^aequitas\.tresor\.spur\.[0-9a-f]{32}$/;
  const spuren = () => [...mockAsyncAblage.keys()].filter((k) => k.startsWith('aequitas.tresor.spur.'));
  // Wie Android: der Eintrag der Adresse ist weg, alles andere bleibt.
  const adresseWeg = () => {
    for (const k of [...SecureStore.__speicher.keys()]) if (k.startsWith('aequitas_pq_tresor_')) SecureStore.__speicher.delete(k);
  };

  afterEach(() => {
    AsyncStorage.getItem.mockImplementation(async (k: string) => mockAsyncAblage.get(k) ?? null);
    AsyncStorage.setItem.mockImplementation(async (k: string, v: string) => void mockAsyncAblage.set(k, v));
    AsyncStorage.removeItem.mockImplementation(async (k: string) => void mockAsyncAblage.delete(k));
    SecureStore.deleteItemAsync.mockImplementation(async (k: string) => void SecureStore.__speicher.delete(k));
  });

  it('Einrichten legt genau eine Spur an: Name mit Hash der Wallet, Wert mit Hash der Tresor-Adresse, keine Adresse, kein Seed', async () => {
    const a = (await tresorEinrichten(PHRASE, WALLET))!;
    expect(spuren()).toHaveLength(1);
    const [name] = spuren();
    expect(name).toMatch(SPUR);
    expect(mockAsyncAblage.get(name)).toBe(ethers.id(a).slice(2, 34));
    const seed = SecureStore.__speicher.get('aequitas_pq_seed_v1');
    for (const geheim of [WALLET.slice(2), a.slice(2), seed]) {
      expect(name + '|' + mockAsyncAblage.get(name)).not.toContain(geheim.slice(0, 16));
    }
    // Dieselbe Spur fuer jede Schreibweise der Wallet.
    await tresorEinrichten(PHRASE, ethers.getAddress(WALLET));
    expect(spuren()).toEqual([name]);
  });

  it('Missbrauch (Android): fehlt die Adresse, steht aber die Spur, ist der Tresor nicht lesbar, nie "keiner"; neu eingerichtet ist er wieder da', async () => {
    const a = await tresorEinrichten(PHRASE, WALLET);
    adresseWeg();
    await expect(tresorAdresseGelesen(WALLET)).rejects.toThrow('tresor_adresse_unlesbar');
    await expect(tresorAdresseGelesen(ethers.getAddress(WALLET))).rejects.toThrow('tresor_adresse_unlesbar');
    // Die Tresor-Seite bietet dann das Einrichten an.
    expect(await tresorAdresse(WALLET)).toBeNull();
    expect(await tresorEinrichten(PHRASE, WALLET)).toBe(a);
    expect(await tresorAdresseGelesen(WALLET)).toBe(a);
  });

  it('Missbrauch: fehlt die Adresse und laesst sich die Ablage nicht lesen, ist der Tresor nicht lesbar, nie "keiner"', async () => {
    AsyncStorage.getItem.mockImplementation(async () => {
      throw new Error('AsyncStorage kaputt');
    });
    await expect(tresorAdresseGelesen(WALLET)).rejects.toThrow('tresor_adresse_unlesbar');
  });

  it('ohne Adresse und ohne Spur dieser Wallet: kein Tresor, auch wenn eine andere Wallet eine Spur hat', async () => {
    await tresorEinrichten(PHRASE, WALLET);
    expect(await tresorAdresseGelesen(AN)).toBeNull();
    expect(spuren()).toHaveLength(1);
  });

  it('ein Tresor von vor der Spur: das Lesen gibt die Adresse und traegt die Spur nach; fehlt danach die Adresse, ist er nicht lesbar', async () => {
    const a = await tresorEinrichten(PHRASE, WALLET);
    mockAsyncAblage.clear();
    expect(await tresorAdresseGelesen(WALLET)).toBe(a);
    expect(spuren()).toHaveLength(1);
    adresseWeg();
    await expect(tresorAdresseGelesen(WALLET)).rejects.toThrow('tresor_adresse_unlesbar');
  });

  it('scheitert das Nachtragen der Spur (Lesen oder Schreiben der Ablage), gibt das Lesen die Adresse trotzdem zurueck', async () => {
    const a = await tresorEinrichten(PHRASE, WALLET);
    mockAsyncAblage.clear();
    AsyncStorage.setItem.mockImplementation(async () => {
      throw new Error('AsyncStorage voll');
    });
    expect(await tresorAdresseGelesen(WALLET)).toBe(a);
    expect(spuren()).toEqual([]);
    AsyncStorage.getItem.mockImplementation(async () => {
      throw new Error('AsyncStorage kaputt');
    });
    expect(await tresorAdresseGelesen(WALLET)).toBe(a);
  });

  // Ohne Seed empfinge der Tresor sonst weiter Geld, das die App nicht senden kann.
  it.each([false, true])('Missbrauch: scheitert ein neues Einrichten, steht keine Adresse ohne Seed da (Tresor von vor der Spur: %s)', async (ohneSpur) => {
    const a = await tresorEinrichten(PHRASE, WALLET);
    if (ohneSpur) mockAsyncAblage.clear();
    SecureStore.setItemAsync.mockImplementationOnce(async () => {
      throw new Error('User canceled the authentication');
    });
    await expect(tresorEinrichten(PHRASE, WALLET)).rejects.toThrow('User canceled');
    expect(SecureStore.__speicher.has('aequitas_pq_seed_v1')).toBe(false);
    await expect(tresorAdresseGelesen(WALLET)).rejects.toThrow('tresor_adresse_unlesbar');
    expect(await tresorEinrichten(PHRASE, WALLET)).toBe(a);
    expect(await tresorAdresseGelesen(WALLET)).toBe(a);
  });

  it('laesst sich die Adresse vor dem Einrichten nicht lesen, gilt sie als vorhanden: Spur statt "keiner"', async () => {
    const a = await tresorEinrichten(PHRASE, WALLET);
    mockAsyncAblage.clear();
    const gesperrt = async () => {
      throw new Error('Schluesselbund gesperrt');
    };
    SecureStore.getItemAsync.mockImplementationOnce(gesperrt).mockImplementationOnce(gesperrt);
    SecureStore.setItemAsync.mockImplementationOnce(async () => {
      throw new Error('User canceled the authentication');
    });
    await expect(tresorEinrichten(PHRASE, WALLET)).rejects.toThrow('User canceled');
    await expect(tresorAdresseGelesen(WALLET)).rejects.toThrow('tresor_adresse_unlesbar');
    expect(await tresorEinrichten(PHRASE, WALLET)).toBe(a);
  });

  it('ein gemerkter Eintrag, der keine Adresse ist, gilt als vorhanden: bricht das Einrichten ab, heisst der Tresor "nicht lesbar"', async () => {
    await geraetSchreiben('aequitas_pq_tresor_' + WALLET, 'unsinn');
    SecureStore.setItemAsync.mockImplementationOnce(async () => {
      throw new Error('User canceled the authentication');
    });
    await expect(tresorEinrichten(PHRASE, WALLET)).rejects.toThrow('User canceled');
    expect(await geraetLesen('aequitas_pq_tresor_' + WALLET)).toBeNull();
    await expect(tresorAdresseGelesen(WALLET)).rejects.toThrow('tresor_adresse_unlesbar');
  });

  it('tresorAndererWallet: nur die Spur einer anderen Wallet zaehlt; eine unlesbare Ablage wirft', async () => {
    expect(await tresorAndererWallet(WALLET)).toBe(false);
    await tresorEinrichten(PHRASE, WALLET);
    mockAsyncAblage.set('aequitas.quantenS.inhaberin.chiffrate', 'x');
    expect(await tresorAndererWallet(ethers.getAddress(WALLET))).toBe(false);
    expect(await tresorAndererWallet(AN)).toBe(true);
    AsyncStorage.getAllKeys.mockImplementationOnce(async () => {
      throw new Error('AsyncStorage kaputt');
    });
    await expect(tresorAndererWallet(WALLET)).rejects.toThrow('AsyncStorage kaputt');
  });

  // iOS nach einer Neuinstallation: Der sichere Speicher bleibt, die Ablage nicht.
  it('Missbrauch: tresorAndererWallet erkennt ohne Spur einen Seed, von dem diese Wallet nichts weiss', async () => {
    SecureStore.canUseBiometricAuthentication.mockImplementation(() => true);
    try {
      await tresorEinrichten(PHRASE, WALLET);
    } finally {
      SecureStore.canUseBiometricAuthentication.mockImplementation(() => false);
    }
    mockAsyncAblage.clear();
    expect(await tresorAndererWallet(ethers.getAddress(WALLET))).toBe(false);
    expect(await tresorAndererWallet(AN)).toBe(true);
    // Nicht lesbar heisst vorhanden: beim Merker fragt die Seite lieber einmal
    // zu viel, bei der eigenen Adresse sperrt sie die Person nicht aus.
    const lesen = SecureStore.getItemAsync.getMockImplementation();
    const kaputt = (teil: string) =>
      SecureStore.getItemAsync.mockImplementation(async (k: string, o: unknown) => {
        if (k.includes(teil)) throw new Error('Keystore');
        return lesen(k, o);
      });
    try {
      kaputt('aequitas_pq_seed_bio_v1');
      expect(await tresorAndererWallet(AN)).toBe(true);
      kaputt('aequitas_pq_tresor_');
      expect(await tresorAndererWallet(WALLET)).toBe(false);
    } finally {
      SecureStore.getItemAsync.mockImplementation(lesen);
    }
    await tresorVergessen(WALLET);
    expect(await tresorAndererWallet(AN)).toBe(false);
  });

  it('scheitert beim Einrichten mit Biometrie die Spur, gilt der eigene Seed danach nicht als der einer anderen Wallet', async () => {
    SecureStore.canUseBiometricAuthentication.mockImplementation(() => true);
    const schreiben = AsyncStorage.setItem.getMockImplementation();
    AsyncStorage.setItem.mockImplementation(async () => {
      throw new Error('AsyncStorage voll');
    });
    try {
      await expect(tresorEinrichten(PHRASE, WALLET)).rejects.toThrow('AsyncStorage voll');
      expect(await tresorAndererWallet(WALLET)).toBe(false);
      AsyncStorage.setItem.mockImplementation(schreiben);
      expect(await tresorEinrichten(PHRASE, WALLET)).toBe(await tresorAdresseGelesen(WALLET));
      // Gelungen steht auch der Merker: Ohne Spur gilt der Seed fuer andere als fremd.
      mockAsyncAblage.clear();
      expect(await tresorAndererWallet(AN)).toBe(true);
    } finally {
      AsyncStorage.setItem.mockImplementation(schreiben);
      SecureStore.canUseBiometricAuthentication.mockImplementation(() => false);
    }
  });

  it('scheitert beim Einrichten die Spur, merkt die App keine Adresse und wirft', async () => {
    AsyncStorage.setItem.mockImplementation(async () => {
      throw new Error('AsyncStorage voll');
    });
    await expect(tresorEinrichten(PHRASE, WALLET)).rejects.toThrow('AsyncStorage voll');
    expect([...SecureStore.__speicher.keys()].filter((k: string) => k.startsWith('aequitas_pq_tresor_'))).toEqual([]);
    expect(await tresorAdresseGelesen(WALLET)).toBeNull();
  });

  it('Wallet entfernen loescht die Spur nach der Adresse; danach gibt es keinen Tresor, nicht "nicht lesbar"', async () => {
    await tresorEinrichten(PHRASE, WALLET);
    await tresorVergessen(ethers.getAddress(WALLET));
    expect(spuren()).toEqual([]);
    expect(await tresorAdresseGelesen(WALLET)).toBeNull();
  });

  it('ohne Wallet loescht tresorVergessen weder Adresse noch Spur', async () => {
    const a = await tresorEinrichten(PHRASE, WALLET);
    await tresorVergessen(null);
    expect(spuren()).toHaveLength(1);
    expect(await tresorAdresseGelesen(WALLET)).toBe(a);
  });

  it('scheitert das Loeschen der Adresse, bleibt die Spur stehen', async () => {
    const a = await tresorEinrichten(PHRASE, WALLET);
    SecureStore.deleteItemAsync.mockImplementation(async (k: string) => {
      if (k.startsWith('aequitas_pq_tresor_')) throw new Error('Could not delete');
      SecureStore.__speicher.delete(k);
    });
    await expect(tresorVergessen(WALLET)).rejects.toThrow('Could not delete');
    expect(spuren()).toHaveLength(1);
    expect(await tresorAdresseGelesen(WALLET)).toBe(a);
  });

  it('Missbrauch: scheitert das Loeschen der Spur, wirft tresorVergessen; bis zum naechsten Versuch ist der Tresor nicht lesbar, nie "keiner"', async () => {
    await tresorEinrichten(PHRASE, WALLET);
    AsyncStorage.removeItem.mockImplementation(async () => {
      throw new Error('AsyncStorage kaputt');
    });
    await expect(tresorVergessen(WALLET)).rejects.toThrow('AsyncStorage kaputt');
    await expect(tresorAdresseGelesen(WALLET)).rejects.toThrow('tresor_adresse_unlesbar');
    AsyncStorage.removeItem.mockImplementation(async (k: string) => void mockAsyncAblage.delete(k));
    await tresorVergessen(WALLET);
    expect(await tresorAdresseGelesen(WALLET)).toBeNull();
  });

  // H2 der Pruefung von App #209: Das Lesen hat die Adresse schon, da entfernt
  // die Person die Wallet (tresorVergessen loescht Adresse und Spur). Das
  // Nachtragen darf die Spur dann nicht stehen lassen.
  it.each([
    ['waehrend die Spur gelesen wird', 'getItem'],
    ['waehrend die Spur geschrieben wird', 'setItem'],
  ])('Missbrauch: Wallet entfernt %s -- keine Spur ohne Adresse, danach "kein Tresor"', async (_wann, schritt) => {
    const a = await tresorEinrichten(PHRASE, WALLET);
    mockAsyncAblage.clear(); // ein Tresor von vor der Spur: das Lesen traegt sie nach
    let einmal = true;
    let entfernt: Promise<void> = Promise.resolve();
    const echt = AsyncStorage[schritt].getMockImplementation();
    AsyncStorage[schritt].mockImplementation(async (k: string, v?: string) => {
      if (einmal && k.startsWith('aequitas.tresor.spur.')) {
        einmal = false;
        AsyncStorage[schritt].mockImplementation(echt);
        entfernt = tresorVergessen(WALLET);
        // Neben dem Schreiben kommt das Entfernen nur bis zur Adresse: Sie wartet auf die Spur.
        await (schritt === 'getItem' ? entfernt : new Promise((f) => setTimeout(f, 20)));
      }
      return echt(k, v);
    });
    expect(await tresorAdresseGelesen(WALLET)).toBe(a);
    await entfernt;
    expect(einmal).toBe(false);
    expect(spuren()).toEqual([]);
    expect(await tresorAdresseGelesen(WALLET)).toBeNull();
  });

  it('laesst sich die Adresse vor dem Schreiben der Spur nicht noch einmal lesen, gibt das Lesen die Adresse, und das naechste traegt die Spur nach', async () => {
    const a = await tresorEinrichten(PHRASE, WALLET);
    mockAsyncAblage.clear();
    const lesen = SecureStore.getItemAsync.getMockImplementation();
    let sperre = false;
    let geworfen = false;
    SecureStore.getItemAsync.mockImplementation(async (k: string, o?: unknown) => {
      if (sperre && k.startsWith('aequitas_pq_tresor_')) {
        sperre = false;
        geworfen = true;
        throw new Error('Schluesselbund gesperrt');
      }
      return lesen(k, o);
    });
    AsyncStorage.getItem.mockImplementationOnce(async () => {
      sperre = true;
      return null;
    });
    try {
      expect(await tresorAdresseGelesen(WALLET)).toBe(a);
    } finally {
      SecureStore.getItemAsync.mockImplementation(lesen);
    }
    expect(geworfen).toBe(true);
    expect(spuren()).toEqual([]);
    expect(await tresorAdresseGelesen(WALLET)).toBe(a);
    expect(spuren()).toHaveLength(1);
  });
});

// Der Seed gilt fuer das ganze Geraet, die Tresor-Adresse je Wallet. Nach
// Entfernen und neuem Import einer Wallet kann der Seed einer anderen Wallet
// auf dem Geraet liegen: dann wird weder gesendet noch unterschrieben.
describe('nur der Tresor, den die App zeigt', () => {
  const ANDERER = '0x' + '77'.repeat(20);
  const SecureStore = require('expo-secure-store');

  it('Senden: Seed ergibt einen anderen Tresor -- keine Nonce, keine Unterschrift, kein Einreichen', async () => {
    const f = jest.fn(async () => antwort(200, { ueberweisung_ab: 1, nonce: '0', guthaben: 9, ok: true }));
    SecureStore.getItemAsync.mockClear();
    SecureStore.setItemAsync.mockClear();
    SecureStore.deleteItemAsync.mockClear();
    expect(await ausTresorSenden(AN, 10n ** 18n, { von: ANDERER, seed: SEED, fetchFn: f as any })).toEqual({ ok: false, meldung: 'kein_tresor' });
    expect(f).not.toHaveBeenCalled();
    // Den Merker eines offenen Sendens liest und schreibt ein fremder Seed nicht
    // (der Seed kommt hier aus dem Test, nicht aus dem Speicher).
    expect(SecureStore.getItemAsync).not.toHaveBeenCalled();
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    expect(SecureStore.deleteItemAsync).not.toHaveBeenCalled();
  });

  it('Missbrauch: richtet eine zweite Wallet ihren Tresor ein, unterschreibt ihr Seed nie fuer die erste', async () => {
    const PHRASE_B = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
    const WALLET_B = ethers.Wallet.fromPhrase(PHRASE_B).address.toLowerCase();
    const a = await tresorEinrichten(PHRASE, WALLET);
    const b = await tresorEinrichten(PHRASE_B, WALLET_B);
    expect(a).toMatch(/^0x[0-9a-f]{40}$/);
    expect(b).toMatch(/^0x[0-9a-f]{40}$/);
    expect(b).not.toBe(a);
    // Fuer die erste Wallet ist weiter ihr Tresor gemerkt, auf dem Geraet liegt
    // aber der Seed der zweiten.
    expect(await tresorAdresse(WALLET)).toBe(a);
    expect(await tresorUnterzeichner(await tresorAdresse(WALLET))).toBeNull();
    expect((await tresorUnterzeichner(await tresorAdresse(WALLET_B)))?.address).toBe(b);
    const f = jest.fn();
    expect(await ausTresorSenden(AN, 10n ** 18n, { von: a as string, fetchFn: f as any })).toEqual({ ok: false, meldung: 'kein_tresor' });
    expect(f).not.toHaveBeenCalled();
    expect(await geraetLesen('aequitas_pq_offen_' + a)).toBeNull();
    expect(await geraetLesen('aequitas_pq_offen_' + b)).toBeNull();
  });

  it('Senden: ohne gueltige Tresor-Adresse wird der Seed gar nicht erst abgefragt', async () => {
    const f = jest.fn();
    SecureStore.getItemAsync.mockClear();
    for (const von of ['', '0x123', 'kaputt', null, undefined]) {
      expect(await ausTresorSenden(AN, 10n ** 18n, { von: von as any, fetchFn: f as any })).toEqual({ ok: false, meldung: 'kein_tresor' });
    }
    // An den eigenen Tresor: abgelehnt, bevor die Biometrie fragt.
    expect(await ausTresorSenden(ADRESSE.toUpperCase().replace('0X', '0x'), 1n, { von: ADRESSE, fetchFn: f as any })).toEqual({ ok: false, meldung: 'selbst' });
    expect(SecureStore.getItemAsync).not.toHaveBeenCalled();
    expect(f).not.toHaveBeenCalled();
  });

  it('Senden: Gross- und Kleinschreibung und Leerzeichen der Tresor-Adresse zaehlen nicht', async () => {
    const f = jest.fn(async (url: string) => (url.includes('/pq/stand') ? antwort(200, { ueberweisung_ab: 1, nonce: '0', guthaben: 9 }) : antwort(200, { ok: true })));
    const r = await ausTresorSenden(AN, 10n ** 18n, { von: '  ' + ADRESSE.toUpperCase().replace('0X', '0x') + ' ', seed: SEED, fetchFn: f as any });
    expect(r.ok).toBe(true);
    expect(JSON.parse((f as jest.Mock).mock.calls[1][1].body).von).toBe(ADRESSE);
  });

  it('Unterzeichner (Umzug, Code, Lebensnachweis im Tresor): nur fuer den erwarteten Tresor', async () => {
    const a = await tresorEinrichten(PHRASE, WALLET);
    expect(a).toMatch(/^0x[0-9a-f]{40}$/);
    const u = await tresorUnterzeichner(a);
    expect(u?.address).toBe(a);
    // Gross- und Kleinschreibung und Leerzeichen der erwarteten Adresse zaehlen nicht.
    expect((await tresorUnterzeichner('  ' + (a as string).toUpperCase().replace('0X', '0x') + ' '))?.address).toBe(a);
    expect(await tresorUnterzeichner(ANDERER)).toBeNull();
    SecureStore.getItemAsync.mockClear();
    for (const x of [null, undefined, '', '0x123']) expect(await tresorUnterzeichner(x)).toBeNull();
    expect(SecureStore.getItemAsync).not.toHaveBeenCalled();
  });

  it('Unterzeichner: ohne Seed auf dem Geraet keiner', async () => {
    SecureStore.getItemAsync.mockImplementationOnce(async () => null);
    expect(await tresorUnterzeichner(ADRESSE)).toBeNull();
  });

  // Die Schluessel, die getItemAsync seit dem letzten mockClear gelesen hat.
  const gelesen = () => SecureStore.getItemAsync.mock.calls.map((c: unknown[]) => c[0]);

  it('Unterzeichner fuer eine Wallet (Umzug, Aufnahme im Tresor): der Tresor dieser Wallet', async () => {
    const a = await tresorEinrichten(PHRASE, WALLET);
    expect(a).toMatch(/^0x[0-9a-f]{40}$/);
    expect((await tresorUnterzeichnerFuer(WALLET))?.address).toBe(a);
    // Die App kennt die Wallet in der Pruefsummen-Schreibweise.
    expect((await tresorUnterzeichnerFuer(ethers.getAddress(WALLET)))?.address).toBe(a);
  });

  it('Missbrauch: der Seed auf dem Geraet gehoert zum Tresor einer anderen Wallet -- kein Unterzeichner', async () => {
    const PHRASE_B = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
    const WALLET_B = ethers.Wallet.fromPhrase(PHRASE_B).address;
    const a = await tresorEinrichten(PHRASE, WALLET);
    const b = await tresorEinrichten(PHRASE_B, WALLET_B);
    expect(b).not.toBe(a);
    // Fuer die erste Wallet ist ihr Tresor gemerkt, auf dem Geraet liegt der Seed der zweiten.
    expect(await tresorAdresse(WALLET)).toBe(a);
    SecureStore.getItemAsync.mockClear();
    expect(await tresorUnterzeichnerFuer(WALLET)).toBeNull();
    expect(gelesen()).toContain('aequitas_pq_seed_v1');
    expect((await tresorUnterzeichnerFuer(WALLET_B))?.address).toBe(b);
  });

  it('Unterzeichner fuer eine Wallet ohne gemerkten Tresor: keiner, der Seed wird nicht abgefragt', async () => {
    await tresorEinrichten(PHRASE, WALLET);
    SecureStore.getItemAsync.mockClear();
    expect(await tresorUnterzeichnerFuer(ANDERER)).toBeNull();
    // Das Lesen der Tresor-Adresse scheitert: ebenso.
    SecureStore.getItemAsync.mockImplementationOnce(async () => {
      throw new Error('Speicher gesperrt');
    });
    expect(await tresorUnterzeichnerFuer(WALLET)).toBeNull();
    expect(gelesen()).not.toContain('aequitas_pq_seed_v1');
  });
});

// Audit B2: PQ-Teil einer Pruefer-Stimme. Saetze byte-gleich mit der Kette
// (x/humanity/keeper/pruefer_pq_test.go, TestPrueferPQ_FesterSatz).
describe('Pruefer-Stimme: PQ-Teil', () => {
  const M = '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01';
  const B = '0x' + 'cd'.repeat(20);
  const SATZ = 'aequitas-verifier-zulassung-v1|chain:1926|aufnahme|' + B + '|1800000000';

  it('Saetze wie die Kette', () => {
    expect(verifierSatz('aufnahme', B.toUpperCase().replace('0X', '0x'), 1800000000)).toBe(SATZ);
    expect(prueferPQNachricht(M, SATZ)).toBe(
      'aequitas-pruefer-pq-v1|chain:1926|0xabcdef0123456789abcdef0123456789abcdef01|' + SATZ,
    );
  });

  it('unterschreibt nur, wenn der Tresor-Schluessel die Zusage ist', async () => {
    const { publicKey } = tresorSchluessel(SEED);
    const hash = ethers.sha256(publicKey).slice(2);
    const t = await prueferPQTeil(M, SATZ, undefined as any, { seed: SEED, zusageHash: hash });
    expect(t).not.toBeNull();
    expect(t!.pub).toBe(ethers.hexlify(publicKey).slice(2));
    expect(t!.pub).toHaveLength(2 * 1952);
    expect(t!.sig).toHaveLength(2 * 3309);
    const msg = ethers.toUtf8Bytes(prueferPQNachricht(M, SATZ));
    expect(ml_dsa65.verify(ethers.getBytes('0x' + t!.sig), msg, publicKey)).toBe(true);
    // Ueber einen anderen Satz gilt sie nicht.
    expect(ml_dsa65.verify(ethers.getBytes('0x' + t!.sig), ethers.toUtf8Bytes(prueferPQNachricht(M, SATZ + '1')), publicKey)).toBe(false);
  });

  it('kein PQ-Teil ohne Zusage, mit fremder Zusage oder ohne Tresor', async () => {
    expect(await prueferPQTeil(M, SATZ, undefined as any, { seed: SEED, zusageHash: '' })).toBeNull();
    expect(await prueferPQTeil(M, SATZ, undefined as any, { seed: SEED, zusageHash: 'ab'.repeat(32) })).toBeNull();
    expect(await prueferPQTeil(M, SATZ, undefined as any, { seed: new Uint8Array(32).fill(0x22), zusageHash: ethers.sha256(tresorSchluessel(SEED).publicKey).slice(2) })).toBeNull();
    // Zusage vom Knoten: Netzfehler -> kein Teil.
    const kaputt = jest.fn(async () => { throw new Error('offline'); });
    expect(await prueferPQTeil(M, SATZ, kaputt as any, { seed: SEED })).toBeNull();
  });
});

describe('Seed auf dem Geraet: Geraetesperre und Wallet entfernen', () => {
  const SecureStore = require('expo-secure-store');
  const Sperre = require('expo-local-authentication');
  const SEED_NAME = 'aequitas_pq_seed_v1';
  const MERK_NAME = 'aequitas_pq_seed_bio_v1';
  const stand = (nonce: string) =>
    jest.fn(async (url: string) =>
      url.includes('/pq/stand') ? antwort(200, { ueberweisung_ab: 1794938400, nonce, guthaben: 50 }) : antwort(200, { ok: true }),
    );
  const eingereicht = (f: jest.Mock) => f.mock.calls.filter(([u]) => String(u).includes('/pq/ueberweisung'));

  beforeEach(() => {
    SecureStore.canUseBiometricAuthentication.mockImplementation(() => false);
    SecureStore.setItemAsync.mockImplementation(async (k: string, v: string) => void SecureStore.__speicher.set(k, v));
    SecureStore.getItemAsync.mockClear();
    SecureStore.getItemAsync.mockImplementation(async (k: string) => SecureStore.__speicher.get(k) ?? null);
    SecureStore.deleteItemAsync.mockImplementation(async (k: string) => void SecureStore.__speicher.delete(k));
    Sperre.getEnrolledLevelAsync.mockImplementation(async () => 1);
    Sperre.authenticateAsync.mockReset();
    Sperre.authenticateAsync.mockImplementation(async () => ({ success: true }));
  });

  it('ohne Biometrie: erst die Geraetesperre, dann der Seed', async () => {
    const adresse = await tresorEinrichten(PHRASE, WALLET);
    const reihe: string[] = [];
    Sperre.authenticateAsync.mockImplementation(async () => {
      reihe.push('sperre');
      return { success: true };
    });
    SecureStore.getItemAsync.mockImplementationOnce(async (k: string) => {
      reihe.push(k);
      return SecureStore.__speicher.get(k) ?? null;
    });
    expect((await tresorUnterzeichner(adresse))?.address).toBe(adresse);
    expect(reihe).toEqual(['sperre', SEED_NAME]);
  });

  it('Missbrauch: ohne Biometrie und ohne bestaetigte Geraetesperre kein Seed, keine Unterschrift, nichts eingereicht', async () => {
    const adresse = (await tresorEinrichten(PHRASE, WALLET))!;
    Sperre.authenticateAsync.mockImplementation(async () => ({ success: false }));
    SecureStore.getItemAsync.mockClear();
    const f = stand('0');
    expect(await ausTresorSenden(AN, 1n, { von: adresse, fetchFn: f as any })).toMatchObject({ ok: false, meldung: 'abgebrochen' });
    await expect(tresorUnterzeichner(adresse)).rejects.toThrow();
    // Der PQ-Teil einer Pruefer-Stimme kommt ebenso nicht zustande.
    const zusage = ethers.sha256(tresorSchluessel(pqSeed(PHRASE)).publicKey).slice(2);
    expect(await prueferPQTeil(WALLET, 'satz', undefined as any, { zusageHash: zusage })).toBeNull();
    expect(Sperre.authenticateAsync).toHaveBeenCalledTimes(3);
    expect(SecureStore.getItemAsync.mock.calls.filter(([k]: [string]) => k === SEED_NAME)).toHaveLength(0);
    expect(f).not.toHaveBeenCalled();
  });

  it('Missbrauch: scheitert schon die Frage nach der Bildschirmsperre (getEnrolledLevelAsync wirft), kein Seed, keine Unterschrift, nichts eingereicht', async () => {
    const adresse = (await tresorEinrichten(PHRASE, WALLET))!;
    Sperre.getEnrolledLevelAsync.mockImplementation(async () => {
      throw new Error('LocalAuthentication nicht verfuegbar');
    });
    SecureStore.getItemAsync.mockClear();
    const f = stand('0');
    expect(await ausTresorSenden(AN, 1n, { von: adresse, fetchFn: f as any })).toMatchObject({ ok: false, meldung: 'abgebrochen' });
    await expect(tresorUnterzeichner(adresse)).rejects.toThrow('LocalAuthentication nicht verfuegbar');
    expect(Sperre.authenticateAsync).not.toHaveBeenCalled();
    expect(SecureStore.getItemAsync.mock.calls.filter(([k]: [string]) => k === SEED_NAME)).toHaveLength(0);
    expect(f).not.toHaveBeenCalled();
  });

  it('mit Biometrie abgelegt (Merker) fragt der sichere Speicher selbst, nicht noch die Geraetesperre', async () => {
    SecureStore.canUseBiometricAuthentication.mockImplementation(() => true);
    SecureStore.setItemAsync.mockClear();
    const adresse = await tresorEinrichten(PHRASE, WALLET);
    expect(SecureStore.setItemAsync).toHaveBeenCalledWith(SEED_NAME, expect.any(String), expect.objectContaining({ requireAuthentication: true }));
    expect(await geraetLesen(MERK_NAME)).toBe('1');
    expect((await tresorUnterzeichner(adresse))?.address).toBe(adresse);
    expect(Sperre.authenticateAsync).not.toHaveBeenCalled();
    expect(SecureStore.getItemAsync).toHaveBeenCalledWith(SEED_NAME, expect.objectContaining({ requireAuthentication: true }));
  });

  it('ohne Biometrie abgelegt: kein Merker', async () => {
    SecureStore.setItemAsync.mockClear();
    await tresorEinrichten(PHRASE, WALLET);
    expect(SecureStore.setItemAsync).toHaveBeenCalledWith(SEED_NAME, expect.any(String), expect.objectContaining({ requireAuthentication: false }));
    expect(await geraetLesen(MERK_NAME)).toBeNull();
  });

  // expo-secure-store gibt einen Eintrag ohne Biometrie-Pflicht beim Lesen
  // ohne Frage heraus, auch mit requireAuthentication: true (Kommentar an
  // seedLaden). Der Ersatz oben tut dasselbe: Er fragt nie.
  it('Missbrauch: ohne Biometrie abgelegt, danach Biometrie eingerichtet: erst die Geraetesperre, sonst kein Seed und nichts eingereicht', async () => {
    const adresse = (await tresorEinrichten(PHRASE, WALLET))!;
    SecureStore.canUseBiometricAuthentication.mockImplementation(() => true);
    Sperre.authenticateAsync.mockImplementation(async () => ({ success: false }));
    SecureStore.getItemAsync.mockClear();
    const f = stand('0');
    await expect(tresorUnterzeichner(adresse)).rejects.toThrow();
    expect(await ausTresorSenden(AN, 1n, { von: adresse, fetchFn: f as any })).toMatchObject({ ok: false, meldung: 'abgebrochen' });
    expect(Sperre.authenticateAsync).toHaveBeenCalledTimes(2);
    expect(SecureStore.getItemAsync.mock.calls.filter(([k]: [string]) => k === SEED_NAME)).toHaveLength(0);
    expect(f).not.toHaveBeenCalled();

    // Bestaetigt die Person die Geraetesperre, kommt der Seed danach.
    const reihe: string[] = [];
    Sperre.authenticateAsync.mockImplementation(async () => {
      reihe.push('sperre');
      return { success: true };
    });
    SecureStore.getItemAsync.mockImplementation(async (k: string) => {
      if (k === SEED_NAME) reihe.push(k);
      return SecureStore.__speicher.get(k) ?? null;
    });
    expect((await tresorUnterzeichner(adresse))?.address).toBe(adresse);
    expect(reihe).toEqual(['sperre', SEED_NAME]);
  });

  it('Missbrauch: Seed aus einer Version vor dem Merker, Geraet mit Biometrie: erst die Geraetesperre', async () => {
    SecureStore.__speicher.set(SEED_NAME, ethers.hexlify(pqSeed(PHRASE)).slice(2));
    const adresse = tresorAdresseAusSchluessel(tresorSchluessel(pqSeed(PHRASE)).publicKey);
    SecureStore.canUseBiometricAuthentication.mockImplementation(() => true);
    Sperre.authenticateAsync.mockImplementation(async () => ({ success: false }));
    SecureStore.getItemAsync.mockClear();
    await expect(tresorUnterzeichner(adresse)).rejects.toThrow();
    expect(SecureStore.getItemAsync.mock.calls.filter(([k]: [string]) => k === SEED_NAME)).toHaveLength(0);
    Sperre.authenticateAsync.mockImplementation(async () => ({ success: true }));
    expect((await tresorUnterzeichner(adresse))?.address).toBe(adresse);
  });

  it('Missbrauch: Merker unlesbar oder mit anderem Wert: erst die Geraetesperre', async () => {
    SecureStore.canUseBiometricAuthentication.mockImplementation(() => true);
    const adresse = (await tresorEinrichten(PHRASE, WALLET))!;
    Sperre.authenticateAsync.mockImplementation(async () => ({ success: false }));
    SecureStore.getItemAsync.mockImplementation(async (k: string) => {
      if (k.startsWith(MERK_NAME)) throw new Error('Could not read');
      return SecureStore.__speicher.get(k) ?? null;
    });
    await expect(tresorUnterzeichner(adresse)).rejects.toThrow();
    SecureStore.getItemAsync.mockImplementation(async (k: string) => SecureStore.__speicher.get(k) ?? null);
    for (const wert of ['0', 'ja', ' 1', '1 ', 'true']) {
      await geraetSchreiben(MERK_NAME, wert);
      await expect(tresorUnterzeichner(adresse)).rejects.toThrow();
    }
    expect(Sperre.authenticateAsync).toHaveBeenCalledTimes(6);
  });

  it('Missbrauch: Merker gesetzt, das Geraet kann jetzt keine Biometrie (abgeschaltet): erst die Geraetesperre', async () => {
    SecureStore.canUseBiometricAuthentication.mockImplementation(() => true);
    const adresse = (await tresorEinrichten(PHRASE, WALLET))!;
    expect(await geraetLesen(MERK_NAME)).toBe('1');
    SecureStore.canUseBiometricAuthentication.mockImplementation(() => false);
    Sperre.authenticateAsync.mockImplementation(async () => ({ success: false }));
    SecureStore.getItemAsync.mockClear();
    await expect(tresorUnterzeichner(adresse)).rejects.toThrow();
    expect(Sperre.authenticateAsync).toHaveBeenCalledTimes(1);
    expect(SecureStore.getItemAsync.mock.calls.filter(([k]: [string]) => k === SEED_NAME)).toHaveLength(0);
  });

  it('Einrichten ohne Biometrie nach Einrichten mit Biometrie: Merker weg, danach erst die Geraetesperre', async () => {
    SecureStore.canUseBiometricAuthentication.mockImplementation(() => true);
    const adresse = await tresorEinrichten(PHRASE, WALLET);
    expect(await geraetLesen(MERK_NAME)).toBe('1');
    SecureStore.canUseBiometricAuthentication.mockImplementation(() => false);
    expect(await tresorEinrichten(PHRASE, WALLET)).toBe(adresse);
    expect(await geraetLesen(MERK_NAME)).toBeNull();
    SecureStore.canUseBiometricAuthentication.mockImplementation(() => true);
    expect((await tresorUnterzeichner(adresse))?.address).toBe(adresse);
    expect(Sperre.authenticateAsync).toHaveBeenCalledTimes(1);
  });

  it('Missbrauch: scheitert beim Einrichten das Loeschen des Merkers, schreibt es keinen Seed', async () => {
    SecureStore.canUseBiometricAuthentication.mockImplementation(() => true);
    await tresorEinrichten(PHRASE, WALLET);
    const vorher = SecureStore.__speicher.get(SEED_NAME);
    SecureStore.canUseBiometricAuthentication.mockImplementation(() => false);
    SecureStore.deleteItemAsync.mockImplementation(async (k: string) => {
      if (k.startsWith(MERK_NAME)) throw new Error('Could not delete');
      SecureStore.__speicher.delete(k);
    });
    SecureStore.setItemAsync.mockClear();
    const andere = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
    await expect(tresorEinrichten(andere, ethers.Wallet.fromPhrase(andere).address)).rejects.toThrow('Could not delete');
    expect(SecureStore.setItemAsync.mock.calls.filter(([k]: [string]) => k === SEED_NAME)).toHaveLength(0);
    expect(SecureStore.__speicher.get(SEED_NAME)).toBe(vorher);
    expect(await geraetLesen(MERK_NAME)).toBe('1');
  });

  // Nachbildung von expo-secure-store 15 unter iOS (ios/SecureStoreModule.swift,
  // get und set): je Name ein Eintrag mit und einer ohne Biometrie-Pflicht.
  // Lesen nimmt zuerst den ohne Pflicht und fragt dafuer nicht, dann den mit
  // Pflicht; dafuer fragt das Geraet. Schreiben legt den Eintrag der
  // verlangten Art an und loescht danach den anderen; gibt es den Eintrag der
  // verlangten Art schon, aendert es nur ihn. Loeschen entfernt beide.
  function iosSchluesselbund() {
    const mit = new Map<string, string>();
    const ohne = new Map<string, string>();
    const gefragt: string[] = [];
    SecureStore.setItemAsync.mockImplementation(async (k: string, v: string, o?: { requireAuthentication?: boolean }) => {
      const [ziel, anderer] = o?.requireAuthentication ? [mit, ohne] : [ohne, mit];
      const neu = !ziel.has(k);
      ziel.set(k, v);
      if (neu) anderer.delete(k);
    });
    SecureStore.getItemAsync.mockImplementation(async (k: string) => {
      if (ohne.has(k)) return ohne.get(k);
      if (!mit.has(k)) return null;
      gefragt.push(k);
      return mit.get(k);
    });
    SecureStore.deleteItemAsync.mockImplementation(async (k: string) => {
      mit.delete(k);
      ohne.delete(k);
    });
    return { mit, ohne, gefragt };
  }

  it('Missbrauch: liegt der Seed unter iOS mit und ohne Biometrie-Pflicht (App mitten im Schreiben beendet), liest seedLaden ihn nach neuem Einrichten nur mit Frage', async () => {
    const bund = iosSchluesselbund();
    const alt = ethers.hexlify(pqSeed(PHRASE)).slice(2);
    bund.ohne.set(SEED_NAME, alt);
    bund.mit.set(SEED_NAME, alt);
    SecureStore.canUseBiometricAuthentication.mockImplementation(() => true);
    const adresse = await tresorEinrichten(PHRASE, WALLET);
    expect(await geraetLesen(MERK_NAME)).toBe('1');
    expect(bund.ohne.has(SEED_NAME)).toBe(false);
    expect((await tresorUnterzeichner(adresse))?.address).toBe(adresse);
    // Ohne Abfrage der Geraetesperre kam der Seed aus dem Eintrag mit Pflicht.
    expect(Sperre.authenticateAsync).not.toHaveBeenCalled();
    expect(bund.gefragt).toEqual([SEED_NAME]);
  });

  it('Missbrauch: meldet beim Einrichten das Loeschen des alten Seeds einen Fehler, schreibt es keinen neuen und setzt keinen Merker', async () => {
    await tresorEinrichten(PHRASE, WALLET);
    const vorher = SecureStore.__speicher.get(SEED_NAME);
    SecureStore.canUseBiometricAuthentication.mockImplementation(() => true);
    SecureStore.deleteItemAsync.mockImplementation(async (k: string) => {
      if (k === SEED_NAME) throw new Error('Could not delete');
      SecureStore.__speicher.delete(k);
    });
    SecureStore.setItemAsync.mockClear();
    const andere = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
    await expect(tresorEinrichten(andere, ethers.Wallet.fromPhrase(andere).address)).rejects.toThrow('Could not delete');
    expect(SecureStore.setItemAsync.mock.calls.filter(([k]: [string]) => k === SEED_NAME)).toHaveLength(0);
    expect(SecureStore.__speicher.get(SEED_NAME)).toBe(vorher);
    expect(await geraetLesen(MERK_NAME)).toBeNull();
  });

  // Unter Android fragt schon das Schreiben mit Biometrie-Pflicht nach der
  // Biometrie; bricht die Person ab, wirft setItemAsync.
  it('Missbrauch: ohne Biometrie eingerichtet, dann mit Biometrie neu eingerichtet und das Schreiben abgebrochen: kein Merker, kein Seed, danach erst die Geraetesperre', async () => {
    const adresse = (await tresorEinrichten(PHRASE, WALLET))!;
    SecureStore.canUseBiometricAuthentication.mockImplementation(() => true);
    SecureStore.setItemAsync.mockImplementation(async (k: string, v: string) => {
      if (k === SEED_NAME) throw new Error('Authentication canceled');
      SecureStore.__speicher.set(k, v);
    });
    await expect(tresorEinrichten(PHRASE, WALLET)).rejects.toThrow('Authentication canceled');
    expect(await geraetLesen(MERK_NAME)).toBeNull();
    expect(SecureStore.__speicher.has(SEED_NAME)).toBe(false);
    Sperre.authenticateAsync.mockImplementation(async () => ({ success: false }));
    SecureStore.getItemAsync.mockClear();
    await expect(tresorUnterzeichner(adresse)).rejects.toThrow();
    expect(SecureStore.getItemAsync.mock.calls.filter(([k]: [string]) => k === SEED_NAME)).toHaveLength(0);
    Sperre.authenticateAsync.mockImplementation(async () => ({ success: true }));
    expect(await tresorUnterzeichner(adresse)).toBeNull();
  });

  it('Missbrauch: unter iOS meldet beim Einrichten das Loeschen des alten Seeds keinen Fehler, der alte bleibt: es wirft, schreibt keinen neuen und setzt keinen Merker', async () => {
    await tresorEinrichten(PHRASE, WALLET);
    const vorher = SecureStore.__speicher.get(SEED_NAME);
    SecureStore.canUseBiometricAuthentication.mockImplementation(() => true);
    SecureStore.deleteItemAsync.mockImplementation(async (k: string) => {
      if (k !== SEED_NAME) SecureStore.__speicher.delete(k);
    });
    SecureStore.setItemAsync.mockClear();
    const andere = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
    await expect(tresorEinrichten(andere, ethers.Wallet.fromPhrase(andere).address)).rejects.toThrow('Seed nicht geloescht');
    expect(SecureStore.setItemAsync.mock.calls.filter(([k]: [string]) => k === SEED_NAME)).toHaveLength(0);
    expect(SecureStore.__speicher.get(SEED_NAME)).toBe(vorher);
    expect(await geraetLesen(MERK_NAME)).toBeNull();
  });

  it('Wallet entfernen: Seed, sein Merker und gemerkte Adresse sind weg, der Merker des offenen Sendens bleibt', async () => {
    SecureStore.canUseBiometricAuthentication.mockImplementation(() => true);
    const adresse = (await tresorEinrichten(PHRASE, WALLET))!;
    expect(await geraetLesen(MERK_NAME)).toBe('1');
    await geraetSchreiben('aequitas_pq_offen_' + adresse, JSON.stringify({ nonce: '4' }));
    // Der Kontext gibt die Adresse so weiter, wie die Wallet sie speichert (mit Pruefsumme).
    await tresorVergessen(ethers.getAddress(WALLET));
    expect(SecureStore.__speicher.has(SEED_NAME)).toBe(false);
    expect([...SecureStore.__speicher.keys()].filter((k: string) => k.startsWith(MERK_NAME))).toEqual([]);
    expect(await tresorAdresse(WALLET)).toBeNull();
    expect(await geraetLesen('aequitas_pq_offen_' + adresse)).toBe(JSON.stringify({ nonce: '4' }));
  });

  it('Missbrauch: nach dem Entfernen unterschreibt das Geraet fuer den Tresor nichts mehr, auch wenn jemand seine Adresse kennt', async () => {
    const adresse = (await tresorEinrichten(PHRASE, WALLET))!;
    await tresorVergessen(WALLET);
    const f = stand('0');
    expect(await ausTresorSenden(AN, 1n, { von: adresse, fetchFn: f as any })).toMatchObject({ ok: false, meldung: 'kein_tresor' });
    expect(await tresorUnterzeichner(adresse)).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });

  it('nach dem Entfernen und erneuten Einrichten schuetzt der Merker weiter vor doppeltem Zahlen', async () => {
    const adresse = (await tresorEinrichten(PHRASE, WALLET))!;
    await geraetSchreiben('aequitas_pq_offen_' + adresse, JSON.stringify({ nonce: '4' }));
    await tresorVergessen(WALLET);
    expect(await tresorEinrichten(PHRASE, WALLET)).toBe(adresse);
    // Die Nonce der Kette ist gestiegen: Das Senden mit Nonce 4 ist gebucht.
    const f = stand('5');
    expect(await ausTresorSenden(AN, 1n, { von: adresse, fetchFn: f as any })).toMatchObject({ ok: false, meldung: 'offen_gebucht' });
    expect(eingereicht(f)).toHaveLength(0);
  });

  describe('die Person entfernt die Wallet, waehrend das Einrichten laeuft', () => {
    const AsyncStorage = require('@react-native-async-storage/async-storage').default;
    const ADRESSE_NAME = 'aequitas_pq_tresor_' + WALLET + '.geraet';
    // Haelt den ersten Aufruf fuer name an, bis weiter() laeuft; erreicht: er wartet.
    const anhalten = (f: jest.Mock, name: string) => {
      const bisher = f.getMockImplementation()!;
      let weiter = (_?: Error) => {};
      let da = () => {};
      const erreicht = new Promise<void>((r) => (da = r));
      const tor = new Promise<void>((ja, nein) => (weiter = (e) => (e ? nein(e) : ja())));
      let erster = true;
      f.mockImplementation(async (k: string, ...rest: unknown[]) => {
        if (erster && k === name) {
          erster = false;
          da();
          await tor;
        }
        return bisher(k, ...rest);
      });
      return { erreicht, weiter };
    };
    afterEach(() => {
      AsyncStorage.removeItem.mockImplementation(async (k: string) => void mockAsyncAblage.delete(k));
    });
    const nichtsLiegt = () => {
      expect([...SecureStore.__speicher.keys()]).toEqual([]);
      expect([...mockAsyncAblage.keys()]).toEqual([]);
    };

    // Zugriffe auf denselben Namen laufen nacheinander (geraetSpeicher.ts):
    // Das Loeschen der Adresse wartet hier auf ihr Schreiben.
    it('Missbrauch: genau beim Merken der Adresse: das Einrichten wirft, nichts bleibt liegen', async () => {
      const halt = anhalten(SecureStore.setItemAsync, ADRESSE_NAME);
      const fertig = tresorEinrichten(PHRASE, WALLET).catch((e) => e);
      await halt.erreicht;
      // Wartete das Einrichten nicht auf die Adresse, waere es jetzt fertig.
      await new Promise((r) => setTimeout(r, 20));
      const entfernt = tresorVergessen(WALLET);
      halt.weiter();
      expect(String(await fertig)).toContain('entfernt');
      await entfernt;
      nichtsLiegt();
    });

    it('Missbrauch: das Einrichten wird fertig, waehrend das Entfernen noch loescht: nichts bleibt liegen', async () => {
      const seed = anhalten(SecureStore.setItemAsync, SEED_NAME);
      const fertig = tresorEinrichten(PHRASE, WALLET).catch((e) => e);
      await seed.erreicht;
      // Seed und Adresse sind geloescht, die Spur ist der letzte Schritt.
      const spur = anhalten(AsyncStorage.removeItem, 'aequitas.tresor.spur.' + ethers.id(WALLET).slice(2, 34));
      const entfernt = tresorVergessen(WALLET);
      await spur.erreicht;
      seed.weiter();
      expect(String(await fertig)).toContain('entfernt');
      spur.weiter();
      await entfernt;
      nichtsLiegt();
    });

    it('Missbrauch: scheitert danach das Merken der Adresse, ist der Seed trotzdem weg', async () => {
      const seed = anhalten(SecureStore.setItemAsync, SEED_NAME);
      const fertig = tresorEinrichten(PHRASE, WALLET).catch((e) => e);
      await seed.erreicht;
      await tresorVergessen(WALLET);
      anhalten(SecureStore.setItemAsync, ADRESSE_NAME).weiter(new Error('Keystore'));
      seed.weiter();
      expect(String(await fertig)).toContain('entfernt');
      nichtsLiegt();
    });

    // Jeder Loeschschritt des Aufraeumens scheitert einmal: Adresse, Seed,
    // Merker, noch einmal Adresse (je zwei Namen, der Seed einer), Spur.
    it.each([1, 2, 3, 4, 5, 6, 7, 8])('Missbrauch: beim Aufraeumen scheitert Loeschen Nr. %i: nie eine Adresse ohne ihren Seed', async (nr) => {
      const seed = anhalten(SecureStore.setItemAsync, SEED_NAME);
      const fertig = tresorEinrichten(PHRASE, WALLET).catch((e) => e);
      await seed.erreicht;
      await tresorVergessen(WALLET);
      const nachher = anhalten(SecureStore.setItemAsync, ADRESSE_NAME);
      seed.weiter();
      await nachher.erreicht;
      // Erst ab hier zaehlen: Das Merken der Adresse loescht unter iOS noch den alten Namen.
      let n = 0;
      const scheitert = (f: jest.Mock) => {
        const bisher = f.getMockImplementation()!;
        f.mockImplementation(async (k: string) => {
          if (++n === nr + 1) throw new Error('Keystore');
          return bisher(k);
        });
      };
      scheitert(SecureStore.deleteItemAsync);
      scheitert(AsyncStorage.removeItem);
      nachher.weiter();
      expect(await fertig).toBeInstanceOf(Error);
      expect(n).toBeGreaterThan(nr);
      if (await geraetLesen('aequitas_pq_tresor_' + WALLET)) expect(SecureStore.__speicher.has(SEED_NAME)).toBe(true);
      // Scheitert nur der erste Versuch bei der Adresse, raeumt der zweite alles auf.
      if (nr <= 2) nichtsLiegt();
    });

    it('Missbrauch: ein zweites Einrichten wirft, solange das erste wartet, und aendert nichts; danach geht es wieder, auch nach einem Fehler', async () => {
      const zweite = ethers.Wallet.createRandom();
      for (const grund of [undefined, new Error('Keystore')]) {
        const halt = anhalten(SecureStore.setItemAsync, SEED_NAME);
        const erstes = tresorEinrichten(PHRASE, WALLET).catch((e) => e);
        await halt.erreicht;
        const vorher = JSON.stringify([[...SecureStore.__speicher], [...mockAsyncAblage]]);
        await expect(tresorEinrichten(zweite.mnemonic!.phrase, zweite.address)).rejects.toThrow(TRESOR_WARTET);
        expect(JSON.stringify([[...SecureStore.__speicher], [...mockAsyncAblage]])).toBe(vorher);
        halt.weiter(grund);
        if (grund) expect(await erstes).toBe(grund);
        else expect(await erstes).toMatch(/^0x[0-9a-f]{40}$/);
        expect(await tresorEinrichten(PHRASE, WALLET)).toMatch(/^0x[0-9a-f]{40}$/);
      }
    });
  });

  it('ohne Adresse loescht es nur Seed und Merker', async () => {
    SecureStore.canUseBiometricAuthentication.mockImplementation(() => true);
    const adresse = await tresorEinrichten(PHRASE, WALLET);
    expect(await geraetLesen(MERK_NAME)).toBe('1');
    await tresorVergessen(null);
    expect(SecureStore.__speicher.has(SEED_NAME)).toBe(false);
    expect(await geraetLesen(MERK_NAME)).toBeNull();
    expect(await tresorAdresse(WALLET)).toBe(adresse);
  });

  it('meldet das Loeschen der gemerkten Adresse einen Fehler, wirft es', async () => {
    await tresorEinrichten(PHRASE, WALLET);
    SecureStore.deleteItemAsync.mockImplementation(async (k: string) => {
      if (k.startsWith('aequitas_pq_tresor_')) throw new Error('Could not delete');
      SecureStore.__speicher.delete(k);
    });
    await expect(tresorVergessen(WALLET)).rejects.toThrow('Could not delete');
  });

  it('meldet das Loeschen des Seeds einen Fehler, wirft es und laesst die gemerkte Adresse stehen', async () => {
    const adresse = await tresorEinrichten(PHRASE, WALLET);
    SecureStore.deleteItemAsync.mockImplementation(async (k: string) => {
      if (k === SEED_NAME) throw new Error('Could not delete');
      SecureStore.__speicher.delete(k);
    });
    await expect(tresorVergessen(WALLET)).rejects.toThrow('Could not delete');
    expect(await tresorAdresse(WALLET)).toBe(adresse);
  });

  it('Missbrauch: unter iOS meldet das Loeschen des Seeds keinen Fehler, der Seed bleibt: es wirft und laesst Merker und gemerkte Adresse stehen', async () => {
    SecureStore.canUseBiometricAuthentication.mockImplementation(() => true);
    const adresse = await tresorEinrichten(PHRASE, WALLET);
    SecureStore.deleteItemAsync.mockImplementation(async (k: string) => {
      if (k !== SEED_NAME) SecureStore.__speicher.delete(k);
    });
    await expect(tresorVergessen(WALLET)).rejects.toThrow('Seed nicht geloescht');
    expect(SecureStore.__speicher.has(SEED_NAME)).toBe(true);
    expect(await geraetLesen(MERK_NAME)).toBe('1');
    expect(await tresorAdresse(WALLET)).toBe(adresse);
  });

  it('Missbrauch: bleibt unter iOS ein Seed mit Biometrie-Pflicht und bricht die Person die Frage beim Nachlesen ab, wirft es ebenso', async () => {
    SecureStore.canUseBiometricAuthentication.mockImplementation(() => true);
    const adresse = await tresorEinrichten(PHRASE, WALLET);
    SecureStore.deleteItemAsync.mockImplementation(async (k: string) => {
      if (k !== SEED_NAME) SecureStore.__speicher.delete(k);
    });
    SecureStore.getItemAsync.mockImplementation(async (k: string) => {
      if (k === SEED_NAME) throw new Error('User canceled the authentication');
      return SecureStore.__speicher.get(k) ?? null;
    });
    await expect(tresorVergessen(WALLET)).rejects.toThrow('User canceled the authentication');
    SecureStore.getItemAsync.mockImplementation(async (k: string) => SecureStore.__speicher.get(k) ?? null);
    // Ob der Seed noch liegt, weiss die App dann nicht sicher: "nicht lesbar",
    // bis zum naechsten Versuch oder einem neuen Einrichten.
    await expect(tresorAdresseGelesen(WALLET)).rejects.toThrow('tresor_adresse_unlesbar');
    SecureStore.deleteItemAsync.mockImplementation(async (k: string) => void SecureStore.__speicher.delete(k));
    expect(await tresorEinrichten(PHRASE, WALLET)).toBe(adresse);
  });

  it('Missbrauch: meldet das Loeschen des Merkers einen Fehler, wirft es: Der Seed ist schon weg, also steht auch keine Adresse mehr da, und der Tresor ist nicht lesbar, nie "keiner"', async () => {
    SecureStore.canUseBiometricAuthentication.mockImplementation(() => true);
    await tresorEinrichten(PHRASE, WALLET);
    SecureStore.deleteItemAsync.mockImplementation(async (k: string) => {
      if (k.startsWith(MERK_NAME)) throw new Error('Could not delete');
      SecureStore.__speicher.delete(k);
    });
    await expect(tresorVergessen(WALLET)).rejects.toThrow('Could not delete');
    expect(SecureStore.__speicher.has(SEED_NAME)).toBe(false);
    expect(await geraetLesen('aequitas_pq_tresor_' + WALLET)).toBeNull();
    await expect(tresorAdresseGelesen(WALLET)).rejects.toThrow('tresor_adresse_unlesbar');
    // Der naechste Versuch raeumt auch den Rest auf.
    SecureStore.deleteItemAsync.mockImplementation(async (k: string) => void SecureStore.__speicher.delete(k));
    await tresorVergessen(WALLET);
    expect([...SecureStore.__speicher.keys()]).toEqual([]);
    expect(await tresorAdresseGelesen(WALLET)).toBeNull();
  });

  it('Missbrauch: haengt das Loeschen des Merkers, ist die Adresse schon weg und der Tresor "nicht lesbar"', async () => {
    SecureStore.canUseBiometricAuthentication.mockImplementation(() => true);
    await tresorEinrichten(PHRASE, WALLET);
    let weiter: () => void = () => {};
    const haengt = new Promise<void>((los) => (weiter = los));
    SecureStore.deleteItemAsync.mockImplementation(async (k: string) => {
      if (k.startsWith(MERK_NAME)) await haengt;
      SecureStore.__speicher.delete(k);
    });
    const weg = tresorVergessen(WALLET);
    for (let i = 0; i < 20; i++) await new Promise((los) => setImmediate(los));
    expect(SecureStore.__speicher.has(SEED_NAME)).toBe(false);
    expect([...SecureStore.__speicher.keys()].some((k: string) => k.startsWith(MERK_NAME))).toBe(true);
    await expect(tresorAdresseGelesen(WALLET)).rejects.toThrow('tresor_adresse_unlesbar');
    weiter();
    await weg;
    expect(await tresorAdresseGelesen(WALLET)).toBeNull();
  });

  // Das naechste Loeschen des Seeds haengt, bis scheitern() es mit einem Fehler
  // beendet; der Eintrag bleibt dann liegen. Jedes andere Loeschen geht durch.
  function seedHaengt() {
    let scheitern = () => {};
    const haengt = new Promise<never>((_, nein) => (scheitern = () => nein(new Error('Could not delete'))));
    let offen = true;
    SecureStore.deleteItemAsync.mockImplementation(async (k: string) => {
      if (k === SEED_NAME && offen) {
        offen = false;
        await haengt;
      }
      SecureStore.__speicher.delete(k);
    });
    return scheitern;
  }
  const ruhe = async () => {
    for (let i = 0; i < 20; i++) await new Promise((los) => setImmediate(los));
  };

  it('Missbrauch: haengt schon das Loeschen des Seeds, ist die Adresse weg und der Tresor "nicht lesbar", auch fuer eine Seite, die ihn neu liest', async () => {
    const adresse = await tresorEinrichten(PHRASE, WALLET);
    const scheitern = seedHaengt();
    const weg = tresorVergessen(WALLET);
    await ruhe();
    expect(SecureStore.__speicher.has(SEED_NAME)).toBe(true);
    await expect(tresorAdresseGelesen(WALLET)).rejects.toThrow('tresor_adresse_unlesbar');
    // Scheitert es am Ende, liegt der Seed noch da, und der Tresor geht weiter.
    scheitern();
    await expect(weg).rejects.toThrow('Could not delete');
    expect(await tresorAdresseGelesen(WALLET)).toBe(adresse);
  });

  it('Missbrauch: ist inzwischen ein zweites Entfernen fertig, schreibt das erste beim Scheitern keine Adresse zurueck', async () => {
    await tresorEinrichten(PHRASE, WALLET);
    const scheitern = seedHaengt();
    const weg = tresorVergessen(WALLET);
    await ruhe();
    await tresorVergessen(WALLET);
    expect([...SecureStore.__speicher.keys()]).toEqual([]);
    scheitern();
    await expect(weg).rejects.toThrow('Could not delete');
    expect([...SecureStore.__speicher.keys()]).toEqual([]);
    expect(await tresorAdresseGelesen(WALLET)).toBeNull();
  });

  it('scheitert auch das Zurueckschreiben der Adresse, nennt der Fehler das Loeschen; der Tresor ist nicht lesbar, nie "keiner"', async () => {
    await tresorEinrichten(PHRASE, WALLET);
    SecureStore.deleteItemAsync.mockImplementation(async (k: string) => {
      if (k === SEED_NAME) throw new Error('Could not delete');
      SecureStore.__speicher.delete(k);
    });
    SecureStore.setItemAsync.mockImplementation(async () => {
      throw new Error('Keystore voll');
    });
    await expect(tresorVergessen(WALLET)).rejects.toThrow('Could not delete');
    await expect(tresorAdresseGelesen(WALLET)).rejects.toThrow('tresor_adresse_unlesbar');
  });

  it('laesst sich die Adresse vor dem Loeschen nicht lesen, loescht es trotzdem alles', async () => {
    await tresorEinrichten(PHRASE, WALLET);
    SecureStore.getItemAsync.mockImplementation(async () => {
      throw new Error('Keystore');
    });
    SecureStore.deleteItemAsync.mockImplementation(async (k: string) => {
      SecureStore.getItemAsync.mockImplementation(async (n: string) => SecureStore.__speicher.get(n) ?? null);
      SecureStore.__speicher.delete(k);
    });
    await tresorVergessen(WALLET);
    expect([...SecureStore.__speicher.keys()]).toEqual([]);
    expect(await tresorAdresseGelesen(WALLET)).toBeNull();
  });

  it('Missbrauch: solange ein Entfernen auf das Geraet wartet, beginnt kein Einrichten, auch nicht fuer eine andere Wallet; danach geht es wieder', async () => {
    const PHRASE_B = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
    const WALLET_B = ethers.Wallet.fromPhrase(PHRASE_B).address.toLowerCase();
    const adresse = await tresorEinrichten(PHRASE, WALLET);
    const scheitern = seedHaengt();
    const weg = tresorVergessen(WALLET);
    await ruhe();
    const vorher = [...SecureStore.__speicher.entries()];
    await expect(tresorEinrichten(PHRASE, WALLET)).rejects.toThrow(TRESOR_WARTET);
    await expect(tresorEinrichten(PHRASE_B, WALLET_B)).rejects.toThrow(TRESOR_WARTET);
    expect([...SecureStore.__speicher.entries()]).toEqual(vorher);
    await expect(tresorAdresseGelesen(WALLET)).rejects.toThrow('tresor_adresse_unlesbar');
    // Endet das zweite Entfernen vor dem ersten, wartet das Einrichten weiter.
    await tresorVergessen(WALLET);
    await expect(tresorEinrichten(PHRASE, WALLET)).rejects.toThrow(TRESOR_WARTET);
    scheitern();
    await expect(weg).rejects.toThrow('Could not delete');
    expect(await tresorEinrichten(PHRASE, WALLET)).toBe(adresse);
    expect(await tresorAdresseGelesen(WALLET)).toBe(adresse);
  });

  it('Missbrauch: scheitert das Loeschen des Seeds, waehrend noch ein Einrichten auf die Biometrie wartet, kommt die Adresse nicht zurueck', async () => {
    const adresse = await tresorEinrichten(PHRASE, WALLET);
    // Das Einrichten hat den Seed schon geloescht und wartet beim Schreiben.
    let abbrechen = () => {};
    SecureStore.setItemAsync.mockImplementationOnce(
      () => new Promise((_, nein) => (abbrechen = () => nein(new Error('User canceled the authentication')))),
    );
    const neu = tresorEinrichten(PHRASE, WALLET).catch((e) => e);
    await ruhe();
    expect(SecureStore.__speicher.has(SEED_NAME)).toBe(false);
    await geraetSchreiben('aequitas_pq_tresor_' + WALLET, adresse as string);
    const scheitern = seedHaengt();
    const weg = tresorVergessen(WALLET);
    await ruhe();
    scheitern();
    await expect(weg).rejects.toThrow('Could not delete');
    await expect(tresorAdresseGelesen(WALLET)).rejects.toThrow('tresor_adresse_unlesbar');
    abbrechen();
    expect((await neu).message).toBe(TRESOR_ENTFERNT);
    expect(await tresorAdresseGelesen(WALLET)).toBeNull();
  });

  it('Missbrauch: gelang das Loeschen des Seeds und scheitert nur das Nachsehen, kommt die Adresse nicht zurueck', async () => {
    await tresorEinrichten(PHRASE, WALLET);
    SecureStore.getItemAsync.mockImplementation(async (k: string) => {
      if (k === SEED_NAME) throw new Error('Keystore');
      return SecureStore.__speicher.get(k) ?? null;
    });
    await expect(tresorVergessen(WALLET)).rejects.toThrow('Keystore');
    expect(SecureStore.__speicher.has(SEED_NAME)).toBe(false);
    await expect(tresorAdresseGelesen(WALLET)).rejects.toThrow('tresor_adresse_unlesbar');
  });

  it.each([
    ['fehlt', null],
    ['nennt keinen Tresor', '1'],
  ])('Missbrauch: Die Spur %s, und das Loeschen des Seeds haengt: der Tresor heisst "nicht lesbar", nie "keiner"', async (_name, spur) => {
    const ablage = require('../eigeneAblage').eigeneAblage();
    const [name] = await (await tresorEinrichten(PHRASE, WALLET), ablage.namen('aequitas.tresor.spur.'));
    const wert = await ablage.lesen(name);
    if (spur === null) await ablage.loeschen(name);
    else await ablage.schreiben(name, spur);
    const scheitern = seedHaengt();
    const weg = tresorVergessen(WALLET);
    await ruhe();
    expect(await ablage.lesen(name)).toBe(wert);
    await expect(tresorAdresseGelesen(WALLET)).rejects.toThrow('tresor_adresse_unlesbar');
    scheitern();
    await expect(weg).rejects.toThrow('Could not delete');
  });

  it('laesst sich die fehlende Spur nicht schreiben, loescht das Entfernen trotzdem alles', async () => {
    const ablage = require('../eigeneAblage').eigeneAblage();
    await tresorEinrichten(PHRASE, WALLET);
    for (const name of await ablage.namen('aequitas.tresor.spur.')) await ablage.loeschen(name);
    const AsyncStorage = require('@react-native-async-storage/async-storage').default;
    const vorher = AsyncStorage.setItem.mock.calls.length;
    AsyncStorage.setItem.mockImplementationOnce(async () => {
      throw new Error('AsyncStorage kaputt');
    });
    await tresorVergessen(WALLET);
    expect(AsyncStorage.setItem.mock.calls.length).toBe(vorher + 1);
    expect([...SecureStore.__speicher.keys()]).toEqual([]);
    expect(await tresorAdresseGelesen(WALLET)).toBeNull();
  });

  it('Missbrauch: ist der gemerkte Eintrag keine Adresse, bleibt die Spur, wie sie ist, und sperrt die richtige Phrase nicht aus', async () => {
    const ablage = require('../eigeneAblage').eigeneAblage();
    const adresse = await tresorEinrichten(PHRASE, WALLET);
    const [name] = await ablage.namen('aequitas.tresor.spur.');
    const wert = await ablage.lesen(name);
    await geraetSchreiben('aequitas_pq_tresor_' + WALLET, 'unsinn');
    const scheitern = seedHaengt();
    const weg = tresorVergessen(WALLET);
    await ruhe();
    expect(await ablage.lesen(name)).toBe(wert);
    scheitern();
    await expect(weg).rejects.toThrow('Could not delete');
    expect(await tresorEinrichten(PHRASE, WALLET)).toBe(adresse);
  });

  it('Missbrauch: antwortet die Ablage auf das Lesen der fehlenden Spur erst nach der Frist, bleibt nach dem Entfernen keine Spur stehen', async () => {
    const ablage = require('../eigeneAblage').eigeneAblage();
    const AsyncStorage = require('@react-native-async-storage/async-storage').default;
    await tresorEinrichten(PHRASE, WALLET);
    const [name] = await ablage.namen('aequitas.tresor.spur.');
    await ablage.loeschen(name);
    let antworte = () => {};
    AsyncStorage.getItem.mockImplementationOnce(() => new Promise((ja) => (antworte = () => ja(null))));
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    try {
      const weg = tresorVergessen(WALLET);
      await ruhe();
      expect(SecureStore.__speicher.has(SEED_NAME)).toBe(true);
      jest.advanceTimersByTime(5_000);
      await weg;
    } finally {
      jest.useRealTimers();
    }
    antworte();
    await ruhe();
    expect(await ablage.namen('aequitas.tresor.spur.')).toEqual([]);
    expect(await tresorAdresseGelesen(WALLET)).toBeNull();
  });
});

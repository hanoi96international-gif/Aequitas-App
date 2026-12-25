/**
 * lib/quantenSHintergrund.ts mit allem dahinter: Zwei Geraete an derselben
 * nachgebauten Kette (hilfe/zahlungsWelt.ts) und demselben Briefkasten. Nach
 * einer Freigabe laeuft die Zahlung von allein bis zum Ende.
 */
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));
import { adresseVon } from '../quantenS';
import { WalletGesperrt } from '../quantenSAutomatik';
import { empfangLesen } from '../quantenSEmpfang';
import { HINTERGRUND_LEER, LANG_MS, hintergrundStarten, type Hintergrund, type HintergrundStand } from '../quantenSHintergrund';
import { SCHLUESSEL, type Umgebung } from '../quantenSInhaberin';
import { brauchtSchluessel, mitGemerktemSchluessel, zahlungFreigeben, zahlungLesen, zahlungSchritt, type ZahlungWege } from '../quantenSZahlung';
import { API, AUSGEBER, DECKUNG, JETZT, type Merkspeicher } from './hilfe/dienstWelt';
import { AN, EMPFAENGERIN, PFAND, token, urteilen, zahlungsWelt, type ZWelt } from './hilfe/zahlungsWelt';

interface Geraet {
  u: Umgebung & { ablage: Merkspeicher };
  m: ReturnType<typeof mitGemerktemSchluessel>;
  wege: ZahlungWege;
  gesperrt: boolean;
  /** So oft las es den Schluessel aus dem sicheren Speicher: Jedes Mal fragt das Geraet die Person. */
  abfragen: number;
  stand: HintergrundStand;
  lauf: Hintergrund | null;
  start: () => void;
  stop: () => Promise<void>;
}

const merkspeicher = (): Merkspeicher => {
  const daten = new Map<string, string>();
  return { daten, lesen: async (k) => daten.get(k) ?? null, schreiben: async (k, x) => void daten.set(k, x), loeschen: async (k) => void daten.delete(k) };
};

/** Die Kette mit der Uhr von jest und einem Kasten, den jede Wallet leeren kann. */
function kette(): ZWelt {
  const w = zahlungsWelt();
  Object.defineProperty(w, 'zeit', { get: () => Math.floor(Date.now() / 1000), set: (z: number) => jest.setSystemTime(z * 1000) });
  const innen = w.u.fetchFn;
  const weg = new Set<number>();
  w.u.fetchFn = (async (url: string, init?: RequestInit) => {
    const art = url.match(/\/briefkasten\/(abholen|quittieren)$/)?.[1];
    if (!art) return innen(url, init);
    const k = JSON.parse(init!.body as string);
    const da = w.briefe.map((b, i) => ({ id: i + 1, ...b, zeit: w.zeit })).filter((b) => b.an === k.an && !weg.has(b.id));
    if (art === 'quittieren') da.filter((b) => b.id <= k.bis).forEach((b) => weg.add(b.id));
    const o = art === 'quittieren' ? { ok: true, geloescht: 0 } : { briefe: da.filter((b) => b.id > k.nach).map(({ id, von, inhalt, zeit }) => ({ id, von, inhalt, zeit })), mehr: false };
    return { ok: true, status: 200, text: async () => JSON.stringify(o) } as unknown as Response;
  }) as unknown as typeof fetch;
  return w;
}

function geraet(w: ZWelt, schluessel: string, speicher = w.u.speicher, ablage = w.u.ablage): Geraet {
  const g = { gesperrt: false, abfragen: 0, stand: HINTERGRUND_LEER, lauf: null } as unknown as Geraet;
  g.u = {
    ...w.u,
    ablage,
    speicher: { ...speicher, lesen: async (k: string) => {
      if (k === SCHLUESSEL) g.abfragen++;
      return speicher.lesen(k);
    } },
    warten: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
  g.wege = { ...w.z, wallet: { entsperren: async () => {
    if (g.gesperrt) throw new WalletGesperrt();
    return { privateKey: '0x' + schluessel };
  } } };
  g.start = () => {
    g.m = mitGemerktemSchluessel(g.u);
    g.lauf = hintergrundStarten({ ...g.wege, u: g.m.still, leeren: g.m.leeren, melden: (s) => (g.stand = s) });
    laeufe.push(g.lauf);
  };
  g.stop = async () => {
    g.lauf!.stop();
    await g.lauf!.fertig;
  };
  return g;
}

let laeufe: Hintergrund[] = [];
beforeEach(() => {
  jest.useFakeTimers({ now: JETZT * 1000 });
  laeufe = [];
});
afterEach(async () => {
  laeufe.forEach((h) => h.stop());
  await jest.advanceTimersByTimeAsync(LANG_MS);
  await Promise.all(laeufe.map((h) => h.fertig));
  jest.useRealTimers();
});

/** Zeit vergeht; steht eine Anmeldung auf der Kette, urteilt sie. */
async function vergehen(w: ZWelt, sek: number): Promise<void> {
  for (let i = 0; i < sek; i += 5) {
    await jest.advanceTimersByTimeAsync(5000);
    if (token(w)?.anmeldung) urteilen(w);
  }
}

const zahlende = (w: ZWelt) => geraet(w, AUSGEBER);
const empfangende = (w: ZWelt) => geraet(w, EMPFAENGERIN, merkspeicher(), merkspeicher());

test('Einmal freigegeben: Beide Geraete bringen die Zahlung von allein zu Ende, ohne eine Abfrage', async () => {
  const w = kette();
  const [a, b] = [zahlende(w), empfangende(w)];
  a.start();
  b.start();
  await vergehen(w, 60);
  expect([a.stand, b.stand, w.ausgaben.length]).toEqual([HINTERGRUND_LEER, HINTERGRUND_LEER, 0]);
  await zahlungFreigeben(a.m.u, a.wege, { an: AN, deckung: DECKUNG });
  a.lauf!.anstossen();
  await vergehen(w, 600);
  // Gleich vorlaeufig, nach ENDE_PRUEFEN endgueltig (lib/quantenSEmpfang.ts).
  expect((await empfangLesen(b.u.ablage)).map((e) => [e.stand, e.vorlaeufig?.stand])).toEqual([['laeuft', 'erhalten']]);
  await vergehen(w, 900);
  expect((await empfangLesen(b.u.ablage)).map((e) => [e.stand, e.deckung, e.von])).toEqual([['erhalten', DECKUNG, adresseVon(AUSGEBER)]]);
  expect(a.stand).toMatchObject({ zahlung: { stand: 'beendet', weiter: 'fertig', ergebnis: 'eingeloest' }, gesperrt: [], fehler: {} });
  expect(b.stand).toMatchObject({ offen: [], gesperrt: [], fehler: {} });
  expect([w.ausgaben.length, w.gebunden.length, w.gewaehlt.length, w.angemeldet.length]).toEqual([1, 1, 1, 1]);
  expect([a.abfragen, b.abfragen, w.guthaben]).toEqual([0, 0, 10_000_000 - DECKUNG - PFAND]);
});

test('Nach einem Neustart in jedem Schritt: Der Lauf fragt nicht nach dem Schluessel und gibt nichts auf; entsperrt geht es zu Ende', async () => {
  // Der Stand der Zahlung nach s Schritten, dann beginnt die App neu.
  for (let s = 0; ; s++) {
    const w = kette();
    const a = zahlende(w);
    await zahlungFreigeben(w.u, w.z, { an: AN, deckung: DECKUNG });
    for (let i = 0; i < s; i++) {
      const { weiter } = await zahlungSchritt(w.u, w.z);
      if (weiter === 'warten') jest.setSystemTime(Date.now() + 90_000);
    }
    const vorher = (await zahlungLesen(w.u))!;
    const angelegt = w.u.speicher.daten.has(SCHLUESSEL);
    a.start();
    await vergehen(w, 180);
    if (!brauchtSchluessel(vorher)) {
      expect([a.stand.gesperrt, a.abfragen]).toEqual([[], 0]);
      expect(s).toBeGreaterThan(3);
      return;
    }
    if (angelegt) {
      const jetzt = (await zahlungLesen(w.u))!;
      expect([s, a.stand.gesperrt, a.stand.fehler, a.abfragen, jetzt.ergebnis]).toEqual([s, ['zahlung'], {}, 0, undefined]);
      expect(brauchtSchluessel(jetzt)).toBe(true);
      await a.m.u.speicher.lesen(SCHLUESSEL);
      a.lauf!.anstossen();
    }
    await vergehen(w, 900);
    expect([s, a.stand.zahlung?.weiter, a.stand.gesperrt, a.abfragen, w.ausgaben.length, w.gebunden.length]).toEqual([s, 'spaeter', [], angelegt ? 1 : 0, 1, 1]);
    await a.stop();
  }
});

test('Die Wallet ist gesperrt: Nichts geht hinaus, nichts wird Fehler; entsperrt geht es weiter', async () => {
  const w = kette();
  const [a, b] = [zahlende(w), empfangende(w)];
  await zahlungFreigeben(w.u, w.z, { an: AN, deckung: DECKUNG });
  b.gesperrt = true;
  a.start();
  b.start();
  await vergehen(w, 600);
  expect([w.briefe.length > 0, b.stand.gesperrt, b.stand.fehler, w.angemeldet.length]).toEqual([true, ['empfang'], {}, 0]);
  b.gesperrt = false;
  b.lauf!.anstossen();
  await vergehen(w, 120);
  expect((await empfangLesen(b.u.ablage)).map((e) => [e.stand, e.vorlaeufig?.stand])).toEqual([['laeuft', 'erhalten']]);
});

test('Hinter dem Knoten liegt ein falscher: Der Empfang scheitert, die eigene Zahlung laeuft trotzdem', async () => {
  const w = kette();
  const a = zahlende(w);
  const { fetchFn } = a.u;
  a.u.fetchFn = ((url: string, init?: RequestInit) => (url.startsWith(`${API}/briefkasten/abholen`) ? Promise.resolve({ ok: true, status: 200, text: async () => '[]' } as Response) : fetchFn(url, init))) as unknown as typeof fetch;
  await zahlungFreigeben(w.u, w.z, { an: AN, deckung: DECKUNG });
  a.start();
  await vergehen(w, 900);
  expect([a.stand.zahlung?.weiter, Object.keys(a.stand.fehler), w.gebunden.length]).toEqual(['spaeter', ['empfang'], 1]);
});

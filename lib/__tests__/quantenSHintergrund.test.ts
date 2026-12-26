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
import { HINTERGRUND_LEER, KURZ_MS, LANG_MS, hintergrundGedaechtnis, hintergrundStarten, type Hintergrund, type HintergrundGedaechtnis, type HintergrundStand } from '../quantenSHintergrund';
import { SCHLUESSEL, type Umgebung } from '../quantenSInhaberin';
import { ZAHLUNG, ZAHLUNG_VORLAGE, brauchtSchluessel, mitGemerktemSchluessel, zahlungFreigeben, zahlungLesen, zahlungSchritt, type ZahlungWege } from '../quantenSZahlung';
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
  gedaechtnis: HintergrundGedaechtnis;
  /** Die App beginnt neu: Der Arbeitsspeicher ist leer. */
  start: () => void;
  /** Die App kommt in den Vordergrund zurueck: ein neuer Lauf, derselbe Arbeitsspeicher. */
  weiter: () => void;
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
    g.gedaechtnis = hintergrundGedaechtnis();
    g.weiter();
  };
  g.weiter = () => {
    g.lauf = hintergrundStarten({ ...g.wege, still: g.m.still, leeren: g.m.leeren, melden: (s) => (g.stand = s), gedaechtnis: g.gedaechtnis });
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
  expect(a.stand).toMatchObject({ zahlung: { stand: 'beendet', weiter: 'fertig', ergebnis: 'eingeloest' }, gesperrt: {}, fehler: {} });
  expect(b.stand).toMatchObject({ offen: [], gesperrt: {}, fehler: {} });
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
      expect([a.stand.gesperrt, a.abfragen]).toEqual([{}, 0]);
      expect(s).toBeGreaterThan(3);
      return;
    }
    if (angelegt) {
      const jetzt = (await zahlungLesen(w.u))!;
      expect([s, a.stand.gesperrt, a.stand.fehler, a.abfragen, jetzt.ergebnis]).toEqual([s, { zahlung: 'schluessel' }, {}, 0, undefined]);
      expect(brauchtSchluessel(jetzt)).toBe(true);
      await a.m.u.speicher.lesen(SCHLUESSEL);
      a.lauf!.anstossen();
    }
    await vergehen(w, 900);
    expect([s, a.stand.zahlung?.weiter, a.stand.gesperrt, a.abfragen, w.ausgaben.length, w.gebunden.length]).toEqual([s, 'spaeter', {}, angelegt ? 1 : 0, 1, 1]);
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
  expect([w.briefe.length > 0, b.stand.gesperrt, b.stand.fehler, w.angemeldet.length]).toEqual([true, { empfang: 'wallet' }, {}, 0]);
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

test('Die eigene Zahlung ist nicht lesbar: Der Lauf meldet es, und das Empfangen geht weiter', async () => {
  const w = kette();
  const [a, b] = [zahlende(w), empfangende(w)];
  await zahlungFreigeben(w.u, w.z, { an: AN, deckung: DECKUNG });
  await b.u.speicher.schreiben(ZAHLUNG, '{"beschaedigt":', true);
  a.start();
  b.start();
  await vergehen(w, 600);
  expect((await empfangLesen(b.u.ablage)).map((e) => e.vorlaeufig?.stand)).toEqual(['erhalten']);
  expect([Object.keys(b.stand.fehler), b.stand.fehler.zahlung!.text.length > 0, b.stand.gesperrt]).toEqual([['zahlung'], true, {}]);
});

describe('Pruefung von #256', () => {
  /** Eine Zahlung, deren Vorlage auf dem Weg ist, und noch nicht eingeloest. */
  async function zugestellt(w: ZWelt): Promise<void> {
    await zahlungFreigeben(w.u, w.z, { an: AN, deckung: DECKUNG });
    while ((await zahlungLesen(w.u))!.stand !== 'zugestellt') if ((await zahlungSchritt(w.u, w.z)).weiter === 'warten') jest.setSystemTime(Date.now() + 90_000);
  }

  test('M1: Verlaesst die App den Vordergrund, waehrend der Lauf einen Schluessel anlegt, ist er danach nicht gemerkt', async () => {
    const w = kette();
    const a = zahlende(w);
    const { fetchFn } = a.u;
    let halten = true;
    let frei: (() => void) | null = null;
    a.u.fetchFn = (async (url: string, init?: RequestInit) => {
      if (halten && url.endsWith('/quanten-w/validator/schluessel')) await new Promise<void>((r) => (frei = r));
      return fetchFn(url, init);
    }) as unknown as typeof fetch;
    await zahlungFreigeben(w.u, w.z, { an: AN, deckung: DECKUNG });
    a.start();
    await vergehen(w, 5);
    expect([frei !== null, w.u.speicher.daten.has(SCHLUESSEL)]).toEqual([true, false]);
    // Der Hintergrund: Der Lauf endet, die Wallet sperrt sich, der Schluessel ist vergessen.
    a.lauf!.stop();
    a.m.leeren();
    a.gesperrt = true;
    halten = false;
    frei!();
    await vergehen(w, 60);
    await a.lauf!.fertig;
    expect(w.u.speicher.daten.has(SCHLUESSEL)).toBe(true);
    // Wieder da und die Wallet offen: Ohne Abfrage geht es nicht weiter.
    a.gesperrt = false;
    a.weiter();
    await vergehen(w, 120);
    expect([a.stand.gesperrt, a.abfragen, w.gebunden.length]).toEqual([{ zahlung: 'schluessel' }, 0, 0]);
    await a.m.u.speicher.lesen(SCHLUESSEL);
    a.lauf!.anstossen();
    await vergehen(w, 300);
    expect([a.stand.gesperrt, a.abfragen, w.gebunden.length, w.ausgaben.length]).toEqual([{}, 1, 1, 1]);
  });

  test('M2: Fehlt nach der Zustellung die gesicherte Vorlage, sagt der Lauf, dass er den Schluessel braucht; danach geht der Brief hinaus', async () => {
    const w = kette();
    const a = zahlende(w);
    await zugestellt(w);
    w.briefe.length = 0;
    w.u.ablage.daten.delete(ZAHLUNG_VORLAGE);
    jest.setSystemTime(Date.now() + 7 * 86_400_000);
    a.start();
    await vergehen(w, 60);
    expect([a.stand.gesperrt, brauchtSchluessel(await zahlungLesen(w.u)), w.briefe.length]).toEqual([{ zahlung: 'schluessel' }, false, 0]);
    await a.m.u.speicher.lesen(SCHLUESSEL);
    a.lauf!.anstossen();
    await vergehen(w, 60);
    expect([a.stand.gesperrt, a.stand.fehler, w.briefe.length, a.abfragen]).toEqual([{}, {}, 1, 1]);
  });

  test('M2: Ist der Schluessel weg, bevor der Token ausgegeben ist, geht es nach einer Abfrage mit einem neuen zu Ende', async () => {
    const w = kette();
    const a = zahlende(w);
    await zahlungFreigeben(w.u, w.z, { an: AN, deckung: DECKUNG });
    await zahlungSchritt(w.u, w.z);
    expect([w.u.speicher.daten.delete(SCHLUESSEL), w.ausgaben.length]).toEqual([true, 0]);
    a.start();
    await vergehen(w, 60);
    expect([a.stand.gesperrt, w.ausgaben.length]).toEqual([{ zahlung: 'schluessel' }, 0]);
    expect(await a.m.u.speicher.lesen(SCHLUESSEL)).toBeNull();
    a.lauf!.anstossen();
    await vergehen(w, 600);
    expect([a.stand.gesperrt, a.stand.fehler, a.stand.zahlung?.weiter, a.abfragen, w.ausgaben.length, w.gebunden.length]).toEqual([{}, {}, 'spaeter', 1, 1, 1]);
  });

  test('H4: Fehlt Geld fuer das Pfand, bleibt der Schluessel gemerkt, bis die Zahlung hinausgeht', async () => {
    const w = kette();
    const a = zahlende(w);
    await zahlungFreigeben(w.u, w.z, { an: AN, deckung: DECKUNG });
    while ((await zahlungLesen(w.u))!.stand !== 'bezahlen') if ((await zahlungSchritt(w.u, w.z)).weiter === 'warten') jest.setSystemTime(Date.now() + 90_000);
    const { guthaben } = w;
    w.guthaben = 0;
    a.start();
    await a.m.u.speicher.lesen(SCHLUESSEL);
    await vergehen(w, 180);
    expect([a.stand.zahlung?.weiter, a.stand.gesperrt]).toEqual(['aufladen', {}]);
    w.guthaben = guthaben;
    a.lauf!.anstossen();
    await vergehen(w, 180);
    expect([a.stand.zahlung?.weiter, a.stand.gesperrt, a.abfragen, w.gebunden.length]).toEqual(['spaeter', {}, 1, 1]);
    // Zugestellt: Jetzt braucht ihn niemand mehr.
    await a.m.u.speicher.lesen(SCHLUESSEL);
    expect(a.abfragen).toBe(2);
  });

  test('H5: Nach dem Anhalten bindet der laufende Teil nichts mehr mit der Wallet', async () => {
    const w = kette();
    const a = zahlende(w);
    const { fetchFn } = a.u;
    let frei: (() => void) | null = null;
    a.u.fetchFn = (async (url: string, init?: RequestInit) => {
      if (frei === null && url.endsWith('/quanten-w/validator/schluessel')) await new Promise<void>((r) => (frei = r));
      return fetchFn(url, init);
    }) as unknown as typeof fetch;
    await zahlungFreigeben(w.u, w.z, { an: AN, deckung: DECKUNG });
    a.start();
    await vergehen(w, 5);
    // Die Wallet bleibt offen: Es liegt nur am Anhalten.
    a.lauf!.stop();
    frei!();
    await vergehen(w, 300);
    await a.lauf!.fertig;
    expect([w.ausgaben.length, w.gebunden.length]).toEqual([0, 0]);
    a.weiter();
    await a.m.u.speicher.lesen(SCHLUESSEL);
    await vergehen(w, 300);
    expect([w.ausgaben.length, w.gebunden.length]).toEqual([1, 1]);
  });

  test('N4: Ein neuer Lauf nach kurzer Zeit wartet die Pause ab', async () => {
    const w = kette();
    const a = zahlende(w);
    a.start();
    await vergehen(w, 5);
    const geholt = () => w.anfragen.length;
    const vorher = geholt();
    await a.stop();
    a.weiter();
    await jest.advanceTimersByTimeAsync(0);
    expect([geholt() - vorher, KURZ_MS]).toEqual([0, 15_000]);
  });
});

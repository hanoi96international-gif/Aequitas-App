// QK3: der Ablauf einer vorgelegten Zahlung gegen Knoten und Validatoren, die
// ausfallen, luegen oder noch nicht so weit sind.
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));

import vektor from './vektoren/quanten_s_zahlung_vektor.json';
import { QuantenSFehler } from '../quantenS';
import { zahlRunde, type LaufendeZahlung } from '../quantenSZahlAblauf';

const API = 'https://knoten.test/api';
const F = vektor.faelle[0];
const VAL = [1, 2, 3, 4].map((i) => ({ adresse: '0x' + String(i).repeat(40), api: `https://v${i}.test/api` }));
const Z: LaufendeZahlung = {
  v: { k: F.K, an: F.an, betrag: F.betrag, wechsel: F.wechsel, beginn: F.beginn }, o: { y: F.y, x: F.x, salz: F.salz }, t: 3, validatoren: VAL,
};
const FREMD = 'ab'.repeat(32);

interface Dienst {
  weg?: boolean;
  endgueltig?: boolean;
  offengelegt?: boolean;
  durchgefallen?: boolean;
  vorlage?: string;
  /** ueberschreibt Felder der Antwort */
  anders?: Record<string, unknown>;
  roh?: string;
  /** antwortet auf Fragen, die Offenlegung kommt aber nicht an */
  nimmtNicht?: boolean;
  /** haengt nur an die Antwort auf die Offenlegung etwas an */
  zugabe?: string;
}
/** Netz aus dem eigenen Knoten (note) und vier Diensten; merkt sich, was hinausging. */
function netz(note: { status?: number; json?: unknown }, dienste: Dienst[]) {
  const gesendet: { an: number; koerper: Record<string, unknown> }[] = [];
  const gefragt: string[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const text = (status: number, t: string) => ({ ok: status === 200, status, text: async () => t }) as unknown as Response;
    if (init && (init as { redirect?: string }).redirect !== 'error') throw new Error('folgt Umleitungen');
    if (url === `${API}/quanten-w/note?k=${F.K}`) return text(note.status ?? 200, JSON.stringify(note.json ?? null));
    const i = VAL.findIndex((x) => url.startsWith(`${x.api}/quanten-w/validator/zahlung`));
    if (i < 0) throw new Error('unbekannt ' + url);
    const d = dienste[i];
    if (d.weg) throw new TypeError('Network request failed');
    if (d.roh !== undefined) return text(200, d.roh);
    if (init?.method === 'POST') {
      gesendet.push({ an: i + 1, koerper: JSON.parse(init.body as string) });
      if (!d.endgueltig) return text(409, '{"error":"die Vorlage ist noch nicht endgueltig"}');
      if (d.nimmtNicht) throw new TypeError('Network request failed');
      d.offengelegt = true;
    } else {
      expect(url).toBe(`${VAL[i].api}/quanten-w/validator/zahlung?k=${F.K}`);
      gefragt.push(VAL[i].api);
    }
    return text(200, JSON.stringify({ k: F.K, validator: VAL[i].adresse, vorlage: d.vorlage ?? F.bindung, endgueltig: d.endgueltig ?? false, offengelegt: d.offengelegt ?? false, durchgefallen: d.durchgefallen ?? false, ...d.anders, ...(init?.method === 'POST' && d.zugabe ? { zugabe: d.zugabe } : {}) }));
  }) as unknown as typeof fetch;
  return { u: { fetchFn, apiBasis: API }, gesendet, gefragt };
}
const TOKEN = { k: F.K, probe_art: 3, n: F.y.length, t: 3, v: 4 };
const lebt = (vorlage: unknown = { bindung: F.bindung }, anders: Record<string, unknown> = {}) => ({ json: { ...TOKEN, ...anders, ...(vorlage === null ? {} : { vorlage }) } });
const tot = (urteil?: unknown) => ({ json: { k: F.K, tot: true, ...(urteil === undefined ? {} : { urteil }) } });
const reif = (): Dienst => ({ endgueltig: true });
const vier = (f: (i: number) => Dienst): Dienst[] => [0, 1, 2, 3].map(f);
const artVon = async (p: Promise<unknown>): Promise<string | undefined> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof QuantenSFehler) return e.art;
    throw e;
  }
  return 'kein Fehler';
};

test('Schwelle und Zahl der Validatoren', async () => {
  for (const t of [0, 5, 1.5, NaN]) {
    const n = netz(lebt(), vier(reif));
    expect(await artVon(zahlRunde(n.u, { ...Z, t }))).toBe('geraet');
    expect(n.gefragt).toEqual([]);
  }
  const viele = Array.from({ length: 65 }, (_, i) => ({ adresse: '0x' + String(i + 100).padStart(40, '0'), api: `https://w${i}.test` }));
  expect(await artVon(zahlRunde(netz(lebt(), vier(reif)).u, { ...Z, t: 40, validatoren: viele }))).toBe('geraet');
});

describe('Die Kette hat das letzte Wort', () => {
  test.each([['eingeloest', 'bezahlt'], ['zurueck', 'zurueck'], ['abgelaufen', 'abgelaufen']])('%s', async (urteil, lage) => {
    const n = netz(tot(urteil), vier(reif));
    expect(await zahlRunde(n.u, Z)).toBe(lage);
    expect([n.gefragt, n.gesendet]).toEqual([[], []]);
  });
  test('beendet, aber das Urteil fehlt oder ist unbekannt', async () => {
    for (const x of [undefined, 'tot', 'toString', 5]) expect(await artVon(zahlRunde(netz(tot(x), vier(reif)).u, Z))).toBe('antwort');
  });
  test('nicht auf der Kette, ohne Vorlage', async () => {
    expect(await zahlRunde(netz({ status: 404 }, vier(reif)).u, Z)).toBe('unbekannt');
    expect(await zahlRunde(netz(lebt(null), vier(reif)).u, Z)).toBe('ohne_vorlage');
  });
  test('fremde Vorlage: y und x bleiben hier, auch wenn alle Dienste die eigene melden', async () => {
    const n = netz(lebt({ bindung: FREMD }), vier(reif));
    expect(await zahlRunde(n.u, Z)).toBe('fremd');
    expect(n.gesendet).toEqual([]);
  });
  test('unlesbare Antwort des Knotens', async () => {
    for (const j of [null, 'x', { k: FREMD, probe_art: 3 }, { ...TOKEN, vorlage: null }, { ...TOKEN, vorlage: {} }, { ...TOKEN, vorlage: { bindung: 7 } }, { ...TOKEN, zugabe: 'z'.repeat(65536) }]) {
      expect(await artVon(zahlRunde(netz({ json: j }, vier(reif)).u, Z))).toBe('antwort');
    }
    expect(await artVon(zahlRunde(netz(lebt(undefined, { probe_art: 2 }), vier(reif)).u, Z))).toBe('pruefung');
    expect(await artVon(zahlRunde(netz({ status: 503 }, vier(reif)).u, Z))).toBe('netz');
  });
});

test('der Token auf der Kette hat andere Stellen, Schwelle oder Validatoren: nichts geht hinaus', async () => {
  for (const x of [{ n: F.y.length + 1 }, { t: 2 }, { v: 5 }, { n: undefined }]) {
    const n = netz(lebt(undefined, x), vier(reif));
    expect(await artVon(zahlRunde(n.u, Z))).toBe('pruefung');
    expect([n.gefragt, n.gesendet]).toEqual([[], []]);
  }
});

describe('Offenlegen', () => {
  // t - 1 Luegner melden die Vorlage zu frueh endgueltig, durchgefallen oder offengelegt;
  // v - t + 1, die schweigen oder verneinen, halten die Zahlung auf, einer weniger nicht.
  test.each([[1, 1], [2, 3], [3, 3], [3, 4], [4, 4]])('t = %d von v = %d: t - 1 Luegner erreichen nichts, t Meldungen genuegen', async (t, v) => {
    const z = { ...Z, t, validatoren: VAL.slice(0, v) };
    const kette = lebt(undefined, { t, v });
    const luegner = netz(kette, vier((i) => (i < t - 1 ? { endgueltig: true, offengelegt: true, durchgefallen: true } : {})));
    expect(await zahlRunde(luegner.u, z)).toBe('wartet');
    expect(luegner.gesendet).toEqual([]);
    expect(await zahlRunde(netz(kette, vier((i) => ({ endgueltig: i < t }))).u, z)).toBe('offengelegt');
    expect(await zahlRunde(netz(kette, vier((i) => ({ endgueltig: true, durchgefallen: i < t - 1 }))).u, z)).toBe('offengelegt');
    expect(await zahlRunde(netz(kette, vier((i) => ({ endgueltig: true, durchgefallen: i < t }))).u, z)).toBe('durchgefallen');
    for (const bremser of [{}, { weg: true }]) {
      const zu = netz(kette, vier((i) => (i <= v - t ? { ...bremser } : reif())));
      expect(await zahlRunde(zu.u, z)).toBe('wartet');
      expect(zu.gesendet).toEqual([]);
      expect(await zahlRunde(netz(kette, vier((i) => (i < v - t ? { ...bremser } : reif()))).u, z)).toBe('offengelegt');
    }
  });
  test('erst, wenn t die eigene Vorlage endgueltig nennen, dann an alle', async () => {
    const nur = (k: number) => vier((i) => ({ endgueltig: i < k }));
    const zwei = netz(lebt(), nur(2));
    expect(await zahlRunde(zwei.u, Z)).toBe('wartet');
    expect(zwei.gesendet).toEqual([]); // zwei Luegner bekommen y und x nicht
    const drei = netz(lebt(), nur(3));
    expect(await zahlRunde(drei.u, Z)).toBe('offengelegt');
    expect(drei.gesendet.map((g) => g.an).sort()).toEqual([1, 2, 3, 4]);
    for (const g of drei.gesendet) expect(g.koerper).toEqual({ k: F.K, y: F.y, x: F.x, salz: F.salz });
  });
  test('Luegner, Ausfaelle und unbrauchbare Antworten zaehlen nicht mit', async () => {
    const schlecht: Dienst[] = [
      { weg: true }, { endgueltig: true, vorlage: FREMD }, { endgueltig: true, anders: { validator: VAL[0].adresse } }, { endgueltig: true, anders: { k: FREMD } },
      { endgueltig: true, anders: { endgueltig: 1 } }, { roh: '<html>' }, { roh: 'null' }, { endgueltig: true, anders: { zugabe: 'y'.repeat(5000) } },
    ];
    for (const s of schlecht) {
      const n = netz(lebt(), [reif(), reif(), { ...s }, { weg: true }]);
      expect(await zahlRunde(n.u, Z)).toBe('wartet');
      expect(n.gesendet).toEqual([]);
    }
  });
  test('ein Ausfall: weiter mit den uebrigen', async () => {
    const n = netz(lebt(), [reif(), { weg: true }, reif(), reif()]);
    expect(await zahlRunde(n.u, Z)).toBe('offengelegt');
    expect(n.gesendet.map((g) => g.an).sort()).toEqual([1, 3, 4]);
  });
  test('wer sie schon hat, bekommt sie nicht noch einmal; nach einem Neustart schon', async () => {
    const n = netz(lebt(), vier((i) => ({ endgueltig: true, offengelegt: i !== 2 })));
    expect(await zahlRunde(n.u, Z)).toBe('offengelegt');
    expect(n.gesendet.map((g) => g.an)).toEqual([3]);
    expect(await zahlRunde(n.u, Z)).toBe('offengelegt');
    expect(n.gesendet).toHaveLength(1);
  });
  test('offengelegt heisst es erst, wenn t sie haben; bis dahin schickt der naechste Durchgang wieder', async () => {
    const d = vier((i) => ({ endgueltig: true, offengelegt: i === 0, nimmtNicht: i > 1 })); // der erste luegt vielleicht
    const n = netz(lebt(), d);
    expect(await zahlRunde(n.u, Z)).toBe('wartet');
    expect(n.gesendet.map((g) => g.an).sort()).toEqual([2, 3, 4]);
    d[2].nimmtNicht = false;
    expect(await zahlRunde(n.u, Z)).toBe('offengelegt');
    expect(n.gesendet.map((g) => g.an).slice(3).sort()).toEqual([3, 4]);
  });
  test('eine zu grosse Antwort auf die Offenlegung zaehlt nicht', async () => {
    const mit = (k: number) => netz(lebt(), vier((i) => ({ endgueltig: true, zugabe: i < 2 ? 'z'.repeat(k) : undefined })));
    expect(await zahlRunde(mit(5000).u, Z)).toBe('wartet');
    expect(await zahlRunde(mit(100).u, Z)).toBe('offengelegt');
  });
  test('vorOffenlegen laeuft vor dem ersten Hinausgeben und haelt es auf, wenn es wirft', async () => {
    const n = netz(lebt(), vier(reif));
    await expect(zahlRunde(n.u, Z, async () => { throw new RangeError('nicht gesichert'); })).rejects.toThrow(RangeError);
    expect(n.gesendet).toEqual([]);
    let vorher = -1;
    expect(await zahlRunde(n.u, Z, async () => { await Promise.resolve(); vorher = n.gesendet.length; })).toBe('offengelegt');
    expect([vorher, n.gesendet.length]).toEqual([0, 4]);
    // Auch wenn es nur noch einem fehlt.
    const einer = netz(lebt(), vier((i) => ({ endgueltig: true, offengelegt: i > 0 })));
    await expect(zahlRunde(einer.u, Z, async () => { throw new RangeError('nicht gesichert'); })).rejects.toThrow(RangeError);
    expect(einer.gesendet).toEqual([]);
  });
  test('vorOffenlegen laeuft nur, wenn etwas hinausgehen soll', async () => {
    const nie = async (): Promise<void> => { throw new RangeError('nicht noetig'); };
    expect(await zahlRunde(netz(lebt(), vier((i) => ({ endgueltig: i < 2 }))).u, Z, nie)).toBe('wartet');
    expect(await zahlRunde(netz(lebt(), vier(() => ({ endgueltig: true, offengelegt: true }))).u, Z, nie)).toBe('offengelegt');
  });
  test('ein Validator doppelt in der eigenen Liste zaehlt nicht zweimal', async () => {
    const n = netz(lebt(), vier(reif));
    expect(await artVon(zahlRunde(n.u, { ...Z, validatoren: [VAL[0], { ...VAL[1], adresse: VAL[0].adresse }, VAL[2], VAL[3]] }))).toBe('geraet');
    // Zwei Adressen, eine Schnittstelle: Sie koennte fuer beide antworten, auch anders geschrieben.
    const { host, pathname } = new URL(VAL[0].api);
    for (const api of [VAL[0].api + '/', `https://${host.toUpperCase()}${pathname}`, `https://${host}:443${pathname}`, `https://${host}/x/..${pathname}`]) {
      expect(await artVon(zahlRunde(n.u, { ...Z, validatoren: [VAL[0], { ...VAL[1], api }, VAL[2], VAL[3]] }))).toBe('geraet');
    }
    // Ein Rechner, zwei Schnittstellen: zwei Validatoren.
    for (const api of [VAL[0].api + '2', `https://${host}:8443${pathname}`]) {
      expect(await zahlRunde(netz({ status: 404 }, vier(reif)).u, { ...Z, validatoren: [VAL[0], { ...VAL[1], api }, VAL[2], VAL[3]] })).toBe('unbekannt');
    }
    expect(n.gefragt).toEqual([]);
  });
  test('ein Dienst ohne https: keine einzige Anfrage', async () => {
    const n = netz(lebt(), vier(reif));
    let anfragen = 0;
    const fetchFn = ((...a: Parameters<typeof fetch>) => { anfragen++; return n.u.fetchFn(...a); }) as typeof fetch;
    expect(await artVon(zahlRunde({ ...n.u, fetchFn }, { ...Z, validatoren: [...VAL.slice(0, 3), { ...VAL[3], api: 'http://v4.test/api' }] }))).toBe('eingabe');
    expect(anfragen).toBe(0);
  });
  test('ein Fehler im Programm geht nicht unter', async () => {
    const n = netz(lebt(), vier(reif));
    let gelesen = 0;
    const boese = { api: VAL[0].api, get adresse(): string { if (++gelesen > 1) throw new RangeError('Programm'); return VAL[0].adresse; } };
    await expect(zahlRunde(n.u, { ...Z, validatoren: [boese, ...VAL.slice(1)] })).rejects.toThrow(RangeError);
  });
});

// QK3: der Ablauf einer vorgelegten Zahlung gegen Knoten und Validatoren, die
// ausfallen, luegen oder noch nicht so weit sind.
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));

import vektor from './vektoren/quanten_s_zahlung_vektor.json';
import { QuantenSFehler } from '../quantenS';
import { zahlGenug, zahlRunde, type LaufendeZahlung } from '../quantenSZahlAblauf';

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
      d.offengelegt = true;
    } else {
      expect(url).toBe(`${VAL[i].api}/quanten-w/validator/zahlung?k=${F.K}`);
      gefragt.push(VAL[i].api);
    }
    return text(200, JSON.stringify({ k: F.K, validator: VAL[i].adresse, vorlage: d.vorlage ?? F.bindung, endgueltig: d.endgueltig ?? false, offengelegt: d.offengelegt ?? false, durchgefallen: d.durchgefallen ?? false, ...d.anders }));
  }) as unknown as typeof fetch;
  return { u: { fetchFn, apiBasis: API }, gesendet, gefragt };
}
const lebt = (vorlage: unknown = { bindung: F.bindung }) => ({ json: { k: F.K, probe_art: 3, ...(vorlage === null ? {} : { vorlage }) } });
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

test('genug: v - t + 1, hoechstens t', () => {
  expect([zahlGenug(1, 1), zahlGenug(2, 3), zahlGenug(3, 4), zahlGenug(3, 5), zahlGenug(2, 5), zahlGenug(4, 4)]).toEqual([1, 2, 2, 3, 2, 1]);
  for (const [t, v] of [[0, 1], [2, 1], [1, 65], [1.5, 3], [1, 2.5]]) expect(() => zahlGenug(t, v)).toThrow(QuantenSFehler);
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
    for (const j of [null, 'x', { k: FREMD, probe_art: 3 }, { k: F.K, probe_art: 3, vorlage: null }, { k: F.K, probe_art: 3, vorlage: {} }, { k: F.K, probe_art: 3, vorlage: { bindung: 7 } }]) {
      expect(await artVon(zahlRunde(netz({ json: j }, vier(reif)).u, Z))).toBe('antwort');
    }
    expect(await artVon(zahlRunde(netz({ json: { k: F.K, probe_art: 2, vorlage: { bindung: F.bindung } } }, vier(reif)).u, Z))).toBe('pruefung');
    expect(await artVon(zahlRunde(netz({ status: 503 }, vier(reif)).u, Z))).toBe('netz');
  });
});

describe('Offenlegen', () => {
  test('erst, wenn genug die eigene Vorlage endgueltig nennen, dann an alle', async () => {
    const nur = (k: number) => vier((i) => ({ endgueltig: i < k }));
    const einer = netz(lebt(), nur(1));
    expect(await zahlRunde(einer.u, Z)).toBe('wartet');
    expect(einer.gesendet).toEqual([]); // ein einzelner Luegner bekommt y und x nicht
    const zwei = netz(lebt(), nur(2));
    expect(await zahlRunde(zwei.u, Z)).toBe('offengelegt');
    expect(zwei.gesendet.map((g) => g.an).sort()).toEqual([1, 2, 3, 4]);
    for (const g of zwei.gesendet) expect(g.koerper).toEqual({ k: F.K, y: F.y, x: F.x, salz: F.salz });
  });
  test('Luegner, Ausfaelle und unbrauchbare Antworten zaehlen nicht mit', async () => {
    const schlecht: Dienst[] = [
      { weg: true }, { endgueltig: true, vorlage: FREMD }, { endgueltig: true, anders: { validator: VAL[0].adresse } }, { endgueltig: true, anders: { k: FREMD } },
      { endgueltig: true, anders: { endgueltig: 1 } }, { roh: '<html>' }, { roh: 'null' }, { endgueltig: true, anders: { zugabe: 'y'.repeat(5000) } },
    ];
    for (const s of schlecht) {
      const n = netz(lebt(), [reif(), { ...s }, { weg: true }, { weg: true }]);
      expect(await zahlRunde(n.u, Z)).toBe('wartet');
      expect(n.gesendet).toEqual([]);
    }
  });
  test('zwei Ausfaelle: weiter mit den uebrigen', async () => {
    const n = netz(lebt(), [reif(), { weg: true }, reif(), { weg: true }]);
    expect(await zahlRunde(n.u, Z)).toBe('offengelegt');
    expect(n.gesendet.map((g) => g.an).sort()).toEqual([1, 3]);
  });
  test('wer sie schon hat, bekommt sie nicht noch einmal; nach einem Neustart schon', async () => {
    const n = netz(lebt(), vier((i) => ({ endgueltig: true, offengelegt: i !== 2 })));
    expect(await zahlRunde(n.u, Z)).toBe('offengelegt');
    expect(n.gesendet.map((g) => g.an)).toEqual([3]);
    expect(await zahlRunde(n.u, Z)).toBe('offengelegt');
    expect(n.gesendet).toHaveLength(1);
  });
  test('niemand nimmt sie an', async () => {
    // Zwei nennen sie endgueltig, danach faellt das Netz aus.
    const n = netz(lebt(), vier((i) => ({ endgueltig: i < 2 })));
    const f = n.u.fetchFn;
    const ohnePost = (async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') throw new TypeError('Network request failed');
      return f(url, init);
    }) as unknown as typeof fetch;
    expect(await zahlRunde({ ...n.u, fetchFn: ohnePost }, Z)).toBe('wartet');
  });
  test('durchgefallen erst, wenn genug es melden', async () => {
    const mit = (k: number) => vier((i) => ({ endgueltig: true, offengelegt: true, durchgefallen: i < k }));
    expect(await zahlRunde(netz(lebt(), mit(1)).u, Z)).toBe('offengelegt');
    expect(await zahlRunde(netz(lebt(), mit(2)).u, Z)).toBe('durchgefallen');
  });
  test('ein Validator doppelt in der eigenen Liste zaehlt nicht zweimal', async () => {
    const n = netz(lebt(), vier(reif));
    expect(await artVon(zahlRunde(n.u, { ...Z, validatoren: [VAL[0], VAL[0], VAL[1], VAL[2]] }))).toBe('geraet');
    expect(n.gefragt).toEqual([]);
  });
  test('ein Fehler im Programm geht nicht unter', async () => {
    const n = netz(lebt(), vier(reif));
    const boese = { fetchFn: n.u.fetchFn, apiBasis: API };
    await expect(zahlRunde(boese, { ...Z, validatoren: [{ adresse: VAL[0].adresse, get api(): string { throw new RangeError('Programm'); } }, ...VAL.slice(1)] })).rejects.toThrow(RangeError);
  });
});

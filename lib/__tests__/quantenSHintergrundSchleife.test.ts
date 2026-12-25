/** lib/quantenSHintergrund.ts, nur die Schleife: Abstaende, Fehler, Sperren, Anstossen, Anhalten. Die drei Teile sind ersetzt. */
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));
const mockTeile = { briefe: jest.fn(), empfang: jest.fn(), zahlung: jest.fn(), pfand: jest.fn(), liegtDa: {} as object | null };
jest.mock('../quantenSBriefe', () => ({ briefeHolen: (...a: unknown[]) => mockTeile.briefe(...a) }));
jest.mock('../quantenSEmpfang', () => ({ empfangRunde: (...a: unknown[]) => mockTeile.empfang(...a) }));
jest.mock('../quantenSInhaberin', () => ({ ...jest.requireActual('../quantenSInhaberin'), pfaenderHolen: (...a: unknown[]) => mockTeile.pfand(...a) }));
jest.mock('../quantenSZahlung', () => ({ ...jest.requireActual('../quantenSZahlung'), zahlungLesen: async () => mockTeile.liegtDa, zahlungRunde: (...a: unknown[]) => () => mockTeile.zahlung(...a) }));
import { QuantenSFehler } from '../quantenS';
import { WalletGesperrt } from '../quantenSAutomatik';
import { FEHLER_MAX_MS, HINTERGRUND_LEER, KURZ_MS, LANG_MS, PFAND_MS, hintergrundStarten, type Hintergrund, type HintergrundStand, type HintergrundWege } from '../quantenSHintergrund';
import { SchluesselGesperrt } from '../quantenSZahlung';

const START = 1_800_000_000_000;
let laeufe: Hintergrund[] = [];
let stand: HintergrundStand;
let gemeldet: number;
/** Zeiten der Aufrufe je Teil, in Millisekunden ab dem Start */
type Name = Exclude<keyof typeof mockTeile, 'liegtDa'>;
const zeiten: Record<Name, number[]> = { briefe: [], empfang: [], zahlung: [], pfand: [] };
const vor = (ms: number) => jest.advanceTimersByTimeAsync(ms);
const leeren = jest.fn();

function starten(): Hintergrund {
  const w = { u: { ablage: {}, jetzt: () => Date.now() }, wallet: {}, leeren, melden: (s: HintergrundStand) => { stand = s; gemeldet++; } } as unknown as HintergrundWege;
  const h = hintergrundStarten(w);
  laeufe.push(h);
  return h;
}
function teil(name: Name, f: (...a: any[]) => unknown): void {
  mockTeile[name].mockImplementation(async (...a: unknown[]) => {
    zeiten[name].push(Date.now() - START);
    return f(...a);
  });
}

beforeEach(() => {
  jest.useFakeTimers({ now: START });
  laeufe = [];
  stand = HINTERGRUND_LEER;
  gemeldet = 0;
  leeren.mockClear();
  mockTeile.liegtDa = {};
  for (const z of Object.values(zeiten)) z.length = 0;
  teil('briefe', () => ({ neu: [], mehr: false, abgelehnt: [] }));
  teil('empfang', () => ({ fertig: [], offen: [] }));
  teil('zahlung', () => 'fertig');
  teil('pfand', () => ({ geholt: [], offen: [] }));
});
afterEach(async () => {
  laeufe.forEach((h) => h.stop());
  await Promise.all(laeufe.map((h) => h.fertig));
  expect(jest.getTimerCount()).toBe(0);
  jest.useRealTimers();
});

test('In Ruhe: alles gleich, dann je Minute, das Pfand je Stunde', async () => {
  starten();
  await vor(2 * LANG_MS);
  expect(zeiten).toEqual({ briefe: [0, LANG_MS, 2 * LANG_MS], empfang: [0, LANG_MS, 2 * LANG_MS], zahlung: [0, LANG_MS, 2 * LANG_MS], pfand: [0] });
  await vor(PFAND_MS - 2 * LANG_MS);
  expect(zeiten.pfand).toEqual([0, PFAND_MS]);
  expect(stand).toEqual(HINTERGRUND_LEER);
});

test.each([
  ['eine offene Vorlage', () => teil('empfang', () => ({ fertig: [], offen: [{ k: 'k', von: 'v' }] })), 'empfang', 'zahlung'],
  ['weitere Briefe im Kasten', () => teil('briefe', () => ({ neu: [], mehr: true, abgelehnt: [] })), 'empfang', 'zahlung'],
  ['eine laufende Zahlung', () => teil('zahlung', () => 'weiter'), 'zahlung', 'empfang'],
] as const)('Schneller nur, was laeuft: %s', async (_, stellen, schnell, ruhig) => {
  stellen();
  starten();
  await vor(LANG_MS);
  expect([zeiten[schnell], zeiten[ruhig]]).toEqual([[0, 1, 2, 3, 4].map((i) => i * KURZ_MS), [0, LANG_MS]]);
});

test('Fehler: Der Teil wartet doppelt so lange, hoechstens FEHLER_MAX_MS; die anderen laufen weiter; danach ist der Fehler weg', async () => {
  let kaputt = true;
  teil('briefe', () => {
    if (kaputt) throw new Error('Netz '.repeat(100));
    return { neu: [], mehr: true, abgelehnt: [] };
  });
  starten();
  await vor(30 * 60_000);
  const abstaende = zeiten.briefe.map((z, i) => z - (zeiten.briefe[i - 1] ?? 0)).slice(1);
  expect(abstaende).toEqual([30_000, 60_000, 120_000, 240_000, 480_000, FEHLER_MAX_MS]);
  expect([zeiten.empfang, zeiten.zahlung.length, stand.fehler.empfang!.text.length, stand.fehler.zahlung]).toEqual([[], 31, 200, undefined]);
  kaputt = false;
  await vor(FEHLER_MAX_MS);
  expect(stand.fehler).toEqual({});
  // Nach dem Erfolg zaehlt es von vorn.
  zeiten.briefe.length = 0;
  kaputt = true;
  await vor(KURZ_MS + 30_000);
  expect(zeiten.briefe[1] - zeiten.briefe[0]).toBe(30_000);
});

test('Der Stand zeigt, was laeuft: offene Vorlagen und den Schritt der Zahlung; ist es vorbei, ist beides weg', async () => {
  const offen = [{ k: 'k', von: 'v', grund: 'g' }];
  const schritt = { stand: 'ausgabe', weiter: 'warten' };
  teil('empfang', () => ({ fertig: [], offen }));
  teil('zahlung', (_u, _w, melden) => {
    melden(schritt);
    return 'weiter';
  });
  starten();
  await vor(0);
  expect([stand.offen, stand.zahlung]).toEqual([offen, schritt]);
  teil('empfang', () => ({ fertig: [], offen: [] }));
  mockTeile.liegtDa = null;
  await vor(KURZ_MS);
  expect(stand).toEqual(HINTERGRUND_LEER);
  // Ohne Zahlung macht es keinen Schritt.
  expect(zeiten.zahlung).toEqual([0]);
});

test('Die Zahlung bekommt mit, wie sie den gemerkten Schluessel vergisst', async () => {
  teil('zahlung', (_u, _w, _melden, vergessen) => {
    vergessen();
    return 'fertig';
  });
  starten();
  await vor(0);
  expect(leeren).toHaveBeenCalledTimes(1);
});

test('Ein Fehler behaelt seine Art, damit die Seite ihn in ihrer Sprache nennt', async () => {
  teil('zahlung', () => {
    throw new QuantenSFehler('HTTP 503', 'netz');
  });
  teil('pfand', () => {
    throw new Error('kaputt');
  });
  starten();
  await vor(0);
  expect(stand.fehler).toEqual({ zahlung: { text: 'HTTP 503', art: 'netz' }, pfand: { text: 'kaputt', art: undefined } });
});

test.each([['Wallet', () => new WalletGesperrt()], ['Schluessel', () => new SchluesselGesperrt()]])('Gesperrt (%s): kein Fehler, kein Hochzaehlen; angestossen geht es gleich weiter', async (_, f) => {
  let zu = true;
  teil('zahlung', () => {
    if (zu) throw f();
    return 'fertig';
  });
  const h = starten();
  await vor(3 * LANG_MS);
  expect([zeiten.zahlung, stand.gesperrt, stand.fehler]).toEqual([[0, 1, 2, 3].map((i) => i * LANG_MS), ['zahlung'], {}]);
  zu = false;
  await vor(1000);
  h.anstossen();
  await vor(0);
  expect([zeiten.zahlung.at(-1), stand.gesperrt]).toEqual([3 * LANG_MS + 1000, []]);
});

test('Anstossen waehrend einer Runde: nie zwei zugleich, danach genau eine', async () => {
  let zugleich = 0;
  let meist = 0;
  let frei: () => void = () => {};
  teil('zahlung', async () => {
    meist = Math.max(meist, ++zugleich);
    await new Promise<void>((r) => (frei = r));
    zugleich--;
    return 'fertig';
  });
  const h = starten();
  await vor(0);
  for (let i = 0; i < 5; i++) h.anstossen();
  await vor(0);
  expect(zeiten.zahlung).toHaveLength(1);
  frei();
  await vor(0);
  frei();
  await vor(1000);
  expect([zeiten.zahlung.length, zeiten.briefe.length, meist]).toEqual([2, 2, 1]);
});

test('Anhalten: Der laufende Teil endet, danach laeuft und meldet nichts mehr, auch nicht angestossen', async () => {
  let frei: () => void = () => {};
  teil('briefe', async () => {
    await new Promise<void>((r) => (frei = r));
    return { neu: [], mehr: false, abgelehnt: [] };
  });
  const h = starten();
  await vor(0);
  h.stop();
  frei();
  await h.fertig;
  h.anstossen();
  await vor(PFAND_MS);
  expect([zeiten.briefe.length, zeiten.zahlung.length, zeiten.pfand.length, gemeldet]).toEqual([1, 0, 0, 0]);
  // In der Pause endet es sofort.
  teil('briefe', () => ({ neu: [], mehr: false, abgelehnt: [] }));
  const p = starten();
  await vor(1000);
  p.stop();
  await p.fertig;
  expect(jest.getTimerCount()).toBe(0);
});

test.each([['zwei Minuten', 120_000], ['einen Tag', 86_400_000]])('Wird die Uhr um %s zurueckgestellt, laeuft es nach der angefangenen Pause weiter', async (_, zurueck) => {
  starten();
  await vor(1000);
  jest.setSystemTime(Date.now() - zurueck);
  await vor(LANG_MS);
  expect([zeiten.briefe.length, zeiten.zahlung.length, zeiten.pfand.length]).toEqual([2, 2, 2]);
  // Danach wieder im gewohnten Abstand.
  await vor(LANG_MS);
  expect([zeiten.briefe.length, zeiten.zahlung.length, zeiten.pfand.length]).toEqual([3, 3, 2]);
});

test('Gesperrt nach einem Fehler: Der Fehler ist weg, es fehlt nur das Entsperren', async () => {
  let f: Error = new Error('Netz');
  teil('zahlung', () => {
    throw f;
  });
  starten();
  await vor(0);
  expect([stand.gesperrt, Object.keys(stand.fehler)]).toEqual([[], ['zahlung']]);
  f = new WalletGesperrt();
  await vor(30_000);
  expect([stand.gesperrt, stand.fehler]).toEqual([['zahlung'], {}]);
});

test('Ohne Ablage beginnt es nicht', () => {
  expect(() => hintergrundStarten({ u: {} } as unknown as HintergrundWege)).toThrow('Ablage');
});

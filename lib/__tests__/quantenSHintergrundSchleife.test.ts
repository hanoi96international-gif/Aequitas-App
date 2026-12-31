/** lib/quantenSHintergrund.ts, nur die Schleife: Abstaende, Fehler, Sperren, Anstossen, Anhalten. Die Teile sind ersetzt. */
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));
const mockTeile = { briefe: jest.fn(), empfang: jest.fn(), zahlung: jest.fn(), pfand: jest.fn(), schnell: jest.fn(), vorrat: jest.fn(), liegtDa: {} as object | null };
jest.mock('../quantenSBriefe', () => ({ briefeHolen: (...a: unknown[]) => mockTeile.briefe(...a) }));
jest.mock('../quantenSEmpfang', () => ({ empfangRunde: (...a: unknown[]) => mockTeile.empfang(...a) }));
jest.mock('../quantenSInhaberin', () => ({ ...jest.requireActual('../quantenSInhaberin'), pfaenderHolen: (...a: unknown[]) => mockTeile.pfand(...a) }));
jest.mock('../quantenSZahlung', () => ({ ...jest.requireActual('../quantenSZahlung'), zahlungLesen: async () => mockTeile.liegtDa, zahlungRunde: (...a: unknown[]) => () => mockTeile.zahlung(...a) }));
jest.mock('../quantenSZahlLauf', () => ({ zahlungenRunde: (...a: unknown[]) => mockTeile.schnell(...a), vorratRunde: (...a: unknown[]) => mockTeile.vorrat(...a) }));
import { QuantenSFehler } from '../quantenS';
import { WalletGesperrt } from '../quantenSAutomatik';
import { FEHLER_MAX_MS, HINTERGRUND_LEER, KURZ_MS, LANG_MS, PFAND_MS, SCHNELL_MAX, SCHNELL_MS, ZAHLUNG_MAX, hintergrundGedaechtnis, hintergrundStarten, type Hintergrund, type HintergrundGedaechtnis, type HintergrundStand, type HintergrundWege } from '../quantenSHintergrund';
import { SchluesselGesperrt } from '../quantenSZahlung';

const START = 1_800_000_000_000;
let laeufe: Hintergrund[] = [];
let stand: HintergrundStand;
let gemeldet: number;
/** Zeiten der Aufrufe je Teil, in Millisekunden ab dem Start */
type Name = Exclude<keyof typeof mockTeile, 'liegtDa'>;
const zeiten: Record<Name, number[]> = { briefe: [], empfang: [], zahlung: [], pfand: [], schnell: [], vorrat: [] };
const vor = (ms: number) => jest.advanceTimersByTimeAsync(ms);
const leeren = jest.fn();
const geschlossen = jest.fn();
const entsperren = jest.fn();
let gedaechtnis: HintergrundGedaechtnis;

function starten(): Hintergrund {
  const w = { still: () => ({ u: { ablage: {}, jetzt: () => Date.now() }, ende: geschlossen }), adresse: '0xIch', wallet: { entsperren }, leeren, gedaechtnis, melden: (s: HintergrundStand) => { stand = s; gemeldet++; } } as unknown as HintergrundWege;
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
  [leeren, geschlossen, entsperren].forEach((f) => f.mockReset());
  gedaechtnis = hintergrundGedaechtnis();
  mockTeile.liegtDa = {};
  for (const z of Object.values(zeiten)) z.length = 0;
  teil('briefe', () => ({ neu: [], mehr: false, abgelehnt: [] }));
  teil('empfang', () => ({ fertig: [], offen: [] }));
  teil('zahlung', () => 'fertig');
  teil('pfand', () => ({ geholt: [], offen: [] }));
  teil('schnell', () => []);
  teil('vorrat', () => ({ gescheitert: [], mehr: false }));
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
  expect(zeiten).toEqual({ briefe: [0, LANG_MS, 2 * LANG_MS], empfang: [0, LANG_MS, 2 * LANG_MS], zahlung: [0, LANG_MS, 2 * LANG_MS], schnell: [0, LANG_MS, 2 * LANG_MS], vorrat: [0, LANG_MS, 2 * LANG_MS], pfand: [0] });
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

test.each([['wallet', () => new WalletGesperrt()], ['schluessel', () => new SchluesselGesperrt()]])('Gesperrt (%s): Der Stand sagt, was fehlt; kein Fehler, kein Hochzaehlen; angestossen geht es gleich weiter', async (was, f) => {
  let zu = true;
  teil('zahlung', () => {
    if (zu) throw f();
    return 'fertig';
  });
  const h = starten();
  await vor(3 * LANG_MS);
  expect([zeiten.zahlung, stand.gesperrt, stand.fehler]).toEqual([[0, 1, 2, 3].map((i) => i * LANG_MS), { zahlung: was }, {}]);
  zu = false;
  await vor(1000);
  h.anstossen();
  await vor(0);
  expect([zeiten.zahlung.at(-1), stand.gesperrt]).toEqual([3 * LANG_MS + 1000, {}]);
});

test('Fehlt zwei Teilen etwas, nennt der Stand beide, jeden bis zu seiner naechsten Runde', async () => {
  let zu = true;
  teil('empfang', () => { throw new WalletGesperrt(); });
  teil('zahlung', () => {
    if (zu) throw new SchluesselGesperrt();
    return 'fertig';
  });
  starten();
  await vor(0);
  expect(stand.gesperrt).toEqual({ empfang: 'wallet', zahlung: 'schluessel' });
  zu = false;
  await vor(LANG_MS);
  expect(stand.gesperrt).toEqual({ empfang: 'wallet' });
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
  expect([zeiten.briefe.length, zeiten.zahlung.length, zeiten.pfand.length, gemeldet]).toEqual([1, 0, 0, 1]); // gemeldet: der Teil davor (schnell)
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
  expect([stand.gesperrt, Object.keys(stand.fehler)]).toEqual([{}, ['zahlung']]);
  f = new WalletGesperrt();
  await vor(30_000);
  expect([stand.gesperrt, stand.fehler]).toEqual([{ zahlung: 'wallet' }, {}]);
});

test('Ohne Ablage beginnt es nicht', () => {
  expect(() => hintergrundStarten({ still: () => ({ u: {} }) } as unknown as HintergrundWege)).toThrow('Ablage');
});

describe('Pruefung von #256', () => {
  const stopp = async (h: Hintergrund) => {
    h.stop();
    await h.fertig;
  };

  test('N4: Kommt die App nach kurzer Zeit zurueck, wartet empfang und zahlung den kurzen Abstand ab, das Pfand seine Stunde', async () => {
    let h = starten();
    await vor(2000);
    for (let i = 0; i < 5; i++) {
      await stopp(h);
      h = starten();
      await vor(1000);
    }
    expect([zeiten.briefe, zeiten.zahlung, zeiten.pfand]).toEqual([[0], [0], [0]]);
    await vor(KURZ_MS - 7000);
    // Danach geht es im gewohnten Abstand weiter.
    await vor(LANG_MS);
    expect([zeiten.briefe, zeiten.zahlung, zeiten.pfand]).toEqual([[0, KURZ_MS, KURZ_MS + LANG_MS], [0, KURZ_MS, KURZ_MS + LANG_MS], [0]]);
    await stopp(h);
    // Nach laengerer Zeit sofort.
    await vor(KURZ_MS);
    starten();
    await vor(0);
    expect([zeiten.briefe.at(-1), zeiten.pfand.length]).toEqual([2 * KURZ_MS + LANG_MS, 1]);
    await vor(PFAND_MS);
    expect(zeiten.pfand).toEqual([0, PFAND_MS]);
  });

  test('N4: Fehler zaehlen ueber die Laeufe hinweg, und der Stand bleibt; beim Pfand gilt die ganze Pause', async () => {
    for (const name of ['briefe', 'pfand'] as const) teil(name, () => { throw new Error('Netz'); });
    const h = starten();
    await vor(30_000 + 60_000);
    expect([zeiten.briefe, zeiten.pfand]).toEqual([[0, 30_000, 90_000], [0, 30_000, 90_000]]);
    await stopp(h);
    starten();
    await vor(KURZ_MS - 1);
    expect([zeiten.briefe.length, zeiten.pfand.length]).toEqual([3, 3]);
    await vor(1);
    expect([zeiten.briefe.at(-1), zeiten.pfand.length, Object.keys(stand.fehler)]).toEqual([90_000 + KURZ_MS, 3, ['pfand', 'empfang']]);
    await vor(120_000);
    expect(zeiten.pfand.at(-1)).toBe(90_000 + 120_000);
    // Der vierte Fehler des Empfangs: 240 Sekunden Pause, nicht wieder 30.
    expect(zeiten.briefe).toHaveLength(4);
  });

  test('N4: Endet der Lauf mitten in einem Teil, beginnt der naechste ihn nicht gleich noch einmal; was der alte noch erfaehrt, gilt nicht', async () => {
    const frei: Record<string, () => void> = {};
    teil('pfand', async () => {
      await new Promise<void>((r) => (frei.pfand = r));
      throw new Error('zu spaet');
    });
    const h = starten();
    await vor(1000);
    h.stop();
    starten();
    await vor(1000);
    frei.pfand();
    await h.fertig;
    await vor(1000);
    expect([zeiten.pfand, gedaechtnis.stand.fehler, gedaechtnis.takt.pfand.fehler]).toEqual([[0], {}, 0]);
    teil('pfand', () => ({ geholt: [], offen: [] }));
    await vor(LANG_MS);
    expect(zeiten.pfand).toEqual([0, LANG_MS]);
  });

  test('N4: Stiess die Person noch etwas an, bevor die App weg war, holt es der naechste Lauf gleich nach', async () => {
    let frei: () => void = () => {};
    teil('briefe', () => new Promise((r) => (frei = () => r({ neu: [], mehr: false, abgelehnt: [] }))));
    const h = starten();
    await vor(1000);
    h.anstossen();
    h.stop();
    frei();
    await h.fertig;
    teil('briefe', () => ({ neu: [], mehr: false, abgelehnt: [] }));
    starten();
    await vor(0);
    expect([zeiten.briefe, zeiten.zahlung]).toEqual([[0, 1000], [1000]]);
  });

  test('N4: Was ein angehaltener Lauf noch findet, steht nicht im Stand des naechsten', async () => {
    let frei: () => void = () => {};
    teil('briefe', () => new Promise((r) => (frei = () => r({ neu: [], mehr: false, abgelehnt: [] }))));
    teil('empfang', () => ({ fertig: [], offen: [{ k: 'k', von: 'v', grund: 'g' }] }));
    const h = starten();
    await vor(1000);
    h.stop();
    frei();
    await h.fertig;
    expect([zeiten.empfang.length, gedaechtnis.stand]).toEqual([1, HINTERGRUND_LEER]);
  });

  test('N4: Wird die Uhr zwischen zwei Laeufen zurueckgestellt, laeuft der neue gleich', async () => {
    const h = starten();
    await vor(1000);
    await stopp(h);
    jest.setSystemTime(Date.now() - 86_400_000);
    starten();
    await vor(0);
    expect([zeiten.briefe.length, zeiten.zahlung.length, zeiten.pfand.length]).toEqual([2, 2, 2]);
  });

  test('H3: Meldet der Knoten immer mehr Briefe, bleibt es nicht beim schnellen Takt; angestossen beginnt er neu', async () => {
    let mehr = true;
    teil('briefe', () => ({ neu: [], mehr, abgelehnt: [] }));
    let h = starten();
    await vor(SCHNELL_MAX * KURZ_MS);
    expect(zeiten.briefe).toHaveLength(SCHNELL_MAX + 1);
    await vor(LANG_MS - 1);
    expect(zeiten.briefe).toHaveLength(SCHNELL_MAX + 1);
    await vor(1 + 3 * LANG_MS);
    expect(zeiten.briefe).toHaveLength(SCHNELL_MAX + 5);
    // Auch ein neuer Lauf beginnt nicht von vorn: nach der ersten Runde wieder langsam.
    await stopp(h);
    h = starten();
    await vor(LANG_MS);
    expect(zeiten.briefe).toHaveLength(SCHNELL_MAX + 6);
    h.anstossen();
    await vor(2 * KURZ_MS);
    expect(zeiten.briefe).toHaveLength(SCHNELL_MAX + 9);
    // Eine ruhige Runde genuegt auch.
    await vor(SCHNELL_MAX * KURZ_MS);
    mehr = false;
    await vor(LANG_MS);
    mehr = true;
    await vor(LANG_MS);
    zeiten.briefe.length = 0;
    await vor(4 * KURZ_MS);
    expect(zeiten.briefe).toHaveLength(4);
  });

  test('H1: Auch ein langer Fehler dieser App hat im Stand hoechstens 200 Zeichen', async () => {
    teil('zahlung', () => {
      throw new QuantenSFehler('x'.repeat(234), 'kette');
    });
    starten();
    await vor(0);
    expect(stand.fehler.zahlung).toEqual({ text: 'x'.repeat(200), art: 'kette' });
  });

  test('H5: Nach dem Anhalten bekommt der laufende Teil weder Schluessel noch Wallet, und er vergisst den Schluessel des naechsten Laufs nicht', async () => {
    entsperren.mockResolvedValue({ privateKey: '0x1' });
    let weiter: () => void = () => {};
    const erfahren: unknown[] = [];
    teil('zahlung', async (_u, w, _melden, vergessen) => {
      erfahren.push(await w.wallet.entsperren());
      await new Promise<void>((r) => (weiter = r));
      erfahren.push(await w.wallet.entsperren().catch((e: unknown) => e));
      vergessen();
      return 'fertig';
    });
    const h = starten();
    await vor(0);
    expect(geschlossen).not.toHaveBeenCalled();
    h.stop();
    expect(geschlossen).toHaveBeenCalledTimes(1);
    weiter();
    await h.fertig;
    expect([erfahren, entsperren.mock.calls.length, leeren.mock.calls.length]).toEqual([[{ privateKey: '0x1' }, expect.any(WalletGesperrt)], 1, 0]);
  });
});

describe('Zahlungen aus dem Vorrat', () => {
  const zahlung = (weiter: string, lage = 'offengelegt', durchgefallen?: boolean, stand?: string) => ({ weiter, lage, token: { durchgefallen, stand } });
  const melden = (l: unknown) => (_u: unknown, _w: unknown, _a: unknown, m: (x: unknown) => void) => {
    m(l);
    return l;
  };

  test('beide Teile bekommen die Adresse der Wallet und melden ihren Stand', async () => {
    teil('schnell', melden([zahlung('warten')]));
    teil('vorrat', melden({ gescheitert: [], mehr: true }));
    starten();
    await vor(0);
    expect([mockTeile.schnell.mock.calls[0][2], mockTeile.vorrat.mock.calls[0][2]]).toEqual(['0xIch', '0xIch']);
    expect(stand).toMatchObject({ schnell: [zahlung('warten')], vorrat: { mehr: true } });
    teil('schnell', melden([]));
    teil('vorrat', melden({ gescheitert: [], mehr: false }));
    await vor(LANG_MS);
    expect(stand).toEqual(HINTERGRUND_LEER);
    teil('vorrat', melden({ gescheitert: [{ k: 'k', grund: 'g' }], mehr: false }));
    await vor(2 * LANG_MS);
    expect(stand.vorrat).toEqual({ gescheitert: [{ k: 'k', grund: 'g' }], mehr: false });
  });

  test('eine laufende Zahlung alle paar Sekunden, sonst je Minute; auch, wenn das Vorbereiten scheitert', async () => {
    teil('schnell', () => [zahlung('fertig'), zahlung('warten')]);
    teil('vorrat', () => { throw new Error('Tagesgrenze'); });
    starten();
    await vor(5 * SCHNELL_MS);
    expect(zeiten.schnell).toEqual([0, 1, 2, 3, 4, 5].map((i) => i * SCHNELL_MS));
    expect(zeiten.vorrat).toEqual([0]);
    expect(stand.fehler).toEqual({ vorrat: { text: 'Tagesgrenze', art: undefined } });
    await vor(ZAHLUNG_MAX * SCHNELL_MS + LANG_MS);
    const n = zeiten.schnell.length;
    await vor(LANG_MS);
    expect(zeiten.schnell.length - n).toBe(1); // zu lange: Es gilt der langsame Takt
  });

  test('waehrend die Vorlage endgueltig wird, alle KURZ_MS, so lange sie gilt; geht eine andere gerade voran, schnell', async () => {
    teil('schnell', () => [zahlung('warten', 'wartet')]);
    starten();
    await vor(30 * 60_000);
    expect(zeiten.schnell).toEqual(Array.from({ length: ZAHLUNG_MAX + 1 }, (_, i) => i * KURZ_MS));
    const n = zeiten.schnell.length;
    await vor(2 * LANG_MS);
    expect(zeiten.schnell.length - n).toBeLessThanOrEqual(2);
  });

  test.each([['offengelegt', SCHNELL_MS], ['ohne_vorlage', SCHNELL_MS], ['fremd', KURZ_MS]])('neben einer wartenden eine mit Lage %s', async (lage, pause) => {
    teil('schnell', () => [zahlung('warten', 'wartet'), zahlung('warten', lage)]);
    starten();
    await vor(pause);
    expect(zeiten.schnell).toEqual([0, pause]);
  });

  test.each([['fertig', [zahlung('fertig')]], ['durchgefallen', [zahlung('warten', 'durchgefallen', true)]], ['das Urteil muss nur noch stehen bleiben', [zahlung('warten', 'bezahlt', undefined, 'beendet')]], ['keine', []]])('kein schneller Takt: %s', async (_, l) => {
    teil('schnell', () => l);
    starten();
    await vor(LANG_MS);
    expect(zeiten.schnell).toEqual([0, LANG_MS]);
  });

  test('gesperrte Wallet beim Vorbereiten: gemeldet, die Zahlung laeuft weiter', async () => {
    teil('schnell', () => [zahlung('warten')]);
    teil('vorrat', () => { throw new WalletGesperrt(); });
    starten();
    await vor(2 * SCHNELL_MS);
    expect([stand.gesperrt, stand.fehler, zeiten.schnell.length]).toEqual([{ vorrat: 'wallet' }, {}, 3]);
  });

  test('ein neuer Lauf wartet auf beide hoechstens KURZ_MS nach ihrem letzten Beginn', async () => {
    const h = starten();
    await vor(5000);
    h.stop();
    starten();
    await vor(KURZ_MS - 5000 - 1);
    expect([zeiten.schnell, zeiten.vorrat]).toEqual([[0], [0]]);
    await vor(1);
    expect([zeiten.schnell, zeiten.vorrat]).toEqual([[0, KURZ_MS], [0, KURZ_MS]]);
  });
});

/**
 * contexts/QuantengeldContext: Wann der Lauf im Hintergrund beginnt und endet, und
 * dass nur `entsperren` die Person fragt. Der Lauf selbst ist ersetzt
 * (lib/quantenSHintergrund.ts hat eigene Tests).
 */
import React from 'react';
import { AppState } from 'react-native';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('@/lib/config', () => ({ API_BASE: 'https://knoten.test/api' }));

const W1 = '0x' + '1'.repeat(40);
const W2 = '0x' + '2'.repeat(40);
let mockWallet: { address: string | null; mode: string } = { address: W1, mode: 'local' };
jest.mock('@/contexts/WalletContext', () => ({ useWallet: () => mockWallet }));

/** Was der Reihe nach geschah. */
const mockEreignisse: string[] = [];
const mockUnlock = jest.fn();
jest.mock('@/lib/wallet', () => ({
  unlockWallet: () => mockUnlock(),
  lockWallet: () => void mockEreignisse.push('sperren'),
  entsperrterSchluessel: () => null,
}));

interface MockLauf { w: any; still: any; endet: boolean; angestossen: number }
const mockLaeufe: MockLauf[] = [];
jest.mock('@/lib/quantenSHintergrund', () => ({
  ...jest.requireActual('@/lib/quantenSHintergrund'),
  hintergrundStarten: (w: any) => {
    const l: MockLauf = { w, still: w.still(), endet: false, angestossen: 0 };
    mockLaeufe.push(l);
    return { anstossen: () => { l.angestossen++; mockEreignisse.push('anstossen'); }, stop: () => { l.endet = true; l.still.ende(); }, fertig: Promise.resolve() };
  },
}));

const mockLesen = jest.fn();
jest.mock('@/lib/quantenSInhaberin', () => ({
  ...jest.requireActual('@/lib/quantenSInhaberin'),
  standardUmgebung: () => ({ speicher: { lesen: (k: string) => mockLesen(k), schreiben: async () => {}, loeschen: async () => {} }, ablage: {}, jetzt: () => 0 }),
}));
let mockZahlung: { stand: string } | Error | null = null;
jest.mock('@/lib/quantenSZahlung', () => ({ ...jest.requireActual('@/lib/quantenSZahlung'), zahlungLesen: async () => {
  if (mockZahlung instanceof Error) throw mockZahlung;
  return mockZahlung;
} }));

import { ENTSPERREN_MS, QuantengeldProvider, useQuantengeld, ZURUECK_MS } from '@/contexts/QuantengeldContext';
import { HINTERGRUND_LEER } from '@/lib/quantenSHintergrund';
import { SCHLUESSEL, SCHLUESSEL_WEG } from '@/lib/quantenSInhaberin';
import { SchluesselGesperrt, ZahlungVerloren } from '@/lib/quantenSZahlung';

let horcher: ((s: string) => void)[] = [];
/** Die App wechselt in einen Zustand, wie es das Geraet meldet. */
function appWird(zustand: string): void {
  (AppState as any).currentState = zustand;
  [...horcher].forEach((h) => h(zustand));
}

let wert: ReturnType<typeof useQuantengeld>;
function Leser() {
  wert = useQuantengeld();
  return null;
}
const baum = () => <QuantengeldProvider><Leser /></QuantengeldProvider>;
let gerendert: any;
async function rendern(): Promise<void> {
  await act(async () => {
    gerendert = TestRenderer.create(baum());
  });
}
const laufende = () => mockLaeufe.filter((l) => !l.endet).length;
/** Liest den Schluessel so, wie der Lauf es tut: ohne zu fragen. */
const still = (i: number) => mockLaeufe[i].still.u.speicher.lesen(SCHLUESSEL);

/** So sieht ein Schluessel aus: 32 Byte in hex. */
const GEHEIM = 'ab'.repeat(32);
const echt = AppState.currentState;
beforeEach(() => {
  jest.useFakeTimers();
  horcher = [];
  (AppState as any).currentState = 'active';
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, h: (s: string) => void) => {
    horcher.push(h);
    return { remove: () => { horcher = horcher.filter((x) => x !== h); } };
  }) as any);
  mockWallet = { address: W1, mode: 'local' };
  mockZahlung = null;
  mockEreignisse.length = 0;
  mockLaeufe.length = 0;
  mockLesen.mockReset().mockImplementation(async (k: string) => {
    mockEreignisse.push(`lesen ${k}`);
    return GEHEIM;
  });
  mockUnlock.mockReset().mockImplementation(async () => {
    mockEreignisse.push('entsperren');
  });
});
afterEach(async () => {
  await act(async () => gerendert.unmount());
  // Nichts bleibt zurueck: kein Lauf, kein Horcher, keine Uhr.
  jest.advanceTimersByTime(0); // React raeumt mit eigenen Uhren auf
  const uebrig = [laufende(), horcher.length, jest.getTimerCount()];
  jest.restoreAllMocks();
  (AppState as any).currentState = echt;
  jest.useRealTimers();
  expect(uebrig).toEqual([0, 0, 0]);
});

test.each([
  ['ohne Wallet', { address: null, mode: 'none' }],
  ['mit einer fremden Wallet (WalletConnect)', { address: W1, mode: 'walletconnect' }],
])('%s laeuft nichts, auch nicht nach der Rueckkehr in den Vordergrund', async (_, w) => {
  mockWallet = w;
  await rendern();
  await act(async () => { appWird('background'); appWird('active'); });
  await act(async () => wert.anstossen());
  expect([mockLaeufe.length, mockLesen.mock.calls.length, mockUnlock.mock.calls.length]).toEqual([0, 0, 0]);
});

test('Im Vordergrund laeuft genau einer; im Hintergrund keiner, und der Schluessel ist vergessen', async () => {
  await rendern();
  expect(laufende()).toBe(1);
  await act(async () => appWird('active'));
  expect(mockLaeufe).toHaveLength(1);
  // Die Seite las den Schluessel einmal: Der Lauf liest ihn mit, ohne zu fragen.
  await wert.u.speicher.lesen(SCHLUESSEL);
  expect([await still(0), mockLesen.mock.calls.length]).toEqual([GEHEIM, 1]);
  await act(async () => appWird('background'));
  expect(laufende()).toBe(0);
  await expect(still(0)).rejects.toThrow(SchluesselGesperrt);
  await act(async () => appWird('active'));
  expect([mockLaeufe.length, laufende()]).toEqual([2, 1]);
  await expect(still(1)).rejects.toThrow(SchluesselGesperrt);
  expect(mockLesen).toHaveBeenCalledTimes(1);
});

test('Braucht der Lauf den Schluessel nicht mehr, vergisst er ihn; der Lauf bleibt', async () => {
  await rendern();
  await wert.u.speicher.lesen(SCHLUESSEL);
  expect(await still(0)).toBe(GEHEIM);
  mockLaeufe[0].w.leeren();
  await expect(still(0)).rejects.toThrow(SchluesselGesperrt);
  expect([laufende(), mockLesen.mock.calls.length]).toEqual([1, 1]);
});

test('Nach der Rueckkehr in den Vordergrund macht der neue Lauf dort weiter, wo der alte war', async () => {
  await rendern();
  await act(async () => { appWird('background'); appWird('active'); });
  expect(mockLaeufe).toHaveLength(2);
  expect(mockLaeufe[1].w.gedaechtnis).toBe(mockLaeufe[0].w.gedaechtnis);
});

test('Ohne Wallet der App laeuft nichts, aber auch dann vergisst sie den Schluessel im Hintergrund (Pruefung von #256)', async () => {
  mockWallet = { address: W1, mode: 'walletconnect' };
  await rendern();
  await wert.u.speicher.lesen(SCHLUESSEL);
  await wert.u.speicher.lesen(SCHLUESSEL);
  expect(mockLesen).toHaveBeenCalledTimes(1);
  await act(async () => { appWird('background'); appWird('active'); });
  await wert.u.speicher.lesen(SCHLUESSEL);
  expect([mockLesen.mock.calls.length, mockLaeufe.length]).toEqual([2, 0]);
});

test('Beginnt die App im Hintergrund, laeuft erst im Vordergrund etwas', async () => {
  (AppState as any).currentState = 'background';
  await rendern();
  expect(mockLaeufe).toHaveLength(0);
  await act(async () => appWird('active'));
  expect(laufende()).toBe(1);
});

test('Eine andere Wallet: Der alte Lauf endet, sein Stand und der Schluessel sind weg, ein neuer beginnt', async () => {
  await rendern();
  await act(async () => mockLaeufe[0].w.melden({ ...HINTERGRUND_LEER, gesperrt: { zahlung: 'schluessel' } }));
  expect(wert.stand.gesperrt).toEqual({ zahlung: 'schluessel' });
  await wert.u.speicher.lesen(SCHLUESSEL);
  mockWallet = { address: W2, mode: 'local' };
  await act(async () => gerendert.update(baum()));
  expect([mockLaeufe.map((l) => l.endet), wert.stand]).toEqual([[true, false], HINTERGRUND_LEER]);
  expect(mockLaeufe[1].w.gedaechtnis).not.toBe(mockLaeufe[0].w.gedaechtnis);
  await expect(still(1)).rejects.toThrow(SchluesselGesperrt);
  // Entfernt die Person die Wallet, laeuft keiner mehr.
  mockWallet = { address: null, mode: 'none' };
  await act(async () => gerendert.update(baum()));
  expect(laufende()).toBe(0);
});

describe('Entsperren', () => {
  test('Mit einer laufenden Zahlung: erst der Schluessel des Tokens, dann die Wallet, dann laeuft es sofort weiter', async () => {
    mockZahlung = { stand: 'ausgabe' };
    await rendern();
    await act(async () => wert.entsperren());
    expect(mockEreignisse).toEqual([`lesen ${SCHLUESSEL}`, 'entsperren', 'anstossen']);
    expect(await still(0)).toBe(GEHEIM);
    expect(mockLesen).toHaveBeenCalledTimes(1);
  });

  test.each([['keine Zahlung', null], ['die Vorlage ist schon zugestellt', { stand: 'zugestellt' }]])('Nach dem Schluessel des Tokens fragt es nicht, wenn ihn niemand braucht: %s', async (_, z) => {
    mockZahlung = z;
    await rendern();
    await act(async () => wert.entsperren());
    expect(mockEreignisse).toEqual(['entsperren', 'anstossen']);
  });

  test('Die Abfrage nimmt der App den Vordergrund: Der Lauf bleibt, und der Schluessel auch', async () => {
    mockZahlung = { stand: 'bezahlen' };
    mockLesen.mockImplementation(async () => {
      appWird('inactive');
      appWird('active');
      return GEHEIM;
    });
    mockUnlock.mockImplementation(async () => appWird('background'));
    await rendern();
    let p: Promise<void>;
    await act(async () => { p = wert.entsperren(); });
    // Das Geraet meldet den Vordergrund erst nach dem Ende der Abfrage.
    await act(async () => { jest.advanceTimersByTime(ZURUECK_MS - 1); });
    expect([mockLaeufe[0].angestossen, laufende()]).toEqual([0, 1]);
    await act(async () => { appWird('active'); await p; });
    expect([mockLaeufe.length, laufende(), mockLaeufe[0].angestossen, mockEreignisse]).toEqual([1, 1, 1, ['anstossen']]);
    expect(await still(0)).toBe(GEHEIM);
    // Danach gilt wieder: Hintergrund haelt an.
    await act(async () => appWird('background'));
    expect(laufende()).toBe(0);
  });

  test('Verlaesst die Person die App waehrend der Abfrage, ist danach alles gesperrt, nichts laeuft, und es wirft (Pruefung von #257)', async () => {
    mockZahlung = { stand: 'bezahlen' };
    mockUnlock.mockImplementation(async () => appWird('background'));
    await rendern();
    let p: Promise<string>;
    await act(async () => { p = wert.entsperren().then(() => 'offen', (e: Error) => e.message); });
    // Ein anderer Zustand als der Vordergrund zaehlt nicht als Rueckkehr.
    await act(async () => { appWird('inactive'); });
    expect(laufende()).toBe(1);
    await act(async () => { jest.advanceTimersByTime(ZURUECK_MS); });
    expect(await p!).toContain('nicht im Vordergrund');
    expect([laufende(), mockEreignisse]).toEqual([0, [`lesen ${SCHLUESSEL}`, 'sperren']]);
    await expect(still(0)).rejects.toThrow(SchluesselGesperrt);
    await act(async () => appWird('active'));
    expect(laufende()).toBe(1);
  });

  /** Ein Aufruf von `entsperren` und was daraus wird. */
  const aufruf = async () => {
    let p: Promise<string>;
    await act(async () => { p = wert.entsperren().then(() => 'offen', (e: Error) => e.message); });
    return { aus: () => p };
  };
  const frist = (ms = ENTSPERREN_MS) => act(async () => { jest.advanceTimersByTime(ms); });

  test('Endet die Abfrage des Geraets nicht, wirft es nach der Frist; der naechste Aufruf wartet auf dieselbe, und danach fragt es wieder neu (Pruefung von #258)', async () => {
    let spaet: () => void = () => {};
    mockUnlock.mockImplementationOnce(() => new Promise<void>((r) => (spaet = r)));
    await rendern();
    const eins = await aufruf();
    await frist(ENTSPERREN_MS - 1);
    await act(async () => appWird('inactive')); // Es wartet noch jemand: kein Anhalten.
    expect(laufende()).toBe(1);
    await act(async () => { appWird('active'); jest.advanceTimersByTime(1); });
    expect(await eins.aus()).toContain('neu starten');
    expect([mockLaeufe[0].angestossen, mockUnlock.mock.calls.length]).toEqual([0, 1]);

    const zwei = await aufruf();
    await frist(ENTSPERREN_MS - 1); // eine eigene, ganze Frist
    await act(async () => { appWird('inactive'); appWird('active'); });
    expect([mockUnlock.mock.calls.length, laufende()]).toEqual([1, 1]);
    await act(async () => spaet());
    expect(await zwei.aus()).toBe('offen');
    expect(mockLaeufe[0].angestossen).toBe(1);

    expect(await (await aufruf()).aus()).toBe('offen');
    expect(mockUnlock.mock.calls.length).toBe(2);
    await act(async () => appWird('background'));
    expect(laufende()).toBe(0);
  });

  test('Scheitert die haengende Abfrage spaeter, erfaehrt es, wer wartet, und es erscheint keine zweite (Pruefung von #258)', async () => {
    let nein: (e: Error) => void = () => {};
    mockUnlock.mockImplementationOnce(() => new Promise<void>((_, n) => (nein = n)));
    await rendern();
    const eins = await aufruf();
    await frist();
    const zwei = await aufruf();
    await act(async () => nein(new Error('abgelehnt')));
    expect([await eins.aus(), await zwei.aus(), mockUnlock.mock.calls.length]).toEqual([expect.stringContaining('neu starten'), 'abgelehnt', 1]);
  });

  test.each([[false, 0], [true, 1]])('Antwortet das Geraet zum Schluessel des Tokens erst nach der Frist, fragt es nur weiter, wenn wieder jemand wartet: %s (Pruefung von #258)', async (wartet, fragen) => {
    let spaet: (s: string) => void = () => {};
    mockZahlung = { stand: 'bezahlen' };
    mockLesen.mockImplementationOnce(() => new Promise<string>((r) => (spaet = r)));
    await rendern();
    const eins = await aufruf();
    await frist();
    expect(await eins.aus()).toContain('neu starten');
    const zwei = wartet ? await aufruf() : null;
    await act(async () => spaet(GEHEIM));
    expect([mockLesen.mock.calls.length, mockUnlock.mock.calls.length, mockLaeufe[0].angestossen]).toEqual([1, fragen, fragen]);
    if (zwei) expect(await zwei.aus()).toBe('offen');
  });

  test('Laeuft die Frist ab, waehrend die App im Hintergrund ist, haelt der Lauf an und vergisst den Schluessel (Pruefung von #258)', async () => {
    mockZahlung = { stand: 'bezahlen' };
    let spaet: () => void = () => {};
    mockUnlock.mockImplementationOnce(() => new Promise<void>((r) => (spaet = r)));
    await rendern();
    const eins = await aufruf();
    await act(async () => appWird('background'));
    expect(laufende()).toBe(1);
    await frist();
    expect([await eins.aus(), laufende()]).toEqual([expect.stringContaining('neu starten'), 0]);
    await expect(still(0)).rejects.toThrow(SchluesselGesperrt);
    await act(async () => spaet());
    await frist(ZURUECK_MS);
    expect(mockEreignisse).toEqual([`lesen ${SCHLUESSEL}`, 'sperren']);
    await act(async () => appWird('active'));
    expect(laufende()).toBe(1);
  });

  test('Kommt die Antwort nach der Frist, waehrend die App im Hintergrund ist, bleibt die Wallet gesperrt', async () => {
    let spaet: () => void = () => {};
    mockUnlock.mockImplementationOnce(() => new Promise<void>((r) => (spaet = r)));
    await rendern();
    let p: Promise<string>;
    await act(async () => { p = wert.entsperren().then(() => 'offen', (e: Error) => e.message); });
    await act(async () => { jest.advanceTimersByTime(ENTSPERREN_MS); });
    expect(await p!).toContain('neu starten');
    await act(async () => appWird('background'));
    await act(async () => spaet());
    await act(async () => { jest.advanceTimersByTime(ZURUECK_MS); });
    expect([laufende(), mockEreignisse]).toEqual([0, ['sperren']]);
  });

  test.each([
    ['beim Schluessel des Tokens', () => mockLesen.mockRejectedValue(new Error('abgelehnt')), []],
    ['bei der Wallet', () => mockUnlock.mockRejectedValue(new Error('abgelehnt')), [`lesen ${SCHLUESSEL}`]],
  ])('Lehnt die Person %s ab, wirft es und stoesst nichts an; der naechste Hintergrund haelt an', async (_, stellen, erwartet) => {
    mockZahlung = { stand: 'zurueckholen' };
    stellen();
    await rendern();
    await act(async () => { await expect(wert.entsperren()).rejects.toThrow('abgelehnt'); });
    expect([mockEreignisse, laufende()]).toEqual([erwartet, 1]);
    await act(async () => appWird('background'));
    expect(laufende()).toBe(0);
  });

  test('Zweimal zugleich ist dieselbe Abfrage; danach haelt der Hintergrund wieder an, und die naechste fragt neu (Pruefung von #256)', async () => {
    mockZahlung = { stand: 'bezahlen' };
    let frei: () => void = () => {};
    mockUnlock.mockImplementation(() => new Promise<void>((r) => (frei = r)));
    await rendern();
    let p: Promise<void>[] = [];
    await act(async () => { p = [wert.entsperren(), wert.entsperren()]; });
    await act(async () => { p.push(wert.entsperren()); });
    await act(async () => { appWird('inactive'); appWird('active'); });
    expect([mockLesen.mock.calls.length, mockUnlock.mock.calls.length, laufende()]).toEqual([1, 1, 1]);
    await act(async () => { frei(); await Promise.all(p); });
    expect(mockLaeufe[0].angestossen).toBe(1);
    await act(async () => appWird('background'));
    expect(laufende()).toBe(0);
    await act(async () => { appWird('active'); p = [wert.entsperren()]; });
    await act(async () => { frei(); await p[0]; });
    expect([mockLesen.mock.calls.length, mockUnlock.mock.calls.length]).toEqual([2, 2]);
  });

  test('Lehnt die Person ab, erfahren es alle, die warten; danach laesst sich neu fragen', async () => {
    mockUnlock.mockRejectedValueOnce(new Error('abgelehnt'));
    await rendern();
    let r: PromiseSettledResult<void>[] = [];
    await act(async () => { r = await Promise.allSettled([wert.entsperren(), wert.entsperren()]); });
    expect(r.map((x) => x.status)).toEqual(['rejected', 'rejected']);
    await act(async () => wert.entsperren());
    expect([mockUnlock.mock.calls.length, mockLaeufe[0].angestossen]).toEqual([2, 1]);
  });

  test('Meldet der Lauf, dass ihm der Schluessel fehlt, fragt es danach, auch wenn die Vorlage schon zugestellt ist (Pruefung von #256)', async () => {
    mockZahlung = { stand: 'zugestellt' };
    await rendern();
    const { gedaechtnis } = mockLaeufe[0].w;
    gedaechtnis.stand = { ...HINTERGRUND_LEER, gesperrt: { empfang: 'wallet', zahlung: 'schluessel' } };
    await act(async () => wert.entsperren());
    expect(mockEreignisse).toEqual([`lesen ${SCHLUESSEL}`, 'entsperren', 'anstossen']);
    // Fehlt nur die Wallet, fragt es nicht nach ihm, auch wenn er nicht mehr gemerkt ist.
    mockEreignisse.length = 0;
    mockLaeufe[0].w.leeren();
    gedaechtnis.stand = { ...HINTERGRUND_LEER, gesperrt: { zahlung: 'wallet' } };
    await act(async () => wert.entsperren());
    expect(mockEreignisse).toEqual(['entsperren', 'anstossen']);
  });

  test.each([
    ['keiner im Geraet', () => mockLesen.mockResolvedValue(null)],
    ['ungueltig geworden', () => mockLesen.mockRejectedValue(new Error(SCHLUESSEL_WEG))],
  ])('Ist der Schluessel des Tokens nachweislich weg (%s), entsperrt es die Wallet trotzdem, und der Lauf weiss es', async (_, stellen) => {
    mockZahlung = { stand: 'ausgabe' };
    stellen();
    await rendern();
    await act(async () => wert.entsperren());
    expect(mockEreignisse).toEqual(['entsperren', 'anstossen']);
    const r = await still(0).catch((e: Error) => e);
    expect(r instanceof SchluesselGesperrt).toBe(false);
  });

  test('Eine nicht lesbare Zahlung haelt das Empfangen nicht auf: Die Wallet ist danach offen, den Fehler meldet der Lauf (Pruefung von #256)', async () => {
    mockZahlung = new ZahlungVerloren('beschaedigt');
    await rendern();
    await act(async () => { await expect(wert.entsperren()).resolves.toBeUndefined(); });
    expect(mockEreignisse).toEqual(['entsperren', 'anstossen']);
  });
});

test('Ohne den Provider gibt es nichts', () => {
  const fehler = jest.spyOn(console, 'error').mockImplementation(() => {});
  expect(() => act(() => { TestRenderer.create(<Leser />); })).toThrow('QuantengeldProvider');
  fehler.mockRestore();
  gerendert = { unmount: () => {} };
});

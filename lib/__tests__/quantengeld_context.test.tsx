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

interface MockLauf { w: any; endet: boolean; angestossen: number }
const mockLaeufe: MockLauf[] = [];
jest.mock('@/lib/quantenSHintergrund', () => ({
  ...jest.requireActual('@/lib/quantenSHintergrund'),
  hintergrundStarten: (w: any) => {
    const l: MockLauf = { w, endet: false, angestossen: 0 };
    mockLaeufe.push(l);
    return { anstossen: () => { l.angestossen++; mockEreignisse.push('anstossen'); }, stop: () => { l.endet = true; }, fertig: Promise.resolve() };
  },
}));

const mockLesen = jest.fn();
jest.mock('@/lib/quantenSInhaberin', () => ({
  ...jest.requireActual('@/lib/quantenSInhaberin'),
  standardUmgebung: () => ({ speicher: { lesen: (k: string) => mockLesen(k), schreiben: async () => {}, loeschen: async () => {} }, ablage: {}, jetzt: () => 0 }),
}));
let mockZahlung: { stand: string } | null = null;
jest.mock('@/lib/quantenSZahlung', () => ({ ...jest.requireActual('@/lib/quantenSZahlung'), zahlungLesen: async () => mockZahlung }));

import { QuantengeldProvider, useQuantengeld, ZURUECK_MS } from '@/contexts/QuantengeldContext';
import { HINTERGRUND_LEER } from '@/lib/quantenSHintergrund';
import { SCHLUESSEL } from '@/lib/quantenSInhaberin';
import { SchluesselGesperrt } from '@/lib/quantenSZahlung';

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
const still = (i: number) => mockLaeufe[i].w.u.speicher.lesen(SCHLUESSEL);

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
    return 'geheim';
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
  expect([await still(0), mockLesen.mock.calls.length]).toEqual(['geheim', 1]);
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
  expect(await still(0)).toBe('geheim');
  mockLaeufe[0].w.leeren();
  await expect(still(0)).rejects.toThrow(SchluesselGesperrt);
  expect([laufende(), mockLesen.mock.calls.length]).toEqual([1, 1]);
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
  await act(async () => mockLaeufe[0].w.melden({ ...HINTERGRUND_LEER, gesperrt: ['zahlung'] }));
  expect(wert.stand.gesperrt).toEqual(['zahlung']);
  await wert.u.speicher.lesen(SCHLUESSEL);
  mockWallet = { address: W2, mode: 'local' };
  await act(async () => gerendert.update(baum()));
  expect([mockLaeufe.map((l) => l.endet), wert.stand]).toEqual([[true, false], HINTERGRUND_LEER]);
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
    expect(await still(0)).toBe('geheim');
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
      return 'geheim';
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
    expect(await still(0)).toBe('geheim');
    // Danach gilt wieder: Hintergrund haelt an.
    await act(async () => appWird('background'));
    expect(laufende()).toBe(0);
  });

  test('Verlaesst die Person die App waehrend der Abfrage, ist danach alles gesperrt und nichts laeuft', async () => {
    mockZahlung = { stand: 'bezahlen' };
    mockUnlock.mockImplementation(async () => appWird('background'));
    await rendern();
    let p: Promise<void>;
    await act(async () => { p = wert.entsperren(); });
    // Ein anderer Zustand als der Vordergrund zaehlt nicht als Rueckkehr.
    await act(async () => { appWird('inactive'); });
    expect(laufende()).toBe(1);
    await act(async () => { jest.advanceTimersByTime(ZURUECK_MS); await p; });
    expect([laufende(), mockEreignisse]).toEqual([0, [`lesen ${SCHLUESSEL}`, 'sperren']]);
    await expect(still(0)).rejects.toThrow(SchluesselGesperrt);
    await act(async () => appWird('active'));
    expect(laufende()).toBe(1);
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

  test('Zweimal zugleich: Erst nach der letzten Abfrage haelt der Hintergrund wieder an', async () => {
    const frei: (() => void)[] = [];
    mockUnlock.mockImplementation(() => new Promise<void>((r) => frei.push(r)));
    await rendern();
    let p: Promise<void>[] = [];
    await act(async () => { p = [wert.entsperren(), wert.entsperren()]; });
    await act(async () => { frei[0](); await p[0]; });
    await act(async () => { appWird('inactive'); appWird('active'); });
    expect([mockLaeufe.length, laufende()]).toEqual([1, 1]);
    await act(async () => { frei[1](); await p[1]; });
    await act(async () => appWird('background'));
    expect(laufende()).toBe(0);
  });
});

test('Ohne den Provider gibt es nichts', () => {
  const fehler = jest.spyOn(console, 'error').mockImplementation(() => {});
  expect(() => act(() => { TestRenderer.create(<Leser />); })).toThrow('QuantengeldProvider');
  fehler.mockRestore();
  gerendert = { unmount: () => {} };
});

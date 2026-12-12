/**
 * app/tresor.tsx: Die Seite sendet nur aus dem Tresor, den sie zeigt (von an
 * ausTresorSenden), und zeigt das Einrichten mit der Seed-Phrase wieder, wenn
 * der Schluessel dieses Tresors nicht auf dem Geraet liegt ('kein_tresor').
 */
import React from 'react';
import { Alert } from 'react-native';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

const TRESOR = '0x' + '22'.repeat(20);
const AN = '0x' + 'ab'.repeat(20);
const mockSigner = { address: '0x' + '11'.repeat(20) };
const mockSenden = jest.fn();
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() },
  useFocusEffect: (cb: () => void) => require('react').useEffect(cb, [cb]),
}));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }: any) => children }));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => k }) }));
jest.mock('@/contexts/WalletContext', () => ({ useWallet: () => ({ signer: mockSigner }) }));
jest.mock('@/lib/signer', () => ({ withTimeout: (p: Promise<any>) => p }));
jest.mock('@/lib/api', () => ({ getBalance: jest.fn(async () => null), getWirtschaftKonto: jest.fn(async () => null) }));
jest.mock('@/lib/umzug', () => ({ umzugStand: jest.fn(async () => null) }));
jest.mock('@/lib/tresor', () => ({
  tresorAdresse: jest.fn(async () => '0x' + '22'.repeat(20)),
  tresorStand: jest.fn(async () => ({ ab: 1, nonce: '0', guthaben: 10 })),
  tresorEinrichten: jest.fn(),
  ausTresorSenden: (...a: unknown[]) => mockSenden(...a),
}));

import Tresor from '../../app/tresor';

const mitId = (r: any, id: string) => r.root.findAll((n: any) => n.props?.testID === id && typeof n.type !== 'string');
// Laesst alle offenen Antworten (Promise-Ketten von laden) innerhalb von act ankommen.
const fertig = () => act(async () => new Promise<void>((weiter) => setImmediate(weiter)));

let offen: any = null;
async function seite() {
  await act(async () => {
    offen = TestRenderer.create(<Tresor />);
  });
  await fertig();
  return offen;
}

// Fuellt Empfaenger und Betrag, drueckt Senden und bestaetigt im Dialog.
async function senden(r: any) {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await act(async () => {
    mitId(r, 'tresor-an')[0].props.onChangeText(AN);
    mitId(r, 'tresor-betrag')[0].props.onChangeText('1');
  });
  await act(async () => {
    mitId(r, 'tresor-senden')[0].props.onPress();
  });
  const knoepfe = alert.mock.calls[0][2] as any[];
  await act(async () => {
    await knoepfe.find((k) => k.text === 'tresor.sendenKnopf').onPress();
  });
  await fertig();
}

describe('Tresor-Seite: Senden', () => {
  afterEach(() => {
    act(() => offen?.unmount());
    offen = null;
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
    mockSenden.mockReset();
  });

  it('sendet aus dem angezeigten Tresor', async () => {
    // Nach dem Senden laedt die Seite nach 3 s neu; der Timer bleibt im Test stehen.
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    mockSenden.mockResolvedValue({ ok: true, txHash: '0x' + '33'.repeat(32) });
    const r = await seite();
    expect(mitId(r, 'tresor-phrase')).toHaveLength(0);
    await senden(r);
    expect(mockSenden).toHaveBeenCalledTimes(1);
    expect(mockSenden.mock.calls[0][0]).toBe(AN);
    expect(mockSenden.mock.calls[0][2]).toEqual(expect.objectContaining({ von: TRESOR }));
    expect(mitId(r, 'tresor-phrase')).toHaveLength(0);
  });

  it('Schluessel des Tresors fehlt auf dem Geraet: Einrichten erscheint wieder', async () => {
    mockSenden.mockResolvedValue({ ok: false, meldung: 'kein_tresor' });
    const r = await seite();
    await senden(r);
    expect(mitId(r, 'tresor-phrase')).toHaveLength(1);
    expect(JSON.stringify(r.toJSON())).toContain('tresor.keinTresor');
  });

  it('andere Fehler zeigen kein Einrichten', async () => {
    mockSenden.mockResolvedValue({ ok: false, meldung: 'netz' });
    const r = await seite();
    await senden(r);
    expect(mitId(r, 'tresor-phrase')).toHaveLength(0);
  });
});

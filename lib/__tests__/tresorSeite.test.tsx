/**
 * app/tresor.tsx, Senden aus dem Tresor: Die Seite gibt ausTresorSenden die
 * Frist (bis) mit, meldet "unklar", wenn ihre eigene Frist um ist, und laedt
 * neu, wenn ein frueheres Senden ohne sichere Antwort gebucht ist
 * ('offen_gebucht').
 */
import React from 'react';
import { Alert } from 'react-native';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

const AN = '0x' + 'ab'.repeat(20);
const mockSigner = { address: '0x' + '11'.repeat(20) };
const mockSenden = jest.fn();
const mockAdresse = jest.fn(async () => '0x' + '22'.repeat(20));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() },
  useFocusEffect: (cb: () => void) => require('react').useEffect(cb, [cb]),
}));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }: any) => children }));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => k }) }));
jest.mock('@/contexts/WalletContext', () => ({ useWallet: () => ({ signer: mockSigner }) }));
jest.mock('@/lib/api', () => ({ getBalance: jest.fn(async () => null), getWirtschaftKonto: jest.fn(async () => null) }));
jest.mock('@/lib/umzug', () => ({ umzugStand: jest.fn(async () => null) }));
jest.mock('@/lib/tresor', () => ({
  tresorAdresse: () => mockAdresse(),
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
// Gibt das Versprechen des Bestaetigens in einem Objekt zurueck (sonst
// wartete await senden() schon darauf).
async function senden(r: any): Promise<{ lauf: Promise<void> }> {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await act(async () => {
    mitId(r, 'tresor-an')[0].props.onChangeText(AN);
    mitId(r, 'tresor-betrag')[0].props.onChangeText('1');
  });
  await act(async () => {
    mitId(r, 'tresor-senden')[0].props.onPress();
  });
  const knoepfe = alert.mock.calls[0][2] as any[];
  let lauf: Promise<void> = Promise.resolve();
  await act(async () => {
    lauf = knoepfe.find((k) => k.text === 'tresor.sendenKnopf').onPress();
  });
  return { lauf };
}

const text = (r: any) => JSON.stringify(r.toJSON());

describe('Tresor-Seite: Senden', () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  });
  afterEach(() => {
    act(() => offen?.unmount());
    offen = null;
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
    mockSenden.mockReset();
    mockAdresse.mockClear();
  });

  it('gibt ausTresorSenden die Frist mit: 120 s ab dem Bestaetigen', async () => {
    mockSenden.mockResolvedValue({ ok: true, txHash: '0x' + '33'.repeat(32) });
    const r = await seite();
    const vorher = Date.now();
    const { lauf } = await senden(r);
    await act(async () => {
      await lauf;
    });
    expect(mockSenden).toHaveBeenCalledTimes(1);
    expect(mockSenden.mock.calls[0][0]).toBe(AN);
    expect(mockSenden.mock.calls[0][1]).toBe(10n ** 18n);
    expect(mockSenden.mock.calls[0][2].bis).toBe(vorher + 120_000);
    expect(text(r)).toContain('tresor.fertig');
  });

  it('Frist der Seite um (150 s): "unklar", nie "nicht gesendet"', async () => {
    mockSenden.mockImplementation(() => new Promise(() => {}));
    const r = await seite();
    const { lauf } = await senden(r);
    expect(text(r)).not.toContain('wallet.unklar');
    await act(async () => {
      jest.advanceTimersByTime(149_999);
    });
    expect(text(r)).not.toContain('wallet.unklar');
    await act(async () => {
      jest.advanceTimersByTime(1);
      await lauf;
    });
    expect(text(r)).toContain('wallet.unklar');
  });

  it('ein frueheres Senden ist gebucht: Meldung und neu laden, nichts gesendet', async () => {
    mockSenden.mockResolvedValue({ ok: false, meldung: 'offen_gebucht', txHash: '0x' + '44'.repeat(32) });
    const r = await seite();
    expect(mockAdresse).toHaveBeenCalledTimes(1);
    const { lauf } = await senden(r);
    await act(async () => {
      await lauf;
    });
    await fertig();
    expect(text(r)).toContain('tresor.offenGebucht');
    expect(mockAdresse).toHaveBeenCalledTimes(2);
  });
});

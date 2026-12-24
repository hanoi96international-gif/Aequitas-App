/**
 * app/umzug.tsx mit ?ziel=tresor: Das Menschsein zieht nur in den Tresor
 * dieser Wallet. Den Antrag unterschreibt der Unterzeichner, den
 * tresorUnterzeichnerFuer fuer diese Wallet gibt (lib/tresor.ts; dort ist
 * getestet, dass er nur zu ihrem Tresor gehoert). Gibt es keinen, etwa weil
 * der Seed auf dem Geraet zu einem anderen Tresor gehoert, reicht die Seite
 * nichts ein.
 */
import React from 'react';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

const mockIch = '0x' + 'a'.repeat(40);
const mockTresor = '0x' + 'b'.repeat(40);
const mockWallet = { signer: { address: mockIch } };
const mockUnterzeichner = { address: mockTresor };
const mockEinreichen = jest.fn();
const mockTresorUnterzeichnerFuer = jest.fn();

jest.mock('expo-router', () => {
  const R = require('react');
  return {
    router: { back: jest.fn(), push: jest.fn(), replace: jest.fn() },
    useFocusEffect: (f: any) => R.useEffect(f, [f]),
    useLocalSearchParams: () => ({ ziel: 'tresor' }),
  };
});
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }: any) => children }));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => k }) }));
jest.mock('@/contexts/WalletContext', () => ({ useWallet: () => mockWallet }));
jest.mock('@/lib/signer', () => ({ withTimeout: (p: Promise<any>) => p }));
jest.mock('@/lib/umzug', () => ({
  ...jest.requireActual('@/lib/umzug'),
  umzugStand: async () => ({ aktivAb: 1, pqAb: 1, codeSeit: 0, offen: null }),
  antragEinreichen: (...a: unknown[]) => mockEinreichen(...a),
}));
jest.mock('@/lib/tresor', () => ({
  tresorUnterzeichnerFuer: (wallet: string) => mockTresorUnterzeichnerFuer(wallet),
}));

import Umzug from '../../app/umzug';
import PhraseVerborgen from '../../components/PhraseVerborgen';
import { umzugErgebnisMerken } from '../../lib/umzug';

// Das erste Rendern des ganzen Bildschirms laedt react-native kalt.
jest.setTimeout(30_000);

const BESCHEINIGUNG: any = { pruefung: 'streng' };
const texte = (r: any) => r.root.findAllByType(require('react-native').Text).map((x: any) => x.props.children).flat();

// Rendert die Seite mit einer Bescheinigung des Gesichts und drueckt
// "ohne Code beantragen".
async function ohneCode() {
  umzugErgebnisMerken('bescheinigt', BESCHEINIGUNG);
  let r: any;
  await act(async () => {
    r = TestRenderer.create(<Umzug />);
  });
  await act(async () => {});
  // Schutz vor Bildschirmfotos neben dem Feld fuer den Code.
  expect(r.root.findAllByType(PhraseVerborgen)).toHaveLength(1);
  const knopf = r.root.findAll(
    (n: any) => typeof n.type !== 'string' && typeof n.props?.onPress === 'function' && n.findAll((c: any) => c.props?.children === 'umzug.ohneCode').length > 0,
  )[0];
  await act(async () => {
    knopf.props.onPress();
  });
  await act(async () => {});
  return r;
}

describe('Umzug in den Tresor', () => {
  it('ohne Bescheinigung gibt es kein Feld fuer den Code und keinen Schutz', async () => {
    let r: any;
    await act(async () => {
      r = TestRenderer.create(<Umzug />);
    });
    await act(async () => {});
    expect(r.root.findAllByType(require('react-native').TextInput)).toHaveLength(0);
    expect(r.root.findAllByType(PhraseVerborgen)).toHaveLength(0);
    act(() => r.unmount());
  });

  afterEach(() => {
    mockEinreichen.mockReset();
    mockTresorUnterzeichnerFuer.mockReset();
  });

  it('unterschreibt mit dem Tresor dieser Wallet', async () => {
    mockTresorUnterzeichnerFuer.mockImplementation(async (w: string) => (w === mockIch ? mockUnterzeichner : null));
    mockEinreichen.mockResolvedValue({ ok: true, sofort: true });
    const r = await ohneCode();
    expect(mockTresorUnterzeichnerFuer).toHaveBeenCalledWith(mockIch);
    expect(mockEinreichen).toHaveBeenCalledTimes(1);
    expect(mockEinreichen.mock.calls[0][0]).toBe(mockUnterzeichner);
    expect(mockEinreichen.mock.calls[0][1]).toBe(BESCHEINIGUNG);
    expect(texte(r)).toContain('tresor.menschFertig');
    act(() => r.unmount());
  });

  it('Missbrauch: der Seed auf dem Geraet gehoert zu einem anderen Tresor -- kein Antrag', async () => {
    mockTresorUnterzeichnerFuer.mockResolvedValue(null);
    const r = await ohneCode();
    expect(mockTresorUnterzeichnerFuer).toHaveBeenCalledWith(mockIch);
    expect(mockEinreichen).not.toHaveBeenCalled();
    expect(texte(r)).toContain('tresor.keinTresor');
    act(() => r.unmount());
  });
});

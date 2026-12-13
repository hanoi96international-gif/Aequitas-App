/**
 * app/wiederherstellungscode.tsx: Hinterlegt wird nur fuer das Konto, dessen
 * Stand die Seite zeigt.
 *   - Wallet: Die App kennt ihre Adresse in der Pruefsummen-Schreibweise
 *     (ethers); der Code wird trotzdem hinterlegt. Wechselt die Wallet, bevor
 *     die Seite fuer sie geladen hat, wird nichts hinterlegt.
 *   - Tresor (?ziel=tresor): Es unterschreibt der Tresor dieser Wallet. Liegt
 *     auf dem Geraet der Seed des Tresors einer anderen Wallet, wird nichts
 *     hinterlegt.
 * lib/tresor.ts laeuft echt; nachgebildet sind nur der sichere Speicher und
 * die Geraetesperre.
 */
import React from 'react';
import { ethers } from 'ethers';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

jest.mock('expo-secure-store', () => {
  const m = new Map<string, string>();
  return {
    canUseBiometricAuthentication: () => false,
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
    setItemAsync: jest.fn(async (k: string, v: string) => void m.set(k, v)),
    getItemAsync: jest.fn(async (k: string) => m.get(k) ?? null),
    deleteItemAsync: jest.fn(async (k: string) => void m.delete(k)),
    __speicher: m,
  };
});
// Die eigene Ablage der App (lib/eigeneAblage.ts) haelt die Spur des Tresors
// (Nr. 137); hier ein Ersatz fuer AsyncStorage je Name.
const mockAsyncAblage = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (k: string) => mockAsyncAblage.get(k) ?? null),
    setItem: jest.fn(async (k: string, v: string) => void mockAsyncAblage.set(k, v)),
    removeItem: jest.fn(async (k: string) => void mockAsyncAblage.delete(k)),
  },
}));
// Ohne Biometrie fragt seedLaden vor dem Seed die Geraetesperre ab
// (ensureDeviceAuthentication, lib/geraetesperre.ts); hier ist sie bestaetigt.
jest.mock('expo-local-authentication', () => ({
  getEnrolledLevelAsync: jest.fn(async () => 1),
  authenticateAsync: jest.fn(async () => ({ success: true })),
  SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC_WEAK: 2, BIOMETRIC_STRONG: 3 },
}));

let mockSigner: { address: string } | null = null;
let mockZiel: string | undefined;
const mockHinterlegen = jest.fn(async (..._a: unknown[]) => ({ ok: true }));

jest.mock('expo-router', () => {
  const R = require('react');
  return { router: { back: jest.fn() }, useFocusEffect: (f: any) => R.useEffect(f, [f]), useLocalSearchParams: () => ({ ziel: mockZiel }) };
});
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }: any) => children }));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => k }) }));
jest.mock('@/contexts/WalletContext', () => ({ useWallet: () => ({ signer: mockSigner }) }));
jest.mock('@/lib/signer', () => ({ withTimeout: (p: Promise<any>) => p }));
jest.mock('@/lib/umzug', () => ({
  ...jest.requireActual('@/lib/umzug'),
  codeErzeugen: () => 'ABCDEFGHJKMNPQRSTVWXYZ01',
  codeHinterlegen: (...a: unknown[]) => mockHinterlegen(...a),
  umzugStand: async () => ({ aktivAb: 1, pqAb: 1, codeSeit: 0, offen: null }),
}));

import Wiederherstellungscode from '../../app/wiederherstellungscode';
import { tresorEinrichten } from '../../lib/tresor';

// Das erste Rendern des ganzen Bildschirms laedt react-native kalt.
jest.setTimeout(30_000);

const PHRASE = 'test test test test test test test test test test test junk';
const PHRASE_B = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
// Wie in der App (lib/wallet.ts): die Adresse in der Pruefsummen-Schreibweise.
const WALLET = ethers.Wallet.fromPhrase(PHRASE).address;
const WALLET_B = ethers.Wallet.fromPhrase(PHRASE_B).address;

const texte = (r: any) => r.root.findAllByType(require('react-native').Text).map((x: any) => x.props.children).flat();
const eins = (r: any, id: string) => r.root.findAll((n: any) => n.props.testID === id)[0];

let offen: any = null;
// Rendert die Seite, erzeugt den Code und gibt ihn richtig ein.
async function codeEingegeben() {
  await act(async () => {
    offen = TestRenderer.create(<Wiederherstellungscode />);
  });
  await act(async () => {});
  await act(async () => eins(offen, 'code-erzeugen').props.onPress());
  await act(async () => eins(offen, 'code-eingabe').props.onChangeText('ABCD-EFGH-JKMN-PQRS-TVWX-YZ01'));
  return offen;
}
async function hinterlegen(r: any) {
  await act(async () => eins(r, 'code-hinterlegen').props.onPress());
  await act(async () => {});
}

describe('Wiederherstellungscode: nur fuer das angezeigte Konto', () => {
  beforeEach(() => {
    require('expo-secure-store').__speicher.clear();
    mockAsyncAblage.clear();
    mockHinterlegen.mockClear();
    mockZiel = undefined;
    mockSigner = { address: WALLET };
  });
  afterEach(() => {
    act(() => offen?.unmount());
    offen = null;
  });

  it('Wallet in der Pruefsummen-Schreibweise: der Code wird hinterlegt', async () => {
    expect(WALLET).not.toBe(WALLET.toLowerCase());
    const r = await codeEingegeben();
    await hinterlegen(r);
    expect(mockHinterlegen).toHaveBeenCalledTimes(1);
    expect(mockHinterlegen.mock.calls[0][0]).toBe(mockSigner);
    expect(texte(r)).toContain('umzug.codeFertig');
  });

  it('Missbrauch: die Wallet wechselt, bevor die Seite fuer sie geladen hat -- nichts hinterlegt', async () => {
    const r = await codeEingegeben();
    // Ohne await dazwischen: Die Seite zeigt schon die zweite Wallet, ihr
    // Konto ist aber noch das der ersten.
    act(() => {
      mockSigner = { address: WALLET_B };
      r.update(<Wiederherstellungscode />);
    });
    act(() => {
      eins(r, 'code-hinterlegen').props.onPress();
    });
    await act(async () => {});
    expect(mockHinterlegen).not.toHaveBeenCalled();
    expect(texte(r)).toContain('tresor.keinTresor');
  });

  it('Tresor: es unterschreibt der Tresor dieser Wallet', async () => {
    mockZiel = 'tresor';
    const tresor = await tresorEinrichten(PHRASE, WALLET);
    expect(tresor).toMatch(/^0x[0-9a-f]{40}$/);
    const r = await codeEingegeben();
    await hinterlegen(r);
    expect(mockHinterlegen).toHaveBeenCalledTimes(1);
    expect(mockHinterlegen.mock.calls[0][0]).toEqual(expect.objectContaining({ art: 'tresor', address: tresor }));
    expect(texte(r)).toContain('umzug.codeFertig');
  });

  it('Missbrauch: auf dem Geraet liegt der Seed des Tresors einer anderen Wallet -- nichts hinterlegt', async () => {
    mockZiel = 'tresor';
    await tresorEinrichten(PHRASE, WALLET);
    // Eine zweite Wallet richtet auf demselben Geraet ihren Tresor ein.
    await tresorEinrichten(PHRASE_B, WALLET_B);
    const r = await codeEingegeben();
    await hinterlegen(r);
    expect(mockHinterlegen).not.toHaveBeenCalled();
    expect(texte(r)).toContain('tresor.keinTresor');
  });
});

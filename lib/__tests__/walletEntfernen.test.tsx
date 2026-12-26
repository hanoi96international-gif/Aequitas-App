/**
 * app/(tabs)/wallet.tsx: Scheitert das Entfernen der Wallet (deleteWallet
 * wirft), zeigt der Tab eine Meldung statt nichts. Gelingt es, kommt keine.
 */
import React from 'react';
import { Alert } from 'react-native';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

let mockWallet: any = {};
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), canGoBack: () => false, back: jest.fn() },
  useFocusEffect: (cb: () => void) => require('react').useEffect(() => cb(), [cb]),
}));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }: any) => children }));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => k, lang: 'de' }) }));
jest.mock('@/contexts/WalletContext', () => ({ useWallet: () => mockWallet }));
jest.mock('@/contexts/QuantengeldContext', () => ({ useQuantengeld: () => ({ stand: { offen: [], zahlung: null, gesperrt: {}, fehler: {} }, u: { speicher: { lesen: async () => null } }, entsperren: jest.fn() }) }));
jest.mock('@/lib/signer', () => ({ withTimeout: (p: Promise<any>) => p }));
jest.mock('@/lib/api', () => ({
  getWirtschaftKonto: jest.fn(async () => null),
  getWirtschaftRegeln: jest.fn(async () => null),
  postFaucet: jest.fn(),
}));
jest.mock('react-native-qrcode-svg', () => () => null);
// Fach Konto (lib/walletFaecher.ts): diese Wallet hat keinen Tresor.
jest.mock('@/lib/tresor', () => ({ tresorAdresseGelesen: jest.fn(async () => null), tresorStand: jest.fn(async () => null), ausTresorSenden: jest.fn() }));
jest.mock('@/lib/quantenSInhaberin', () => ({ standardUmgebung: () => ({}), zustandAnzeigen: jest.fn(async () => null) }));
jest.mock('@/lib/quantenW', () => ({ holeQuantenWStand: jest.fn() }));
jest.mock('@/components/QrScanner', () => ({ QrScanner: () => null }));
jest.mock('@/components/Kasse', () => ({ Kasse: () => null }));
jest.mock('@/components/Verlauf', () => ({ Verlauf: () => null }));

import Wallet from '../../app/(tabs)/wallet';

async function tab() {
  let r: any;
  await act(async () => {
    r = TestRenderer.create(<Wallet />);
  });
  return r;
}

// Drueckt "Wallet entfernen" und im Dialog den Knopf zum Entfernen.
async function entfernen(r: any) {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const knopf = r.root.find((n: any) => n.props?.testID === 'wallet-entfernen' && n.props.onPress);
  await act(async () => {
    knopf.props.onPress();
  });
  const [, , knoepfe] = alert.mock.calls[0] as any[];
  const los = knoepfe.find((k: any) => k.style === 'destructive');
  await act(async () => {
    await los.onPress();
  });
  return alert;
}

describe('Wallet entfernen', () => {
  afterEach(() => jest.restoreAllMocks());

  it('meldet einen Fehler, wenn das Entfernen scheitert', async () => {
    mockWallet = {
      address: '0x' + '11'.repeat(20), mode: 'local', balance: null, signer: null, refreshBalance: jest.fn(),
      disconnectWallet: jest.fn(async () => {
        throw new Error('Schluesselbund: aequitas_wallet_address_v1 nicht geloescht');
      }),
    };
    const alert = await entfernen(await tab());
    expect(mockWallet.disconnectWallet).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledTimes(2);
    expect(alert.mock.calls[1]).toEqual(['wallet.removeWalletTitle', 'common.failedTryAgain']);
  });

  it('meldet nichts, wenn es gelingt', async () => {
    mockWallet = {
      address: '0x' + '11'.repeat(20), mode: 'local', balance: null, signer: null, refreshBalance: jest.fn(),
      disconnectWallet: jest.fn(async () => {}),
    };
    const alert = await entfernen(await tab());
    expect(mockWallet.disconnectWallet).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledTimes(1);
  });

  it.each([['gelingt', false], ['scheitert', true]])('zeigt bis zum Ende, dass es laeuft, und nimmt so lange kein zweites Tippen an (%s)', async (_n, scheitert) => {
    let ende!: () => void;
    mockWallet = {
      address: '0x' + '11'.repeat(20), mode: 'walletconnect', balance: null, signer: null, refreshBalance: jest.fn(),
      disconnectWallet: jest.fn(() => new Promise<void>((ja, nein) => { ende = scheitert ? () => nein(new Error('common.failedTryAgain')) : ja; })),
    };
    const r = await tab();
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const knopf = () => r.root.find((n: any) => n.props?.testID === 'wallet-entfernen' && n.props.onPress);
    expect([knopf().props.disabled, knopf().props.accessibilityState.busy]).toEqual([false, false]);
    await act(async () => { knopf().props.onPress(); });
    const los = (alert.mock.calls[0] as any[])[2].find((k: any) => k.style === 'destructive');
    await act(async () => { void los.onPress(); });
    expect([knopf().props.disabled, knopf().props.accessibilityState.busy]).toEqual([true, true]);
    await act(async () => { ende(); });
    expect([knopf().props.disabled, knopf().props.accessibilityState.busy]).toEqual([false, false]);
    expect(alert.mock.calls[1][0]).toBe(scheitert ? 'wallet.disconnectTitle' : 'wallet.resetTitle');
  });
});

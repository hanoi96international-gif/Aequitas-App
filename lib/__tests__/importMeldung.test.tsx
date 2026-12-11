/**
 * app/onboarding.tsx: Beim Import heisst es nur dann "ungueltig", wenn die
 * Eingabe weder Phrase noch Schluessel ist. Scheitert das Speichern auf dem
 * Geraet, kommt die Meldung zum Wiederholen. importLocalWallet ruft hier das
 * echte importWallet (lib/wallet.ts), mit einem Ersatz fuer den sicheren
 * Speicher.
 */
import React from 'react';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

const mockAblage = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  canUseBiometricAuthentication: jest.fn(() => false),
  getItemAsync: jest.fn(async (k: string) => mockAblage.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => {
    mockAblage.set(k, v);
  }),
  deleteItemAsync: jest.fn(async (k: string) => {
    mockAblage.delete(k);
  }),
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
}));
jest.mock('expo-local-authentication', () => ({
  getEnrolledLevelAsync: jest.fn(async () => 2),
  authenticateAsync: jest.fn(async () => ({ success: true })),
  SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC_WEAK: 2, BIOMETRIC_STRONG: 3 },
}));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }: any) => children }));
jest.mock('expo-linear-gradient', () => ({ LinearGradient: ({ children }: any) => children }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));
jest.mock('@/components/LanguagePicker', () => () => null);
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => k, lang: 'de' }) }));
jest.mock('@/contexts/WalletContext', () => ({
  useWallet: () => ({
    importLocalWallet: (s: string) => require('@/lib/wallet').importWallet(s),
    createLocalWallet: jest.fn(),
    walletConnectAvailable: false,
    openWalletConnect: jest.fn(),
  }),
}));

import * as SecureStore from 'expo-secure-store';
import Onboarding from '../../app/onboarding';

const SCHLUESSEL = '0x' + '11'.repeat(32);

// Oeffnet den Import, gibt die Eingabe ein, drueckt "Importieren" und gibt
// den gerenderten Baum als Text zurueck.
async function importieren(eingabe: string): Promise<string> {
  let r: any;
  await act(async () => {
    r = TestRenderer.create(<Onboarding />);
  });
  const mit = (id: string, prop: string) => r.root.find((n: any) => n.props?.testID === id && n.props[prop]);
  await act(async () => {
    mit('import-waehlen', 'onPress').props.onPress();
  });
  await act(async () => {
    mit('import-eingabe', 'onChangeText').props.onChangeText(eingabe);
  });
  await act(async () => {
    await mit('import-los', 'onPress').props.onPress();
  });
  return JSON.stringify(r.toJSON());
}

describe('Import der Wallet: Meldung', () => {
  beforeEach(() => {
    mockAblage.clear();
    jest.clearAllMocks();
  });

  it('ungueltige Eingabe: "ungueltig", nichts gespeichert', async () => {
    const text = await importieren('only three words');
    expect(text).toContain('onboarding.invalidSeed');
    expect(text).not.toContain('common.failedTryAgain');
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
  });

  it('Speichern scheitert: Meldung zum Wiederholen, nicht "ungueltig"', async () => {
    (SecureStore.setItemAsync as jest.Mock).mockRejectedValueOnce(new Error('Schluesselbund voll'));
    const text = await importieren(SCHLUESSEL);
    expect(SecureStore.setItemAsync).toHaveBeenCalledTimes(1);
    expect(text).toContain('common.failedTryAgain');
    expect(text).not.toContain('onboarding.invalidSeed');
  });

  it('Gutfall: keine Meldung, die Adresse steht im Speicher', async () => {
    const text = await importieren(SCHLUESSEL);
    expect(text).not.toContain('onboarding.invalidSeed');
    expect(text).not.toContain('common.failedTryAgain');
    expect([...mockAblage.keys()].some((k) => k.startsWith('aequitas_wallet_address_v1'))).toBe(true);
  });
});

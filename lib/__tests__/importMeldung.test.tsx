/**
 * app/onboarding.tsx: Beim Import heisst es nur dann "ungueltig", wenn die
 * Eingabe weder Phrase noch Schluessel ist. Scheitert das Speichern auf dem
 * Geraet, kommt beim Import und beim Anlegen die Meldung zum Wiederholen, nie
 * der Text des Fehlers. Steht schon eine Wallet auf dem
 * Geraet, ersetzen Import und Anlegen sie nicht und sagen das. Der Kontext
 * ruft hier das echte importWallet und persistMnemonic (lib/wallet.ts), mit
 * einem Ersatz fuer den sicheren Speicher.
 */
import React from 'react';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

const mockAblage = new Map<string, string>();
const mockVerbinden = jest.fn(async () => {});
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
    createLocalWallet: (m: string) => require('@/lib/wallet').persistMnemonic(m),
    walletConnectAvailable: true,
    openWalletConnect: () => mockVerbinden(),
  }),
}));

// Das Anlegen mit einer Phrase stoesst pqSpaeterMerken an (lib/wallet.ts):
// Nach setTimeout(0) leitet pqHashMerken den ML-DSA-Schluessel ab und
// schreibt seinen Hash in den sicheren Speicher, mit einem Lesen zur Kontrolle.
// Kam das erst im naechsten Test an, verbrauchte es dort einen einmaligen
// Lesefehler (mockRejectedValueOnce), und "Anlegen: Lesefehler" wurde rot.
// Hier ersetzt mockPqHashMerken die Funktion und fasst den Speicher nicht
// an; nach jedem Test laeuft ihr Timer. Die Ableitung prueft
// lib/__tests__/pq.test.ts.
const mockPqHashMerken = jest.fn<Promise<void>, [string, string]>(async () => {});
jest.mock('../pq', () => ({
  ...jest.requireActual('../pq'),
  pqHashMerken: (phrase: string, wallet: string) => mockPqHashMerken(phrase, wallet),
}));
const nachDemTimer = () => new Promise<void>((fertig) => setTimeout(fertig, 0));
afterEach(nachDemTimer);

import * as SecureStore from 'expo-secure-store';
import Onboarding from '../../app/onboarding';
import PhraseVerborgen from '../../components/PhraseVerborgen';
import { importWallet } from '@/lib/wallet';

const SCHLUESSEL = '0x' + '11'.repeat(32);
// Steht der Schutz vor Bildschirmfotos auf der Seite?
const geschuetzt = (r: any) => r.root.findAllByType(PhraseVerborgen).length;

// Oeffnet den Import, gibt die Eingabe ein, drueckt "Importieren" und gibt
// den gerenderten Baum als Text zurueck.
async function importieren(eingabe: string): Promise<string> {
  let r: any;
  await act(async () => {
    r = TestRenderer.create(<Onboarding />);
  });
  const mit = (id: string, prop: string) => r.root.find((n: any) => n.props?.testID === id && n.props[prop]);
  expect(geschuetzt(r)).toBe(0);
  await act(async () => {
    mit('import-waehlen', 'onPress').props.onPress();
  });
  expect(geschuetzt(r)).toBe(1);
  await act(async () => {
    mit('import-eingabe', 'onChangeText').props.onChangeText(eingabe);
  });
  await act(async () => {
    await mit('import-los', 'onPress').props.onPress();
  });
  return JSON.stringify(r.toJSON());
}

// Oeffnet das Anlegen, bestaetigt die Sicherung der Phrase, drueckt
// "Weiter" und gibt den gerenderten Baum als Text zurueck.
async function anlegen(): Promise<string> {
  let r: any;
  await act(async () => {
    r = TestRenderer.create(<Onboarding />);
  });
  const mit = (id: string) => r.root.find((n: any) => n.props?.testID === id && n.props.onPress);
  await act(async () => {
    mit('anlegen-start').props.onPress();
  });
  expect(geschuetzt(r)).toBe(1);
  // "Weiter" geht nur mit Haekchen, auch nach dem Abwaehlen.
  expect(mit('anlegen-los').props.disabled).toBe(true);
  for (const gesperrt of [false, true, false]) {
    await act(async () => mit('anlegen-gesichert').props.onPress());
    expect(mit('anlegen-los').props.disabled).toBe(gesperrt);
  }
  await act(async () => {
    await mit('anlegen-los').props.onPress();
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

  it('Wallet vorhanden: Import zeigt walletVorhanden, der vorhandene Schluessel bleibt', async () => {
    await importWallet(SCHLUESSEL);
    const vorher = new Map(mockAblage);
    const text = await importieren('0x' + '22'.repeat(32));
    expect(text).toContain('onboarding.walletVorhanden');
    expect(text).not.toContain('common.failedTryAgain');
    expect(mockAblage).toEqual(vorher);
  });

  it('Wallet vorhanden: Anlegen zeigt walletVorhanden, der vorhandene Schluessel bleibt', async () => {
    await importWallet(SCHLUESSEL);
    const vorher = new Map(mockAblage);
    const text = await anlegen();
    expect(text).toContain('onboarding.walletVorhanden');
    expect(mockAblage).toEqual(vorher);
  });

  it('Gutfall Anlegen: keine Meldung, die Adresse steht im Speicher', async () => {
    const text = await anlegen();
    expect(text).not.toContain('onboarding.walletVorhanden');
    expect(text).not.toContain('onboarding.walletCreateError');
    expect(text).not.toContain('common.failedTryAgain');
    expect([...mockAblage.keys()].some((k) => k.startsWith('aequitas_wallet_address_v1'))).toBe(true);
    // Nach dem Timer: einmal den Hash merken, fuer die gespeicherte Adresse.
    await nachDemTimer();
    expect(mockPqHashMerken).toHaveBeenCalledTimes(1);
    const adresse = [...mockAblage.entries()].find(([k]) => k.startsWith('aequitas_wallet_address_v1'))?.[1];
    expect(mockPqHashMerken.mock.calls[0][1]).toBe(adresse);
  });

  // Fehlertexte von expo-secure-store auf Android nennen den Eintrag (etwa
  // "Could not decrypt the value for key '...' under keychain '...'"). Das
  // Anlegen zeigt dann wie der Import einen festen Text, nie den Text des
  // Fehlers.
  it('Anlegen: Lesefehler, dessen Text den Eintrag nennt: fester Text ohne den Namen, nichts geschrieben', async () => {
    (SecureStore.getItemAsync as jest.Mock).mockRejectedValueOnce(
      new Error("Could not decrypt the value for key 'aequitas_wallet_address_v1' under keychain 'key_v1'. Caused by: unknown"),
    );
    const text = await anlegen();
    expect(text).toContain('common.failedTryAgain');
    expect(text).not.toContain('aequitas_wallet');
    expect(text).not.toContain('Could not');
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    expect(mockAblage.size).toBe(0);
  });

  it('Anlegen: Schreibfehler, dessen Text den Eintrag nennt: fester Text ohne den Namen', async () => {
    (SecureStore.setItemAsync as jest.Mock).mockRejectedValueOnce(
      new Error("Could not encrypt the value for key 'aequitas_wallet_secret_v1' under keychain 'key_v1'. Caused by: unknown"),
    );
    const text = await anlegen();
    expect(SecureStore.setItemAsync).toHaveBeenCalledTimes(1);
    expect(text).toContain('common.failedTryAgain');
    expect(text).not.toContain('aequitas_wallet');
    expect(text).not.toContain('Could not');
  });
});

// Laeuft das Trennen der vorigen Verbindung noch, lehnt openWalletConnect ab
// (contexts/WalletContext.tsx). Der Knopf darf dann nicht stumm bleiben.
it('Verbinden: Scheitert es, steht eine Meldung zum Wiederholen da, und der naechste Versuch raeumt sie weg', async () => {
  let r: any;
  await act(async () => { r = TestRenderer.create(<Onboarding />); });
  const druecke = () => act(async () => {
    r.root.findAll((n: any) => n.props.testID === 'wallet-verbinden' && typeof n.props.onPress === 'function')[0].props.onPress();
  });
  mockVerbinden.mockRejectedValueOnce(new Error('geheim'));
  await druecke();
  expect(JSON.stringify(r.toJSON())).toContain('common.failedTryAgain');
  expect(JSON.stringify(r.toJSON())).not.toContain('geheim');
  await druecke();
  expect(JSON.stringify(r.toJSON())).not.toContain('common.failedTryAgain');
  expect(mockVerbinden).toHaveBeenCalledTimes(2);
  await act(async () => { r.unmount(); });
});

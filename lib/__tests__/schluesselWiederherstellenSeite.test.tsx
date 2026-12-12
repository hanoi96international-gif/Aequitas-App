/**
 * app/schluessel-wiederherstellen.tsx: Die Seite ruft das echte
 * schluesselWiederherstellen (lib/wallet.ts) mit einem Ersatz fuer den
 * sicheren Speicher (Geraet ohne Biometrie). Sie leert die Eingabe beim
 * Absenden, zeigt fuer eine fremde Eingabe (Phrase oder privater
 * Schluessel) "gehoert nicht zu dieser Wallet", fuer eine ungueltige
 * "ungueltig" und fuer jeden anderen Fehler die Meldung zum Wiederholen, nie
 * den Text des Fehlers.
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
jest.mock('expo-router', () => ({ router: { back: jest.fn() } }));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => k, lang: 'de' }) }));
// Wie in importMeldung.test.tsx: pqHashMerken liefe sonst nach dem Test weiter.
jest.mock('../pq', () => ({
  ...jest.requireActual('../pq'),
  pqHashMerken: jest.fn(async () => {}),
}));
afterEach(() => new Promise<void>((fertig) => setTimeout(fertig, 0)));

import * as SecureStore from 'expo-secure-store';
import { ethers } from 'ethers';
import SchluesselWiederherstellen from '../../app/schluessel-wiederherstellen';

const PHRASE = 'test test test test test test test test test test test junk';
const W = ethers.Wallet.fromPhrase(PHRASE);
const FREMD = '0x' + '22'.repeat(32);
// Unter iOS schreibt geraetSchreiben unter dem Namen mit der Endung ".geraet".
const ADRESSE = 'aequitas_wallet_address_v1.geraet';
const ALT = 'aequitas_wallet_secret_v1';

/** Gibt die Eingabe ein, drueckt "Wiederherstellen"; Rueckgabe: Baum als Text und das Eingabefeld. */
async function wiederherstellen(eingabe: string): Promise<{ text: string; feld: any }> {
  let r: any;
  await act(async () => {
    r = TestRenderer.create(<SchluesselWiederherstellen />);
  });
  const mit = (id: string, prop: string) => r.root.find((n: any) => n.props?.testID === id && n.props[prop]);
  await act(async () => {
    mit('schluessel-eingabe', 'onChangeText').props.onChangeText(eingabe);
  });
  await act(async () => {
    await mit('schluessel-wiederherstellen', 'onPress').props.onPress();
  });
  return { text: JSON.stringify(r.toJSON()), feld: mit('schluessel-eingabe', 'onChangeText') };
}

beforeEach(() => {
  mockAblage.clear();
  mockAblage.set(ADRESSE, W.address);
  jest.clearAllMocks();
});

describe('Schluessel wiederherstellen: Seite', () => {
  it('Gutfall: Meldung "fertig", der Schluessel liegt wieder da, die Eingabe ist leer', async () => {
    const { text, feld } = await wiederherstellen(PHRASE);
    expect(text).toContain('wallet.schluesselFertig');
    expect(mockAblage.get(ALT)).toBe(W.privateKey);
    expect(mockAblage.get(ADRESSE)).toBe(W.address);
    expect(feld.props.value).toBe('');
  });

  it('Missbrauch: fremder Schluessel: "gehoert nicht zu dieser Wallet", nichts geschrieben, die Eingabe ist leer', async () => {
    const { text, feld } = await wiederherstellen(FREMD);
    expect(text).toContain('wallet.schluesselFremd');
    expect(text).not.toContain('wallet.schluesselFertig');
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    expect(SecureStore.deleteItemAsync).not.toHaveBeenCalled();
    expect(feld.props.value).toBe('');
  });

  it('ungueltige Eingabe: "ungueltig", nichts geschrieben', async () => {
    const { text } = await wiederherstellen('drei kurze woerter');
    expect(text).toContain('onboarding.invalidSeed');
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
  });

  it('Speichern scheitert: Meldung zum Wiederholen, nie der Text des Fehlers', async () => {
    (SecureStore.setItemAsync as jest.Mock).mockRejectedValueOnce(new Error('Eintrag ' + ALT + ' kaputt'));
    const { text } = await wiederherstellen(PHRASE);
    expect(text).toContain('common.failedTryAgain');
    expect(text).not.toContain(ALT);
    expect(text).not.toContain('wallet.schluesselFertig');
  });

  it('leere Eingabe: der Knopf ist aus', async () => {
    let r: any;
    await act(async () => {
      r = TestRenderer.create(<SchluesselWiederherstellen />);
    });
    const knopf = r.root.find((n: any) => n.props?.testID === 'schluessel-wiederherstellen' && n.props.onPress);
    expect(knopf.props.disabled).toBe(true);
  });
});

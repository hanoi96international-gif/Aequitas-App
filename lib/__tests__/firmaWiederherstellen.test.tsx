/**
 * app/unternehmen.tsx: Beim Wiederherstellen heisst es nur dann "Phrase
 * falsch", wenn ausPhrase die Phrase nicht annimmt. Scheitert die Abfrage der
 * Kette oder das Speichern auf dem Geraet, kommt die Meldung zum Wiederholen.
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
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn() } }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }: any) => children }));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => k, lang: 'de' }) }));
jest.mock('@/contexts/WalletContext', () => ({ useWallet: () => ({ address: null, signer: null }) }));
jest.mock('@/lib/signer', () => ({ withTimeout: (p: Promise<any>) => p }));
jest.mock('@/lib/api', () => ({ getWirtschaftKonto: jest.fn(), postUnternehmen: jest.fn() }));
jest.mock('@/components/Kasse', () => ({ Kasse: () => null }));

import * as SecureStore from 'expo-secure-store';
import { getWirtschaftKonto } from '@/lib/api';
import Unternehmen from '../../app/unternehmen';

const PHRASE = 'test test test test test test test test test test test junk';

// Wartet, bis die Liste geladen ist, gibt die Phrase ein, drueckt
// "Wiederherstellen" und gibt den gerenderten Baum als Text zurueck.
async function wiederherstellen(phrase: string): Promise<string> {
  let r: any;
  await act(async () => {
    r = TestRenderer.create(<Unternehmen />);
  });
  const mit = (id: string, prop: string) => r.root.findAll((n: any) => n.props?.testID === id && n.props[prop])[0];
  for (let i = 0; i < 20 && !mit('firma-phrase', 'onChangeText'); i++) {
    await act(async () => {
      await new Promise((ok) => setTimeout(ok, 0));
    });
  }
  await act(async () => {
    mit('firma-phrase', 'onChangeText').props.onChangeText(phrase);
  });
  await act(async () => {
    await mit('firma-wiederherstellen', 'onPress').props.onPress();
  });
  return JSON.stringify(r.toJSON());
}

describe('Unternehmen wiederherstellen: Meldung', () => {
  beforeEach(() => {
    mockAblage.clear();
    jest.clearAllMocks();
  });

  it('falsche Phrase: "Phrase falsch", keine Abfrage', async () => {
    const text = await wiederherstellen('eins zwei drei');
    expect(text).toContain('firma.phraseFalsch');
    expect(text).not.toContain('common.failedTryAgain');
    expect(getWirtschaftKonto).not.toHaveBeenCalled();
  });

  it('Kette nicht erreichbar: Meldung zum Wiederholen, nicht "Phrase falsch"', async () => {
    (getWirtschaftKonto as jest.Mock).mockRejectedValueOnce(new Error('Network request failed'));
    const text = await wiederherstellen(PHRASE);
    expect(text).toContain('common.failedTryAgain');
    expect(text).not.toContain('firma.phraseFalsch');
  });

  it('Speichern scheitert: Meldung zum Wiederholen, nicht "Phrase falsch"', async () => {
    (getWirtschaftKonto as jest.Mock).mockResolvedValueOnce({ art: 'unternehmen', name: 'Laden' });
    (SecureStore.setItemAsync as jest.Mock).mockRejectedValueOnce(new Error('Schluesselbund voll'));
    const text = await wiederherstellen(PHRASE);
    expect(getWirtschaftKonto).toHaveBeenCalledTimes(1);
    expect(SecureStore.setItemAsync).toHaveBeenCalledTimes(1);
    expect(text).toContain('common.failedTryAgain');
    expect(text).not.toContain('firma.phraseFalsch');
  });
});

/**
 * app/quantenschutz.tsx: Neben dem Feld fuer die Phrase steht der Schutz vor
 * Bildschirmfotos; ohne Feld (der Hash ist gemerkt) steht er nicht da.
 */
import React from 'react';
import { TextInput } from 'react-native';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

let mockGemerkt: string | null = null;
const mockWallet = { signer: { address: '0x' + 'a'.repeat(40) }, balance: { is_human: true } };
jest.mock('expo-router', () => {
  const R = require('react');
  return { router: { back: jest.fn() }, useFocusEffect: (f: any) => R.useEffect(f, [f]) };
});
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }: any) => children }));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => k }) }));
jest.mock('@/contexts/WalletContext', () => ({ useWallet: () => mockWallet }));
jest.mock('@/lib/signer', () => ({ withTimeout: (p: Promise<any>) => p }));
jest.mock('@/lib/quantenS', () => ({ fehlerMeldung: String }));
jest.mock('@/lib/pq', () => ({ pqStand: async () => ({ ab: 1, seit: 0 }), pqHashGemerkt: async () => mockGemerkt }));

import Quantenschutz from '../../app/quantenschutz';
import PhraseVerborgen from '../../components/PhraseVerborgen';

jest.setTimeout(30_000);

it.each([
  [null, 1],
  ['ab'.repeat(32), 0],
])('gemerkter Hash %s: %d Feld fuer die Phrase, ebenso oft der Schutz', async (hash, zahl) => {
  mockGemerkt = hash;
  let r: any;
  await act(async () => {
    r = TestRenderer.create(<Quantenschutz />);
  });
  await act(async () => {});
  expect(r.root.findAllByType(TextInput)).toHaveLength(zahl);
  expect(r.root.findAllByType(PhraseVerborgen)).toHaveLength(zahl);
  act(() => r.unmount());
});

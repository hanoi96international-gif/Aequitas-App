/**
 * contexts/WalletContext.tsx, Wallet anlegen und importieren (QA1d, Teil 1):
 * Mit der Seed-Phrase richtet der Kontext gleich den Tresor ein
 * (tresorEinrichten in lib/tresor.ts), erst nach dem Ablegen der Wallet. Der
 * sichere Speicher und die eigene Ablage sind Ersatz je Name.
 */
import React from 'react';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

const mockAblage = new Map<string, string>();
// Was in welcher Reihenfolge geschrieben wurde, und Namen, deren Schreiben scheitert.
const mockGeschrieben: string[] = [];
const mockKlemmt = new Set<string>();
jest.mock('expo-secure-store', () => ({
  canUseBiometricAuthentication: jest.fn(() => true),
  getItemAsync: jest.fn(async (k: string) => mockAblage.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => {
    if (mockKlemmt.has(k)) throw new Error('User canceled the authentication');
    mockGeschrieben.push(k);
    mockAblage.set(k, v);
  }),
  deleteItemAsync: jest.fn(async (k: string) => {
    mockAblage.delete(k);
  }),
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
}));
const mockAsyncAblage = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (k: string) => mockAsyncAblage.get(k) ?? null),
    setItem: jest.fn(async (k: string, v: string) => void mockAsyncAblage.set(k, v)),
    removeItem: jest.fn(async (k: string) => void mockAsyncAblage.delete(k)),
  },
}));
jest.mock('expo-local-authentication', () => ({
  getEnrolledLevelAsync: jest.fn(async () => 2),
  authenticateAsync: jest.fn(async () => ({ success: true })),
  SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC_WEAK: 2, BIOMETRIC_STRONG: 3 },
}));
jest.mock('../walletconnect', () => ({
  appKit: null,
  resetWalletConnectStorage: jest.fn(async () => {}),
  useWalletConnect: () => ({}),
}));
jest.mock('../api', () => ({
  getBalance: jest.fn(async () => null),
  getStatus: jest.fn(async () => null),
}));
jest.mock('../../hooks/use-abfrage', () => ({ useAbfrageImVordergrund: () => {} }));
jest.mock('../../contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => k, lang: 'de' }) }));

import { ethers } from 'ethers';
import { WalletProvider, useWallet } from '../../contexts/WalletContext';
import { pqSeed } from '../pq';
import { tresorAdresseAusSchluessel, tresorAdresseGelesen, tresorSchluessel } from '../tresor';
import { WALLET_VORHANDEN } from '../wallet';

const PHRASE = 'test test test test test test test test test test test junk';
const W = ethers.Wallet.fromPhrase(PHRASE);
const FREMD = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const SEED_NAME = 'aequitas_pq_seed_v1';
const SCHLUESSEL_NAME = 'aequitas_wallet_secret_bio_v2';
const seedZu = (phrase: string) => ethers.hexlify(pqSeed(phrase)).slice(2);
const tresorZu = (phrase: string) => tresorAdresseAusSchluessel(tresorSchluessel(pqSeed(phrase)).publicKey);

let kontext: ReturnType<typeof useWallet>;
// Der Tresor, den das erste Bild mit Wallet vorfindet.
let beimErstenBild: Promise<string | null> | null;
function Zeige() {
  kontext = useWallet();
  if (kontext.address && !beimErstenBild) beimErstenBild = tresorAdresseGelesen(kontext.address);
  return null;
}

async function tun(f: () => Promise<unknown>): Promise<unknown> {
  let fehler: unknown = null;
  await act(async () => {
    await f().catch((e: unknown) => {
      fehler = e;
    });
  });
  return fehler;
}

beforeEach(async () => {
  mockAblage.clear();
  mockAsyncAblage.clear();
  mockKlemmt.clear();
  mockGeschrieben.length = 0;
  beimErstenBild = null;
  await act(async () => {
    TestRenderer.create(
      <WalletProvider>
        <Zeige />
      </WalletProvider>,
    );
  });
  expect(kontext.mode).toBe('none');
});

describe('WalletContext: der Tresor kommt mit der Wallet', () => {
  it.each([
    ['anlegen', () => kontext.createLocalWallet(PHRASE)],
    ['mit der Phrase importieren', () => kontext.importLocalWallet('  ' + PHRASE.toUpperCase() + '\n')],
  ])('%s: der Tresor der Phrase ist eingerichtet, bevor die Wallet erscheint', async (_name, los) => {
    expect(await tun(los)).toBeNull();
    expect(kontext.mode).toBe('local');
    expect(kontext.address).toBe(W.address);
    expect(await beimErstenBild).toBe(tresorZu(PHRASE));
    expect(mockAblage.get(SEED_NAME)).toBe(seedZu(PHRASE));
    // Erst die Wallet, dann ihr Tresor.
    expect(mockGeschrieben.indexOf(SCHLUESSEL_NAME)).toBeGreaterThanOrEqual(0);
    expect(mockGeschrieben.indexOf(SCHLUESSEL_NAME)).toBeLessThan(mockGeschrieben.indexOf(SEED_NAME));
  });

  it('mit dem privaten Schluessel importieren: kein Tresor, und ein Seed auf dem Geraet bleibt', async () => {
    mockAblage.set(SEED_NAME, seedZu(FREMD));
    expect(await tun(() => kontext.importLocalWallet(W.privateKey))).toBeNull();
    expect(kontext.mode).toBe('local');
    expect(await tresorAdresseGelesen(W.address)).toBeNull();
    expect(mockAblage.get(SEED_NAME)).toBe(seedZu(FREMD));
  });

  it('scheitert das Einrichten, liegt die Wallet trotzdem da, und es gibt keinen halben Tresor', async () => {
    mockKlemmt.add(SEED_NAME);
    expect(await tun(() => kontext.createLocalWallet(PHRASE))).toBeNull();
    expect(kontext.mode).toBe('local');
    expect(kontext.address).toBe(W.address);
    expect(mockAblage.get(SCHLUESSEL_NAME)).toBe(W.privateKey);
    expect(mockAblage.has(SEED_NAME)).toBe(false);
    // "keiner", nicht "unlesbar": Der Wallet-Tab bietet das Einrichten an.
    expect(await tresorAdresseGelesen(W.address)).toBeNull();
  });

  it.each([
    ['anlegen', () => kontext.createLocalWallet(FREMD)],
    ['importieren', () => kontext.importLocalWallet(FREMD)],
  ])('eine fremde Phrase ersetzt den Tresor der Wallet auf dem Geraet nicht (%s)', async (_name, los) => {
    expect(await tun(() => kontext.createLocalWallet(PHRASE))).toBeNull();
    const fehler = await tun(los);
    expect((fehler as Error)?.message).toBe(WALLET_VORHANDEN);
    expect(kontext.address).toBe(W.address);
    expect(mockAblage.get(SEED_NAME)).toBe(seedZu(PHRASE));
    expect(await tresorAdresseGelesen(W.address)).toBe(tresorZu(PHRASE));
    expect(await tresorAdresseGelesen(ethers.Wallet.fromPhrase(FREMD).address)).toBeNull();
  });

  it('scheitert das Ablegen der Wallet, entsteht kein Tresor', async () => {
    mockKlemmt.add(SCHLUESSEL_NAME);
    expect(await tun(() => kontext.createLocalWallet(PHRASE))).toBeInstanceOf(Error);
    expect(kontext.mode).toBe('none');
    expect(mockAblage.has(SEED_NAME)).toBe(false);
    expect(await tresorAdresseGelesen(W.address)).toBeNull();
  });
});

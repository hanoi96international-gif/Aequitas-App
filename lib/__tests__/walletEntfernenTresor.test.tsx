/**
 * contexts/WalletContext.tsx, Wallet entfernen (disconnectWallet mit der
 * lokalen Wallet): Erst loescht der Kontext Seed, seinen Merker, gemerkte
 * Adresse und Spur des Tresors (tresorVergessen in lib/tresor.ts), dann die Wallet. Meldet das
 * Loeschen des Tresors einen Fehler, wirft disconnectWallet; Schluessel und
 * Adresse der Wallet bleiben dann stehen, die Wallet bleibt angezeigt, und
 * ein neuer Versuch loescht den Rest. Der sichere Speicher ist ein Ersatz je
 * Name.
 */
import React from 'react';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

const mockAblage = new Map<string, string>();
// Namen, deren Loeschen einen Fehler meldet.
const mockKlemmt = new Set<string>();
jest.mock('expo-secure-store', () => ({
  canUseBiometricAuthentication: jest.fn(() => false),
  getItemAsync: jest.fn(async (k: string) => mockAblage.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => {
    mockAblage.set(k, v);
  }),
  deleteItemAsync: jest.fn(async (k: string) => {
    if (mockKlemmt.has(k)) throw new Error('Could not delete');
    mockAblage.delete(k);
  }),
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
}));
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
import { tresorAdresse, tresorEinrichten } from '../tresor';

const PHRASE = 'test test test test test test test test test test test junk';
const W = ethers.Wallet.fromPhrase(PHRASE);
const SEED_NAME = 'aequitas_pq_seed_v1';
const SCHLUESSEL_NAME = 'aequitas_wallet_secret_v1';
const ADRESSE_NAME = 'aequitas_wallet_address_v1';
// Auf iOS schreibt geraetSchreiben unter dem Namen mit der Endung ".geraet".
const TRESOR_NAME = 'aequitas_pq_tresor_' + W.address.toLowerCase() + '.geraet';
const MERK_NAME = 'aequitas_pq_seed_bio_v1.geraet';

let kontext: ReturnType<typeof useWallet>;
function Zeige() {
  kontext = useWallet();
  return null;
}

async function starten() {
  await act(async () => {
    TestRenderer.create(
      <WalletProvider>
        <Zeige />
      </WalletProvider>,
    );
  });
}

describe('WalletContext: Wallet entfernen', () => {
  let tresor: string;
  let offenName: string;

  beforeEach(async () => {
    mockAblage.clear();
    mockAsyncAblage.clear();
    mockKlemmt.clear();
    mockAblage.set(SCHLUESSEL_NAME, W.privateKey);
    mockAblage.set(ADRESSE_NAME, W.address);
    // Mit Biometrie eingerichtet, damit auch der Merker der Biometrie-Pflicht steht.
    const SecureStore = require('expo-secure-store');
    SecureStore.canUseBiometricAuthentication.mockImplementation(() => true);
    tresor = (await tresorEinrichten(PHRASE, W.address))!;
    SecureStore.canUseBiometricAuthentication.mockImplementation(() => false);
    expect(mockAblage.has(SEED_NAME)).toBe(true);
    expect(mockAblage.get(MERK_NAME)).toBe('1');
    expect(mockAblage.get(TRESOR_NAME)).toBe(tresor);
    offenName = 'aequitas_pq_offen_' + tresor;
    mockAblage.set(offenName, JSON.stringify({ nonce: '4' }));
    await starten();
    expect(kontext.mode).toBe('local');
    expect(kontext.address).toBe(W.address);
  });

  it('loescht Seed, Merker und gemerkte Adresse des Tresors und die Wallet; der Merker des offenen Sendens bleibt', async () => {
    await act(async () => {
      await kontext.disconnectWallet();
    });
    expect(kontext.mode).toBe('none');
    expect(kontext.address).toBeNull();
    expect(mockAblage.has(SEED_NAME)).toBe(false);
    expect([...mockAblage.keys()].filter((k) => k.startsWith('aequitas_pq_seed_bio_v1'))).toEqual([]);
    expect(await tresorAdresse(W.address)).toBeNull();
    // Die Spur des Tresors in der eigenen Ablage ist ebenso weg (Nr. 137).
    expect([...mockAsyncAblage.keys()].filter((k) => k.startsWith('aequitas.tresor.spur.'))).toEqual([]);
    expect(mockAblage.has(SCHLUESSEL_NAME)).toBe(false);
    expect([...mockAblage.keys()].filter((k) => k.startsWith(ADRESSE_NAME))).toEqual([]);
    expect(mockAblage.get(offenName)).toBe(JSON.stringify({ nonce: '4' }));
  });

  it.each(['fertig', 'haengt noch'])('Missbrauch: ein Einrichten, das waehrend des Loeschens der Wallet beginnt, hinterlaesst nichts (%s)', async (stand) => {
    const SecureStore = require('expo-secure-store');
    const loeschen = SecureStore.deleteItemAsync.getMockImplementation();
    const schreiben = SecureStore.setItemAsync.getMockImplementation();
    let antworte: () => void = () => {};
    if (stand === 'haengt noch') {
      SecureStore.setItemAsync.mockImplementation(async (k: string, v: string) => {
        if (k === SEED_NAME) await new Promise<void>((weiter) => (antworte = weiter));
        return schreiben(k, v);
      });
    }
    let einrichten: Promise<unknown> | null = null;
    SecureStore.deleteItemAsync.mockImplementation(async (k: string) => {
      if (k === SCHLUESSEL_NAME && !einrichten) {
        einrichten = tresorEinrichten(PHRASE, W.address).catch((e: Error) => e.message);
        if (stand === 'fertig') expect(await einrichten).toBe(tresor);
        else await new Promise<void>((weiter) => setImmediate(weiter));
      }
      return loeschen(k);
    });
    try {
      await act(async () => {
        await kontext.disconnectWallet();
      });
      antworte();
      await einrichten;
    } finally {
      SecureStore.deleteItemAsync.mockImplementation(loeschen);
      SecureStore.setItemAsync.mockImplementation(schreiben);
    }
    expect(einrichten).not.toBeNull();
    expect(kontext.mode).toBe('none');
    expect(mockAblage.has(SEED_NAME)).toBe(false);
    expect(await tresorAdresse(W.address)).toBeNull();
    expect([...mockAsyncAblage.keys()].filter((k) => k.startsWith('aequitas.tresor.spur.'))).toEqual([]);
  });

  it('meldet das Loeschen des Tresors einen Fehler, bleibt die Wallet ganz stehen; ein neuer Versuch loescht den Rest', async () => {
    mockKlemmt.add(TRESOR_NAME);
    let fehler: unknown = null;
    await act(async () => {
      await kontext.disconnectWallet().catch((e: unknown) => {
        fehler = e;
      });
    });
    expect(fehler).toBeInstanceOf(Error);
    expect(kontext.mode).toBe('local');
    expect(kontext.address).toBe(W.address);
    // Die Wallet hat der Kontext nicht angefasst.
    expect(mockAblage.get(SCHLUESSEL_NAME)).toBe(W.privateKey);
    expect([...mockAblage.keys()].some((k) => k.startsWith(ADRESSE_NAME))).toBe(true);

    mockKlemmt.clear();
    await act(async () => {
      await kontext.disconnectWallet();
    });
    expect(kontext.mode).toBe('none');
    expect(mockAblage.has(SEED_NAME)).toBe(false);
    expect(await tresorAdresse(W.address)).toBeNull();
    expect(mockAblage.has(SCHLUESSEL_NAME)).toBe(false);
  });
});

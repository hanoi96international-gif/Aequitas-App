/**
 * resetWalletConnectStorage loescht den Speicher von WalletConnect und AppKit,
 * aber nie die eigenen Daten der App (Praefix `aequitas.`). Dort liegt unter
 * anderem der verschluesselte Zustand des Quantengelds; der Anker dazu steht im
 * SecureStore. Ginge das Chiffrat verloren, waere der Token auf dem Geraet weg.
 */
const mockSpeicher = new Map<string, string>();
let mockSchluesselFehler: Error | null = null;

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getAllKeys: jest.fn(async () => {
      if (mockSchluesselFehler) throw mockSchluesselFehler;
      return [...mockSpeicher.keys()];
    }),
    multiRemove: jest.fn(async (keys: string[]) => {
      keys.forEach((k) => mockSpeicher.delete(k));
    }),
    clear: jest.fn(async () => {
      mockSpeicher.clear();
    }),
    getItem: jest.fn(async (k: string) => mockSpeicher.get(k) ?? null),
    setItem: jest.fn(async (k: string, v: string) => {
      mockSpeicher.set(k, v);
    }),
    removeItem: jest.fn(async (k: string) => {
      mockSpeicher.delete(k);
    }),
    multiGet: jest.fn(async (keys: string[]) => keys.map((k) => [k, mockSpeicher.get(k) ?? null])),
  },
}));
jest.mock('@reown/appkit-react-native', () => ({}));
jest.mock('@reown/appkit-ethers-react-native', () => ({ EthersAdapter: class {} }));

import AsyncStorage from '@react-native-async-storage/async-storage';
import { EIGENER_PRAEFIX, resetWalletConnectStorage } from '../walletconnect';

// Echte Schluessel des Quantengelds (lib/quantenSInhaberin.ts,
// lib/quantenSPraepTresor.ts, lib/quantenSStelle.ts).
const EIGENE = [
  'aequitas.quantenS.inhaberin.zustand.0',
  'aequitas.quantenS.inhaberin.zustand.1',
  'aequitas.quantenS.inhaberin.chiffrate',
  'aequitas.quantenS.praep.fall.7',
  'aequitas.quantenS.praep.faelle',
  'aequitas.quantenS.stelle.nachweise',
];
// Was WalletConnect und AppKit ablegen, dazu Fremdes und Aehnliches.
const FREMDE = [
  'wc@2:core:0.3:keychain',
  'wc@2:client:0.3:session',
  'wc@2:core:0.3:messages',
  'WALLETCONNECT_DEEPLINK_CHOICE',
  '@appkit/recent_wallet',
  'aequitas', // ohne Punkt
  'Aequitas.quantenS.x', // Gross geschrieben
  ' aequitas.quantenS.x', // mit Leerzeichen davor
  'wc@2:aequitas.quantenS.x', // eigener Praefix nur in der Mitte
];

beforeEach(() => {
  mockSpeicher.clear();
  mockSchluesselFehler = null;
  jest.clearAllMocks();
  for (const k of [...EIGENE, ...FREMDE]) mockSpeicher.set(k, 'x');
});

describe('resetWalletConnectStorage', () => {
  it('behaelt den Zustand des Quantengelds und loescht alles Fremde', async () => {
    expect(EIGENER_PRAEFIX).toBe('aequitas.');
    await resetWalletConnectStorage();
    expect([...mockSpeicher.keys()].sort()).toEqual([...EIGENE].sort());
    expect(AsyncStorage.clear).not.toHaveBeenCalled();
  });

  it('loescht bei leerem Speicher nichts und wirft nicht', async () => {
    mockSpeicher.clear();
    await expect(resetWalletConnectStorage()).resolves.toBeUndefined();
    expect(AsyncStorage.multiRemove).not.toHaveBeenCalled();
  });

  it('bricht ab, wenn die Schluessel nicht lesbar sind, und loescht dann nichts', async () => {
    mockSchluesselFehler = new Error('Speicher nicht lesbar');
    await expect(resetWalletConnectStorage()).rejects.toThrow('Speicher nicht lesbar');
    expect(AsyncStorage.multiRemove).not.toHaveBeenCalled();
    expect(AsyncStorage.clear).not.toHaveBeenCalled();
    expect(mockSpeicher.size).toBe(EIGENE.length + FREMDE.length);
  });
});

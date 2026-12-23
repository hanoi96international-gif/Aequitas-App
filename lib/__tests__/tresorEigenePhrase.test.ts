/**
 * lib/tresor.ts, Tresor mit eigener Phrase (QA1d, Teil 2): Eine Wallet ohne
 * Seed-Phrase bekommt ihren Tresor aus einer Phrase, die nicht zu ihr gehoert.
 * Sie gilt nur mit der Adresse, die die Person bestaetigt hat, und ersetzt nie
 * einen anderen Tresor der Wallet. Der sichere Speicher und die eigene Ablage
 * sind Ersatz je Name.
 */
const mockAblage = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  canUseBiometricAuthentication: jest.fn(() => true),
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  setItemAsync: jest.fn(async (k: string, v: string) => void mockAblage.set(k, v)),
  getItemAsync: jest.fn(async (k: string) => mockAblage.get(k) ?? null),
  deleteItemAsync: jest.fn(async (k: string) => void mockAblage.delete(k)),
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
import { ethers } from 'ethers';
import { geraetSchreiben } from '../geraetSpeicher';
import { pqSeed } from '../pq';
import {
  TRESOR_ANDERER,
  TRESOR_WARTET,
  seedLaden,
  tresorAdresseAusSchluessel,
  tresorAdresseGelesen,
  tresorEinrichten,
  tresorEinrichtenEigen,
  tresorSchluessel,
  tresorVergessen,
  tresorZuPhrase,
} from '../tresor';

const PHRASE = 'test test test test test test test test test test test junk';
const WALLET = ethers.Wallet.fromPhrase(PHRASE).address;
const EIGENE = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const ANDERE = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
const zu = (phrase: string) => tresorAdresseAusSchluessel(tresorSchluessel(pqSeed(phrase)).publicKey);
const MERK = 'aequitas_pq_tresor_' + WALLET.toLowerCase();
const SEED_NAME = 'aequitas_pq_seed_v1';
const seedText = (phrase: string) => ethers.hexlify(pqSeed(phrase)).slice(2);
// Wie Android nach einem unlesbaren Eintrag: Die Adresse ist weg, die Spur steht.
const adresseWeg = () => [...mockAblage.keys()].filter((k) => k.startsWith(MERK)).forEach((k) => mockAblage.delete(k));
const stand = () => JSON.stringify([[...mockAblage].sort(), [...mockAsyncAblage].sort()]);

beforeEach(() => {
  mockAblage.clear();
  mockAsyncAblage.clear();
});

describe('tresorZuPhrase', () => {
  it('nennt die Adresse und ob die Phrase die der Wallet ist, und speichert nichts', () => {
    expect(tresorZuPhrase('  ' + PHRASE.toUpperCase() + '\n', WALLET.toLowerCase())).toEqual({ adresse: zu(PHRASE), vonWallet: true });
    expect(tresorZuPhrase(EIGENE, WALLET)).toEqual({ adresse: zu(EIGENE), vonWallet: false });
    expect(tresorZuPhrase('unsinn', WALLET)).toBeNull();
    // Gueltige Woerter, falsche Pruefsumme.
    expect(tresorZuPhrase(EIGENE.replace('yellow', 'winner'), WALLET)).toBeNull();
    expect(mockAblage.size + mockAsyncAblage.size).toBe(0);
  });
});

describe('tresorEinrichtenEigen', () => {
  it.each([true, false])('richtet den bestaetigten Tresor ein (neu: %s)', async (neu) => {
    expect(await tresorEinrichtenEigen(EIGENE, WALLET, ethers.getAddress(zu(EIGENE)), neu)).toBe(zu(EIGENE));
    expect(await tresorAdresseGelesen(WALLET)).toBe(zu(EIGENE));
    expect(await seedLaden()).toEqual(pqSeed(EIGENE));
  });

  it.each([
    ['eine andere Phrase als die bestaetigte', ANDERE],
    ['eine ungueltige Phrase', 'unsinn'],
  ])('Missbrauch: %s schreibt nichts', async (_name, phrase) => {
    expect(await tresorEinrichtenEigen(phrase, WALLET, zu(EIGENE), false)).toBeNull();
    expect(mockAblage.size + mockAsyncAblage.size).toBe(0);
  });

  it.each([true, false])('Missbrauch: einen anderen bekannten Tresor ersetzt sie nie (neu: %s)', async (neu) => {
    await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), true);
    const vorher = stand();
    await expect(tresorEinrichtenEigen(ANDERE, WALLET, zu(ANDERE), neu)).rejects.toThrow(TRESOR_ANDERER);
    expect(stand()).toBe(vorher);
  });

  it('dieselbe Phrase legt einen verlorenen Schluessel des bekannten Tresors wieder ab', async () => {
    await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), true);
    mockAblage.delete(SEED_NAME);
    expect(await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), false)).toBe(zu(EIGENE));
    expect(mockAblage.get(SEED_NAME)).toBe(seedText(EIGENE));
  });

  it('kennt das Geraet die Adresse nicht mehr, gilt eine eingegebene Phrase, eine neue nicht', async () => {
    await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), true);
    adresseWeg();
    const vorher = stand();
    await expect(tresorEinrichtenEigen(ANDERE, WALLET, zu(ANDERE), true)).rejects.toThrow(TRESOR_ANDERER);
    expect(stand()).toBe(vorher);
    expect(await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), false)).toBe(zu(EIGENE));
    expect(await tresorAdresseGelesen(WALLET)).toBe(zu(EIGENE));
  });

  it('ein Eintrag, der keine Adresse ist: eine neue Phrase gilt nicht, eine eingegebene schreibt ihn neu', async () => {
    await geraetSchreiben(MERK, 'unsinn');
    const vorher = stand();
    await expect(tresorEinrichtenEigen(ANDERE, WALLET, zu(ANDERE), true)).rejects.toThrow(TRESOR_ANDERER);
    expect(stand()).toBe(vorher);
    expect(await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), false)).toBe(zu(EIGENE));
    expect(await tresorAdresseGelesen(WALLET)).toBe(zu(EIGENE));
  });

  it.each([true, false])('laesst sich der sichere Speicher nicht lesen, schreibt sie nichts (neu: %s)', async (neu) => {
    const SecureStore = require('expo-secure-store');
    SecureStore.getItemAsync.mockImplementationOnce(async () => {
      throw new Error('Schluesselbund gesperrt');
    });
    await expect(tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), neu)).rejects.toThrow('Schluesselbund gesperrt');
    expect(mockAblage.size + mockAsyncAblage.size).toBe(0);
  });

  it('laesst sich die Spur nicht lesen, gilt eine neue Phrase nicht', async () => {
    const AsyncStorage = require('@react-native-async-storage/async-storage').default;
    AsyncStorage.getItem.mockImplementationOnce(async () => {
      throw new Error('AsyncStorage kaputt');
    });
    await expect(tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), true)).rejects.toThrow('AsyncStorage kaputt');
    expect(mockAblage.size + mockAsyncAblage.size).toBe(0);
  });

  it('nach dem Entfernen der Wallet ist ein neuer Tresor moeglich', async () => {
    await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), true);
    await tresorVergessen(WALLET);
    expect(await tresorEinrichtenEigen(ANDERE, WALLET, zu(ANDERE), true)).toBe(zu(ANDERE));
  });

  it('Missbrauch: zwei Einrichten zugleich: nur das erste gilt, Adresse und Seed gehoeren zusammen', async () => {
    const [a, b] = await Promise.allSettled([
      tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), true),
      tresorEinrichtenEigen(ANDERE, WALLET, zu(ANDERE), true),
    ]);
    expect(a).toEqual({ status: 'fulfilled', value: zu(EIGENE) });
    expect(b).toMatchObject({ status: 'rejected', reason: { message: TRESOR_WARTET } });
    expect(await tresorAdresseGelesen(WALLET)).toBe(zu(EIGENE));
    expect(mockAblage.get(SEED_NAME)).toBe(seedText(EIGENE));
  });

  it('Missbrauch: die Person entfernt die Wallet, waehrend das Geraet die gemerkte Adresse liest: nichts bleibt liegen', async () => {
    const SecureStore = require('expo-secure-store');
    let weiter = () => {};
    const erreicht = new Promise<void>((da) => {
      SecureStore.getItemAsync.mockImplementationOnce(async () => {
        da();
        await new Promise<void>((f) => (weiter = f));
        return null;
      });
    });
    const fertig = tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), true).catch((e) => e);
    await erreicht;
    const weg = tresorVergessen(WALLET);
    weiter();
    await weg;
    expect(await fertig).toBeInstanceOf(Error);
    expect(mockAblage.size + mockAsyncAblage.size).toBe(0);
  });
});

describe('tresorEinrichten neben einem Tresor mit eigener Phrase', () => {
  it('Missbrauch: Die Phrase der Wallet ersetzt ihn nicht', async () => {
    await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), true);
    const vorher = stand();
    await expect(tresorEinrichten(PHRASE, WALLET)).rejects.toThrow(TRESOR_ANDERER);
    expect(stand()).toBe(vorher);
  });

  it('kennt das Geraet die Adresse nicht mehr, richtet die Phrase der Wallet ihren Tresor ein', async () => {
    await tresorEinrichten(PHRASE, WALLET);
    adresseWeg();
    expect(await tresorEinrichten(PHRASE, WALLET)).toBe(zu(PHRASE));
    await geraetSchreiben(MERK, 'unsinn');
    expect(await tresorEinrichten(PHRASE, WALLET)).toBe(zu(PHRASE));
  });
});

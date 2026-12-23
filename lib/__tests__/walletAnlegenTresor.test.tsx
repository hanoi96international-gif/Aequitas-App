/**
 * contexts/WalletContext.tsx, Wallet anlegen und importieren (QA1d, Teil 1):
 * Mit der Seed-Phrase richtet der Kontext gleich den Tresor ein
 * (tresorEinrichten in lib/tresor.ts), erst nach dem Ablegen der Wallet und
 * bevor sie erscheint. Er wartet darauf hoechstens TRESOR_FRIST_MS und ersetzt
 * nie still den Tresor einer anderen Wallet. Der sichere Speicher und die
 * eigene Ablage sind Ersatz je Name.
 */
import React from 'react';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

const mockAblage = new Map<string, string>();
// Was in welcher Reihenfolge geschrieben wurde, und Namen, deren Schreiben scheitert.
const mockGeschrieben: string[] = [];
const mockKlemmt = new Set<string>();
// Namen, deren Schreiben erst weitergeht, wenn das Versprechen erfuellt ist (die Person antwortet nicht).
const mockWartet = new Map<string, Promise<void>>();
jest.mock('expo-secure-store', () => ({
  canUseBiometricAuthentication: jest.fn(() => true),
  getItemAsync: jest.fn(async (k: string) => mockAblage.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => {
    if (mockKlemmt.has(k)) throw new Error('User canceled the authentication');
    await mockWartet.get(k);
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
    getAllKeys: jest.fn(async () => [...mockAsyncAblage.keys()]),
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
import { TRESOR_FRIST_MS } from '../tresorGleich';
import { pqSeed } from '../pq';
import { tresorAdresseAusSchluessel, tresorAdresseGelesen, tresorEinrichten, tresorSchluessel } from '../tresor';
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
  if (kontext.address && !beimErstenBild) beimErstenBild = tresorAdresseGelesen(kontext.address).catch(() => 'nicht lesbar');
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
  mockWartet.clear();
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

  // Erschiene die Wallet vorher, laese der Tab kurz "kein Tresor" und zeigte den Hinweis zum Einrichten.
  it.each([
    ['anlegen', () => kontext.createLocalWallet(PHRASE)],
    ['importieren', () => kontext.importLocalWallet(PHRASE)],
  ])('%s: solange der Tresor noch nicht steht, erscheint die Wallet nicht', async (_name, los) => {
    let weiter = () => {};
    mockWartet.set(SEED_NAME, new Promise((r) => (weiter = r)));
    let fertig: Promise<unknown> = Promise.resolve();
    await act(async () => {
      fertig = los();
      await new Promise((r) => setTimeout(r, 200));
    });
    expect(mockAblage.get(SCHLUESSEL_NAME)).toBe(W.privateKey);
    expect(kontext.mode).toBe('none');
    expect(kontext.address).toBeNull();
    await act(async () => {
      weiter();
      await fertig;
    });
    expect(kontext.mode).toBe('local');
    expect(await beimErstenBild).toBe(tresorZu(PHRASE));
  });

  describe('das Geraet antwortet nicht auf das Ablegen des Tresors', () => {
    let weiter = () => {};
    // Legt die Wallet an, waehrend das Schreiben des Seeds haengt, bis die Frist um ist.
    async function bisZurFrist() {
      mockWartet.set(SEED_NAME, new Promise((r) => (weiter = r)));
      jest.useFakeTimers();
      try {
        let fertig: Promise<unknown> = Promise.resolve();
        await act(async () => {
          fertig = kontext.createLocalWallet(PHRASE);
          await jest.advanceTimersByTimeAsync(TRESOR_FRIST_MS - 1000);
        });
        expect(kontext.mode).toBe('none');
        await act(async () => {
          await jest.advanceTimersByTimeAsync(2000);
          await fertig;
        });
      } finally {
        jest.useRealTimers();
      }
      expect(kontext.mode).toBe('local');
      expect(kontext.address).toBe(W.address);
      expect(await tresorAdresseGelesen(W.address)).toBeNull();
    }
    const spaeteAntwort = () =>
      act(async () => {
        weiter();
        await new Promise((r) => setTimeout(r, 50));
      });

    it('nach der Frist erscheint die Wallet ohne Tresor; eine spaete Antwort richtet ihn fertig ein', async () => {
      await bisZurFrist();
      await spaeteAntwort();
      expect(mockAblage.get(SEED_NAME)).toBe(seedZu(PHRASE));
      expect(await tresorAdresseGelesen(W.address)).toBe(tresorZu(PHRASE));
    });

    it('Missbrauch: Hat die Person die Wallet inzwischen entfernt, bleibt nach der spaeten Antwort nichts liegen', async () => {
      await bisZurFrist();
      expect(await tun(() => kontext.disconnectWallet())).toBeNull();
      await spaeteAntwort();
      expect(kontext.mode).toBe('none');
      expect([...mockAblage.keys()].filter((k) => /seed|tresor/.test(k))).toEqual([]);
      expect([...mockAsyncAblage.keys()].filter((k) => k.includes('tresor'))).toEqual([]);
    });
  });

  // N1 der Nachpruefung: Der Seed gilt fuer das ganze Geraet; das haengende
  // Einrichten der entfernten Wallet darf den Tresor der naechsten nicht treffen.
  it.each([
    ['dann eine andere Wallet importiert', FREMD],
    ['dann dieselbe Wallet wieder importiert', PHRASE],
  ])('Missbrauch: Wallet entfernt, %s, dann antwortet das Geraet: nie eine Tresor-Adresse ohne ihren Schluessel', async (_name, zweite) => {
    let weiter = () => {};
    mockWartet.set(SEED_NAME, new Promise((r) => (weiter = r)));
    jest.useFakeTimers();
    try {
      await act(async () => {
        const fertig = kontext.createLocalWallet(PHRASE);
        await jest.advanceTimersByTimeAsync(TRESOR_FRIST_MS + 1000);
        await fertig;
      });
    } finally {
      jest.useRealTimers();
    }
    expect(await tun(() => kontext.disconnectWallet())).toBeNull();
    mockWartet.delete(SEED_NAME); // nur das erste Schreiben haengt
    expect(await tun(() => kontext.importLocalWallet(zweite))).toBeNull();
    const adresse = ethers.Wallet.fromPhrase(zweite).address;
    expect(kontext.address).toBe(adresse);
    await act(async () => {
      weiter();
      await new Promise((r) => setTimeout(r, 50));
    });
    // "keiner": Der Wallet-Tab bietet das Einrichten an, und es gelingt.
    expect(mockAblage.has(SEED_NAME)).toBe(false);
    expect(await tresorAdresseGelesen(adresse)).toBeNull();
    expect(await tresorEinrichten(zweite, adresse)).toBe(tresorZu(zweite));
    expect(mockAblage.get(SEED_NAME)).toBe(seedZu(zweite));
  });

  it('haengt schon das Lesen der Ablage, faengt das Einrichten nach der Frist nicht mehr an', async () => {
    const AsyncStorage = require('@react-native-async-storage/async-storage').default;
    let weiter = (_: string[]) => {};
    AsyncStorage.getAllKeys.mockImplementationOnce(() => new Promise((r) => (weiter = r)));
    jest.useFakeTimers();
    try {
      await act(async () => {
        const fertig = kontext.createLocalWallet(PHRASE);
        await jest.advanceTimersByTimeAsync(TRESOR_FRIST_MS + 1000);
        await fertig;
      });
    } finally {
      jest.useRealTimers();
    }
    expect(kontext.mode).toBe('local');
    await act(async () => {
      weiter([]);
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(mockAblage.has(SEED_NAME)).toBe(false);
  });

  // Dieselbe Wallet war per WalletConnect verbunden und hatte hier einen Tresor.
  it.each([
    ['gelingt das Einrichten, bleibt es derselbe Tresor', false],
    ['Missbrauch: scheitert es, zeigt die App keine Tresor-Adresse ohne Schluessel', true],
  ])('Import einer Wallet mit Tresor: %s', async (_name, klemmt) => {
    await tresorEinrichten(PHRASE, W.address);
    if (klemmt) mockKlemmt.add(SEED_NAME);
    expect(await tun(() => kontext.importLocalWallet(PHRASE))).toBeNull();
    expect(kontext.mode).toBe('local');
    if (!klemmt) {
      expect(await tresorAdresseGelesen(W.address)).toBe(tresorZu(PHRASE));
      return;
    }
    expect(mockAblage.has(SEED_NAME)).toBe(false);
    // "nicht lesbar": Der Tab sendet und empfaengt nicht und bietet das Einrichten an.
    await expect(tresorAdresseGelesen(W.address)).rejects.toThrow('tresor_adresse_unlesbar');
  });

  it.each([
    ['anlegen', () => kontext.createLocalWallet(PHRASE)],
    ['importieren', () => kontext.importLocalWallet(PHRASE)],
  ])('Missbrauch: %s ersetzt den Tresor einer anderen Wallet auf dem Geraet nicht', async (_name, los) => {
    const andere = ethers.Wallet.fromPhrase(FREMD).address;
    await tresorEinrichten(FREMD, andere);
    expect(await tun(los)).toBeNull();
    expect(kontext.mode).toBe('local');
    expect(mockAblage.get(SEED_NAME)).toBe(seedZu(FREMD));
    expect(await tresorAdresseGelesen(andere)).toBe(tresorZu(FREMD));
    expect(await tresorAdresseGelesen(W.address)).toBeNull();
  });

  it('laesst sich die Ablage nicht lesen, richtet es keinen Tresor ein', async () => {
    const AsyncStorage = require('@react-native-async-storage/async-storage').default;
    AsyncStorage.getAllKeys.mockImplementationOnce(async () => {
      throw new Error('AsyncStorage kaputt');
    });
    expect(await tun(() => kontext.createLocalWallet(PHRASE))).toBeNull();
    expect(kontext.mode).toBe('local');
    expect(mockAblage.has(SEED_NAME)).toBe(false);
  });

  it.each([false, true])('die Phrase steht in keiner Ausgabe und keinem Eintrag (Einrichten scheitert: %s)', async (klemmt) => {
    const arten = ['log', 'info', 'warn', 'error', 'debug'] as const;
    const spione = arten.map((a) => jest.spyOn(console, a).mockImplementation(() => {}));
    try {
      if (klemmt) mockKlemmt.add(SEED_NAME);
      expect(await tun(() => kontext.importLocalWallet(PHRASE))).toBeNull();
      const alles = JSON.stringify([spione.map((s) => s.mock.calls.map((c) => c.map(String))), [...mockAblage], [...mockAsyncAblage]]);
      expect(alles).not.toContain('test junk');
      expect(alles).not.toContain('test test');
    } finally {
      spione.forEach((s) => s.mockRestore());
    }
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

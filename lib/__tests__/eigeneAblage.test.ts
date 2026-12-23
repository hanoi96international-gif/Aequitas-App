/**
 * Die eigene Ablage (lib/eigeneAblage.ts) nimmt nur Schluessel an, die mit
 * `aequitas.` beginnen. Nur dann laesst resetWalletConnectStorage sie stehen
 * (lib/__tests__/walletconnect_speicher.test.ts). Missbrauch, gegen den das
 * hilft: ein eigener Schluessel ohne das Praefix, etwa nach einem Tippfehler in
 * einer neuen Konstante. Er laege ungeschuetzt in AsyncStorage, und das
 * naechste Trennen von WalletConnect loeschte ihn, beim Quantengeld mit dem
 * Token auf dem Geraet.
 *
 * Dazu: Das Quantengeld bekommt seine Ablage nur von hier, und ausser dieser
 * Datei bindet nur lib/walletconnect.ts AsyncStorage ein.
 */
import fs from 'fs';
import path from 'path';

const mockSpeicher = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (k: string) => mockSpeicher.get(k) ?? null),
    setItem: jest.fn(async (k: string, v: string) => {
      mockSpeicher.set(k, v);
    }),
    removeItem: jest.fn(async (k: string) => {
      mockSpeicher.delete(k);
    }),
    getAllKeys: jest.fn(async () => [...mockSpeicher.keys()]),
  },
}));
jest.mock('expo-secure-store', () => ({ WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'nur-dieses-geraet' }));
jest.mock('expo-crypto', () => ({ getRandomBytes: (n: number) => new Uint8Array(n) }));
jest.mock('expo-file-system', () => ({ Directory: class {}, File: class {}, Paths: {} }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api', API_FALLBACKS: [] }));

import AsyncStorage from '@react-native-async-storage/async-storage';
import { EIGENER_PRAEFIX, eigeneAblage, istEigenerSchluessel } from '../eigeneAblage';
import { standardUmgebung } from '../quantenSInhaberin';
import { praepUmgebung } from '../quantenSPraepGeraet';

// Echte Schluessel des Quantengelds (lib/quantenSInhaberin.ts,
// lib/quantenSPraepTresor.ts, lib/quantenSStelle.ts, lib/quantenSAusgeber.ts)
// und die Spur des Tresors (lib/tresor.ts, Nr. 137).
const EIGENE = [
  'aequitas.tresor.spur.' + '0123456789abcdef'.repeat(2),
  'aequitas.quantenS.inhaberin.zustand.0',
  'aequitas.quantenS.inhaberin.chiffrate',
  'aequitas.quantenS.praep.fall.7',
  'aequitas.quantenS.stelle.nachweise',
  'aequitas.quantenS.ausgeber.rahmen',
];
// Was die Ablage ablehnen muss: Schluessel von WalletConnect und AppKit und
// alles, was nur aehnlich aussieht.
const FREMDE = [
  'wc@2:core:0.3:keychain',
  'WALLETCONNECT_DEEPLINK_CHOICE',
  '@appkit/recent_wallet',
  'aequitas', // ohne Punkt
  'aequitasquantenS.x', // Punkt fehlt
  'Aequitas.quantenS.x', // gross geschrieben
  'AEQUITAS.quantenS.x',
  ' aequitas.quantenS.x', // mit Leerzeichen davor
  'wc@2:aequitas.quantenS.x', // Praefix nur in der Mitte
  '',
];
// Was aus JavaScript ohne Typpruefung kommen koennte.
const KEINE_ZEICHENKETTE = [undefined, null, 1, {}, ['aequitas.x']] as unknown as string[];

beforeEach(() => {
  mockSpeicher.clear();
  jest.clearAllMocks();
});

function asyncStorageUnberuehrt(): void {
  expect(AsyncStorage.getItem).not.toHaveBeenCalled();
  expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  expect(AsyncStorage.removeItem).not.toHaveBeenCalled();
  expect(AsyncStorage.getAllKeys).not.toHaveBeenCalled();
}

describe('eigene Ablage', () => {
  it('liest, schreibt und loescht eigene Schluessel in AsyncStorage', async () => {
    expect(EIGENER_PRAEFIX).toBe('aequitas.');
    const ablage = eigeneAblage();
    for (const k of EIGENE) {
      expect(istEigenerSchluessel(k)).toBe(true);
      await ablage.schreiben(k, 'wert');
      expect(mockSpeicher.get(k)).toBe('wert');
      expect(await ablage.lesen(k)).toBe('wert');
      await ablage.loeschen(k);
      expect(mockSpeicher.has(k)).toBe(false);
      expect(await ablage.lesen(k)).toBeNull();
    }
  });

  it('nennt nur die eigenen Namen mit dem Praefix am Anfang', async () => {
    for (const k of [...EIGENE, ...FREMDE, 'aequitas.x.aequitas.tresor.spur.']) mockSpeicher.set(k, 'wert');
    expect(await eigeneAblage().namen('aequitas.tresor.spur.')).toEqual([EIGENE[0]]);
    expect(await eigeneAblage().namen('aequitas.gibt.es.nicht.')).toEqual([]);
  });

  it.each([...FREMDE, ...KEINE_ZEICHENKETTE].map((k) => [JSON.stringify(k) ?? String(k), k]))(
    'lehnt %s ab, ohne AsyncStorage zu beruehren',
    async (_name, k) => {
      mockSpeicher.set(k as string, 'fremd');
      const ablage = eigeneAblage();
      expect(istEigenerSchluessel(k)).toBe(false);
      await expect(ablage.lesen(k as string)).rejects.toThrow('eigene Ablage');
      await expect(ablage.schreiben(k as string, 'boese')).rejects.toThrow('eigene Ablage');
      await expect(ablage.loeschen(k as string)).rejects.toThrow('eigene Ablage');
      await expect(ablage.namen(k as string)).rejects.toThrow('eigene Ablage');
      asyncStorageUnberuehrt();
      expect(mockSpeicher.get(k as string)).toBe('fremd');
    },
  );

  it('nennt den Schluessel im Fehler nicht', async () => {
    const k = 'wc@2:core:0.3:keychain';
    const fehler = await eigeneAblage()
      .schreiben(k, 'x')
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(fehler).toBeInstanceOf(Error);
    expect((fehler as Error).message).not.toContain('keychain');
  });
});

describe('das Quantengeld bekommt nur die eigene Ablage', () => {
  it.each([
    ['Inhaberin (standardUmgebung)', () => standardUmgebung().ablage!],
    ['Praeparatorin und Ausgeber (praepUmgebung)', () => praepUmgebung().ablage],
  ])('%s: fremde Schluessel scheitern, eigene gehen durch', async (_name, ablageVon) => {
    const ablage = ablageVon();
    await expect(ablage.schreiben('wc@2:core:0.3:keychain', 'x', false)).rejects.toThrow('eigene Ablage');
    await expect(ablage.schreiben('Aequitas.quantenS.x', 'x', false)).rejects.toThrow('eigene Ablage');
    await expect(ablage.loeschen('wc@2:client:0.3:session')).rejects.toThrow('eigene Ablage');
    await expect(ablage.lesen('WALLETCONNECT_DEEPLINK_CHOICE')).rejects.toThrow('eigene Ablage');
    asyncStorageUnberuehrt();
    await ablage.schreiben('aequitas.quantenS.inhaberin.chiffrate', 'ct', false);
    expect(mockSpeicher.get('aequitas.quantenS.inhaberin.chiffrate')).toBe('ct');
  });
});

describe('wer AsyncStorage einbindet', () => {
  const wurzel = path.join(__dirname, '..', '..');
  const AUSGELASSEN = new Set(['node_modules', '.git', '.expo', 'android', 'ios', 'build', 'dist', 'coverage', 'vendor', '__tests__']);

  function quellen(ordner: string): string[] {
    const aus: string[] = [];
    for (const e of fs.readdirSync(ordner, { withFileTypes: true })) {
      if (AUSGELASSEN.has(e.name)) continue;
      const voll = path.join(ordner, e.name);
      if (e.isDirectory()) aus.push(...quellen(voll));
      else if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(e.name) && !/\.test\.(ts|tsx|js)$/.test(e.name)) aus.push(voll);
    }
    return aus;
  }

  it('nur lib/eigeneAblage.ts und lib/walletconnect.ts', () => {
    const dateien = quellen(wurzel);
    // Der Test sieht wirklich den Quelltext (sonst waere er leer gruen).
    expect(dateien.length).toBeGreaterThan(100);
    expect(dateien).toContain(path.join(wurzel, 'lib', 'quantenSInhaberin.ts'));
    const treffer = dateien
      .filter((f) => fs.readFileSync(f, 'utf8').includes('@react-native-async-storage/async-storage'))
      .map((f) => path.relative(wurzel, f).split(path.sep).join('/'))
      .sort();
    expect(treffer).toEqual(['lib/eigeneAblage.ts', 'lib/walletconnect.ts']);
  });
});

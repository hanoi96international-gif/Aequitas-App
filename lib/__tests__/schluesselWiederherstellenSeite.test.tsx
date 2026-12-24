/**
 * app/schluessel-wiederherstellen.tsx: Die Seite ruft das echte
 * schluesselWiederherstellen (lib/wallet.ts) mit einem Ersatz fuer den
 * sicheren Speicher (Geraet ohne Biometrie). Sie leert die Eingabe beim
 * Absenden, zeigt fuer eine fremde Eingabe (Phrase oder privater
 * Schluessel) "gehoert nicht zu dieser Wallet", fuer eine ungueltige
 * "ungueltig" und fuer jeden anderen Fehler die Meldung zum Wiederholen, nie
 * den Text des Fehlers. Mit der Phrase richtet sie auch den Tresor neu ein
 * (echtes lib/tresorGleich.ts); klappt das nicht und hatte die Wallet hier
 * einen Tresor, fuehrt sie zu ihm (OFFEN Nr. 164).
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
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }: any) => children }));
jest.mock('expo-router', () => ({ router: { back: jest.fn(), push: jest.fn() } }));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => k, lang: 'de' }) }));
// Wie in importMeldung.test.tsx: pqHashMerken liefe sonst nach dem Test weiter.
jest.mock('../pq', () => ({
  ...jest.requireActual('../pq'),
  pqHashMerken: jest.fn(async () => {}),
}));
afterEach(() => new Promise<void>((fertig) => setTimeout(fertig, 0)));

import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { ethers } from 'ethers';
import { router } from 'expo-router';
import SchluesselWiederherstellen from '../../app/schluessel-wiederherstellen';
import PhraseVerborgen from '../../components/PhraseVerborgen';
import { FRIST_MS } from '../frist';
import { pqSeed } from '../pq';
import { tresorAdresseGelesen, tresorEinrichten, tresorEinrichtenEigen, tresorVergessen, tresorZuPhrase } from '../tresor';

const PHRASE = 'test test test test test test test test test test test junk';
const W = ethers.Wallet.fromPhrase(PHRASE);
const FREMD = '0x' + '22'.repeat(32);
// Unter iOS schreibt geraetSchreiben unter dem Namen mit der Endung ".geraet".
const ADRESSE = 'aequitas_wallet_address_v1.geraet';
const ALT = 'aequitas_wallet_secret_v1';

/** Gibt die Eingabe ein, drueckt "Wiederherstellen"; Rueckgabe: Baum als Text und das Eingabefeld. */
async function wiederherstellen(eingabe: string): Promise<{ text: string; feld: any; r: any }> {
  let r: any;
  await act(async () => {
    r = TestRenderer.create(<SchluesselWiederherstellen />);
  });
  const mit = (id: string, prop: string) => r.root.find((n: any) => n.props?.testID === id && n.props[prop]);
  // Schutz vor Bildschirmfotos neben dem Feld.
  expect(r.root.findAllByType(PhraseVerborgen)).toHaveLength(1);
  await act(async () => {
    mit('schluessel-eingabe', 'onChangeText').props.onChangeText(eingabe);
  });
  await act(async () => {
    await mit('schluessel-wiederherstellen', 'onPress').props.onPress();
  });
  return { text: JSON.stringify(r.toJSON()), feld: mit('schluessel-eingabe', 'onChangeText'), r };
}

beforeEach(() => {
  mockAblage.clear();
  mockAsyncAblage.clear();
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

describe('Schluessel wiederherstellen: der Tresor (Nr. 164)', () => {
  const EIGENE = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
  const SEED = 'aequitas_pq_seed_v1';
  const seedText = (phrase: string) => ethers.hexlify(pqSeed(phrase)).slice(2);
  const tresorZu = (phrase: string) => tresorZuPhrase(phrase, W.address)!.adresse;
  const zumTresor = (r: any) => r.root.findAll((n: any) => n.props?.testID === 'schluessel-zum-tresor' && n.props.onPress);

  it('mit der Phrase ist nach einer Aenderung der Biometrie auch der Tresor wieder da', async () => {
    await tresorEinrichten(PHRASE, W.address);
    mockAblage.delete(SEED);
    const { text, r } = await wiederherstellen(PHRASE);
    expect(text).toContain('wallet.schluesselFertig');
    expect(text).not.toContain('wallet.schluesselTresor');
    expect(zumTresor(r)).toHaveLength(0);
    expect(mockAblage.get(SEED)).toBe(seedText(PHRASE));
    expect(await tresorAdresseGelesen(W.address)).toBe(tresorZu(PHRASE));
  });

  it('mit dem privaten Schluessel: der Schluessel ist da, die Seite fuehrt zum Tresor', async () => {
    await tresorEinrichten(PHRASE, W.address);
    mockAblage.delete(SEED);
    const { text, r } = await wiederherstellen(W.privateKey);
    expect(text).toContain('wallet.schluesselFertig');
    expect(text).toContain('wallet.schluesselTresor');
    expect(mockAblage.has(SEED)).toBe(false);
    await act(async () => zumTresor(r)[0].props.onPress());
    expect(router.push).toHaveBeenCalledWith('/tresor');
    // Der naechste Versuch raeumt den Hinweis weg.
    await act(async () => {
      r.root.find((n: any) => n.props?.testID === 'schluessel-eingabe' && n.props.onChangeText).props.onChangeText(FREMD);
    });
    await act(async () => {
      await r.root.find((n: any) => n.props?.testID === 'schluessel-wiederherstellen' && n.props.onPress).props.onPress();
    });
    expect(JSON.stringify(r.toJSON())).toContain('wallet.schluesselFremd');
    expect(zumTresor(r)).toHaveLength(0);
  });

  it('mit dem privaten Schluessel und ohne Tresor: kein Hinweis', async () => {
    const { text } = await wiederherstellen(W.privateKey);
    expect(text).toContain('wallet.schluesselFertig');
    expect(text).not.toContain('wallet.schluesselTresor');
    expect(mockAblage.has(SEED)).toBe(false);
  });

  it('scheitert das Ablegen des Seeds, ist der Schluessel trotzdem da, und die Seite fuehrt zum Tresor', async () => {
    await tresorEinrichten(PHRASE, W.address);
    const schreiben = (SecureStore.setItemAsync as jest.Mock).getMockImplementation()!;
    (SecureStore.setItemAsync as jest.Mock).mockImplementation(async (k: string, v: string) => {
      if (k === SEED) throw new Error('Eintrag ' + SEED + ' kaputt');
      return schreiben(k, v);
    });
    try {
      const { text } = await wiederherstellen(PHRASE);
      expect(text).toContain('wallet.schluesselFertig');
      expect(text).toContain('wallet.schluesselTresor');
      expect(text).not.toContain(SEED);
      expect(mockAblage.get(ALT)).toBe(W.privateKey);
    } finally {
      (SecureStore.setItemAsync as jest.Mock).mockImplementation(schreiben);
    }
  });

  it('Missbrauch: ein Tresor mit eigener Phrase bleibt, die Seite fuehrt zu ihm', async () => {
    await tresorEinrichtenEigen(EIGENE, W.address, tresorZu(EIGENE), true);
    const { text } = await wiederherstellen(PHRASE);
    expect(text).toContain('wallet.schluesselTresor');
    expect(mockAblage.get(SEED)).toBe(seedText(EIGENE));
    expect(await tresorAdresseGelesen(W.address)).toBe(tresorZu(EIGENE));
  });

  it('Missbrauch: der Tresor einer anderen Wallet wird nicht ersetzt', async () => {
    const andere = ethers.Wallet.fromPhrase(EIGENE).address;
    await tresorEinrichten(EIGENE, andere);
    const { text } = await wiederherstellen(PHRASE);
    expect(text).toContain('wallet.schluesselFertig');
    expect(mockAblage.get(SEED)).toBe(seedText(EIGENE));
    expect(await tresorAdresseGelesen(W.address)).toBeNull();
  });

  it('Missbrauch: auch ohne Spur (iOS nach einer Neuinstallation) bleibt der Tresor einer anderen Wallet', async () => {
    (SecureStore.canUseBiometricAuthentication as jest.Mock).mockReturnValueOnce(true);
    await tresorEinrichten(EIGENE, ethers.Wallet.fromPhrase(EIGENE).address);
    mockAsyncAblage.clear();
    const { text } = await wiederherstellen(PHRASE);
    expect(text).toContain('wallet.schluesselFertig');
    expect(mockAblage.get(SEED)).toBe(seedText(EIGENE));
    expect(await tresorAdresseGelesen(W.address)).toBeNull();
  });

  it('antwortet die Ablage nach dem Einrichten nicht, geht es nach der Frist weiter, und die Seite fuehrt zum Tresor', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    const lesen = (AsyncStorage.getItem as jest.Mock).getMockImplementation()!;
    (AsyncStorage.getItem as jest.Mock).mockImplementation(() => new Promise(() => {}));
    try {
      let r: any;
      await act(async () => {
        r = TestRenderer.create(<SchluesselWiederherstellen />);
      });
      const mit = (id: string, prop: string) => r.root.find((n: any) => n.props?.testID === id && n.props[prop]);
      await act(async () => mit('schluessel-eingabe', 'onChangeText').props.onChangeText(W.privateKey));
      await act(async () => void mit('schluessel-wiederherstellen', 'onPress').props.onPress());
      await act(async () => new Promise<void>((weiter) => setImmediate(weiter)));
      // Mit neuer Eingabe haelt nur noch das laufende Wiederherstellen den Knopf an.
      await act(async () => mit('schluessel-eingabe', 'onChangeText').props.onChangeText(W.privateKey));
      expect(mit('schluessel-wiederherstellen', 'onPress').props.disabled).toBe(true);
      await act(async () => void (await jest.advanceTimersByTimeAsync(FRIST_MS)));
      expect(mit('schluessel-wiederherstellen', 'onPress').props.disabled).toBe(false);
      expect(zumTresor(r).length).toBeGreaterThan(0);
    } finally {
      (AsyncStorage.getItem as jest.Mock).mockImplementation(lesen);
      jest.useRealTimers();
    }
  });

  it('Missbrauch: ein fremder Schluessel ruehrt den Tresor nicht an', async () => {
    await tresorEinrichten(PHRASE, W.address);
    const vorher = JSON.stringify([...mockAblage]);
    const { text } = await wiederherstellen(FREMD);
    expect(text).toContain('wallet.schluesselFremd');
    expect(text).not.toContain('wallet.schluesselTresor');
    expect(JSON.stringify([...mockAblage])).toBe(vorher);
  });

  it('Missbrauch: entfernt die Person die Wallet waehrenddessen, entsteht kein Tresor', async () => {
    const schreiben = (SecureStore.setItemAsync as jest.Mock).getMockImplementation()!;
    (SecureStore.setItemAsync as jest.Mock).mockImplementation(async (k: string, v: string) => {
      if (k === ALT) await tresorVergessen(W.address);
      return schreiben(k, v);
    });
    try {
      await wiederherstellen(PHRASE);
      expect(mockAblage.has(SEED)).toBe(false);
      expect(await tresorAdresseGelesen(W.address)).toBeNull();
      expect(SecureStore.setItemAsync).not.toHaveBeenCalledWith(SEED, expect.anything(), expect.anything());
    } finally {
      (SecureStore.setItemAsync as jest.Mock).mockImplementation(schreiben);
    }
  });
});

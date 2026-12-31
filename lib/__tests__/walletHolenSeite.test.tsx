/**
 * app/wallet-holen.tsx: die per WalletConnect verbundene Wallet in die App
 * holen. Echt sind die Seite, der Kontext (contexts/WalletContext.tsx) und
 * lib/wallet.ts; Ersatz sind der sichere Speicher, die Verbindung und das
 * Einrichten des Tresors. Abgelegt wird nur genau die verbundene Adresse, und
 * erst danach trennt die App.
 */
import React from 'react';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

const mockAblage = new Map<string, string>();
const mockAblauf: string[] = [];
let mockAblegenGeht = true;
jest.mock('expo-secure-store', () => ({
  canUseBiometricAuthentication: jest.fn(() => false),
  getItemAsync: jest.fn(async (k: string) => mockAblage.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => {
    if (!mockAblegenGeht) throw new Error("Could not encrypt the value for key 'aequitas_wallet_secret_v1'");
    mockAblauf.push('ablegen');
    mockAblage.set(k, v);
  }),
  deleteItemAsync: jest.fn(async (k: string) => void mockAblage.delete(k)),
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
}));
jest.mock('expo-local-authentication', () => ({
  getEnrolledLevelAsync: jest.fn(async () => 2),
  authenticateAsync: jest.fn(async () => ({ success: true })),
  SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC_WEAK: 2, BIOMETRIC_STRONG: 3 },
}));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }: any) => children }));
jest.mock('expo-router', () => ({ router: { back: jest.fn(), push: jest.fn(), replace: jest.fn(), canGoBack: () => true } }));

let mockVerbunden: string | null = null;
let mockTrennenGeht = true;
const mockHoerer = new Set<() => void>();
const mockDisconnect = jest.fn(async () => {
  mockAblauf.push('trennen');
  if (!mockTrennenGeht) return;
  mockVerbunden = null;
  mockHoerer.forEach((h) => h());
});
jest.mock('../walletconnect', () => ({
  appKit: {},
  resetWalletConnectStorage: jest.fn(async () => {}),
  useWalletConnect: () => {
    const { useSyncExternalStore } = require('react');
    const address = useSyncExternalStore((h: () => void) => { mockHoerer.add(h); return () => mockHoerer.delete(h); }, () => mockVerbunden);
    return {
      address: address ?? undefined, isConnected: !!address, topic: address ? 't' : undefined, signer: { address },
      open: jest.fn(), close: jest.fn(), vonVorn: jest.fn(), disconnect: mockDisconnect, ensureNetwork: async () => {}, netzNutzbar: async () => true,
    };
  },
}));
jest.mock('../api', () => ({ getBalance: jest.fn(async () => null), getStatus: jest.fn(async () => null) }));
jest.mock('../tresorGleich', () => ({ tresorGleichEinrichten: jest.fn(async () => true) }));
jest.mock('../../hooks/use-abfrage', () => ({ useAbfrageImVordergrund: () => {} }));
jest.mock('@/contexts/LanguageContext', () => {
  const t = (k: string, v?: Record<string, string>) => (v ? k + JSON.stringify(v) : k);
  return { useLanguage: () => ({ t, lang: 'de' }) };
});
// Wie in importMeldung.test.tsx: pqHashMerken liefe sonst nach dem Test weiter.
jest.mock('../pq', () => ({ ...jest.requireActual('../pq'), pqHashMerken: jest.fn(async () => {}) }));

import { ethers } from 'ethers';
import { router } from 'expo-router';
import WalletHolen from '../../app/wallet-holen';
import PhraseVerborgen from '../../components/PhraseVerborgen';
import { TRENNEN_FRIST_MS, WalletProvider, useWallet } from '../../contexts/WalletContext';
import { pqHashMerken } from '../pq';
import { tresorGleichEinrichten } from '../tresorGleich';
import { KONTEN_JE_PHRASE } from '../wallet';

const PHRASE = 'test test test test test test test test test test test junk';
const konto = (i: number) => ethers.HDNodeWallet.fromPhrase(PHRASE, '', `m/44'/60'/0'/0/${i}`);
const klein = (a: string) => a.toLowerCase();
/** Unter iOS schreibt geraetSchreiben unter dem Namen mit der Endung ".geraet". */
const adresseImSpeicher = () => mockAblage.get('aequitas_wallet_address_v1.geraet') ?? null;
const schluesselImSpeicher = () => mockAblage.get('aequitas_wallet_secret_v1') ?? null;

let w: ReturnType<typeof useWallet>;
let r: any;
function Sonde() { w = useWallet(); return null; }
const da = (id: string) => r.root.findAll((n: any) => n.props?.testID === id).length > 0;
const mit = (id: string, prop: string) => r.root.find((n: any) => n.props?.testID === id && n.props[prop]);
const texte = () => JSON.stringify(r.toJSON());
/** Startet die App; die Verbindung meldet sich wie am Geraet erst, wenn die Wallet der App gelesen ist. */
async function oeffne(verbunden: string | null) {
  mockVerbunden = null;
  await act(async () => { r = TestRenderer.create(<WalletProvider><Sonde /><WalletHolen /></WalletProvider>); });
  await act(async () => { mockVerbunden = verbunden; mockHoerer.forEach((h) => h()); });
}
async function gib(eingabe: string) {
  await act(async () => { mit('holen-eingabe', 'onChangeText').props.onChangeText(eingabe); });
  await act(async () => { await mit('holen-los', 'onPress').props.onPress(); });
}

beforeEach(() => {
  mockAblage.clear();
  mockAblauf.length = 0;
  mockAblegenGeht = mockTrennenGeht = true;
  jest.clearAllMocks();
});
afterEach(async () => {
  await act(async () => { r.unmount(); });
  await new Promise<void>((fertig) => setTimeout(fertig, 0));
});

describe('Verbundene Wallet in die App holen', () => {
  it('mit der Phrase: abgelegt, Tresor eingerichtet, dann getrennt; es gilt die Wallet der App', async () => {
    await oeffne(klein(konto(0).address));
    expect(w.mode).toBe('walletconnect');
    // Die Seite nennt die Adresse, um die es geht, und schuetzt das Feld vor Bildschirmfotos.
    expect(texte()).toContain(klein(konto(0).address));
    expect(r.root.findAllByType(PhraseVerborgen)).toHaveLength(1);
    await gib(`  ${PHRASE.toUpperCase()} `);
    expect([w.mode, w.address, w.adresseInApp]).toEqual(['local', konto(0).address, konto(0).address]);
    expect([adresseImSpeicher(), schluesselImSpeicher()]).toEqual([konto(0).address, konto(0).privateKey]);
    expect(mockAblauf).toEqual(['ablegen', 'ablegen', 'trennen']);
    expect((tresorGleichEinrichten as jest.Mock).mock.calls.map((c) => c[1])).toEqual([konto(0).address]);
    expect([da('holen-fertig'), da('holen-konto'), da('holen-eingabe')]).toEqual([true, false, false]);
    await new Promise<void>((fertig) => setTimeout(fertig, 0));
    expect((pqHashMerken as jest.Mock).mock.calls.map((c) => c[1])).toEqual([konto(0).address]);
    await act(async () => { mit('holen-weiter', 'onPress').props.onPress(); });
    expect(router.replace).toHaveBeenCalledWith('/(tabs)/wallet');
  });

  it('mit dem privaten Schluessel: ebenso, ohne Hinweis auf die Phrase', async () => {
    await oeffne(konto(7).address);
    await gib(konto(7).privateKey);
    expect([w.mode, w.address, schluesselImSpeicher()]).toEqual(['local', konto(7).address, konto(7).privateKey]);
    expect([da('holen-fertig'), da('holen-konto')]).toEqual([true, false]);
  });

  it('ein weiteres Konto der Phrase: gefunden, aber ohne Tresor aus der Phrase und mit dem Hinweis zum Sichern', async () => {
    const letztes = konto(KONTEN_JE_PHRASE - 1);
    await oeffne(klein(letztes.address));
    await gib(PHRASE);
    expect([w.mode, w.address, schluesselImSpeicher()]).toEqual(['local', letztes.address, letztes.privateKey]);
    expect(tresorGleichEinrichten).not.toHaveBeenCalled();
    await new Promise<void>((fertig) => setTimeout(fertig, 0));
    expect(pqHashMerken).not.toHaveBeenCalled();
    expect(da('holen-konto')).toBe(true);
  });

  it.each<[string, string, string]>([
    ['fremde Phrase (Konto jenseits der Grenze)', PHRASE, 'wallet.holenFremd'],
    ['fremder Schluessel', '0x' + '22'.repeat(32), 'wallet.holenFremd'],
    ['weder Phrase noch Schluessel', 'nur drei worte', 'onboarding.invalidSeed'],
  ])('Missbrauch: %s aendert nichts, trennt nicht, und die Eingabe ist weg', async (_n, eingabe, meldung) => {
    await oeffne(konto(KONTEN_JE_PHRASE).address);
    await gib(eingabe);
    expect([w.mode, w.adresseInApp, mockAblage.size, mockDisconnect.mock.calls.length]).toEqual(['walletconnect', null, 0, 0]);
    expect(texte()).toContain(meldung);
    expect(mit('holen-eingabe', 'onChangeText').props.value).toBe('');
    expect([da('holen-fertig'), mit('holen-los', 'onPress').props.disabled]).toEqual([false, true]);
  });

  it('das Ablegen scheitert: Die Verbindung bleibt, und die Meldung nennt den Fehler nicht', async () => {
    await oeffne(konto(0).address);
    mockAblegenGeht = false;
    await gib(PHRASE);
    expect([w.mode, w.adresseInApp, adresseImSpeicher(), mockDisconnect.mock.calls.length]).toEqual(['walletconnect', null, null, 0]);
    expect(texte()).toContain('common.failedTryAgain');
    expect(texte()).not.toContain('aequitas_wallet');
  });

  it('das Trennen scheitert danach: Die Wallet liegt in der App und gilt; nach dem Neustart bietet die Seite nur das Trennen an', async () => {
    await oeffne(konto(0).address);
    mockTrennenGeht = false;
    await gib(PHRASE);
    expect([w.mode, w.address, da('holen-fertig')]).toEqual(['local', konto(0).address, true]);
    await act(async () => { r.unmount(); });

    await oeffne(konto(0).address);
    expect([w.mode, w.adresseInApp, da('holen-eingabe')]).toEqual(['walletconnect', konto(0).address, false]);
    mockTrennenGeht = true;
    // Das Ende der Verbindung kommt mit dem naechsten Zeichnen an; darauf wartet disconnectWallet.
    await act(async () => { void mit('holen-trennen', 'onPress').props.onPress(); });
    await act(async () => { await new Promise((fertig) => setTimeout(fertig, 120)); });
    expect([w.mode, w.address]).toEqual(['local', konto(0).address]);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('Missbrauch: Eine andere Wallet in der App wird nicht ersetzt; die Seite nennt sie und bietet nur das Trennen an', async () => {
    mockAblage.set('aequitas_wallet_address_v1.geraet', konto(3).address);
    mockAblage.set('aequitas_wallet_secret_v1', konto(3).privateKey);
    await oeffne(konto(0).address);
    expect([da('holen-eingabe'), da('holen-schon-da')]).toEqual([false, true]);
    expect(texte()).toContain(konto(3).address);
    // Auch am Kontext vorbei: Das Ablegen weist es ab.
    await expect(w.verbundeneHolen(PHRASE)).rejects.toThrow();
    expect([adresseImSpeicher(), schluesselImSpeicher(), w.mode]).toEqual([konto(3).address, konto(3).privateKey, 'walletconnect']);
  });

  it('Missbrauch: Ohne Verbindung holt der Kontext nichts', async () => {
    mockAblage.set('aequitas_wallet_address_v1.geraet', konto(3).address);
    await oeffne(null);
    expect([w.mode, da('holen-eingabe'), da('holen-schon-da')]).toEqual(['local', false, false]);
    await expect(w.verbundeneHolen(PHRASE)).rejects.toThrow('common.failedTryAgain');
    expect(adresseImSpeicher()).toBe(konto(3).address);
  });

  it('haengt das Trennen, wartet die Seite hoechstens die Frist', async () => {
    await oeffne(konto(0).address);
    mockDisconnect.mockImplementationOnce(() => new Promise(() => {}));
    jest.useFakeTimers();
    try {
      await act(async () => { mit('holen-eingabe', 'onChangeText').props.onChangeText(konto(0).privateKey); });
      await act(async () => { void mit('holen-los', 'onPress').props.onPress(); await jest.advanceTimersByTimeAsync(TRENNEN_FRIST_MS - 100); });
      expect(da('holen-fertig')).toBe(false);
      await act(async () => { await jest.advanceTimersByTimeAsync(200); });
      expect([da('holen-fertig'), w.mode]).toEqual([true, 'local']);
    } finally {
      jest.useRealTimers();
    }
  });
});

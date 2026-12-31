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
let mockBiometrie = false;
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {}, getAllKeys: async () => [], multiRemove: async () => {} },
}));
jest.mock('expo-secure-store', () => ({
  canUseBiometricAuthentication: jest.fn(() => mockBiometrie),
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
let mockTopic: string | undefined = 't';
const mockHoerer = new Set<() => void>();
const mockNetz = jest.fn(async () => {});
const mockOeffnen = jest.fn();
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
      address: address ?? undefined, isConnected: !!address, topic: address ? mockTopic : undefined, signer: { address },
      open: mockOeffnen, close: jest.fn(), vonVorn: jest.fn(), disconnect: mockDisconnect, ensureNetwork: mockNetz, netzNutzbar: async () => true,
    };
  },
}));
jest.mock('../api', () => ({ getBalance: jest.fn(async () => null), getStatus: jest.fn(async () => null) }));
jest.mock('../tresorGleich', () => ({ tresorGleichEinrichten: jest.fn(async () => { mockAblauf.push('tresor'); return true; }) }));
jest.mock('../../hooks/use-abfrage', () => ({ useAbfrageImVordergrund: () => {} }));
jest.mock('@/contexts/LanguageContext', () => {
  const t = (k: string, v?: Record<string, string>) => (v ? k + JSON.stringify(v) : k);
  return { useLanguage: () => ({ t, lang: 'de' }) };
});
// Wie in importMeldung.test.tsx: pqHashMerken liefe sonst nach dem Test weiter.
jest.mock('../pq', () => ({ ...jest.requireActual('../pq'), pqHashMerken: jest.fn(async () => {}) }));

import { ActivityIndicator, AppState } from 'react-native';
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
const titel = () => mit('holen-titel', 'children').props.children;
/** Startet die App; die Verbindung meldet sich wie am Geraet erst, wenn die Wallet der App gelesen ist. */
async function oeffne(verbunden: string | null) {
  mockVerbunden = null;
  await act(async () => { r = TestRenderer.create(<WalletProvider><Sonde /><WalletHolen /></WalletProvider>); });
  await verbinde(verbunden);
}
/** Wartet in kleinen Schritten, damit zwischendurch gezeichnet wird; das Ende der Verbindung kommt erst damit an. */
async function warte(bis: () => boolean) {
  for (let i = 0; i < 60 && !bis(); i++) await act(async () => { await new Promise((fertig) => setTimeout(fertig, 20)); });
  expect(bis()).toBe(true);
}
const ruht = () => r.root.findAllByType(ActivityIndicator).length === 0;
/** Ein anderes Konto (oder keines) in der anderen App. */
const verbinde = (adresse: string | null) => act(async () => { mockVerbunden = adresse; mockHoerer.forEach((h) => h()); });
const tippe = (eingabe: string) => act(async () => { mit('holen-eingabe', 'onChangeText').props.onChangeText(eingabe); });
async function druecke(id: string) {
  await act(async () => { void mit(id, 'onPress').props.onPress(); });
  await warte(ruht);
}
async function gib(eingabe: string) {
  await tippe(eingabe);
  await druecke('holen-los');
}

beforeEach(() => {
  mockAblage.clear();
  mockAblauf.length = 0;
  mockAblegenGeht = mockTrennenGeht = true;
  mockBiometrie = false;
  mockTopic = 't';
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
    expect(mockAblauf).toEqual(['ablegen', 'ablegen', 'tresor', 'trennen']);
    expect((tresorGleichEinrichten as jest.Mock).mock.calls.map((c) => c[1])).toEqual([konto(0).address]);
    expect([da('holen-fertig'), da('holen-konto'), da('holen-offen'), da('holen-eingabe')]).toEqual([true, false, false, false]);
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

  it('die Person bricht die Biometrie ab: nichts liegt in der App, nichts ist getrennt; mit derselben Eingabe geht es danach', async () => {
    mockBiometrie = true;
    await oeffne(konto(0).address);
    mockAblegenGeht = false;
    await gib(PHRASE);
    expect([w.mode, mockAblage.size, mockAblauf]).toEqual(['walletconnect', 0, []]);
    mockAblegenGeht = true;
    await gib(PHRASE);
    expect([w.mode, mockAblage.get('aequitas_wallet_secret_bio_v2'), da('holen-fehler')]).toEqual(['local', konto(0).privateKey, false]);
  });

  it('das Trennen scheitert danach: Die Wallet gilt, die Seite sagt es und bietet das Trennen noch einmal an', async () => {
    await oeffne(konto(0).address);
    mockTrennenGeht = false;
    await gib(PHRASE);
    expect([w.mode, w.address, da('holen-fertig'), da('holen-offen')]).toEqual(['local', konto(0).address, true, true]);
    // Wechselt die alte Verbindung das Konto, schaltet sie die App nicht zurueck.
    await verbinde(konto(5).address);
    expect([w.mode, w.address, w.networkStatus]).toEqual(['local', konto(0).address, 'idle']);
    // Scheitert es noch einmal, bleibt es bei der Meldung; die Wallet der App ruehrt das nie an.
    // Auf dieser Seite wurde sie gerade geholt: Der Titel bleibt dabei.
    expect(titel()).toBe('wallet.holenKnopf');
    await act(async () => { void mit('holen-offen-trennen', 'onPress').props.onPress(); });
    expect(['holen-offen-trennen', 'holen-weiter'].map((id) => mit(id, 'onPress').props.disabled)).toEqual([true, true]);
    await warte(ruht);
    expect([texte().includes('common.failedTryAgain'), da('holen-offen'), adresseImSpeicher()]).toEqual([true, true, konto(0).address]);
    mockTrennenGeht = true;
    await druecke('holen-offen-trennen');
    expect([da('holen-offen'), da('holen-fertig'), w.mode, adresseImSpeicher()]).toEqual([false, true, 'local', konto(0).address]);
    // Eine neue Verbindung gilt wieder.
    mockTopic = 'neu';
    await verbinde(konto(5).address);
    expect([w.mode, w.address]).toEqual(['walletconnect', konto(5).address]);
  });

  it('nach dem Trennen, das scheiterte, bietet die Seite es auch beim naechsten Oeffnen an und geht danach zurueck', async () => {
    await oeffne(konto(0).address);
    mockTrennenGeht = false;
    await act(async () => { await w.verbundeneHolen(PHRASE, konto(0).address); });
    expect([w.mode, da('holen-fertig'), da('holen-offen'), da('holen-eingabe'), da('holen-keine')]).toEqual(['local', false, true, false, false]);
    // Geholt ist sie schon: Die Seite heisst nach dem, was sie noch tut, auch waehrenddessen.
    expect(titel()).toBe('wallet.disconnect');
    await act(async () => { void mit('holen-offen-trennen', 'onPress').props.onPress(); });
    expect([da('holen-trennt'), titel()]).toEqual([true, 'wallet.disconnect']);
    await warte(ruht);
    expect([da('holen-fehler'), da('holen-offen')]).toEqual([true, true]);
    mockTrennenGeht = true;
    await druecke('holen-offen-trennen');
    expect([da('holen-offen'), w.verbindungSteht, adresseImSpeicher()]).toEqual([false, false, konto(0).address]);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it.each<[string, string | undefined, string | undefined, string]>([
    ['ohne Topic', undefined, undefined, 'local'],
    ['das Topic wird erst spaeter bekannt', undefined, 'spaet', 'local'],
    ['das Topic ist nicht mehr bekannt', 't', undefined, 'local'],
    ['ein anderes Topic', 't', 'neu', 'walletconnect'],
  ])('die verlassene Verbindung wechselt das Konto, %s: es gilt %3$s', async (_n, vorher, nachher, modus) => {
    mockTopic = vorher;
    await oeffne(konto(0).address);
    mockTrennenGeht = false;
    await gib(PHRASE);
    mockTopic = nachher;
    await verbinde(konto(5).address);
    expect(w.mode).toBe(modus);
    // Endet sie, gilt die naechste ohne Topic als neue.
    await verbinde(null);
    mockTopic = undefined;
    await verbinde(konto(5).address);
    expect([w.mode, w.address]).toEqual(['walletconnect', konto(5).address]);
  });

  it('nach einem Neustart mit der alten Verbindung bietet die Seite nur das Trennen an', async () => {
    mockAblage.set('aequitas_wallet_address_v1.geraet', konto(0).address);
    await oeffne(klein(konto(0).address));
    expect([w.mode, w.adresseInApp, da('holen-eingabe'), da('holen-schon-da'), da('holen-andere')]).toEqual(['walletconnect', konto(0).address, false, true, false]);
    // Zweimal getippt, bevor die Seite neu zeichnet: Es trennt und geht einmal zurueck.
    const { onPress } = mit('holen-trennen', 'onPress').props;
    await act(async () => { void onPress(); void onPress(); });
    expect([da('holen-trennt'), da('holen-schon-da')]).toEqual([true, false]);
    await warte(ruht);
    expect([w.mode, w.address, mockDisconnect.mock.calls.length]).toEqual(['local', konto(0).address, 1]);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('die entfernte Wallet und eine alte Verbindung: „Verbinden“ trennt diese zuerst', async () => {
    await oeffne(konto(0).address);
    mockTrennenGeht = false;
    await gib(PHRASE);
    await act(async () => { await w.disconnectWallet(); });
    expect([w.mode, adresseImSpeicher(), w.verbindungSteht]).toEqual(['none', null, true]);
    let fehler = '';
    await act(async () => { await w.openWalletConnect().catch((e: Error) => { fehler = e.message; }); });
    expect([fehler, mockOeffnen.mock.calls.length]).toEqual(['common.failedTryAgain', 0]);
    mockTrennenGeht = true;
    let offen = false;
    await act(async () => { void w.openWalletConnect().then(() => { offen = true; }); });
    await warte(() => offen);
    expect([w.verbindungSteht, mockOeffnen.mock.calls.length]).toEqual([false, 1]);
  });

  it('eine Einrichtung des Netzes, die noch laeuft oder gescheitert ist, gilt nach dem Holen nicht mehr', async () => {
    const rueckkehr: ((stand: string) => void)[] = [];
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, h: any) => {
      rueckkehr.push(h);
      return { remove: () => { rueckkehr.splice(rueckkehr.indexOf(h), 1); } };
    }) as any);
    try {
      mockNetz.mockImplementation(async () => { throw new Error('zu spaet'); });
      await oeffne(konto(0).address);
      expect(w.networkStatus).toBe('error');
      let scheitern: (e: Error) => void = () => {};
      mockNetz.mockImplementation(() => new Promise((_, nein) => { scheitern = nein; }));
      await act(async () => { w.retryNetworkSetup(); });
      mockTrennenGeht = false;
      await gib(PHRASE);
      const vorher = mockNetz.mock.calls.length;
      await act(async () => { scheitern(new Error('zu spaet')); });
      await act(async () => { rueckkehr.slice().forEach((h) => h('active')); });
      expect([w.mode, w.networkStatus, w.networkError, mockNetz.mock.calls.length - vorher]).toEqual(['local', 'idle', null, 0]);
    } finally {
      // Nicht mockRestore: Das naehme auch der Vorgabe von React Native die Rueckgabe.
      (AppState.addEventListener as jest.Mock).mockImplementation(() => ({ remove: () => {} }));
      mockNetz.mockImplementation(async () => {});
    }
  });

  it('endet die Verbindung, waehrend der Tresor entsteht, gilt sofort die Wallet der App', async () => {
    let fertig: (da: boolean) => void = () => {};
    (tresorGleichEinrichten as jest.Mock).mockImplementationOnce(() => new Promise((ja) => { fertig = ja; }));
    await oeffne(konto(0).address);
    await tippe(PHRASE);
    await act(async () => { void mit('holen-los', 'onPress').props.onPress(); });
    await warte(() => da('holen-moment'));
    // Noch ist nichts getrennt, also sagt die Seite es auch nicht.
    expect([da('holen-trennt'), w.verbindungSteht]).toEqual([false, true]);
    await verbinde(null);
    expect([w.mode, w.address, da('holen-moment'), da('holen-keine')]).toEqual(['local', konto(0).address, true, false]);
    await act(async () => { fertig(true); });
    await warte(() => da('holen-fertig'));
    expect([w.mode, w.address, da('holen-offen')]).toEqual(['local', konto(0).address, false]);
  });

  it.each<[string, string | undefined, string | undefined]>([
    ['die neue', 't', undefined],
    ['die alte', undefined, 'neu'],
    ['beide', undefined, undefined],
  ])('endete die Verbindung, waehrend der Tresor entstand, gilt eine spaetere als neue; ohne Topic ist %s', async (_n, alt, neu) => {
    let fertig: (da: boolean) => void = () => {};
    (tresorGleichEinrichten as jest.Mock).mockImplementationOnce(() => new Promise((ja) => { fertig = ja; }));
    mockTopic = alt;
    await oeffne(konto(0).address);
    await tippe(PHRASE);
    await act(async () => { void mit('holen-los', 'onPress').props.onPress(); });
    await warte(() => da('holen-moment'));
    await verbinde(null);
    await act(async () => { fertig(true); });
    await warte(() => da('holen-fertig'));
    expect(titel()).toBe('wallet.holenKnopf');
    await act(async () => { await w.disconnectWallet(); });
    expect([w.mode, adresseImSpeicher()]).toEqual(['none', null]);
    mockTopic = neu;
    await verbinde(konto(5).address);
    expect([w.mode, w.address]).toEqual(['walletconnect', konto(5).address]);
  });

  /** Bis der Tresor entsteht; die Rueckgabe laesst ihn fertig werden. */
  async function bisZumTresor() {
    let fertig: (da: boolean) => void = () => {};
    (tresorGleichEinrichten as jest.Mock).mockImplementationOnce(() => new Promise((ja) => { fertig = ja; }));
    await oeffne(konto(0).address);
    await tippe(PHRASE);
    await act(async () => { void mit('holen-los', 'onPress').props.onPress(); });
    await warte(() => da('holen-moment'));
    return async () => {
      await act(async () => { fertig(true); });
      await warte(ruht);
    };
  }

  it('wechselt die Verbindung das Konto, waehrend der Tresor entsteht, beginnt nichts Neues, und danach gilt die geholte Wallet', async () => {
    const tresorFertig = await bisZumTresor();
    const vorher = mockNetz.mock.calls.length;
    mockTrennenGeht = false;
    await verbinde(konto(5).address);
    expect(mockNetz.mock.calls.length - vorher).toBe(0);
    await tresorFertig();
    expect([w.mode, w.address, w.networkStatus, mockNetz.mock.calls.length - vorher]).toEqual(['local', konto(0).address, 'idle', 0]);
  });

  it.each<[string, boolean]>([['ohne neue Verbindung', false], ['mit einer neuen Verbindung', true]])(
    'wird die Wallet entfernt, waehrend der Tresor entsteht, stellt das Holen nichts mehr um: %s', async (_n, neu) => {
      const tresorFertig = await bisZumTresor();
      await verbinde(null);
      await act(async () => { await w.disconnectWallet(); });
      expect([w.mode, adresseImSpeicher()]).toEqual(['none', null]);
      mockTopic = 'neu';
      if (neu) await verbinde(konto(5).address);
      await tresorFertig();
      expect([w.mode, w.address, w.adresseInApp, w.verbindungSteht, mockDisconnect.mock.calls.length])
        .toEqual(neu ? ['walletconnect', konto(5).address, null, true, 0] : ['none', null, null, false, 0]);
      expect([da('holen-fertig'), da('holen-fehler')]).toEqual([false, true]);
    });

  it.each<[string, string | undefined]>([['mit Topic', 'neu'], ['ohne Topic', undefined]])(
    'auch eine neue Verbindung, die waehrend des Tresors entstand, stellt nach einem gescheiterten Trennen nicht zurueck: %s', async (_n, topic) => {
      const tresorFertig = await bisZumTresor();
      await verbinde(null);
      mockTopic = topic;
      mockTrennenGeht = false;
      await verbinde(konto(5).address);
      await tresorFertig();
      expect([w.mode, w.address, da('holen-offen')]).toEqual(['local', konto(0).address, true]);
      await verbinde(konto(6).address);
      expect([w.mode, w.address]).toEqual(['local', konto(0).address]);
    });

  it('endet die Verbindung, waehrend der Schluessel abgelegt wird, gilt eine spaetere ohne Topic als neue', async () => {
    await oeffne(konto(0).address);
    const { setItemAsync } = jest.requireMock('expo-secure-store');
    let weiter: () => void = () => {};
    setItemAsync.mockImplementationOnce(async (k: string, v: string) => {
      await new Promise<void>((ja) => { weiter = ja; });
      mockAblage.set(k, v);
    });
    await tippe(PHRASE);
    await act(async () => { void mit('holen-los', 'onPress').props.onPress(); });
    await warte(() => setItemAsync.mock.calls.length > 0);
    await verbinde(null);
    await act(async () => { weiter(); });
    await warte(ruht);
    expect([w.mode, w.address]).toEqual(['local', konto(0).address]);
    mockTopic = undefined;
    await verbinde(konto(5).address);
    expect([w.mode, w.address]).toEqual(['walletconnect', konto(5).address]);
  });

  it('zweimal getippt, bevor die Seite neu zeichnet: Es holt einmal, und keine Meldung bleibt stehen', async () => {
    await oeffne(konto(0).address);
    await tippe(PHRASE);
    const { onPress } = mit('holen-los', 'onPress').props;
    await act(async () => { void onPress(); void onPress(); });
    // Waehrend es laeuft, sind Feld und Knopf gesperrt.
    expect([mit('holen-eingabe', 'onChangeText').props.editable, mit('holen-los', 'onPress').props.disabled]).toEqual([false, true]);
    await warte(ruht);
    expect([da('holen-fertig'), da('holen-fehler'), mockAblauf]).toEqual([true, false, ['ablegen', 'ablegen', 'tresor', 'trennen']]);
  });

  it('die Eingabe gehoert nur zur Wallet, fuer die sie getippt war; ohne Verbindung sagt es die Seite', async () => {
    await oeffne(konto(0).address);
    await tippe(PHRASE);
    await verbinde(konto(1).address);
    expect(mit('holen-eingabe', 'onChangeText').props.value).toBe('');
    await tippe(PHRASE);
    await verbinde(null);
    expect([da('holen-keine'), da('holen-eingabe')]).toEqual([true, false]);
    await verbinde(konto(1).address);
    expect(mit('holen-eingabe', 'onChangeText').props.value).toBe('');
  });

  it('das Feld gibt nichts an Tastatur und Ausfuellhilfen, und die Eingabe steht in keinem Log', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((k) => jest.spyOn(console, k).mockImplementation(() => {}));
    try {
      await oeffne(konto(0).address);
      const { autoCapitalize, autoCorrect, autoComplete, spellCheck, importantForAutofill } = mit('holen-eingabe', 'onChangeText').props;
      expect({ autoCapitalize, autoCorrect, autoComplete, spellCheck, importantForAutofill }).toEqual({
        autoCapitalize: 'none', autoCorrect: false, autoComplete: 'off', spellCheck: false, importantForAutofill: 'no',
      });
      await gib('fremd ' + PHRASE);
      await gib(PHRASE);
      expect(da('holen-fertig')).toBe(true);
      const geloggt = JSON.stringify(logs.flatMap((l) => l.mock.calls));
      expect([/junk/i.test(geloggt), geloggt.includes(konto(0).privateKey.slice(2))]).toEqual([false, false]);
    } finally {
      logs.forEach((l) => l.mockRestore());
    }
  });

  it('Missbrauch: Wechselt die Verbindung das Konto direkt nach dem Tippen, legt die App nichts ab', async () => {
    await oeffne(konto(0).address);
    await tippe(PHRASE);
    await act(async () => { void mit('holen-los', 'onPress').props.onPress(); });
    // Auch dieses Konto gehoert zur Phrase; die Person hat aber das andere gesehen.
    await verbinde(konto(5).address);
    await warte(ruht);
    expect([w.mode, w.address, w.adresseInApp, mockAblage.size, mockDisconnect.mock.calls.length]).toEqual(['walletconnect', konto(5).address, null, 0, 0]);
    expect([da('holen-fertig'), texte().includes('common.failedTryAgain'), texte().includes(konto(5).address)]).toEqual([false, true, true]);
  });

  it('Missbrauch: Eine andere Wallet in der App wird nicht ersetzt; die Seite nennt sie und bietet nur das Trennen an', async () => {
    mockAblage.set('aequitas_wallet_address_v1.geraet', konto(3).address);
    mockAblage.set('aequitas_wallet_secret_v1', konto(3).privateKey);
    await oeffne(konto(0).address);
    expect([da('holen-eingabe'), da('holen-schon-da'), da('holen-andere')]).toEqual([false, true, true]);
    expect(texte()).toContain(konto(3).address);
    // Auch am Kontext vorbei: Das Ablegen weist es ab.
    await expect(w.verbundeneHolen(PHRASE, konto(0).address)).rejects.toThrow();
    expect([adresseImSpeicher(), schluesselImSpeicher(), w.mode]).toEqual([konto(3).address, konto(3).privateKey, 'walletconnect']);
  });

  it('Missbrauch: Liegt eine andere Wallet im Geraet, von der die App noch nichts weiss, bleibt sie', async () => {
    await oeffne(konto(0).address);
    mockAblage.set('aequitas_wallet_address_v1.geraet', konto(3).address);
    mockAblage.set('aequitas_wallet_secret_v1', konto(3).privateKey);
    await gib(PHRASE);
    expect([adresseImSpeicher(), schluesselImSpeicher(), w.mode, mockDisconnect.mock.calls.length]).toEqual([konto(3).address, konto(3).privateKey, 'walletconnect', 0]);
    expect(texte()).toContain('onboarding.walletVorhanden');
  });

  it('Missbrauch: Ohne Verbindung holt der Kontext nichts', async () => {
    mockAblage.set('aequitas_wallet_address_v1.geraet', konto(3).address);
    await oeffne(null);
    expect([w.mode, da('holen-eingabe'), da('holen-schon-da')]).toEqual(['local', false, false]);
    await expect(w.verbundeneHolen(PHRASE, konto(3).address)).rejects.toThrow('common.failedTryAgain');
    expect(adresseImSpeicher()).toBe(konto(3).address);
  });

  it('haengt das Trennen, wartet die Seite hoechstens die Frist', async () => {
    await oeffne(konto(0).address);
    mockDisconnect.mockImplementationOnce(() => new Promise(() => {}));
    jest.useFakeTimers();
    try {
      await act(async () => { mit('holen-eingabe', 'onChangeText').props.onChangeText(konto(0).privateKey); });
      await act(async () => { void mit('holen-los', 'onPress').props.onPress(); await jest.advanceTimersByTimeAsync(TRENNEN_FRIST_MS - 100); });
      expect([da('holen-moment'), titel()]).toEqual([true, 'wallet.holenKnopf']);
      expect(da('holen-fertig')).toBe(false);
      await act(async () => { await jest.advanceTimersByTimeAsync(200); });
      expect([da('holen-fertig'), w.mode]).toEqual([true, 'local']);
    } finally {
      jest.useRealTimers();
    }
  });
});

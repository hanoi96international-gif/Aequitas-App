/**
 * Verbinden mit fremden Wallets, von der Netzeinrichtung bis zur Unterschrift
 * der Registrierung: WalletContext, useWalletConnect, Signer und das Fenster
 * NetworkSetupOverlay sind echt, AppKit und die Wallet sind Nachbauten.
 *
 * Jede Wallet benimmt sich beim Hinzufuegen des Netzes anders. MetaMask Mobile
 * 8.25.0 ist nach dem Quelltext nachgebaut (wallet_addEthereumChain,
 * switchToNetwork, checkActiveAccountAndChainId, enrichCaveatValueForEip155):
 * Beim Verbinden gibt sie nur Netze frei, die sie kennt, mit Konto; ein ueber
 * die Verbindung hinzugefuegtes Netz traegt sie ohne Konto ein; ist das Recht
 * der Verbindung ungueltig, legt sie das Netz an und meldet dann einen Fehler.
 */
import React from 'react';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

const ADRESSE = '0x52908400098527886e0f7030069857d2e4169ee7';
const AEQ = 'eip155:1926';
const fehler = (code: number, message: string) => Object.assign(new Error(message), { code });
const RECHT_FEHLER = 'endowment:caip25 error: Received scopeString value(s): eip155:5 for caveat of type "authorizedScopes" that are not supported by the wallet.';

const UNBEKANNT = fehler(4902, 'Unrecognized chain ID "0x786". Try adding the chain using wallet_addEthereumChain first.');

type Art = {
  name: string;
  /** Traegt das hinzugefuegte Netz mit Konto in die Verbindung ein. */
  mitKonto?: boolean;
  /** Meldet das hinzugefuegte Netz nicht in der Sitzung. */
  ohneUpdate?: boolean;
  /** Das Recht der ersten Verbindung ist ungueltig. */
  rechtKaputt?: boolean;
  /** Kennt das Aequitas-Netz schon vor dem ersten Verbinden. */
  kenntNetz?: boolean;
  /** Fehler statt wallet_addEthereumChain. */
  addFehler?: Error;
  /** Antwortet auf wallet_addEthereumChain nie. */
  addHaengt?: boolean;
  /** Nach der Freigabe meldet AppKit das Konto selbst, in der Schreibweise der Wallet. */
  appKitKonto?: boolean;
  /** Nennt die Aequitas-Kette beim Verbinden, auch ohne das Netz zu kennen, und weist Anfragen darueber ab. */
  nenntUnbekanntes?: boolean;
  /** Steht auf einem anderen Netz und kann nicht umschalten: Das Recht ist ungueltig. */
  falschesNetz?: boolean;
};

let mockTopicNr = 0;
const mockAblage = new Map<string, string>();
let mockAblageKaputt = false;

function mockWelt(anfang: Art) {
  let art = anfang;
  const hoerer = new Set<() => void>();
  const ereignisse: Record<string, Set<(e: any) => void>> = {};
  const netze = new Set(['eip155:1', ...(art.kenntNetz ? [AEQ] : [])]);
  let sitzung: any = null;
  let konto: Record<string, boolean> = {};
  let kaputt = !!art.rechtKaputt;
  const neu = () => hoerer.forEach((h) => h());
  const setzen = (ketten: string[]) => {
    sitzung = {
      topic: mockTopicNr.toString(16).padStart(64, '0'),
      peer: { metadata: { name: art.name } },
      namespaces: { eip155: { chains: ketten, accounts: ketten.map((k) => `${k}:${ADRESSE}`), methods: [], events: [] } },
    };
  };
  let trennenEnde: (() => void) | null = null;
  // Was AppKit von der Verbindung weiss. Nach einem gescheiterten Trennen hoert
  // es nicht mehr zu: Endet die Sitzung danach, fuehrt es sie weiter (verwaist)
  // und jedes Trennen kehrt ohne Wirkung zurueck, bis eine neue Verbindung sie
  // ersetzt.
  let hoertZu = true;
  let verwaist: any = null;
  const welt: any = {
    netze,
    /** Beim naechsten Verbinden waehlt die Person eine andere Wallet. */
    set art(a: Art) { art = a; kaputt = !!a.rechtKaputt; },
    /** Die Sitzung endet von selbst (die Wallet trennt). */
    endet: () => {
      const alt = sitzung;
      sitzung = null;
      if (!hoertZu) verwaist = alt;
      ereignisse.session_delete?.forEach((h) => h({ topic: alt.topic }));
      neu();
    },
    /** Die Sitzung laeuft ab: Der SignClient loescht sie und meldet nur session_expire; AppKit fuehrt sie weiter. */
    laeuftAb: () => {
      const { topic } = sitzung;
      verwaist = sitzung;
      sitzung = null;
      ereignisse.session_expire?.forEach((h) => h({ topic }));
    },
    /** AppKit liest seinen verwaisten Eintrag neu und findet keinen Provider mehr. */
    providerWeg: false,
    open: jest.fn(),
    trennenGeht: true,
    /** Das Netz ist weg: Das Trennen endet erst mit trennenEnden(). */
    trennenHaengt: false,
    trennenEnden: () => { trennenEnde?.(); },
    /** Antworten auf Unterschriften, die der Test selbst beendet. */
    unterschriftHaengt: null as null | Promise<never>,
    appKitKonto: () => (art.appKitKonto && welt.stand()?.namespaces.eip155.chains.includes(AEQ) ? ADRESSE : undefined),
    /** Die Freigabe der Wallet trifft verspaetet ein. */
    freigeben() {
      konto[AEQ] = !!art.mitKonto;
      setzen([...sitzung.namespaces.eip155.chains, AEQ]);
      ereignisse.session_update?.forEach((h) => h({ topic: sitzung.topic }));
    },
    verbinden() {
      mockTopicNr++;
      const ketten = ['eip155:1926', 'eip155:19260930', 'eip155:1'].filter((k) => netze.has(k) || (art.nenntUnbekanntes && k === AEQ));
      konto = Object.fromEntries(ketten.map((k) => [k, true]));
      setzen(ketten);
      hoertZu = true;
      verwaist = null;
      welt.providerWeg = false;
      neu();
    },
    disconnect: jest.fn(async () => {
      if (verwaist) return;
      if (!welt.trennenGeht) { hoertZu = false; return; }
      if (welt.trennenHaengt) await new Promise<void>((fertig) => { trennenEnde = fertig; });
      // Wie AppKit: An seinem Ende entfernt es die Verbindung, die es gerade
      // fuehrt, auch wenn das inzwischen eine neue ist.
      // Die Seite erfaehrt es erst etwas spaeter.
      sitzung = null;
      kaputt = false;
      setTimeout(neu, 30);
    }),
    abonnieren: (h: () => void) => { hoerer.add(h); return () => { hoerer.delete(h); }; },
    stand: () => sitzung ?? verwaist,
    client: {
      session: { get: (t: string) => { if (sitzung?.topic !== t) throw new Error('No matching key'); return sitzung; } },
      on: (n: string, h: (e: any) => void) => { (ereignisse[n] ??= new Set()).add(h); },
      off: (n: string, h: (e: any) => void) => { ereignisse[n]?.delete(h); },
      request: jest.fn(async ({ chainId, request }: any) => {
        if (!sitzung.namespaces.eip155.chains.includes(chainId)) throw new Error('Missing or invalid. request() chainId');
        if (request.method === 'wallet_addEthereumChain') {
          if (art.addFehler) throw art.addFehler;
          if (art.addHaengt) return new Promise(() => {});
          const kette = `eip155:${parseInt(request.params[0].chainId, 16)}`;
          const kannte = netze.has(kette);
          netze.add(kette);
          if (kaputt) throw fehler(-32603, kannte ? `Invalid merged permissions for subject "${'ab'.repeat(32)}":\n${RECHT_FEHLER}` : RECHT_FEHLER);
          if (art.ohneUpdate) return null;
          konto[kette] = !!art.mitKonto;
          setzen([...sitzung.namespaces.eip155.chains, kette]);
          ereignisse.session_update?.forEach((h) => h({ topic: sitzung.topic }));
          return null;
        }
        if (request.method === 'wallet_switchEthereumChain') {
          if (art.falschesNetz) throw fehler(-32603, RECHT_FEHLER);
          if (!netze.has(`eip155:${parseInt(request.params[0].chainId, 16)}`)) throw UNBEKANNT;
          return null;
        }
        if (welt.unterschriftHaengt) return welt.unterschriftHaengt;
        if (art.falschesNetz) throw fehler(-32000, 'Invalid chainId');
        if (art.nenntUnbekanntes && !netze.has(chainId)) throw UNBEKANNT;
        if (!konto[chainId]) throw fehler(-32602, 'Invalid parameters: must provide an Ethereum address.');
        return '0xsig';
      }),
    },
  };
  return welt;
}
let mockW: ReturnType<typeof mockWelt>;

let mockCid: number | null = 1926;
jest.mock('../ketteLive', () => ({
  signierChainId: jest.fn(async () => {
    if (mockCid === null) throw new Error('Aequitas-Netz nicht bestätigt');
    return mockCid;
  }),
}));
let mockKopieren = jest.fn(async (_wert: string) => true);
jest.mock('expo-clipboard', () => ({ setStringAsync: (wert: string) => mockKopieren(wert) }));
jest.mock('../config', () => ({ ...jest.requireActual('../config'), WALLETCONNECT_PROJECT_ID: 'nachbau' }));
jest.mock('@walletconnect/react-native-compat', () => ({}));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (k: string) => {
      if (mockAblageKaputt) throw new Error('Ablage nicht lesbar');
      return mockAblage.get(k) ?? null;
    }),
    setItem: jest.fn(async (k: string, v: string) => { mockAblage.set(k, v); }),
    getAllKeys: jest.fn(async () => [...mockAblage.keys()]),
    multiGet: jest.fn(async () => []),
    multiRemove: jest.fn(async (ks: string[]) => { ks.forEach((k) => mockAblage.delete(k)); }),
    removeItem: jest.fn(async (k: string) => { mockAblage.delete(k); }),
  },
}));
jest.mock('@reown/appkit-react-native', () => {
  const { useSyncExternalStore } = require('react');
  const useSitzung = () => useSyncExternalStore((h: () => void) => mockW.abonnieren(h), () => mockW.stand());
  return {
    createAppKit: () => ({}),
    useAppKit: () => ({ open: mockW.open, close: jest.fn(), disconnect: mockW.disconnect }),
    useAccount: () => {
      useSitzung();
      const address = mockW.appKitKonto();
      return { address, isConnected: !!address };
    },
    useProvider: () => {
      const session = useSitzung();
      return { provider: session && !mockW.providerWeg ? { client: mockW.client, session, request: jest.fn() } : undefined };
    },
  };
});
jest.mock('@reown/appkit-ethers-react-native', () => ({ EthersAdapter: class {} }));
let mockGespeichert: string | null = null;
jest.mock('../wallet', () => ({
  getStoredAddress: jest.fn(async () => mockGespeichert),
  persistMnemonic: jest.fn(async () => ({ address: '0x' + '11'.repeat(20) })),
}));
jest.mock('../tresor', () => ({ tresorVergessen: jest.fn(async () => {}) }));
jest.mock('../tresorGleich', () => ({ tresorGleichEinrichten: jest.fn(async () => {}) }));
let mockGuthaben: any = null;
jest.mock('../api', () => ({ getBalance: jest.fn(async () => mockGuthaben), getStatus: jest.fn(async () => null) }));
jest.mock('../../hooks/use-abfrage', () => ({ useAbfrageImVordergrund: () => {} }));
jest.mock('../../contexts/LanguageContext', () => {
  const t = (k: string) => k;
  return { useLanguage: () => ({ t, lang: 'de' }) };
});

import { AppState, Keyboard, Modal, Platform, ScrollView } from 'react-native';
import { FullWindowOverlay } from 'react-native-screens';
import NetworkSetupOverlay from '../../components/NetworkSetupOverlay';
import { TRENNEN_FRIST_MS, WalletProvider, useWallet } from '../../contexts/WalletContext';
import { NeuVerbinden } from '../signer';
import { VERBINDUNG_SCHLUESSEL, _verbindungsStandNeustartFuerTest } from '../walletconnect';

let w: ReturnType<typeof useWallet>;
let baum: any;
function Sonde() {
  w = useWallet();
  return null;
}
const vordergrund = new Set<(s: string) => void>();
/** Rueckkehr aus der Wallet in die App. */
const zurueckInDieApp = async (ms = 1_000) => {
  await act(async () => { [...vordergrund].forEach((h) => h('active')); });
  await warte(ms);
};
const knoepfe = () => ['netz-haupt', 'netz-neu', 'netz-trennen'].flatMap((id) =>
  baum.root.findAll((n: any) => n.props.testID === id && typeof n.props.onPress === 'function').slice(0, 1));
/** Laesst die Zeit laufen, die erste Sekunde in kleinen Schritten: React zeichnet erst am Ende eines act. */
const warte = async (ms: number) => {
  for (let rest = ms; rest > 0; ) {
    const schritt = ms - rest < 1_000 ? Math.min(20, rest) : rest;
    await act(async () => { await jest.advanceTimersByTimeAsync(schritt); });
    rest -= schritt;
  }
};
const druecke = async (testID: string) => {
  const knopf = baum.root.findAll((n: any) => n.props.testID === testID && typeof n.props.onPress === 'function')[0];
  await act(async () => { knopf.props.onPress(); });
  await warte(2_000);
};
const texte = () => JSON.stringify(baum.toJSON());
const verbinde = async () => { await act(async () => { mockW.verbinden(); }); await warte(1_000); };
const methoden = () => mockW.client.request.mock.calls.map((c: any) => c[0].request.method);
/** Die Unterschrift der Registrierung (EIP-712 ueber die Aequitas-Kette). */
const registriere = () => w.signer!.signTypedData(
  { name: 'Aequitas', version: '8', chainId: 1926, verifyingContract: '0x20D271028f32577FCd07b4583A8e0E4eBBdB4F78' },
  { Register: [{ name: 'x', type: 'uint256' }] },
  { x: 1n },
);

const oeffneApp = async () => {
  await act(async () => { baum = TestRenderer.create(<WalletProvider><Sonde /><NetworkSetupOverlay /></WalletProvider>); });
};
async function starte(art: Art) {
  mockW = mockWelt(art);
  await oeffneApp();
  await verbinde();
}
/** Das Telefon beendet die App; Sitzung und Ablage bleiben. */
async function neustart() {
  await act(async () => { baum.unmount(); });
  _verbindungsStandNeustartFuerTest();
  await oeffneApp();
  await warte(1_000);
}
beforeEach(() => {
  jest.useFakeTimers();
  mockAblage.clear();
  mockAblageKaputt = false;
  mockGespeichert = null;
  mockGuthaben = null;
  mockCid = 1926;
  mockKopieren = jest.fn(async (_wert: string) => true);
  _verbindungsStandNeustartFuerTest();
  vordergrund.clear();
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_e: string, h: any) => {
    vordergrund.add(h);
    return { remove: () => { vordergrund.delete(h); } };
  }) as any);
});
afterEach(async () => { await act(async () => { baum.unmount(); }); jest.useRealTimers(); jest.restoreAllMocks(); });

describe('Registrieren mit einer fremden Wallet, die das Aequitas-Netz noch nicht kennt', () => {
  it.each<[string, Art]>([
    ['MetaMask 8.25, Recht der Verbindung ungueltig (Vorfall am Geraet)', { name: 'MetaMask Wallet', rechtKaputt: true }],
    ['MetaMask ab 8.18, neues Netz ohne Konto', { name: 'MetaMask Wallet' }],
    ['eine Wallet, die das neue Netz nicht in der Sitzung meldet', { name: 'Andere Wallet', ohneUpdate: true }],
  ])('%s: einmal neu verbinden, dann gilt die Unterschrift', async (_n, art) => {
    await starte(art);
    await warte(40_000);
    expect(w.networkStatus).toBe('reconnect');
    expect(texte()).toContain('network.reconnectDesc');
    await druecke('netz-haupt');
    expect(mockW.disconnect).toHaveBeenCalledTimes(1);
    expect(mockW.open.mock.calls).toEqual([[{ view: 'Connect' }]]);
    expect(w.mode).toBe('none');

    const vorher = methoden().length;
    await verbinde();
    expect(w.networkStatus).toBe('ready');
    expect(methoden().length).toBe(vorher); // nichts mehr zu bestaetigen
    await expect(registriere()).resolves.toBe('0xsig');
  });

  it('ungueltiges Recht: eine Anfrage, kein Stapel, und die Meldung nennt den Grund statt der Kennung', async () => {
    await starte({ name: 'MetaMask Wallet', rechtKaputt: true });
    expect(methoden()).toEqual(['wallet_addEthereumChain']);
    expect(w.networkError).toContain('eip155:5');
    await act(async () => { w.retryNetworkSetup(); });
    await warte(1_000);
    expect(w.networkError).toContain('eip155:5');
    expect(w.networkError).not.toContain('abab');
  });

  it('MetaMask kennt das Netz schon: keine Anfrage, keine neue Verbindung', async () => {
    await starte({ name: 'MetaMask Wallet', kenntNetz: true });
    expect(w.networkStatus).toBe('ready');
    expect(methoden()).toEqual([]);
    await expect(registriere()).resolves.toBe('0xsig');
    expect(mockW.disconnect).not.toHaveBeenCalled();
  });

  it('eine Wallet, die Netz und Konto gleich freigibt: ohne neue Verbindung', async () => {
    await starte({ name: 'Andere Wallet', mitKonto: true });
    expect(w.networkStatus).toBe('ready');
    await expect(registriere()).resolves.toBe('0xsig');
    expect(mockW.disconnect).not.toHaveBeenCalled();
  });

  it('eine andere Wallet mit demselben Fehler: die Unterschrift scheitert, das Fenster bietet die neue Verbindung an', async () => {
    await starte({ name: 'Andere Wallet' });
    expect(w.networkStatus).toBe('ready');
    await act(async () => { await expect(registriere()).rejects.toBeInstanceOf(NeuVerbinden); });
    expect(w.networkStatus).toBe('reconnect');
    await druecke('netz-haupt');
    await verbinde();
    await expect(registriere()).resolves.toBe('0xsig');
  });

  it('eine Wallet ohne wallet_addEthereumChain: Netz von Hand angelegt, dann neu verbunden', async () => {
    await starte({ name: 'Andere Wallet', addFehler: fehler(-32601, 'Method not supported') });
    expect(w.networkStatus).toBe('error');
    mockW.netze.add(AEQ);
    await druecke('netz-neu');
    await verbinde();
    expect(w.networkStatus).toBe('ready');
    await expect(registriere()).resolves.toBe('0xsig');
  });
});

describe('Grenzen des Neuverbindens', () => {
  it('Ablehnung in der Wallet bleibt eine Ablehnung', async () => {
    await starte({ name: 'MetaMask Wallet', addFehler: fehler(4001, 'User rejected the request.') });
    expect(w.networkStatus).toBe('error');
    expect(methoden()).toHaveLength(1);
  });

  it('fehlt das Netz auch nach dem Neuverbinden, bittet die App nicht endlos darum', async () => {
    await starte({ name: 'MetaMask Wallet' });
    expect(w.networkStatus).toBe('reconnect');
    await druecke('netz-haupt');
    mockW.netze.delete(AEQ);
    await verbinde();
    expect(w.networkStatus).toBe('ready');
    // Die Unterschrift prueft weiter die Wallet; scheitert sie, sagt die App es.
    await act(async () => { await expect(registriere()).rejects.toBeInstanceOf(NeuVerbinden); });
    expect(w.networkStatus).toBe('reconnect');
  });

  it('laesst sich die alte Verbindung nicht trennen, oeffnet sich keine zweite; doppelt tippen trennt einmal', async () => {
    await starte({ name: 'MetaMask Wallet' });
    mockW.trennenGeht = false;
    await act(async () => { w.reconnectWallet(); w.reconnectWallet(); });
    await warte(2_000);
    expect(mockW.disconnect).toHaveBeenCalledTimes(1);
    expect(mockW.open).not.toHaveBeenCalled();
    expect(w.mode).toBe('walletconnect');
    expect(w.networkStatus).toBe('reconnect');
    expect(w.networkError).toBe('common.failedTryAgain');
    mockW.trennenGeht = true;
    await druecke('netz-haupt');
    expect(mockW.open).toHaveBeenCalledTimes(1);
  });
});

it('iOS: Das Fenster liegt ueber allem, auch ueber der Seite der Registrierung', async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  await starte({ name: 'MetaMask Wallet' });
  expect(baum.root.findByType(FullWindowOverlay).findAll((n: any) => n.props.testID === 'netz-haupt').length).toBeGreaterThan(0);
  expect(baum.root.findAllByType(Modal)).toHaveLength(0);
});

describe('Was die App ueber eine Verbindung weiss', () => {
  const ohneKonto: Art = { name: 'MetaMask Wallet' };

  it('Neustart bei "neu verbinden": Die Bitte bleibt, ohne neue Anfrage an die Wallet', async () => {
    await starte(ohneKonto);
    expect(w.networkStatus).toBe('reconnect');
    await neustart();
    expect(w.networkStatus).toBe('reconnect');
    expect(methoden()).toEqual(['wallet_addEthereumChain']);
    await druecke('netz-haupt');
    await verbinde();
    expect(w.networkStatus).toBe('ready');
    await neustart();
    expect(w.networkStatus).toBe('ready'); // die neue Verbindung ist gut
    await expect(registriere()).resolves.toBe('0xsig');
  });

  it('das Telefon beendet die App, waehrend die Wallet offen ist: Nach dem Neustart weiss sie es noch', async () => {
    mockW = mockWelt(ohneKonto);
    await oeffneApp();
    const echt = mockW.client.request.getMockImplementation()!;
    mockW.client.request.mockImplementation((a: any) => { echt(a); return new Promise(() => {}); });
    await act(async () => { mockW.verbinden(); });
    await warte(100);
    expect(methoden()).toEqual(['wallet_addEthereumChain']);
    mockW.client.request.mockImplementation(echt);
    await neustart();
    expect(w.networkStatus).toBe('reconnect');
  });

  it('AppKit meldet dasselbe Konto in anderer Schreibweise: kein neuer Lauf, die Bitte bleibt', async () => {
    await starte({ ...ohneKonto, appKitKonto: true });
    await warte(5_000);
    expect(w.networkStatus).toBe('reconnect');
    expect(w.address).toBe('0x52908400098527886E0F7030069857D2E4169EE7');
    expect(methoden()).toEqual(['wallet_addEthereumChain']);
  });

  it('eine abgewiesene Unterschrift bleibt gemerkt, auch bei anderen Wallets und nach dem Neuverbinden', async () => {
    await starte({ name: 'Andere Wallet' });
    expect(w.networkStatus).toBe('ready');
    await act(async () => { await expect(registriere()).rejects.toMatchObject({ traegtNicht: true }); });
    const vorher = methoden().length;
    await neustart();
    expect(w.networkStatus).toBe('reconnect');
    expect(methoden()).toHaveLength(vorher);
    // Dasselbe gilt fuer die Verbindung danach, nicht nur fuer die erste.
    await druecke('netz-haupt');
    mockW.netze.delete(AEQ);
    await verbinde();
    expect(w.networkStatus).toBe('ready');
    await act(async () => { await expect(registriere()).rejects.toBeInstanceOf(NeuVerbinden); });
    await neustart();
    expect(w.networkStatus).toBe('reconnect');
  });

  it('nach dem Neuverbinden bittet auch ein Neustart nicht noch einmal vorsorglich', async () => {
    await starte(ohneKonto);
    await druecke('netz-haupt');
    mockW.netze.delete(AEQ);
    await verbinde();
    expect(w.networkStatus).toBe('ready');
    await neustart();
    expect(w.networkStatus).toBe('ready');
  });

  it('eine spaetere Verbindung ohne eigenes Neuverbinden wird wieder geprueft', async () => {
    await starte(ohneKonto);
    await druecke('netz-haupt');
    await verbinde();
    expect(w.networkStatus).toBe('ready');
    mockW.netze.delete(AEQ);
    await verbinde(); // die Wallet ersetzt die Verbindung selbst
    expect(w.networkStatus).toBe('reconnect');
  });

  it.each<[string, () => void]>([
    ['nicht lesbar', () => { mockAblageKaputt = true; }],
    ['kein JSON', () => { mockAblage.set(VERBINDUNG_SCHLUESSEL, '{'); }],
    ['zu lang', () => { mockAblage.set(VERBINDUNG_SCHLUESSEL, mockAblage.get(VERBINDUNG_SCHLUESSEL) + ' '.repeat(300)); }],
    ['fremder Stand', () => { mockAblage.set(VERBINDUNG_SCHLUESSEL, JSON.stringify({ ...JSON.parse(mockAblage.get(VERBINDUNG_SCHLUESSEL)!), stand: 'x' })); }],
    ['andere Verbindung', () => { mockAblage.set(VERBINDUNG_SCHLUESSEL, JSON.stringify({ topic: 'f'.repeat(64), stand: 'traegtNicht' })); }],
  ])('Eintrag %s: Die Unterschrift entscheidet', async (_n, stoere) => {
    await starte(ohneKonto);
    stoere();
    await neustart();
    expect(w.networkStatus).toBe('ready');
    await act(async () => { await expect(registriere()).rejects.toBeInstanceOf(NeuVerbinden); });
    expect(w.networkStatus).toBe('reconnect');
  });

  it('steht die Wallet auf einem anderen Netz und kann nicht umschalten, erscheint das Fenster nach einer Anfrage', async () => {
    await starte({ name: 'Andere Wallet', mitKonto: true, falschesNetz: true });
    expect(w.networkStatus).toBe('ready');
    await act(async () => { await expect(registriere()).rejects.toMatchObject({ name: 'NeuVerbinden', traegtNicht: true }); });
    expect(w.networkStatus).toBe('reconnect');
    expect(methoden().filter((m: string) => m === 'wallet_switchEthereumChain')).toHaveLength(1);
  });
});

describe('Vorsorglich noch einmal bitten: nur dieselbe Wallet, die das Netz schon angelegt hat, wird verschont', () => {
  const wechsle = (art: Art) => {
    mockW.art = art;
    mockW.netze.delete(AEQ);
  };

  it.each<[string, Art, Art]>([
    ['von einer anderen zu MetaMask', { name: 'Andere Wallet', ohneUpdate: true }, { name: 'MetaMask Wallet' }],
    ['von MetaMask zu einer anderen MetaMask', { name: 'MetaMask Wallet' }, { name: 'MetaMask Flask' }],
  ])('Wechsel der Wallet beim Neuverbinden (%s): Sie wird neu geprueft, danach gilt die Unterschrift', async (_n, erst, dann) => {
    await starte(erst);
    await warte(40_000);
    expect(w.networkStatus).toBe('reconnect');
    await druecke('netz-haupt');
    wechsle(dann);
    await verbinde();
    expect(w.networkStatus).toBe('reconnect');
    await druecke('netz-haupt');
    await verbinde();
    expect(w.networkStatus).toBe('ready');
    await expect(registriere()).resolves.toBe('0xsig');
  });

  it('erst das Netz abgelehnt, dann neu verbunden und zugestimmt: Die Bitte kommt vor der Unterschrift', async () => {
    await starte({ name: 'MetaMask Wallet', addFehler: fehler(4001, 'User rejected the request.') });
    expect(w.networkStatus).toBe('error');
    await druecke('netz-neu');
    wechsle({ name: 'MetaMask Wallet' });
    await verbinde();
    expect(w.networkStatus).toBe('reconnect');
  });

  it('Auswahl abgebrochen, spaeter vom Startbildschirm verbunden: Es beginnt von vorn', async () => {
    await starte({ name: 'MetaMask Wallet' });
    await druecke('netz-haupt');
    await act(async () => { await w.openWalletConnect(); });
    mockW.netze.delete(AEQ);
    await verbinde();
    expect(w.networkStatus).toBe('reconnect');
  });

  it('dieselbe Verbindung wird durch einen zweiten Lauf nicht gut', async () => {
    await starte({ name: 'MetaMask Wallet' });
    await act(async () => { w.retryNetworkSetup(); });
    await warte(1_000);
    expect(w.networkStatus).toBe('reconnect');
  });
});

describe('Trennen', () => {
  it.each(['netz-haupt', 'netz-trennen'])('ohne Netz bleibt die Verbindung (%s): Das Fenster bleibt und sagt es, kein Startbildschirm', async (knopf) => {
    await starte({ name: 'MetaMask Wallet' });
    mockW.trennenGeht = false;
    await druecke(knopf);
    expect(w.mode).toBe('walletconnect');
    expect(w.networkStatus).toBe('reconnect');
    expect(texte()).toContain('common.failedTryAgain');
    expect(mockW.open).not.toHaveBeenCalled();
    mockW.trennenGeht = true;
    await druecke('netz-trennen');
    expect(w.mode).toBe('none');
    expect(mockW.open).not.toHaveBeenCalled();
  });

  // Nachpruefung von #244, M1: AppKit meldet das Konto einer beendeten Verbindung weiter.
  it.each<[string, Art, string]>([
    ['aus dem Fenster heraus', { name: 'MetaMask Wallet', appKitKonto: true }, 'reconnect'],
    ['bei nutzbarer Verbindung', { name: 'Andere Wallet', mitKonto: true, appKitKonto: true }, 'ready'],
  ])('erst scheitert das Trennen, dann trennt die Wallet selbst: Die App laesst los und verbindet neu (%s)', async (_n, art, stand) => {
    await starte(art);
    expect(w.networkStatus).toBe(stand);
    mockW.trennenGeht = false;
    await act(async () => { w.disconnectWallet().catch(() => {}); });
    await warte(2_000);
    expect(w.mode).toBe('walletconnect');
    mockW.trennenGeht = true;
    await act(async () => { mockW.endet(); });
    await warte(100);
    expect(mockW.appKitKonto()).toBe(ADRESSE);
    expect([w.mode, w.networkStatus, w.networkError, w.signer]).toEqual(['none', 'idle', null, null]);
    // AppKit fuehrt das alte Konto noch; geoeffnet wird trotzdem die Auswahl.
    await act(async () => { await w.openWalletConnect(); });
    expect(mockW.open.mock.calls).toEqual([[{ view: 'Connect' }]]);
    await verbinde();
    expect([w.mode, w.networkStatus]).toEqual(['walletconnect', 'ready']);
    await expect(registriere()).resolves.toBe('0xsig');
  });

  it('dasselbe, wenn AppKit zum alten Konto keinen Provider mehr liefert', async () => {
    await starte({ name: 'Andere Wallet', mitKonto: true, appKitKonto: true });
    mockW.trennenGeht = false;
    await act(async () => { w.disconnectWallet().catch(() => {}); });
    await warte(2_000);
    mockW.providerWeg = true;
    await act(async () => { mockW.endet(); });
    await warte(100);
    expect(mockW.appKitKonto()).toBe(ADRESSE);
    expect([w.mode, w.signer]).toEqual(['none', null]);
  });

  it('von der Wallet-Seite aus: Es wirft, und die Wallet bleibt angezeigt, ohne Fenster', async () => {
    await starte({ name: 'Andere Wallet', mitKonto: true });
    mockW.trennenGeht = false;
    let meldung = '';
    await act(async () => { w.disconnectWallet().catch((e: Error) => { meldung = e.message; }); });
    await warte(2_000);
    expect(meldung).toBe('common.failedTryAgain');
    expect([w.mode, w.networkStatus]).toEqual(['walletconnect', 'ready']);
    expect(w.signer).not.toBeNull();
  });

  it('die Sitzung endet von selbst, eine Wallet in der App entsteht, dann erst endet das Trennen: Sie bleibt nutzbar', async () => {
    await starte({ name: 'MetaMask Wallet' });
    mockW.trennenHaengt = true;
    await druecke('netz-trennen');
    await act(async () => { mockW.endet(); });
    await warte(100);
    expect(w.mode).toBe('none');
    await act(async () => { await w.createLocalWallet('zwoelf Worte'); });
    expect(w.mode).toBe('local');
    await act(async () => { mockW.trennenEnden(); });
    await warte(2_000);
    expect(w.mode).toBe('local');
    expect(w.signer).not.toBeNull();
  });

  it('liegt daneben eine Wallet in der App, fuehrt das Trennen zu ihr, und das Fenster verspricht keinen Startbildschirm', async () => {
    mockGespeichert = '0x' + '22'.repeat(20);
    await starte({ name: 'MetaMask Wallet' });
    expect(w.networkStatus).toBe('reconnect');
    expect(texte()).not.toContain('network.withoutWallet');
    mockGuthaben = { balance: 7 };
    await act(async () => { await w.refreshBalance(); });
    expect(w.balance).toEqual({ balance: 7 });
    await druecke('netz-trennen');
    expect([w.mode, w.address]).toEqual(['local', mockGespeichert]);
    expect(w.balance).toBeNull(); // nicht das Guthaben der getrennten Wallet
    expect(w.signer).not.toBeNull();
  });
});

it('Das Fenster schliesst die Tastatur, und sein Inhalt laesst sich rollen', async () => {
  const zu = jest.spyOn(Keyboard, 'dismiss');
  await starte({ name: 'MetaMask Wallet' });
  expect(zu).toHaveBeenCalled();
  expect(texte()).toContain('network.withoutWallet');
  const rollen = baum.root.findByType(ScrollView);
  expect(rollen.findAll((n: any) => n.props.testID === 'netz-trennen').length).toBeGreaterThan(0);
});

describe('Die Freigabe der Wallet kommt verspaetet', () => {
  it('Rueckkehr in die App: Es geht ohne neue Verbindung und ohne Anfrage weiter', async () => {
    await starte({ name: 'Andere Wallet', ohneUpdate: true, mitKonto: true });
    await warte(40_000);
    expect(w.networkStatus).toBe('reconnect');
    const vorher = methoden().length;
    await zurueckInDieApp(6_000);
    expect(w.networkStatus).toBe('reconnect'); // noch nichts freigegeben
    await act(async () => { [...vordergrund].forEach((h) => h('active')); });
    await warte(2_000);
    await act(async () => { mockW.freigeben(); });
    await warte(1_000);
    expect(w.networkStatus).toBe('ready');
    expect(methoden()).toHaveLength(vorher);
    await expect(registriere()).resolves.toBe('0xsig');
  });

  it('bei MetaMask kam das Netz so ohne Konto in die Verbindung: Die Bitte bleibt', async () => {
    await starte({ name: 'MetaMask Wallet' });
    await zurueckInDieApp(6_000);
    expect(w.networkStatus).toBe('reconnect');
  });

  it('nach einer abgewiesenen Unterschrift bleibt die Bitte bei jeder Wallet', async () => {
    await starte({ name: 'Andere Wallet' });
    await act(async () => { await expect(registriere()).rejects.toBeInstanceOf(NeuVerbinden); });
    await zurueckInDieApp(6_000);
    expect(w.networkStatus).toBe('reconnect');
  });
});

describe('Das Trennen haengt (kein Netz)', () => {
  const haengt = async () => {
    await starte({ name: 'MetaMask Wallet' });
    mockW.trennenHaengt = true;
    await druecke('netz-haupt');
  };

  it('nach der Frist ist das Fenster wieder bedienbar; ein zweiter Versuch wartet auf dasselbe Trennen', async () => {
    await haengt();
    expect(knoepfe().every((k: any) => k.props.disabled && k.props.accessibilityState.busy)).toBe(true);
    await warte(TRENNEN_FRIST_MS);
    expect(w.networkStatus).toBe('reconnect');
    expect(w.networkError).toBe('common.failedTryAgain');
    expect(knoepfe().some((k: any) => k.props.disabled)).toBe(false);
    await druecke('netz-haupt');
    expect(mockW.disconnect).toHaveBeenCalledTimes(1);
    expect(mockW.open).not.toHaveBeenCalled();

    await act(async () => { mockW.trennenEnden(); });
    await warte(300);
    expect(mockW.open).not.toHaveBeenCalled(); // erst schliesst das eigene Fenster
    await warte(1_000);
    expect(mockW.open).toHaveBeenCalledTimes(1);
    await verbinde();
    await warte(120_000);
    expect(w.networkStatus).toBe('ready');
    expect(w.mode).toBe('walletconnect');
    await expect(registriere()).resolves.toBe('0xsig');
  });

  it('endet es erst nach der Frist, steht der Startbildschirm da, und die naechste Verbindung bleibt', async () => {
    await haengt();
    await warte(TRENNEN_FRIST_MS + 20_000);
    await act(async () => { mockW.trennenEnden(); });
    await warte(1_000);
    expect(w.mode).toBe('none');
    expect(w.networkStatus).toBe('idle');
    await act(async () => { await w.openWalletConnect(); });
    expect(mockW.open).toHaveBeenCalledTimes(1);
    await verbinde();
    await warte(120_000);
    expect(w.networkStatus).toBe('ready');
    expect(w.address).not.toBeNull();
  });

  it('solange es laeuft, oeffnet auch der Startbildschirm keine Verbindung', async () => {
    await haengt();
    let meldung = '';
    await act(async () => { w.openWalletConnect().catch((e: Error) => { meldung = e.message; }); });
    await warte(TRENNEN_FRIST_MS);
    expect(meldung).toBe('common.failedTryAgain');
    expect(mockW.open).not.toHaveBeenCalled();
    expect(mockW.disconnect).toHaveBeenCalledTimes(1);
  });

  it('Android: Die Zurueck-Taste trennt wie der Knopf und ist dabei gesperrt', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    await starte({ name: 'MetaMask Wallet' });
    mockW.trennenHaengt = true;
    const zurueck = () => baum.root.findByType(Modal).props.onRequestClose();
    await act(async () => { zurueck(); });
    await act(async () => { zurueck(); });
    await druecke('netz-haupt');
    expect(mockW.disconnect).toHaveBeenCalledTimes(1);
    await warte(TRENNEN_FRIST_MS);
    expect(knoepfe().some((k: any) => k.props.disabled)).toBe(false);
    await act(async () => { mockW.trennenEnden(); });
    await warte(1_000);
    expect(w.mode).toBe('none');
    expect(mockW.open).not.toHaveBeenCalled(); // nur getrennt, nicht neu verbunden
  });

  it('Android: Die Zurueck-Taste waehrend eines Versuchs gibt den naechsten nicht zu frueh frei', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    await haengt(); // druecke wartet jeweils 2 s mit
    await warte(TRENNEN_FRIST_MS - 3_000);
    await act(async () => { baum.root.findByType(Modal).props.onRequestClose(); });
    await warte(1_000);
    await druecke('netz-haupt'); // zweiter Versuch, wieder bis zur Frist gesperrt
    await warte(TRENNEN_FRIST_MS - 2_500);
    expect(knoepfe().every((k: any) => k.props.disabled)).toBe(true);
    await warte(500);
    expect(knoepfe().some((k: any) => k.props.disabled)).toBe(false);
  });
});

it('eine alte Unterschrift, die spaet scheitert, stoert die neue Verbindung nicht', async () => {
  await starte({ name: 'Andere Wallet', mitKonto: true });
  let abweisen!: (e: Error) => void;
  mockW.unterschriftHaengt = new Promise<never>((_r, rej) => { abweisen = rej; });
  const alt = registriere();
  const ende = expect(alt).rejects.toBeInstanceOf(NeuVerbinden);
  await warte(100);
  mockW.unterschriftHaengt = null;
  await verbinde();
  expect(w.networkStatus).toBe('ready');
  await act(async () => { abweisen(fehler(-32602, 'Invalid parameters: must provide an Ethereum address.')); await ende; });
  await warte(100);
  expect(w.networkStatus).toBe('ready');
  await neustart();
  expect(w.networkStatus).toBe('ready');
  await expect(registriere()).resolves.toBe('0xsig');
});

describe('Die Verbindung nennt das Netz, die Wallet kennt es nicht', () => {
  const nennt: Art = { name: 'Andere Wallet', nenntUnbekanntes: true, mitKonto: true };

  it('die Unterschrift laesst es einmal anlegen und gilt dann', async () => {
    await starte(nennt);
    expect(w.networkStatus).toBe('ready');
    expect(methoden()).toEqual([]);
    await act(async () => { await expect(registriere()).resolves.toBe('0xsig'); });
    expect(methoden()).toEqual(['eth_signTypedData_v4', 'wallet_switchEthereumChain', 'wallet_addEthereumChain', 'eth_signTypedData_v4']);
    expect(w.networkStatus).toBe('ready');
  });

  it('legt sie es nicht an: klare Meldung mit den Angaben, von Hand eingetragen, neu verbunden, die Unterschrift gilt', async () => {
    await starte({ ...nennt, addFehler: fehler(-32601, 'Method not supported') });
    await act(async () => { await expect(registriere()).rejects.toMatchObject({ name: 'NeuVerbinden', traegtNicht: true, netzFehlt: true }); });
    await warte(100);
    expect(w.networkStatus).toBe('missing');
    expect(texte()).toContain('network.missingDesc');
    expect(texte()).not.toContain('network.reconnectDesc');
    expect(texte()).toContain('/rpc');
    // Die Rueckkehr aus der Wallet schliesst das Fenster nicht, ein Neustart vergisst es nicht.
    await zurueckInDieApp(6_000);
    expect(w.networkStatus).toBe('missing');
    const vorher = methoden().length;
    await neustart();
    expect(w.networkStatus).toBe('missing');
    expect(methoden()).toHaveLength(vorher);
    mockW.netze.add(AEQ);
    await druecke('netz-haupt');
    await verbinde();
    expect(w.networkStatus).toBe('ready');
    await expect(registriere()).resolves.toBe('0xsig');
  });

  it('legt sie es ohne Konto an, hilft neu verbinden, nicht das Eintragen', async () => {
    await starte({ ...nennt, mitKonto: false, name: 'MetaMask Wallet' });
    await act(async () => { await expect(registriere()).rejects.toMatchObject({ traegtNicht: true, netzFehlt: false }); });
    expect(w.networkStatus).toBe('reconnect');
  });

  it('ist das Recht der Verbindung ungueltig, ebenso; die Rueckkehr in die App schliesst das Fenster nicht', async () => {
    await starte({ ...nennt, rechtKaputt: true });
    await act(async () => { await expect(registriere()).rejects.toMatchObject({ traegtNicht: true, netzFehlt: false }); });
    expect(w.networkStatus).toBe('reconnect');
    expect(w.networkError).toContain('eip155:5');
    await zurueckInDieApp(6_000);
    expect(w.networkStatus).toBe('reconnect');
  });

  it('lehnt der Mensch das Anlegen ab, bleibt es eine Ablehnung: eine Anfrage, kein Fenster, keine zweite Unterschrift', async () => {
    await starte({ ...nennt, addFehler: fehler(4001, 'User rejected the request.') });
    await act(async () => { await expect(registriere()).rejects.toMatchObject({ code: 4001 }); });
    expect(w.networkStatus).toBe('ready');
    expect(methoden()).toEqual(['eth_signTypedData_v4', 'wallet_switchEthereumChain', 'wallet_addEthereumChain']);
  });

  // Ob die Wallet das Netz anlegen kann, sagt das nicht: nichts merken, der naechste Versuch fragt wieder.
  it.each<[string, Error]>([
    ['eine Anfrage steht dort noch offen', fehler(-32002, 'Request of type wallet_addEthereumChain already pending')],
    ['die Anfrage ist abgelaufen', fehler(8000, 'Request expired. Please try again.')],
    ['nur der Code -32002', fehler(-32002, 'busy')],
    ['nur der Code 8000', fehler(8000, 'late')],
    ['getrennt', fehler(4900, 'gone')],
    ['die Verbindung ist weg', new Error('WebSocket connection closed abnormally')],
  ])('geht das Anlegen nur gerade nicht (%s), bleibt die Verbindung brauchbar', async (_n, addFehler) => {
    await starte({ ...nennt, addFehler });
    await act(async () => { await expect(registriere()).rejects.toThrow(addFehler.message); });
    expect(w.networkStatus).toBe('ready');
    await neustart();
    expect(w.networkStatus).toBe('ready');
    mockW.netze.add(AEQ);
    await act(async () => { await expect(registriere()).resolves.toBe('0xsig'); });
  });

  it.each([[0], [1]])('ging es nur ueber Weg %d gerade nicht, gilt das fuer das Ganze', async (welcher) => {
    await starte(nennt);
    let n = 0;
    mockW.client.request.mockImplementation(async ({ request }: any) => {
      if (request.method !== 'wallet_addEthereumChain') throw UNBEKANNT;
      throw n++ === welcher ? fehler(-32002, 'already pending') : fehler(-32601, 'Method not supported');
    });
    await act(async () => { await expect(registriere()).rejects.toMatchObject({ voruebergehend: true }); });
    expect(n).toBe(2);
    expect(w.networkStatus).toBe('ready');
  });

  it('antwortet sie auf das Anlegen nicht, ebenso', async () => {
    await starte({ ...nennt, addHaengt: true });
    await act(async () => {
      const ende = expect(registriere()).rejects.toThrow('antwortet nicht');
      await jest.advanceTimersByTimeAsync(91_000);
      await ende;
    });
    expect(w.networkStatus).toBe('ready');
    expect(methoden().filter((m: string) => m === 'wallet_addEthereumChain')).toHaveLength(1);
  });

  const TOPIC = () => mockTopicNr.toString(16).padStart(64, '0');
  it.each<[string, () => string, string]>([
    ['der eigene Eintrag', () => JSON.stringify({ topic: TOPIC(), stand: 'netzFehlt' }), 'missing'],
    ['eine andere Verbindung', () => JSON.stringify({ topic: 'f'.repeat(64), stand: 'netzFehlt' }), 'ready'],
    ['ohne Verbindung', () => '{"stand":"netzFehlt"}', 'ready'],
    ['ein unbekannter Stand', () => JSON.stringify({ topic: TOPIC(), stand: 'boese' }), 'ready'],
    ['zu lang', () => JSON.stringify({ topic: TOPIC(), stand: 'netzFehlt', x: 'x'.repeat(300) }), 'ready'],
    ['kein JSON', () => 'netzFehlt', 'ready'],
  ])('gemerkter Eintrag nach dem Neustart: %s', async (_n, inhalt, stand) => {
    await starte(nennt);
    mockAblage.set(VERBINDUNG_SCHLUESSEL, inhalt());
    await neustart();
    expect(w.networkStatus).toBe(stand);
  });

  it('auch eine einfache Unterschrift (personal_sign) meldet es', async () => {
    await starte(nennt);
    await act(async () => { await expect(w.signer!.signMessage('Hallo')).rejects.toMatchObject({ netzFehlt: true }); });
    expect(w.networkStatus).toBe('missing');
  });
});

describe('Die Angaben zum Eintragen von Hand', () => {
  const daten = () => baum.root.findAll((n: any) => n.props.testID === 'netz-daten')[0];
  const zeilen = () => daten().findAll((n: any) => typeof n.props.onPress === 'function' && typeof n.props.accessibilityLabel === 'string')
    .map((n: any) => n.props.accessibilityLabel).filter((x: string, i: number, a: string[]) => a.indexOf(x) === i);
  const abgelehnt: Art = { name: 'Andere Wallet', addFehler: fehler(-32601, 'Method not supported') };

  it.each([[1926, 'Chain ID: 1926'], [19260930, 'Chain ID: 19260930']])('stehen im Fehlerfenster, mit der Chain-ID des Knotens (%d), und lassen sich kopieren', async (cid, zeile) => {
    mockCid = cid;
    await starte(abgelehnt);
    expect(w.networkStatus).toBe('error');
    expect(zeilen()).toEqual([
      'network.manualName: Aequitas Chain', expect.stringMatching(/^RPC URL: https:\/\/.+\/rpc$/), zeile,
      'network.manualSymbol: AEQ', expect.stringMatching(/^Block Explorer URL: https:\/\//),
    ]);
    const knopf = daten().findAll((n: any) => n.props.accessibilityLabel === zeile && typeof n.props.onPress === 'function')[0];
    await act(async () => { knopf.props.onPress(); });
    expect(mockKopieren.mock.calls).toEqual([[String(cid)]]);
    expect(texte()).toContain('common.copied');
  });

  it('fehlen, wenn der Knoten keine Chain-ID bestaetigt', async () => {
    mockCid = null;
    await starte(abgelehnt);
    expect(w.networkStatus).toBe('error');
    expect(daten()).toBeUndefined();
    expect(texte()).toContain('wallet.err_netz');
  });

  const { signierChainId } = jest.requireMock('../ketteLive');
  it.each<[string, () => Promise<void>]>([
    ['bei der Rueckkehr in die App', () => zurueckInDieApp(100)],
    ['nach 10 s', () => warte(10_000)],
  ])('kommen nach, sobald der Knoten sie bestaetigt: %s', async (_n, spaeter) => {
    mockCid = null;
    await starte(abgelehnt);
    mockCid = 1926;
    await spaeter();
    expect(zeilen()).toContain('Chain ID: 1926');
    expect(texte()).not.toContain('wallet.err_netz');
    const vorher = signierChainId.mock.calls.length;
    await warte(30_000);
    expect(signierChainId.mock.calls).toHaveLength(vorher);
  });

  it('ebenso im Fenster, das um das Eintragen bittet; danach fragt es nicht weiter', async () => {
    await starte({ name: 'Andere Wallet', nenntUnbekanntes: true, mitKonto: true, addFehler: fehler(-32601, 'Method not supported') });
    await act(async () => {
      const p = registriere();
      mockCid = null; // Ab hier bestaetigt der Knoten nichts mehr.
      await expect(p).rejects.toMatchObject({ netzFehlt: true });
    });
    await warte(100);
    expect(w.networkStatus).toBe('missing');
    expect(texte()).toContain('wallet.err_netz');
    mockCid = 1926;
    await zurueckInDieApp(100);
    expect(zeilen()).toContain('Chain ID: 1926');
    const vorher = signierChainId.mock.calls.length;
    await zurueckInDieApp(100);
    expect(signierChainId.mock.calls).toHaveLength(vorher);
  });

  it('gefragt wird hoechstens 30-mal, nach der Rueckkehr in die App von vorn, nie zweimal zugleich', async () => {
    await starte({ name: 'Andere Wallet', nenntUnbekanntes: true, mitKonto: true, addFehler: fehler(-32601, 'Method not supported') });
    await act(async () => {
      const p = registriere();
      mockCid = null;
      await expect(p).rejects.toMatchObject({ netzFehlt: true });
    });
    await warte(100);
    const vorher = signierChainId.mock.calls.length;
    for (let i = 0; i < 40; i++) await act(async () => { await jest.advanceTimersByTimeAsync(10_000); });
    const danach = signierChainId.mock.calls.length;
    expect(danach - vorher).toBeGreaterThan(20);
    expect(danach - vorher).toBeLessThan(30); // der erste Versuch kam schon in starte()
    // Haengt eine Antwort, kommt keine zweite Frage daneben.
    let antworten: (cid: number) => void = () => {};
    signierChainId.mockImplementationOnce(() => new Promise<number>((r) => { antworten = r; }));
    for (let i = 0; i < 3; i++) await zurueckInDieApp(100);
    expect(signierChainId.mock.calls).toHaveLength(danach + 1);
    await act(async () => { antworten(1926); });
    expect(zeilen()).toContain('Chain ID: 1926');
  });

  it('fehlen, wenn die Wallet das Netz kennt und nur neu verbunden werden muss', async () => {
    await starte({ name: 'MetaMask Wallet' });
    expect(w.networkStatus).toBe('reconnect');
    expect(daten()).toBeUndefined();
  });
});

it('Die Sitzung laeuft ab: Die App laesst sofort los und verbindet neu', async () => {
  await starte({ name: 'Andere Wallet', mitKonto: true, appKitKonto: true });
  expect(w.networkStatus).toBe('ready');
  await act(async () => { mockW.laeuftAb(); });
  await warte(100);
  expect(mockW.appKitKonto()).toBe(ADRESSE); // AppKit weiss nichts davon
  expect([w.mode, w.networkStatus, w.signer]).toEqual(['none', 'idle', null]);
  await verbinde();
  expect(w.networkStatus).toBe('ready');
  await expect(registriere()).resolves.toBe('0xsig');
});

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
};

function mockWelt(art: Art) {
  const hoerer = new Set<() => void>();
  const ereignisse: Record<string, Set<(e: any) => void>> = {};
  const netze = new Set(['eip155:1', ...(art.kenntNetz ? [AEQ] : [])]);
  let sitzung: any = null;
  let konto: Record<string, boolean> = {};
  let nr = 0;
  let kaputt = !!art.rechtKaputt;
  const neu = () => hoerer.forEach((h) => h());
  const setzen = (ketten: string[]) => {
    sitzung = {
      topic: String(nr).repeat(64),
      peer: { metadata: { name: art.name } },
      namespaces: { eip155: { chains: ketten, accounts: ketten.map((k) => `${k}:${ADRESSE}`), methods: [], events: [] } },
    };
  };
  const welt = {
    netze,
    open: jest.fn(),
    trennenGeht: true,
    verbinden() {
      nr++;
      const ketten = ['eip155:1926', 'eip155:19260930', 'eip155:1'].filter((k) => netze.has(k));
      konto = Object.fromEntries(ketten.map((k) => [k, true]));
      setzen(ketten);
      neu();
    },
    disconnect: jest.fn(async () => {
      if (!welt.trennenGeht) return;
      sitzung = null;
      kaputt = false;
      neu();
    }),
    abonnieren: (h: () => void) => { hoerer.add(h); return () => { hoerer.delete(h); }; },
    stand: () => sitzung,
    client: {
      session: { get: (t: string) => { if (sitzung?.topic !== t) throw new Error('No matching key'); return sitzung; } },
      on: (n: string, h: (e: any) => void) => { (ereignisse[n] ??= new Set()).add(h); },
      off: (n: string, h: (e: any) => void) => { ereignisse[n]?.delete(h); },
      request: jest.fn(async ({ chainId, request }: any) => {
        if (!sitzung.namespaces.eip155.chains.includes(chainId)) throw new Error('Missing or invalid. request() chainId');
        if (request.method === 'wallet_addEthereumChain') {
          if (art.addFehler) throw art.addFehler;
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
        if (request.method === 'wallet_switchEthereumChain') return null;
        if (!konto[chainId]) throw fehler(-32602, 'Invalid parameters: must provide an Ethereum address.');
        return '0xsig';
      }),
    },
  };
  return welt;
}
let mockW: ReturnType<typeof mockWelt>;

jest.mock('../ketteLive', () => ({ signierChainId: jest.fn(async () => 1926) }));
jest.mock('../config', () => ({ ...jest.requireActual('../config'), WALLETCONNECT_PROJECT_ID: 'nachbau' }));
jest.mock('@walletconnect/react-native-compat', () => ({}));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: jest.fn(async () => null), setItem: jest.fn(async () => {}), getAllKeys: jest.fn(async () => []), multiGet: jest.fn(async () => []), multiRemove: jest.fn(async () => {}), removeItem: jest.fn(async () => {}) },
}));
jest.mock('@reown/appkit-react-native', () => {
  const { useSyncExternalStore } = require('react');
  const useSitzung = () => useSyncExternalStore((h: () => void) => mockW.abonnieren(h), () => mockW.stand());
  return {
    createAppKit: () => ({}),
    useAppKit: () => ({ open: mockW.open, close: jest.fn(), disconnect: mockW.disconnect }),
    useAccount: () => ({ address: undefined, isConnected: false }),
    useProvider: () => {
      const session = useSitzung();
      return { provider: session ? { client: mockW.client, session, request: jest.fn() } : undefined };
    },
  };
});
jest.mock('@reown/appkit-ethers-react-native', () => ({ EthersAdapter: class {} }));
jest.mock('../wallet', () => ({ getStoredAddress: jest.fn(async () => null) }));
jest.mock('../tresor', () => ({ tresorVergessen: jest.fn(async () => {}) }));
jest.mock('../tresorGleich', () => ({ tresorGleichEinrichten: jest.fn(async () => {}) }));
jest.mock('../api', () => ({ getBalance: jest.fn(async () => null), getStatus: jest.fn(async () => null) }));
jest.mock('../../hooks/use-abfrage', () => ({ useAbfrageImVordergrund: () => {} }));
jest.mock('../../contexts/LanguageContext', () => {
  const t = (k: string) => k;
  return { useLanguage: () => ({ t, lang: 'de' }) };
});

import NetworkSetupOverlay from '../../components/NetworkSetupOverlay';
import { WalletProvider, useWallet } from '../../contexts/WalletContext';
import { NeuVerbinden } from '../signer';

let w: ReturnType<typeof useWallet>;
let baum: any;
function Sonde() {
  w = useWallet();
  return null;
}
const warte = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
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

async function starte(art: Art) {
  mockW = mockWelt(art);
  await act(async () => { baum = TestRenderer.create(<WalletProvider><Sonde /><NetworkSetupOverlay /></WalletProvider>); });
  await verbinde();
}
beforeEach(() => { jest.useFakeTimers(); });
afterEach(async () => { await act(async () => { baum.unmount(); }); jest.useRealTimers(); });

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
    expect(mockW.open).toHaveBeenCalledTimes(1);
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

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import * as localWallet from '../lib/wallet';
import { NeuVerbinden, localWalletSigner, mitMeldungNeuVerbinden, withTimeout, type AequitasSigner } from '../lib/signer';
import { tresorVergessen } from '../lib/tresor';
import { tresorGleichEinrichten } from '../lib/tresorGleich';
import { WALLET_MELDUNG_MAX, fehlerMeldung } from '../lib/quantenS';
import { appKit, resetWalletConnectStorage, useWalletConnect } from '../lib/walletconnect';
import { getBalance, getStatus, type BalanceResponse, type ChainStatus } from '../lib/api';
import { useLanguage } from './LanguageContext';
import { useAbfrageImVordergrund } from '../hooks/use-abfrage';

type WalletMode = 'none' | 'local' | 'walletconnect';
/**
 * 'reconnect': Nur eine neue Verbindung hilft (NeuVerbinden, lib/signer.ts).
 * 'missing': ebenso, und vorher muss das Netz in die Wallet (netzFehlt).
 */
export type NetworkStatus = 'idle' | 'pending' | 'ready' | 'error' | 'reconnect' | 'missing';

/**
 * So lange wartet die App hoechstens auf das Trennen, bevor sie wieder bedienbar
 * ist. Das Trennen selbst laeuft weiter; WalletConnect begrenzt es (60 s).
 */
export const TRENNEN_FRIST_MS = 10_000;
/** Pause zwischen dem Schliessen des eigenen Fensters und dem Oeffnen von AppKits: Zwei Fenster zugleich zeigt das Telefon nicht verlaesslich. */
const FENSTER_PAUSE_MS = 600;

interface WCState {
  /** Oeffnet die Auswahl der Wallets. */
  open: () => void;
  close: () => void;
  disconnect: () => void;
  address: string | undefined;
  isConnected: boolean;
  signer: AequitasSigner | null;
  ensureNetwork: () => Promise<void>;
  /** Der Mensch beginnt neu: ensureNetwork prueft wieder jede Wallet. */
  vonVorn: () => void;
  /** Traegt die Verbindung das Netz inzwischen? Fragt die Wallet nicht. */
  netzNutzbar: () => Promise<boolean>;
  topic?: string;
}

interface WalletContextValue {
  mode: WalletMode;
  address: string | null;
  signer: AequitasSigner | null;
  balance: BalanceResponse | null;
  status: ChainStatus | null;
  hydrating: boolean;
  /** Die gespeicherte Wallet liess sich beim Start nicht lesen (app/_layout.tsx). */
  ladeFehler: boolean;
  nochmalLaden: () => void;
  walletConnectAvailable: boolean;
  networkStatus: NetworkStatus;
  networkError: string | null;
  /** Liegt eine Wallet in der App (auch neben einer verbundenen)? */
  walletInApp: boolean;
  /** Ihre Adresse, auch solange eine andere verbunden ist. */
  adresseInApp: string | null;
  /** Steht eine Verbindung zu einer anderen App (auch wenn schon die Wallet der App gilt)? */
  verbindungSteht: boolean;
  createLocalWallet: (mnemonic: string) => Promise<{ address: string; mnemonic?: string }>;
  importLocalWallet: (secret: string) => Promise<void>;
  /**
   * Holt die verbundene Wallet in die App und trennt danach die Verbindung.
   * gezeigt ist die Adresse, die die Person dabei gesehen hat; ist inzwischen
   * ein anderes Konto verbunden, wirft es vor jedem Schreiben. Gibt die Nummer
   * des Kontos der Phrase zurueck (0 = das erste).
   */
  verbundeneHolen: (secret: string, gezeigt: string) => Promise<number>;
  openWalletConnect: () => Promise<void>;
  disconnectWallet: () => Promise<void>;
  /** Trennt nur die Verbindung zur anderen App; eine Wallet in der App bleibt immer. Wirft, wenn sie danach noch steht. */
  verbindungTrennen: () => Promise<void>;
  refreshBalance: () => Promise<void>;
  retryNetworkSetup: () => void;
  /** Trennt die Wallet und oeffnet die Auswahl der Wallets neu. */
  reconnectWallet: () => Promise<void>;
}

const WalletContext = createContext<WalletContextValue | null>(null);

function WalletConnectBridge({ onChange }: { onChange: (s: WCState) => void }) {
  const wc = useWalletConnect();
  // Signer und Netzeinrichtung lesen die Sitzung selbst live (Refs in
  // useWalletConnect); neu weitergeben nur, wenn sich Konto, Verbindung oder
  // Sitzung aendern.
  useEffect(() => {
    onChange(wc);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wc.address, wc.isConnected, wc.topic]);
  return null;
}

export function WalletProvider({ children }: { children: React.ReactNode }) {
  const { t } = useLanguage();
  const [mode, setMode] = useState<WalletMode>('none');
  const [localAddress, setLocalAddress] = useState<string | null>(null);
  const [wcState, setWcState] = useState<WCState | null>(null);
  const [balance, setBalance] = useState<BalanceResponse | null>(null);
  const [status, setStatus] = useState<ChainStatus | null>(null);
  const [hydrating, setHydrating] = useState(true);
  const [networkStatus, setNetworkStatus] = useState<NetworkStatus>('idle');
  const [networkError, setNetworkError] = useState<string | null>(null);
  const wcStateRef = useRef(wcState);
  wcStateRef.current = wcState;

  const [ladeFehler, setLadeFehler] = useState(false);
  const laden = useCallback(async () => {
    try {
      const stored = await localWallet.getStoredAddress();
      if (stored) {
        setLocalAddress(stored);
        setMode('local');
      }
      setLadeFehler(false);
    } catch (err) {
      // Lesefehler oder ein Eintrag, der keine Adresse ist: nicht zur
      // Einrichtung, denn dort koennte eine neue Wallet den vorhandenen
      // Schluessel ersetzen (persistWallet prueft das zusaetzlich).
      // app/_layout.tsx zeigt stattdessen eine Meldung mit "erneut
      // versuchen" (nochmalLaden). hydrating endet in jedem Fall, sonst
      // zeigte Navigation() nie etwas. Das Log nennt nur die Art des Fehlers,
      // nie seinen Text: Ein Lesefehler des sicheren Speichers kann auf
      // Android den Namen des Eintrags nennen, und den Eintrag selbst nennt
      // es auch nicht.
      console.error(
        err instanceof Error && err.message === localWallet.ADRESSE_UNLESBAR
          ? 'getStoredAddress failed: Eintrag ist keine Adresse'
          : 'getStoredAddress failed: Lesefehler des sicheren Speichers',
      );
      setLadeFehler(true);
    } finally {
      setHydrating(false);
    }
  }, []);
  useEffect(() => {
    laden();
  }, [laden]);
  const nochmalLaden = useCallback(() => {
    setHydrating(true);
    laden();
  }, [laden]);

  // Guards against a stale runNetworkSetup call's result landing after a
  // newer one already did — see the AppState effect below, which can start a
  // fresh attempt while an old one (from before the app backgrounded) is
  // still technically in flight.
  const setupGenRef = useRef(0);
  // Laeuft gerade eine Einrichtung? (Vorfall 01.10.2026: jede Rueckkehr aus
  // MetaMask startete eine NEUE, waehrend die alte noch auf die Wallet
  // wartete -- die Anfragen stapelten sich, MetaMask meldete "previous
  // request is still active" und lehnte alles ab.)
  const setupLaeuftRef = useRef(false);

  const runNetworkSetup = useCallback(async (wc: WCState) => {
    const gen = ++setupGenRef.current;
    // AppKit's own connect modal may still be open (e.g. showing its broken
    // "network not supported" loop — see aequitasNetzEinrichten, lib/signer.ts) —
    // close it so our own overlay is the one clear thing the user sees,
    // instead of two competing screens stacked on top of each other.
    //
    // FIX (race condition, real-device report: AppKit's broken "Select
    // network" screen — the exact one aequitasNetzEinrichten exists to bypass
    // — was still reachable/tappable after connecting): close() used to
    // only fire from a SEPARATE effect that waited for `mode` to become
    // 'walletconnect' first, which only happened after THIS effect's own
    // trigger effect had already run and scheduled a state update — an
    // extra render cycle during which AppKit's modal, already mid-
    // transition into its own network-selector sub-screen, was still the
    // only interactive thing on screen. Calling close() directly from the
    // same effect that detects the connection (see the trigger effect
    // below, which now calls this immediately) removes that gap. A second,
    // delayed close() call covers the case where AppKit was still
    // animating into that sub-screen at the moment of the first call.
    try {
      wc.close();
    } catch {
      // best-effort — not fatal if AppKit's modal wasn't open or close() no-ops
    }
    setTimeout(() => {
      try {
        wc.close();
      } catch {
        // best-effort, see above
      }
    }, 400);
    setNetworkStatus('pending');
    setNetworkError(null);
    setupLaeuftRef.current = true;
    try {
      // Jeder Schritt hat seine eigene Zeitgrenze (aequitasNetzEinrichten:
      // je Anfrage 90 s, je Freigabe 15 s); dies ist nur das Sicherheitsnetz
      // darueber. Frueher 60 s -- kuerzer als eine einzige Wallet-Anfrage,
      // wer in MetaMask laenger brauchte, bekam einen Fehler.
      await withTimeout(wc.ensureNetwork(), 240_000, t('trade.signTimeout'));
      if (gen !== setupGenRef.current) return;
      setNetworkStatus('ready');
    } catch (e: any) {
      if (gen !== setupGenRef.current) return;
      if (e instanceof NeuVerbinden) {
        setNetworkError(e.grund || null);
        setNetworkStatus(e.netzFehlt ? 'missing' : 'reconnect');
        return;
      }
      setNetworkStatus('error');
      setNetworkError(fehlerMeldung(e, WALLET_MELDUNG_MAX) || t('identity.logUnknownError'));
    } finally {
      if (gen === setupGenRef.current) setupLaeuftRef.current = false;
    }
  }, [t]);

  // WalletConnect taking over (or dropping) supersedes/clears local mode
  // display, AND — combined into the same effect, not a separate one keyed
  // off `mode` — immediately drives the switch/add-chain flow ourselves the
  // moment a session connects (see runNetworkSetup's comment for why this
  // used to be split across two effects and what race that caused). A
  // fresh WalletConnect connection may land on a wallet that has never
  // added the Aequitas chain; AppKit's built-in "switch network" screen can
  // never fix that on its own (see aequitasNetzEinrichten, lib/signer.ts), so
  // waiting for the user to hit it means watching it fail.
  //
  // Eine Verbindung, von der verbundeneHolen auf die Wallet der App umgestellt
  // hat, stellt nicht mehr zurueck: Scheitert ihr Trennen, steht sie noch und
  // meldet etwa einen Wechsel des Kontos in der anderen App. Sie bleibt an ihrem
  // Topic erkannt. Ist auf einer Seite keines bekannt, gilt sie als dieselbe,
  // solange dazwischen keine Verbindung geendet hat (steht).
  const verlassenRef = useRef<{ topic?: string; steht: boolean } | null>(null);
  useEffect(() => {
    if (wcState?.isConnected && wcState.address) {
      const alt = verlassenRef.current;
      if (alt && (alt.topic && wcState.topic ? alt.topic === wcState.topic : alt.steht)) return;
      setMode('walletconnect');
      runNetworkSetup(wcState);
    } else {
      if (verlassenRef.current) verlassenRef.current.steht = false;
      setNetworkStatus('idle');
      setNetworkError(null);
      if (mode === 'walletconnect') {
        // Liegt neben der Verbindung eine Wallet in der App, gilt wieder sie. Mit
        // 'none' zeigte die Seite ihre Adresse, aber ohne Signer: Senden, Tauschen
        // und Registrieren taeten dann nichts.
        setMode(localAddress ? 'local' : 'none');
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wcState?.isConnected, wcState?.address, wcState?.topic]);

  const retryNetworkSetup = useCallback(() => {
    if (wcState) runNetworkSetup(wcState);
  }, [wcState, runNetworkSetup]);

  // Real-device report: network setup reliably times out on the FIRST
  // attempt (which spans the app backgrounding for the user to approve in
  // MetaMask and foregrounding again), then reliably succeeds the moment the
  // user notices the error and manually taps retry. See withTimeout's own
  // comment in lib/signer.ts: the WalletConnect relay socket doesn't
  // recover on its own across that background/foreground transition, so the
  // original request can hang until its timeout fires regardless of how
  // long that timeout is — a fresh request issued after foregrounding is
  // what actually succeeds, not a longer wait. Firing that same retry
  // automatically the moment the app comes back to the foreground removes
  // the need for the user to notice the error and tap the button themselves.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      // Nur nach einem Fehler neu anstossen -- nie, solange eine Anfrage
      // noch bei der Wallet liegt (siehe setupLaeuftRef).
      if (state !== 'active' || !wcState || setupLaeuftRef.current) return;
      if (networkStatus === 'error') runNetworkSetup(wcState);
      // Bittet die App um eine neue Verbindung, fragt sie die Wallet nicht
      // noch einmal. Ist die Freigabe nur verspaetet gekommen, geht es weiter.
      if (networkStatus === 'reconnect') {
        const gen = setupGenRef.current;
        wcState.netzNutzbar().then((ja) => {
          if (!ja || gen !== setupGenRef.current || wcStateRef.current !== wcState || trennenRef.current) return;
          setNetworkError(null);
          setNetworkStatus('ready');
        }, () => {});
      }
    });
    return () => sub.remove();
  }, [wcState, networkStatus, runNetworkSetup]);

  const address = mode === 'walletconnect' ? wcState?.address ?? null : localAddress;

  const signer: AequitasSigner | null = useMemo(() => {
    if (mode === 'walletconnect') {
      if (!wcState?.signer) return null;
      // Nur fuer die Verbindung, zu der dieser Signer gehoert: Eine alte
      // Unterschrift kann spaet scheitern, wenn laengst eine neue steht.
      return mitMeldungNeuVerbinden(wcState.signer, (e) => {
        if (wcStateRef.current !== wcState) return;
        setNetworkError(e.grund || null);
        setNetworkStatus(e.netzFehlt ? 'missing' : 'reconnect');
      });
    }
    if (mode === 'local' && localAddress) return localWalletSigner(localAddress);
    return null;
  }, [mode, localAddress, wcState]);

  // true/false fuer den Takt (lib/abfrageTakt.ts): ein Fehlschlag verlaengert
  // die Pause bis zur naechsten Abfrage.
  // Eine spaete Antwort fuer eine fruehere Adresse (Wechsel, Trennen) darf
  // den Stand der aktuellen nicht ueberschreiben.
  const adresseRef = useRef(address);
  adresseRef.current = address;
  const balanceLaden = useCallback(async () => {
    if (!address) return true;
    try {
      const [b, s] = await Promise.all([getBalance(address), getStatus()]);
      if (adresseRef.current !== address) return true;
      setBalance(b);
      setStatus(s);
      return true;
    } catch {
      return false;
    }
  }, [address]);

  const refreshBalance = useCallback(async () => {
    await balanceLaden();
  }, [balanceLaden]);

  useEffect(() => {
    if (!address) setBalance(null);
  }, [address]);

  // Alle 10 s, nur im Vordergrund; nach Fehlschlaegen laengere Pausen.
  useAbfrageImVordergrund(address ? balanceLaden : null, 10_000);

  const createLocalWallet = useCallback(async (mnemonic: string) => {
    const info = await localWallet.persistMnemonic(mnemonic);
    // Wartet hoechstens TRESOR_FRIST_MS; ohne Tresor erscheint die Wallet trotzdem.
    await tresorGleichEinrichten(mnemonic, info.address);
    setLocalAddress(info.address);
    setMode('local');
    return info;
  }, []);

  const importLocalWallet = useCallback(async (secret: string) => {
    const info = await localWallet.importWallet(secret);
    await tresorGleichEinrichten(secret, info.address);
    setLocalAddress(info.address);
    setMode('local');
  }, []);

  // Es laeuft hoechstens ein Trennen. Ist das Netz weg, haengt es bis zu 60 s,
  // und an seinem Ende raeumt nicht nur diese App auf: AppKit entfernt dann die
  // Verbindung, die es gerade fuehrt, auch wenn es laengst eine neue ist. Darum
  // wartet jeder weitere Aufruf auf das laufende Trennen, und bis zu dessen
  // Ende oeffnet die App keine neue Verbindung (reconnectWallet,
  // openWalletConnect).
  const trennenRef = useRef<Promise<void> | null>(null);
  const wcTrennen = useCallback((): Promise<void> => {
    if (trennenRef.current) return trennenRef.current;
    const lauf = (async () => {
      // Best-effort tell the wallet/relay first, then always remove the
      // WalletConnect and AppKit keys from AsyncStorage (the app's own
      // "aequitas." keys stay) — see resetWalletConnectStorage's own
      // comment for why the SDK's disconnect() alone isn't reliable enough
      // to guarantee a clean slate for the next connection.
      try {
        await wcStateRef.current?.disconnect();
      } catch {
        // the key removal below still runs even if the SDK-side disconnect itself failed
      }
      await resetWalletConnectStorage();
    })().finally(() => { trennenRef.current = null; });
    trennenRef.current = lauf;
    return lauf;
  }, []);

  // Wirft, wenn die Verbindung nach TRENNEN_FRIST_MS noch steht. Ohne Netz
  // scheitert das Trennen sofort, AppKit meldet das nicht und behaelt die
  // Verbindung.
  const verbindungTrennen = useCallback(async () => {
    await withTimeout(wcTrennen(), TRENNEN_FRIST_MS, t('common.failedTryAgain'));
    // Das Ende der Verbindung kommt erst mit dem naechsten Zeichnen hier an.
    for (let i = 0; i < 10 && wcStateRef.current?.isConnected; i++) await new Promise((r) => setTimeout(r, 50));
    if (wcStateRef.current?.isConnected) throw new Error(t('common.failedTryAgain'));
  }, [wcTrennen, t]);

  // Zaehlt, wie oft die Wallet der App entfernt wurde; verbundeneHolen erkennt
  // daran, dass es waehrend des Tresors geschah.
  const entferntRef = useRef(0);

  // Steht die Verbindung nach dem Trennen noch, bleibt die Ansicht: Der
  // Startbildschirm waere falsch, denn "Verbinden" zeigte dort das alte Konto
  // statt der Auswahl. Die Ansicht wechselt immer der Effekt, der das Ende der
  // Verbindung sieht, auch wenn es spaeter kommt; hier noch einmal zu wechseln,
  // traefe womoeglich eine inzwischen angelegte Wallet.
  const disconnectWallet = useCallback(async () => {
    if (mode === 'walletconnect') {
      try {
        await verbindungTrennen();
      } catch (e) {
        if (wcStateRef.current?.isConnected) setNetworkError(t('common.failedTryAgain'));
        throw e;
      }
    } else if (mode === 'local') {
      // Erst den Tresor auf dem Geraet (tresorVergessen: gemerkte Adresse, Seed,
      // sein Merker, Spur in der eigenen Ablage), dann die Wallet. Scheitert ein Loeschen, wirft
      // disconnectWallet, und die Wallet bleibt angezeigt; ein neuer Versuch
      // loescht den Rest.
      await tresorVergessen(localAddress);
      await localWallet.deleteWallet();
      // Noch einmal: Was ein Einrichten geschrieben hat, das waehrend des
      // Loeschens begann, bleibt so nicht liegen.
      await tresorVergessen(localAddress);
      entferntRef.current++;
      setLocalAddress(null);
      setMode('none');
      setBalance(null);
    }
  }, [mode, verbindungTrennen, localAddress, t]);

  // Erst ablegen, dann trennen: Scheitert das Ablegen (fremde Eingabe, abgebrochene
  // Biometrie), bleibt alles, wie es war. Ab dem Ablegen kennt die App die Adresse;
  // endet die Verbindung von selbst, waehrend der Tresor entsteht, gilt sofort die
  // Wallet der App. Scheitert nur das Trennen, gilt sie ebenso (verlassenRef), und
  // app/wallet-holen.tsx bietet es noch einmal an, auch nach einem Neustart, falls
  // sich die Verbindung dann wieder meldet.
  const verbundeneHolen = useCallback(async (secret: string, gezeigt: string) => {
    const wc = mode === 'walletconnect' ? wcStateRef.current : null;
    if (wc?.address?.toLowerCase() !== gezeigt.toLowerCase()) throw new Error(t('common.failedTryAgain'));
    const { address: adresse, konto } = await localWallet.verbundeneImportieren(secret, gezeigt);
    // Schon vor dem Tresor: Endet die Verbindung, waehrend er entsteht, nimmt der
    // Effekt oben "steht" zurueck.
    verlassenRef.current = { topic: wc?.topic, steht: !!wcStateRef.current?.isConnected };
    setLocalAddress(adresse);
    const entfernt = entferntRef.current;
    // Den Tresor gibt es nur zum ersten Konto: Zu einem weiteren fuehrt die Phrase hier nicht.
    if (konto === 0) await tresorGleichEinrichten(secret, adresse);
    // Inzwischen entfernt: Es gibt nichts mehr, worauf umzustellen waere, und eine
    // neue Verbindung bleibt stehen.
    if (entferntRef.current !== entfernt) throw new Error(t('common.failedTryAgain'));
    // Entstand inzwischen eine neue Verbindung, verlaesst die App auch sie.
    if (wcStateRef.current?.isConnected) verlassenRef.current = { topic: wcStateRef.current.topic, steht: true };
    // Eine Einrichtung des Netzes, die noch auf die andere App wartet, gilt nicht mehr.
    setupGenRef.current++;
    setupLaeuftRef.current = false;
    setNetworkStatus('idle');
    setNetworkError(null);
    setMode('local');
    await verbindungTrennen().catch(() => {});
    return konto;
  }, [mode, verbindungTrennen, t]);

  const openWalletConnect = useCallback(async () => {
    // Real-device report: repeated connection attempts fail with
    // MetaMask's own "Connection declined... can be declined if a
    // previous request is still active" -- exactly the wedged-session
    // symptom resetWalletConnectStorage's own comment documents (a stuck
    // unresolved request in the persisted wc@2:* keys that the SDK's own
    // disconnect() doesn't reliably clear). This button is only ever
    // reachable from onboarding, i.e. only when there's no active
    // connection to protect -- so removing the WalletConnect and AppKit
    // keys every time right before opening (the app's own "aequitas."
    // keys stay) removes any chance of stale state from an earlier
    // attempt blocking this one, instead of leaving the user to
    // rediscover "just retry a few times" on their own each time.
    //
    // One exception: a connection left behind by verbundeneHolen whose
    // disconnect failed is still there after the wallet in the app was
    // removed. It has to end first; the effect above ignores it.
    if (wcStateRef.current?.isConnected) await verbindungTrennen();
    if (trennenRef.current) await withTimeout(trennenRef.current, TRENNEN_FRIST_MS, t('common.failedTryAgain'));
    await resetWalletConnectStorage();
    wcState?.vonVorn();
    wcState?.open();
  }, [wcState, verbindungTrennen, t]);

  // Eine neue Verbindung statt eines weiteren Versuchs ueber die alte: Kennt
  // die Wallet das Aequitas-Netz schon, gibt sie es beim Verbinden mit dem
  // Konto zusammen frei. Steht die alte Verbindung nach dem Trennen noch, bleibt
  // es bei der Meldung (disconnectWallet), und der Mensch kann es noch einmal
  // versuchen.
  const neuVerbindenLaeuftRef = useRef(false);
  const reconnectWallet = useCallback(async () => {
    if (neuVerbindenLaeuftRef.current) return;
    neuVerbindenLaeuftRef.current = true;
    try {
      await disconnectWallet();
      await new Promise((r) => setTimeout(r, FENSTER_PAUSE_MS));
      wcStateRef.current?.open();
    } catch {
      // Ist die alte Verbindung weg, steht der Startbildschirm da und mit ihm
      // der Knopf zum Verbinden; sonst bleibt das Fenster mit der Meldung
      // (disconnectWallet).
    } finally {
      neuVerbindenLaeuftRef.current = false;
    }
  }, [disconnectWallet]);

  const value: WalletContextValue = {
    mode,
    address,
    signer,
    balance,
    status,
    hydrating,
    ladeFehler,
    nochmalLaden,
    walletConnectAvailable: appKit != null,
    networkStatus,
    networkError,
    walletInApp: localAddress !== null,
    adresseInApp: localAddress,
    verbindungSteht: !!wcState?.isConnected,
    createLocalWallet,
    importLocalWallet,
    verbundeneHolen,
    openWalletConnect,
    disconnectWallet,
    verbindungTrennen,
    refreshBalance,
    retryNetworkSetup,
    reconnectWallet,
  };

  return (
    <WalletContext.Provider value={value}>
      {children}
      {appKit && <WalletConnectBridge onChange={setWcState} />}
    </WalletContext.Provider>
  );
}

export function useWallet(): WalletContextValue {
  const ctx = useContext(WalletContext);
  if (!ctx) throw new Error('useWallet must be used within a WalletProvider');
  return ctx;
}

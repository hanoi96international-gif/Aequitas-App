import { useEffect, useRef, useState } from 'react';
import { AppState, Linking } from 'react-native';
import { CHAIN_ID_ALT, CHAIN_ID_NEU, NATIVE_CURRENCY, RPC_URL, WALLETCONNECT_PROJECT_ID, WEBAPP } from './config';
import { AEQUITAS_CAIPS, chainCaip, chainIdHex, istAequitasCaip, kettenAngabenFuer } from './kette';
import { signierChainId } from './ketteLive';
import { walletConnectAufbauBeginnt } from './globalErrorHandler';
import { EIGENER_PRAEFIX, eigeneAblage, istEigenerSchluessel } from './eigeneAblage';
import {
  NetzNichtAngelegt,
  NeuVerbinden,
  WALLET_ANTWORTET_NICHT,
  adresseDerSitzung,
  adresseEinheitlich,
  aequitasNetzEinrichten,
  istAbgelehnt,
  istRechtKaputt,
  istUnbekannteKette,
  kettenDerSitzung,
  mitMeldungNeuVerbinden,
  walletAufAequitasSchalten,
  walletConnectSigner,
  warteBis,
  withTimeout,
  type AequitasSigner,
} from './signer';
import type { AppKitNetwork, Storage } from '@reown/appkit-react-native';

type WcRequest = (args: { method: string; params: unknown[] }, chainId?: string) => Promise<any>;


// Beide Chain-IDs des Netzes (Wechsel 1926 -> 19260930, lib/kette.ts) sind
// AppKit bekannt, damit die Sitzung jede von ihnen fuehren kann. Welche
// gilt, entscheidet vor jeder kettengebundenen Anfrage die ID, die der
// Knoten live meldet (signer.ts) -- AppKits aktive Kette nie.
function aequitasNetz(id: number): AppKitNetwork {
  return {
    id,
    name: 'Aequitas Chain',
    nativeCurrency: NATIVE_CURRENCY,
    rpcUrls: { default: { http: [RPC_URL] } },
    blockExplorers: { default: { name: 'Aequitas Explorer', url: WEBAPP } },
    chainNamespace: 'eip155',
    caipNetworkId: `eip155:${id}`,
  };
}
// Vor dem Stichtag die alte ID. Nach dem Stichtag (und ohne die alte in den
// Wallets) kann ein spaeteres Release defaultNetwork auf die neue setzen und
// die alte streichen; bis dahin bleibt die Adresse auch ohne AppKits aktive
// Kette lesbar (adresseDerSitzung).
export const aequitasNetwork: AppKitNetwork = aequitasNetz(CHAIN_ID_ALT);
export const aequitasNetworkNeu: AppKitNetwork = aequitasNetz(CHAIN_ID_NEU);

/**
 * Root cause of the "Invalid chainId" error thrown INSTANTLY (no relay/wallet
 * round trip at all -- confirmed via on-device logcat, `{ context: 'client'
 * }, 'Invalid chainId'` fires ~200ms after the deep-link into MetaMask, far
 * too fast to be a real response) on every single WalletConnect request this
 * app sends, including the very first wallet_addEthereumChain call of a fresh
 * connection: confirmed by reading `@walletconnect/sign-client`'s own source
 * (isValidRequest -> isValidNamespacesChainId) that EVERY outgoing request is
 * validated CLIENT-SIDE against the chains already present in the session's
 * approved namespaces, before it's ever sent to the wallet -- regardless of
 * method, so this applies to wallet_addEthereumChain/wallet_switchEthereumChain
 * exactly like any other call. AppKit's own EthersAdapter.switchNetwork (see
 * the installed SDK's src/adapter.ts) passes this same chainId as request()'s
 * second argument, scoped to whichever network is being switched TO -- which
 * only works because AppKit's typical usage lists several wallet-recognized
 * chains in `networks`, all of which got negotiated into the session up
 * front. This app's `networks` used to list ONLY Aequitas Chain, a chain no
 * wallet has ever heard of -- so the session could never negotiate ANY chain
 * our own raw requests could validly be routed through, dooming literally
 * every request (add-chain included) before it left the device. Ethereum
 * mainnet is added below purely as that missing, universally-wallet-known
 * routing anchor; the app has no mainnet functionality and never surfaces it
 * as something to use.
 */
const anchorNetwork: AppKitNetwork = {
  id: 1,
  name: 'Ethereum',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: ['https://cloudflare-eth.com'] } },
  chainNamespace: 'eip155',
  caipNetworkId: 'eip155:1',
};

/**
 * Null when no WalletConnect project ID is configured, OR when ANYTHING in
 * this chain fails — including, as of this fix, the package imports
 * themselves.
 *
 * FIX (real-device crash, production builds only: "TypeError: Cannot read
 * property 'ErrorBoundary' of undefined" inside expo-router's
 * ContextNavigator/getQualifiedRouteComponent): every @reown/@walletconnect
 * package used to be imported with static top-level `import` statements —
 * in THIS file, but also effectively in app/_layout.tsx, since Metro
 * evaluates a module's imports before its own body runs. app/_layout.tsx is
 * the ROOT route expo-router loads first, before any error boundary exists
 * to catch a failure (the three fixes below it — createAppKit's own
 * try/catch, globalErrorHandler.ts's unhandled-rejection guard, and
 * WalletConnectErrorBoundary — each cover a DIFFERENT failure mode of this
 * same SDK, but all three only guard code that runs AFTER these imports
 * already succeeded). If any of these comparatively young, native-heavy
 * SDKs throws during its own top-level module evaluation in a production
 * Hermes bundle, that throw has no error boundary to land in — Metro's
 * require() for app/_layout.tsx itself comes back unusable, and
 * expo-router's root-route loader crashes the entire app on launch with no
 * usable error message. require()'ing everything lazily here, inside the
 * SAME try/catch that already guarded createAppKit()'s own call, closes the
 * one remaining gap: a failure anywhere in this chain — import or call —
 * now degrades to local-wallet-only instead of an unrecoverable crash.
 */
export const appKit = (() => {
  if (!WALLETCONNECT_PROJECT_ID) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- bewusst spaet geladen (siehe Kommentar ueber appKit)
    require('@walletconnect/react-native-compat');
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- bewusst spaet geladen (siehe Kommentar ueber appKit)
    const AsyncStorage = require('@react-native-async-storage/async-storage').default;
    const { createAppKit, EthersAdapter } = getAppKitModules();

    const asyncStorageAdapter: Storage = {
      getKeys: async () => [...(await AsyncStorage.getAllKeys())],
      getEntries: async () => {
        const keys = await AsyncStorage.getAllKeys();
        const pairs = await AsyncStorage.multiGet(keys);
        return pairs.map(([k, v]: [string, string | null]) => [k, v ? JSON.parse(v) : undefined]);
      },
      getItem: async (key: string) => {
        const v = await AsyncStorage.getItem(key);
        return v ? JSON.parse(v) : undefined;
      },
      setItem: async (key: string, value: unknown) => {
        await AsyncStorage.setItem(key, JSON.stringify(value));
      },
      removeItem: async (key: string) => {
        await AsyncStorage.removeItem(key);
      },
    };

    // Nur jetzt darf globalErrorHandler.ts den bekannten Startfehler abfangen.
    walletConnectAufbauBeginnt();
    return createAppKit({
      projectId: WALLETCONNECT_PROJECT_ID,
      networks: [aequitasNetwork, aequitasNetworkNeu, anchorNetwork],
      defaultNetwork: aequitasNetwork,
      adapters: [new EthersAdapter()],
      storage: asyncStorageAdapter,
      metadata: {
        name: 'Aequitas',
        description: 'Aequitas — Decentralized Human Currency',
        url: WEBAPP,
        icons: [WEBAPP + '/favicon.png'],
        redirect: { native: 'aequitasapp://' },
      },
      // onramp ("Buy Crypto") has no fiat on-ramp behind it for AEQ -- it's
      // dead, confusing clutter in AppKit's own account menu. swaps is off
      // for the same reason (single-chain app, nothing to swap against).
      // There's no equivalent flag for the network-picker row or "Send";
      // patches/@reown+appkit-react-native+*.patch disables both (the row
      // no longer opens AppKit's switch-only network view, "Send" is gone --
      // sending goes through the app's own chain-checked screen).
      // aequitasNetzEinrichten (lib/signer.ts) does the real chain setup.
      features: { onramp: false, swaps: false },
    });
  } catch (err) {
    console.error('WalletConnect/AppKit setup failed — continuing without it', err);
    return null;
  }
})();

// Split out so both this module and _layout.tsx's <AppKit/> render can
// share one lazy require() of the (heavy, optional) SDK without either one
// risking a top-level import.
function getAppKitModules() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const appkit = require('@reown/appkit-react-native');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ethersAdapter = require('@reown/appkit-ethers-react-native');
  return { ...appkit, EthersAdapter: ethersAdapter.EthersAdapter };
}

/**
 * Loescht den Speicher von WalletConnect und AppKit: jeden Schluessel in
 * AsyncStorage, der nicht mit EIGENER_PRAEFIX ("aequitas.") beginnt
 * (istEigenerSchluessel). Die App legt dort auch eigene Daten ab, vor allem
 * das Quantengeld (der verschluesselte Zustand der Inhaberin, die Ablage der
 * Praeparatorin); die bleiben. Sie schreibt sie nur ueber eigeneAblage()
 * (lib/eigeneAblage.ts), und die nimmt nur Schluessel mit diesem Praefix an.
 * Die lokale Wallet liegt in expo-secure-store und ist davon nicht beruehrt.
 * Scheitert das Lesen der Schluessel, bricht es ab, statt etwas zu loeschen.
 *
 * Why this exists: a WalletConnect session that accumulates unresolved
 * requests (e.g. a `personal_sign` whose response the SDK failed to route
 * back to the caller — confirmed on-device via logcat: "emitting
 * session_request:<id> without any listeners" for BOTH old and freshly-sent
 * requests) leaves the connected wallet app permanently rejecting new
 * requests for that same session with `-32002 "already pending... please
 * wait"`. The SDK's own disconnect() doesn't reliably clear that — the
 * persisted `wc@2:*` keys keep replaying the stuck request on every app
 * boot. Removing all WalletConnect and AppKit keys + fresh pairing is the
 * only reliable way back to a working state once a session gets into this
 * wedged condition.
 */
export async function resetWalletConnectStorage(): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- bewusst spaet geladen (siehe Kommentar ueber appKit)
  const AsyncStorage = require('@react-native-async-storage/async-storage').default;
  const schluessel: readonly string[] = await AsyncStorage.getAllKeys();
  const fremd = schluessel.filter((k) => !istEigenerSchluessel(k));
  if (fremd.length > 0) await AsyncStorage.multiRemove(fremd);
}

/**
 * Was die App ueber eine Verbindung weiss und ihr in der Sitzung nicht ansieht:
 * - 'gefragt': Die Wallet wurde gebeten, das Aequitas-Netz ueber diese
 *   Verbindung anzulegen. Steht die Kette danach in der Sitzung, kam sie so
 *   hinein (bei MetaMask ohne Konto, siehe ensureNetwork).
 * - 'traegtNicht': Die Wallet hat ueber die freigegebene Kette eine
 *   Unterschrift abgewiesen, weil der Verbindung das Recht oder das Konto fehlt.
 * - 'netzFehlt': ebenso, weil die Wallet das Netz nicht kennt.
 *
 * Gemerkt wird ein einziger Eintrag, der zur Kennung der Verbindung (Topic)
 * gehoert; eine neue Verbindung hat eine neue Kennung. Er liegt auch in der
 * eigenen Ablage, damit ein Neustart der App ihn nicht vergisst. Er waehlt nur,
 * ob die App um eine neue Verbindung bittet. Laesst er sich nicht lesen oder
 * schreiben, entscheidet wie ohne ihn die Unterschrift.
 */
type VerbindungsStand = 'gefragt' | 'traegtNicht' | 'netzFehlt';
const traegtNicht = (s: VerbindungsStand | null) => s === 'traegtNicht' || s === 'netzFehlt';
export const VERBINDUNG_SCHLUESSEL = `${EIGENER_PRAEFIX}walletconnect.verbindung`;
let standHier: { topic: string; stand: VerbindungsStand | null } | null = null;

async function verbindungsStand(topic: string): Promise<VerbindungsStand | null> {
  if (standHier?.topic === topic) return standHier.stand;
  let stand: VerbindungsStand | null = null;
  try {
    const roh = await eigeneAblage().lesen(VERBINDUNG_SCHLUESSEL);
    const o = typeof roh === 'string' && roh.length <= 300 ? JSON.parse(roh) : null;
    if (o?.topic === topic && (o.stand === 'gefragt' || traegtNicht(o.stand))) stand = o.stand;
  } catch {
    // Unlesbar: wie ohne Eintrag.
  }
  // Waehrend des Lesens kann ein neuerer Stand gemerkt worden sein.
  const inzwischen = standHier as { topic: string; stand: VerbindungsStand | null } | null;
  return inzwischen?.topic === topic ? inzwischen.stand : stand;
}

async function standMerken(topic: string, stand: VerbindungsStand | null): Promise<void> {
  standHier = { topic, stand };
  try {
    if (stand) await eigeneAblage().schreiben(VERBINDUNG_SCHLUESSEL, JSON.stringify({ topic, stand }));
    else await eigeneAblage().loeschen(VERBINDUNG_SCHLUESSEL);
  } catch {
    // Dann gilt er nur bis zum Ende der App.
  }
}

/** Nur fuer Tests: vergisst, was im Arbeitsspeicher steht, wie ein Neustart der App. */
export function _verbindungsStandNeustartFuerTest(): void {
  standHier = null;
}

// Anfragen, bei denen der Mensch in der Wallet etwas bestaetigen muss.
const BRAUCHT_WALLET = new Set([
  'personal_sign',
  'eth_signTypedData_v4',
  'eth_sendTransaction',
  'wallet_addEthereumChain',
  'wallet_switchEthereumChain',
]);

/**
 * Link, mit dem sich die Wallet oeffnen laesst -- aus der Sitzung
 * (peer.metadata.redirect.native, bei MetaMask "metamask://"). Nur ein
 * eigenes App-Schema, nie http(s) (das waere eine Webseite, kein Sprung in
 * die Wallet). null, wenn nichts Brauchbares da ist.
 */
export function walletLink(sitzung: any): string | null {
  const n = sitzung?.peer?.metadata?.redirect?.native;
  if (typeof n !== 'string' || n.length > 200) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(n) || /^(https?|javascript|data|file|intent):/i.test(n)) return null;
  return n;
}

/**
 * Ist die verbundene Wallet MetaMask? Sie nennt sich in der Sitzung selbst so;
 * die Angabe entscheidet nur, ob die App nach dem Anlegen des Netzes gleich um
 * eine neue Verbindung bittet (ensureNetwork), nie ueber eine Pruefung.
 */
export function istMetaMask(sitzung: any): boolean {
  const m = sitzung?.peer?.metadata;
  return /^metamask\b/i.test(typeof m?.name === 'string' ? m.name : '') || walletLink(sitzung)?.toLowerCase().startsWith('metamask://') === true;
}

/** Woran die App nach dem Neuverbinden erkennt, dass es wieder dieselbe Wallet ist: ihre eigenen Angaben in der Sitzung. */
export function walletKennung(sitzung: any): string {
  const m = sitzung?.peer?.metadata;
  return JSON.stringify([m?.name, m?.url, m?.redirect?.native].map((x) => (typeof x === 'string' ? x.slice(0, 200) : null)));
}

async function walletOeffnenFallsNoetig(sitzung: any): Promise<void> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- bewusst spaet geladen (siehe Kommentar ueber appKit)
    const AsyncStorage = require('@react-native-async-storage/async-storage').default;
    if (await AsyncStorage.getItem('WALLETCONNECT_DEEPLINK_CHOICE')) return; // der SignClient oeffnet selbst
    const link = walletLink(sitzung);
    if (link) await Linking.openURL(link);
  } catch {
    // Nichts zu tun: dann bleibt es beim Oeffnen von Hand.
  }
}

export function useWalletConnect() {
  // Only ever rendered from WalletConnectBridge, itself only mounted when
  // appKit is truthy (see WalletContext.tsx) — by that point this require()
  // has already succeeded once (appKit's own IIFE above), so this just
  // returns the cached module, never re-runs the risky import.
  const { useAppKit, useAccount, useProvider } = getAppKitModules();
  const { open, close, disconnect } = useAppKit();
  const konto = useAccount();
  const { provider } = useProvider();

  // LIVE-Sitzung statt AppKit-Kopie.
  //
  // Vorfall 01.10.2026 (1.8.8 am Geraet, Quelltext von AppKit 2.0.5 und
  // MetaMask Mobile nachgelesen):
  // - useProvider() liefert fuer WalletConnect eine KOPIE des
  //   UniversalProvider (`{ ...provider }`, WalletConnectConnector.getProvider).
  //   Deren `session` aendert sich nie -- die Freigabe der Aequitas-Kette per
  //   session_update kam dort nie an, das Warten darauf lief immer ins Leere.
  //   Der SignClient (`client`) ist dagegen derselbe; sein Sitzungsspeicher
  //   ist live.
  // - useAccount() meldet nur das Konto auf AppKits aktiver Kette (Aequitas).
  //   Hat MetaMask das Netz noch nicht, fehlt es in der Sitzung -> keine
  //   Adresse -> die App hielt die Wallet fuer nicht verbunden und begann
  //   die Netzeinrichtung nie (AppKit-Fenster blieb auf dem Startbildschirm).
  //   Die Adresse kommt darum aus der Sitzung selbst.
  const p: any = provider;
  const client: any = p?.client ?? null;
  const topic: string | undefined = typeof p?.session?.topic === 'string' ? p.session.topic : undefined;
  const liveRef = useRef<{ client: any; topic?: string; provider: any }>({ client, topic, provider: p });
  liveRef.current = { client, topic, provider: p };
  // Kette, die die Wallet zuletzt als aktiv gemeldet hat (chainChanged).
  const walletKetteRef = useRef<string | null>(null);

  const sitzung = () => {
    const { client: c, topic: t } = liveRef.current;
    if (!c?.session?.get || !t) return undefined;
    try {
      return c.session.get(t);
    } catch {
      return undefined; // Sitzung beendet
    }
  };
  const ketten = () => kettenDerSitzung(sitzung());

  // Bei jeder Aenderung der Sitzung neu zeichnen (Freigabe, Kontowechsel,
  // Trennen) und die aktive Kette der Wallet mitschreiben.
  const [, setStand] = useState(0);
  useEffect(() => {
    if (!client?.on) return;
    const neu = () => setStand((n) => (n + 1) % 1_000_000);
    const ereignis = (e: any) => {
      if (e?.topic !== liveRef.current.topic) return;
      const name = e?.params?.event?.name;
      const kette = e?.params?.chainId;
      if (name === 'chainChanged' && typeof kette === 'string' && /^eip155:[0-9]{1,12}$/.test(kette)) {
        walletKetteRef.current = kette;
      }
      neu();
    };
    client.on('session_update', neu);
    client.on('session_delete', neu);
    // Laeuft die Sitzung ab (nach etwa sieben Tagen), kommt nur dieses Ereignis.
    client.on('session_expire', neu);
    client.on('session_event', ereignis);
    return () => {
      client.off?.('session_update', neu);
      client.off?.('session_delete', neu);
      client.off?.('session_expire', neu);
      client.off?.('session_event', ereignis);
    };
  }, [client]);

  // AppKit kann ein Konto weiter melden, dessen Verbindung beendet ist:
  // Scheitert ein Trennen (kein Netz), hat es seine Listener schon entfernt
  // (ConnectionsController.disconnect) und erfaehrt ein spaeteres Ende von der
  // Wallet aus nicht mehr. Jedes weitere Trennen kehrt dann ohne Wirkung
  // zurueck, bis eine neue Verbindung den alten Eintrag ersetzt oder die App
  // neu startet. Vom Ablauf einer Sitzung erfaehrt es nie. Darum entscheidet der SignClient: Fuehrt
  // er die Sitzung nicht mehr, ist die Wallet getrennt. Ohne Provider ebenso --
  // ueber eine solche Verbindung geht keine Anfrage mehr.
  const beendet = !provider || (!!topic && !!client?.session?.get && !sitzung());
  const sitzungsAdresse = adresseDerSitzung(sitzung());
  const address: string | undefined = adresseEinheitlich(konto.address) || sitzungsAdresse || undefined;
  const isConnected = !beendet && !!address && (!!konto.isConnected || !!sitzungsAdresse);

  // Anfrage an die Wallet ueber den SignClient: genau diese Kette als
  // Leitweg, keine Sonderbehandlung durch den UniversalProvider (der
  // beantwortet wallet_switchEthereumChain/eth_chainId sonst selbst). Der
  // SignClient prueft Kette und Methode gegen die Sitzung und oeffnet die
  // Wallet-App (Deep Link).
  const senden = (method: string, params: unknown[], weg: string) => {
    const { client: c, topic: t, provider: prov } = liveRef.current;
    if (c?.request && t) {
      const antwort = c.request({ topic: t, chainId: weg, request: { method, params } });
      // Der SignClient oeffnet die Wallet nur, wenn AppKit beim Verbinden
      // eine Wallet-Wahl abgelegt hat (WALLETCONNECT_DEEPLINK_CHOICE). Fehlt
      // sie -- Verbindung per QR, oder nach resetWalletConnectStorage --,
      // blieb man in der App haengen und musste MetaMask von Hand oeffnen
      // (gemeldet am 02.10.2026). Dann selbst oeffnen, ueber den Link, den
      // die Wallet in der Sitzung selbst nennt.
      if (BRAUCHT_WALLET.has(method)) walletOeffnenFallsNoetig(sitzung());
      return antwort;
    }
    if (prov?.request) return prov.request({ method, params }, weg);
    return Promise.reject(new Error('No active WalletConnect provider'));
  };
  // Ohne eigene Vorgabe: eine Aequitas-Kette, wenn freigegeben, sonst die
  // zuletzt aktive bzw. erste freigegebene Kette (personal_sign ist
  // kettenunabhaengig; kettengebundene Anfragen geben ihren Weg selbst vor).
  const standardWeg = () => {
    const alle = ketten();
    const aeq = alle.find(istAequitasCaip);
    if (aeq) return aeq;
    const w = walletKetteRef.current;
    return w && alle.includes(w) ? w : alle[0] ?? AEQUITAS_CAIPS[0];
  };
  const rawRequest: WcRequest | null = provider
    ? (args, chainId) => senden(args.method, args.params, chainId ?? standardWeg())
    : null;

  // chainId: die live gemeldete ID (signer.ts / ensureNetwork), nie fest.
  // 'gefragt' steht fest, bevor die Anfrage hinausgeht: Beendet das Telefon die
  // App, waehrend die Wallet offen ist, weiss sie es nach dem Neustart noch.
  const einrichten = async (chainId: number) => {
    const t = liveRef.current.topic;
    if (t && !ketten().includes(chainCaip(chainId)) && !traegtNicht(await verbindungsStand(t))) {
      await standMerken(t, 'gefragt');
    }
    return aequitasNetzEinrichten({
      senden,
      ketten,
      walletKette: () => walletKetteRef.current,
      kette: kettenAngabenFuer(chainId),
    });
  };

  // Wallet hat Aequitas freigegeben, steht aber auf einem anderen Netz und
  // lehnt ab (aeltere MetaMask): einmal ausdruecklich umschalten. Kennt sie das
  // Netz nicht (dort geloescht, oder nur beim Verbinden mit genannt), einmal
  // anlegen lassen; lehnt nicht der Mensch ab und geht es trotzdem nicht, muss
  // es von Hand hinein (NeuVerbinden mit netzFehlt).
  const umschalten = async (chainId: number) => {
    const ziel = chainCaip(chainId);
    const alle = ketten();
    const w = walletKetteRef.current;
    const wege = [...new Set([...(w && alle.includes(w) ? [w] : []), ziel, ...alle])].filter((k) => alle.includes(k));
    let letzter: unknown = null;
    for (const weg of wege.slice(0, 8)) {
      try {
        await withTimeout(senden('wallet_switchEthereumChain', [{ chainId: chainIdHex(chainId) }], weg), 90_000, WALLET_ANTWORTET_NICHT);
        return;
      } catch (e) {
        if (istAbgelehnt(e) || (e as any)?.message === WALLET_ANTWORTET_NICHT) throw e;
        if (istRechtKaputt(e)) throw new NeuVerbinden(e, true);
        if (istUnbekannteKette(e)) {
          try {
            return await walletAufAequitasSchalten(senden, wege, kettenAngabenFuer(chainId));
          } catch (f) {
            // Ging es nur gerade nicht, wird nichts gemerkt: Der naechste Versuch fragt wieder.
            if (istAbgelehnt(f) || (f as any)?.message === WALLET_ANTWORTET_NICHT || (f instanceof NetzNichtAngelegt && f.voruebergehend)) throw f;
            throw f instanceof NeuVerbinden ? new NeuVerbinden({ message: f.grund, code: f.code }, true) : new NeuVerbinden(e, true, true);
          }
        }
        letzter = e;
      }
    }
    if (letzter) throw letzter;
  };

  // Rueckkehr aus der Wallet: ist die Relay-Verbindung im Hintergrund
  // abgerissen, neu aufbauen -- sonst kommt die Antwort der Wallet (und ihr
  // session_update) erst mit der naechsten eigenen Anfrage an.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => {
      if (st !== 'active') return;
      const relayer = liveRef.current.client?.core?.relayer;
      if (relayer && relayer.connected === false && typeof relayer.transportOpen === 'function') {
        relayer.transportOpen().catch(() => {});
      }
    });
    return () => sub.remove();
  }, []);

  // Weist die Wallet eine Unterschrift ab, weil diese Verbindung sie nicht
  // traegt, bleibt das gemerkt. Eine alte Anfrage, die erst nach einer neuen
  // Verbindung scheitert, sagt ueber die neue nichts.
  const signer: AequitasSigner | null =
    isConnected && address && rawRequest
      ? mitMeldungNeuVerbinden(walletConnectSigner(address, rawRequest, ketten, einrichten, umschalten), (e) => {
          if (e.traegtNicht && topic && topic === liveRef.current.topic) void standMerken(topic, e.netzFehlt ? 'netzFehlt' : 'traegtNicht');
        })
      : null;

  // Beim Verbinden: Netz einrichten -- fuer die Chain-ID, die der Knoten
  // jetzt meldet (ohne bestaetigte ID: Fehler, keine Anfrage an die Wallet).
  // Ist sie in der Sitzung schon freigegeben, geht KEINE Anfrage an die
  // Wallet (kein Aufspringen von MetaMask bei jedem App-Start).
  //
  // Hat MetaMask das Netz erst ueber diese Verbindung bekommen, traegt das
  // Recht der Verbindung es ohne Konto (ab 8.18), und jede Unterschrift
  // darueber scheitert: "must provide an Ethereum address"
  // (github.com/MetaMask/metamask-mobile/issues/40127). In der Sitzung ist das
  // nicht zu sehen; die App merkt sich deshalb, dass sie gefragt hat
  // (VerbindungsStand), auch ueber einen Neustart. Darum gleich NeuVerbinden,
  // statt erst nach der Gesichtsaufnahme zu scheitern.
  //
  // Legt dieselbe Wallet das Netz auch ueber die naechste Verbindung noch einmal
  // an, hilft ein weiteres Neuverbinden nicht; dann bittet die App nicht noch
  // einmal darum, auch spaeter nicht. angelegtRef merkt sich dafuer, bei welcher
  // Wallet die letzte Bitte entstand. Eine andere Wallet, eine Wallet, die das
  // Netz beim ersten Mal nicht angelegt hat, und ein Verbinden vom
  // Startbildschirm (vonVorn) beginnen neu. Scheitert die Unterschrift trotzdem,
  // meldet der Signer NeuVerbinden selbst, und von da an gilt das fuer diese
  // Verbindung immer.
  const angelegtRef = useRef<{ topic: string; wallet: string } | null>(null);
  const vonVorn = () => { angelegtRef.current = null; };
  const ensureNetwork = async () => {
    if (!liveRef.current.provider) throw new Error('No active WalletConnect provider');
    const chainId = await signierChainId();
    const t = liveRef.current.topic;
    const stand = t ? await verbindungsStand(t) : null;
    if (traegtNicht(stand)) throw new NeuVerbinden(undefined, true, stand === 'netzFehlt');
    await einrichten(chainId);
    if (t && (await verbindungsStand(t)) === 'gefragt' && istMetaMask(sitzung())) {
      const wallet = walletKennung(sitzung());
      const vorher = angelegtRef.current;
      if (!vorher || vorher.topic === t || vorher.wallet !== wallet) {
        angelegtRef.current = { topic: t, wallet };
        throw new NeuVerbinden();
      }
      await standMerken(t, null);
    }
    vonVorn();
  };

  // Nachsehen ohne Anfrage an die Wallet: Hat sie die Kette inzwischen
  // freigegeben (die Meldung kann nach der Rueckkehr aus der Wallet einige
  // Sekunden brauchen), und spricht nichts gegen diese Verbindung?
  const netzNutzbar = async (): Promise<boolean> => {
    const t = liveRef.current.topic;
    if (!t) return false;
    const caip = chainCaip(await signierChainId());
    if (!(await warteBis(() => ketten().includes(caip), 5_000)) || t !== liveRef.current.topic) return false;
    const stand = await verbindungsStand(t);
    return !traegtNicht(stand) && !(stand === 'gefragt' && istMetaMask(sitzung()));
  };

  // Immer die Auswahl der Wallets. Ohne Vorgabe zeigte AppKit das alte Konto,
  // solange es eine beendete Verbindung noch fuehrt (siehe beendet); eine neue
  // Verbindung ersetzt sie dort.
  const auswahlOeffnen = () => open({ view: 'Connect' });

  return { open: auswahlOeffnen, close, disconnect, address, isConnected, signer, ensureNetwork, vonVorn, netzNutzbar, topic };
}

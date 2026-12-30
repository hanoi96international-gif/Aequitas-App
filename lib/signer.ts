import { ethers } from 'ethers';
import { caipAusHex, chainCaip, chainIdHex, domaeneTraegt } from './kette';
import { signierChainId } from './ketteLive';
import { WALLET_MELDUNG_MAX, fehlerMeldung } from './quantenS';
import * as wallet from './wallet';
import { SendenUnklar, istGetrennt, walletLehntAb } from './ueberweisung';

// Die Aequitas-Kette hat zwei CAIP-Kennungen: eip155:1926 bis zum Stichtag
// des Chain-ID-Wechsels, eip155:19260930 ab ihm (lib/kette.ts). Ueber welche
// eine kettengebundene Anfrage geht, entscheidet die ID, die der Knoten
// JETZT meldet (lib/ketteLive.ts) -- nie eine eingebaute Zahl.

/** Liest die Chain-ID zum Signieren (Standard: signierChainId, live). */
export type ChainIdLesen = (o: { ueberweisung?: boolean }) => Promise<number>;
const chainIdLive: ChainIdLesen = (o) => signierChainId(o);

export const DOMAENE_FALSCHE_KETTE = 'EIP-712-Domaene muss die Chain-ID tragen, die das Aequitas-Netz jetzt meldet';

export const NETZ_NICHT_FREIGEGEBEN =
  'Deine Wallet kennt das Aequitas-Netz jetzt, hat es aber noch nicht für diese Verbindung freigegeben. Bitte die Wallet neu verbinden.';

export const NETZ_UNBEKANNT =
  'Diese Verbindung nennt das Aequitas-Netz, deine Wallet kennt es aber nicht. Bitte das Netz in der Wallet eintragen und dann neu verbinden.';

/**
 * Diese Verbindung traegt das Aequitas-Netz nicht, und ein neuer Versuch ueber
 * dieselbe Verbindung aendert daran nichts. Hilft: trennen und neu verbinden.
 * Kennt die Wallet das Netz dann schon, gibt sie es beim Verbinden mit dem
 * Konto zusammen frei. `code` und `grund` sind Code und Meldung der Wallet,
 * wenn sie welche nannte. `traegtNicht`: Die Wallet hat eine Anfrage ueber die
 * freigegebene Kette abgewiesen; das gilt, solange diese Verbindung besteht
 * (sonst fehlte nur die Freigabe, und die kann noch kommen). `netzFehlt`: Die
 * Verbindung nennt die Kette, die Wallet kennt sie aber nicht; vor dem neuen
 * Verbinden muss das Netz in die Wallet.
 */
export class NeuVerbinden extends Error {
  readonly code: unknown;
  readonly grund: string;
  readonly traegtNicht: boolean;
  readonly netzFehlt: boolean;
  constructor(ursache?: unknown, traegtNicht = false, netzFehlt = false) {
    const grund = ursache === undefined ? '' : walletMeldung(ursache);
    const text = netzFehlt ? NETZ_UNBEKANNT : NETZ_NICHT_FREIGEGEBEN;
    super(grund ? `${text} (Wallet: ${grund})` : text);
    this.netzFehlt = netzFehlt;
    this.name = 'NeuVerbinden';
    this.grund = grund;
    this.traegtNicht = traegtNicht;
    this.code = (ursache as any)?.code;
  }
}

/**
 * Scheitert die Wallet an den Rechten dieser Verbindung? MetaMask Mobile
 * fuehrt je Verbindung ein Recht (endowment:caip25) mit Ketten und Konten und
 * prueft bei jeder Erweiterung das ganze Recht. Ist ein alter Eintrag nicht
 * mehr gueltig, lehnt sie jede neue Kette ab, auch wenn das Netz laengst
 * angelegt ist. Kein Leitweg und keine Wiederholung hilft dann.
 */
export function istRechtKaputt(e: unknown): boolean {
  const text = String((e as any)?.message ?? e ?? '');
  return /endowment:caip25|invalid merged permissions/i.test(text);
}

/**
 * Hat die Wallet das Konto fuer diese Kette nicht freigegeben? MetaMask Mobile
 * ab 8.18 traegt ein Netz, das die App hinzufuegt, ohne Konto in das Recht der
 * Verbindung ein und weist danach jede Unterschrift ueber diese Kette ab.
 */
function istKontoNichtFreigegeben(e: unknown): boolean {
  const text = String((e as any)?.message ?? e ?? '');
  return /must provide an? (permitted )?ethereum address/i.test(text);
}

type WcRequest = (args: { method: string; params: unknown[] }, chainId?: string) => Promise<any>;

/**
 * Ketten, die die Wallet fuer diese Sitzung freigegeben hat (CAIP-2), aus
 * `session.namespaces.eip155` des UniversalProvider -- aus `chains` und aus
 * den Konten (`eip155:<kette>:<adresse>`). Liest bei jedem Aufruf neu: Fuegt
 * die Wallet nach wallet_addEthereumChain die Kette per session_update
 * hinzu, steht sie hier. Unbekannte Form -> leere Liste.
 */
export function sitzungsKetten(provider: unknown): string[] {
  return kettenDerSitzung((provider as any)?.session);
}

/** Wie sitzungsKetten, aber direkt aus einer Sitzung (SignClient-Store). */
export function kettenDerSitzung(sitzung: unknown): string[] {
  const ns = (sitzung as any)?.namespaces?.eip155;
  const ketten = new Set<string>();
  for (const k of Array.isArray(ns?.chains) ? ns.chains : []) {
    if (typeof k === 'string' && /^eip155:[0-9]+$/.test(k)) ketten.add(k);
  }
  for (const a of Array.isArray(ns?.accounts) ? ns.accounts : []) {
    const m = typeof a === 'string' ? /^(eip155:[0-9]+):0x[0-9a-fA-F]{40}$/.exec(a) : null;
    if (m) ketten.add(m[1]);
  }
  return [...ketten];
}

/**
 * Adresse des verbundenen Kontos aus der Sitzung (erstes gueltiges
 * eip155-Konto, mit Pruefsumme), sonst null.
 *
 * Vorfall 01.10.2026 (1.8.8 am Geraet): AppKit meldet eine Adresse nur fuer
 * das Konto auf SEINER aktiven Kette -- das ist die Aequitas-Kette
 * (defaultNetwork). Kennt MetaMask das Netz noch nicht, gibt sie es bei der
 * Verbindung nicht frei; AppKit hat dann keine Adresse, die App hielt die
 * Wallet fuer nicht verbunden und startete die Netzeinrichtung nie. Die
 * Sitzung selbst traegt das Konto aber auf jeder freigegebenen Kette.
 */
export function adresseDerSitzung(sitzung: unknown): string | null {
  const konten = (sitzung as any)?.namespaces?.eip155?.accounts;
  for (const a of Array.isArray(konten) ? konten : []) {
    const m = typeof a === 'string' ? /^eip155:[0-9]+:(0x[0-9a-fA-F]{40})$/.exec(a) : null;
    const adresse = m ? adresseEinheitlich(m[1]) : null;
    if (adresse) return adresse;
  }
  return null;
}

/**
 * Eine Adresse immer in derselben Schreibweise (mit Pruefsumme), sonst null.
 * AppKit und die Sitzung koennen dasselbe Konto verschieden schreiben; ohne
 * das saehe ein Wechsel der Quelle aus wie ein Wechsel des Kontos.
 */
export function adresseEinheitlich(adresse: unknown): string | null {
  if (typeof adresse !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(adresse)) return null;
  return ethers.getAddress(adresse.toLowerCase());
}

/** Lehnt die Wallet ab, weil in ihr ein anderes Netz ausgewaehlt ist? */
export function istFalscheKette(e: unknown): boolean {
  const text = String((e as any)?.message ?? e ?? '');
  return /invalid chain ?id|chainid is different|chain mismatch|must match the active chainid/i.test(text);
}

export const NETZ_FEHLT_IN_WALLET =
  'Deine Wallet hat das Aequitas-Netz nicht angelegt. Bitte „Erneut versuchen“ tippen und in der Wallet „Netzwerk hinzufügen“ bestätigen.';

/**
 * Klingt der Fehler danach, dass die Wallet die Kette nicht kennt (EIP-3326:
 * 4902)? Weit gefasst, damit auch Wallets ohne den Code Hilfe bekommen. Fuer
 * eine Ueberweisung gilt stattdessen sagtNur (KETTE_FEHLT).
 */
export function istUnbekannteKette(e: unknown): boolean {
  const text = String((e as any)?.message ?? e ?? '');
  return hatCode4902(e)
    || /unrecognized chain|unknown chain|\b(chain|network)\b[^.]{0,80}not been added|try adding the chain|\bcode\W{0,4}4902\b/i.test(text);
}

// Auch verschachtelt: -32603 aussen, 4902 im urspruenglichen Fehler.
const hatCode4902 = (e: unknown): boolean => (e as any)?.code === 4902 || (e as any)?.data?.originalError?.code === 4902;

/**
 * Beim Senden heisst eine Meldung nur dann "nicht gesendet, das Netz stimmt
 * nicht", wenn sie von vorn bis hinten nichts anderes sagt. Nur dann geht die
 * Ueberweisung nach dem Umschalten noch einmal zur Wallet. Ein Wort mehr kann
 * von einer gesendeten Transaktion handeln ("Transaction sent: unknown chain
 * state"); dann ist der Ausgang unklar. Erlaubt sind davor, wer meldet
 * ("MetaMask - RPC Error: "), hinter dem Code 4902 die Meldung der Wallet,
 * dazwischen die Chain-ID und Satzzeichen (TRENN,
 * bewusst nur ASCII: \W uebersprange auch Woerter in anderen Schriften).
 */
const TRENN = String.raw`[\s"'{}()\[\]:;,.\-]`;
const WERT = String.raw`(?:${TRENN}{0,3}(?:eip155:)?(?:0x[0-9a-f]{1,12}|\d{1,12})${TRENN}{0,3})?`;
const nurDieserSatz = (...saetze: string[]) => new RegExp(
  String.raw`^(?:${TRENN}|\b(?:error|metamask|json|rpc|internal|message|provider|wallet)\b)*(?:${saetze.join('|')})${TRENN}*$`, 'i');
const KETTE_FEHLT = nurDieserSatz(
  // Der Code, von der Wallet nur als Text geschickt. Dahinter steht ihre Meldung.
  String.raw`code${TRENN}{0,4}4902\b[\s\S]*`,
  String.raw`(?:unrecognized|unknown) chain(?: ?id)?${WERT}(?:${TRENN}*try adding the chain using wallet_addethereumchain first)?`,
  String.raw`(?:the |this )?(?:chain|network)(?: ?id)?${WERT} ?(?:has|have) not been added(?: to (?:(?:the|this|your) wallet|metamask))?`,
);
const KETTE_FALSCH = nurDieserSatz(
  `invalid chain ?id${WERT}`,
  // MetaMask Mobile prueft das, bevor es die Transaktion anlegt.
  '(?:invalid parameters: ?)?(?:active )?chain ?id is different(?: than the one provided)?',
  'chain mismatch',
  `provided chain ?id${WERT} ?must match the active chain ?id${WERT}`,
);
// MetaMask Mobile prueft das Konto, bevor es die Transaktion anlegt, und meldet es
// beim Senden mit Code 5000 (WalletConnect: abgelehnt).
const KONTO_FEHLT = nurDieserSatz('invalid parameters: ?must provide an? (?:permitted )?ethereum address');
function sagtNur(satz: RegExp, e: unknown): boolean {
  const text = String((e as any)?.message ?? e ?? '');
  return text.length <= 500 && satz.test(text);
}

/**
 * Hat die Wallet die Anfrage nicht bearbeitet, weil sie die Kette nicht kennt
 * (`fehlt`) oder auf einer anderen steht (`falsch`)? Nur dann hilft Umschalten
 * und Wiederholen. Hat die Person abgelehnt, nie. Bei einer Ueberweisung zaehlt nur
 * der sichere Befund, und keiner, wenn die Wallet getrennt ist.
 */
function netzBefund(method: string, e: unknown): 'fehlt' | 'falsch' | null {
  if (e instanceof NeuVerbinden || istAbgelehnt(e)) return null;
  if (method !== 'eth_sendTransaction') return istUnbekannteKette(e) ? 'fehlt' : istFalscheKette(e) ? 'falsch' : null;
  if (istGetrennt(e)) return null;
  if (hatCode4902(e) || sagtNur(KETTE_FEHLT, e)) return 'fehlt';
  return sagtNur(KETTE_FALSCH, e) ? 'falsch' : null;
}

type Senden = (method: string, params: unknown[], weg: string) => Promise<unknown>;

export type KettenAngaben = {
  chainId: string; chainName: string; nativeCurrency: unknown; rpcUrls: string[]; blockExplorerUrls: string[];
};

export const WALLET_ANTWORTET_NICHT =
  'Deine Wallet antwortet nicht. Bitte MetaMask öffnen, offene Anfragen bestätigen oder ablehnen und dann erneut versuchen.';

/**
 * Kurzer, sicherer Auszug einer Wallet-Fehlermeldung fuer die Anzeige. Bei
 * einem kaputten Recht (istRechtKaputt) beginnt der Auszug beim Grund: Davor
 * steht nur eine lange Kennung, und der Grund fiele sonst der Kuerzung zum
 * Opfer.
 */
function walletMeldung(e: unknown): string {
  const text = fehlerMeldung(e, WALLET_MELDUNG_MAX).replace(/^.*?(?=endowment:caip25)/is, '').replace(/\s+/g, ' ').trim();
  return text.length > 160 ? text.slice(0, 160) + '…' : text;
}

/**
 * Schickt wallet_addEthereumChain an die Wallet -- je Leitweg eine Anfrage,
 * bis eine gelingt.
 *
 * Leitweg = die Kette, ueber die WalletConnect die Anfrage zustellt. Sie muss
 * in der Sitzung freigegeben sein (der SignClient prueft das vor dem Senden).
 * MetaMask Mobile (WalletConnect2Session.handleRequest) schaltet bei einer
 * freigegebenen Leitweg-Kette selbst dorthin und reicht die Anfrage an
 * wallet_addEthereumChain weiter: fehlt das Netz, zeigt sie "Netzwerk
 * hinzufuegen", legt es an, wechselt und gibt es fuer die Verbindung frei
 * (session_update). Kennt sie das Netz schon, bietet sie den Wechsel an.
 * Aeltere Fassungen nehmen nur den gerade gewaehlten Leitweg an ("Invalid
 * chainId") -- dann der naechste Leitweg.
 *
 * `fertig`: meldet die Sitzung die Aequitas-Kette schon, waehrend die Antwort
 * noch aussteht (Antwort ging beim Wechsel zwischen den Apps verloren), gilt
 * die Einrichtung als gelungen.
 *
 * Grenzen: hoechstens 8 Leitwege, je Anfrage hoechstens `zeitJeAnfrageMs`.
 * Antwortet die Wallet nicht, KEINE weitere Anfrage (sie stuende dort nur
 * hinten an, "previous request is still active"). Ablehnung durch den
 * Menschen -> sofort Schluss. Scheitert die Wallet an den Rechten der
 * Verbindung -> sofort NeuVerbinden.
 */
export async function walletAufAequitasSchalten(
  senden: Senden,
  wege: readonly string[],
  kette: KettenAngaben,
  zeitJeAnfrageMs = 90_000,
  fertig?: () => boolean,
): Promise<void> {
  let letzterFehler: unknown = null;
  let voruebergehend = false;
  for (const weg of wege.slice(0, 8)) {
    let zeitUm = false;
    try {
      await new Promise<void>((resolve, reject) => {
        let erledigt = false;
        const ende = (f: () => void) => {
          if (erledigt) return;
          erledigt = true;
          clearTimeout(t);
          if (pruefer) clearInterval(pruefer);
          f();
        };
        const t = setTimeout(() => ende(() => { zeitUm = true; reject(new Error(WALLET_ANTWORTET_NICHT)); }), zeitJeAnfrageMs);
        const pruefer = fertig ? setInterval(() => { if (fertig()) ende(resolve); }, 500) : null;
        senden('wallet_addEthereumChain', [kette], weg).then(
          () => ende(resolve),
          (e) => ende(() => reject(e)),
        );
      });
      return;
    } catch (e) {
      if (zeitUm || istAbgelehnt(e)) throw e;
      if (istRechtKaputt(e)) throw new NeuVerbinden(e);
      // Falscher Leitweg oder Fehler der Wallet: naechster Leitweg.
      letzterFehler = e;
      voruebergehend = voruebergehend || istVoruebergehend(e);
    }
  }
  const grund = letzterFehler ? walletMeldung(letzterFehler) : '';
  throw new NetzNichtAngelegt(grund ? `${NETZ_FEHLT_IN_WALLET} (Wallet: ${grund})` : NETZ_FEHLT_IN_WALLET, voruebergehend);
}

/** Die Wallet hat das Netz nicht angelegt. voruebergehend: Ueber mindestens einen Leitweg ging es nur gerade nicht. */
export class NetzNichtAngelegt extends Error {
  constructor(message: string, readonly voruebergehend: boolean) {
    super(message);
  }
}

/**
 * Sagt der Fehler nur, dass es gerade nicht ging? In der Wallet steht noch eine
 * Anfrage offen (-32002), die Anfrage ist abgelaufen (WalletConnect 8000), oder
 * die Verbindung ist weg. Ob die Wallet das Netz anlegen kann, sagt er nicht.
 */
function istVoruebergehend(e: unknown): boolean {
  const code = (e as any)?.code;
  const text = String((e as any)?.message ?? e ?? '');
  return code === -32002 || code === 8000 || istGetrennt(e)
    || /already pending|request expired|websocket|socket (hang|stalled|closed)|failed to fetch|no active walletconnect provider/i.test(text);
}

/**
 * So lange nach dem Tippen darf eine Ueberweisung noch an die Wallet gehen. Die
 * Seite wartet 120 s und sagt danach, der Ausgang sei unklar (app/tresor.tsx);
 * spaeter ginge sie neben einer zweiten hinaus, die die Person inzwischen
 * begonnen hat. Danach wird nichts gesendet.
 */
export const SENDEN_BIS_MS = 100_000;
export const SENDEN_ZU_SPAET =
  'Die Einrichtung des Netzes in der Wallet hat zu lange gedauert. Es wurde nichts gesendet. Bitte noch einmal versuchen.';

/** Wartet hoechstens `ms`, bis `bedingung()` wahr ist. */
export async function warteBis(bedingung: () => boolean, ms: number, schrittMs = 250): Promise<boolean> {
  const ende = Date.now() + ms;
  while (!bedingung()) {
    if (Date.now() >= ende) return false;
    await new Promise((r) => setTimeout(r, schrittMs));
  }
  return true;
}

export const KEINE_KETTE_IN_SITZUNG =
  'Die Wallet-Verbindung enthält kein Netz. Bitte die Wallet trennen und neu verbinden.';

/**
 * Richtet das Aequitas-Netz in der verbundenen Wallet ein -- automatisch,
 * ohne Handarbeit des Menschen ausser dem Bestaetigen in der Wallet.
 *
 * 1. Ist die Aequitas-Kette in der Sitzung freigegeben: fertig, keine Anfrage
 *    (die Wallet kennt das Netz; kettengebundene Anfragen gehen ueber die
 *    live gemeldete Chain-ID, MetaMask schaltet dafuer selbst um).
 * 2. Sonst wallet_addEthereumChain ueber die freigegebenen Ketten (zuerst die,
 *    die die Wallet zuletzt als aktiv gemeldet hat).
 * 3. Auf die Freigabe in der Sitzung warten (session_update der Wallet).
 * 4. Bleibt sie aus: einmal wallet_switchEthereumChain (die Wallet kennt das
 *    Netz jetzt), wieder warten. Danach fail-closed: NeuVerbinden.
 *
 * `ketten` muss die LIVE-Sitzung lesen (SignClient-Store), keine Kopie.
 * Ergebnis: true, wenn die Wallet dafuer gefragt wurde; false, wenn die Kette
 * schon freigegeben war.
 */
export async function aequitasNetzEinrichten(o: {
  senden: Senden;
  ketten: () => readonly string[];
  walletKette?: () => string | null;
  kette: KettenAngaben;
  zeitJeAnfrageMs?: number;
  freigabeWarteMs?: number;
}): Promise<boolean> {
  // Nur fuer eine Kette des Netzes (1926 oder 19260930); sonst nichts senden.
  const ziel = caipAusHex(o.kette.chainId);
  if (!ziel) throw new Error('Chain-ID nicht im Aequitas-Netz');
  const da = () => o.ketten().includes(ziel);
  if (da()) return false;
  const alle = o.ketten();
  if (alle.length === 0) throw new Error(KEINE_KETTE_IN_SITZUNG);
  const aktiv = o.walletKette?.() ?? null;
  const wege = aktiv && alle.includes(aktiv) ? [aktiv, ...alle.filter((k) => k !== aktiv)] : [...alle];
  const zeit = o.zeitJeAnfrageMs ?? 90_000;
  const warte = o.freigabeWarteMs ?? 15_000;

  await walletAufAequitasSchalten(o.senden, wege, o.kette, zeit, da);
  if (await warteBis(da, warte)) return true;

  // Netz angelegt, aber (noch) nicht fuer die Verbindung freigegeben.
  let letzterFehler: unknown = null;
  for (const weg of wege.slice(0, 8)) {
    try {
      await withTimeout(o.senden('wallet_switchEthereumChain', [{ chainId: o.kette.chainId }], weg), zeit, WALLET_ANTWORTET_NICHT);
      letzterFehler = null;
      break;
    } catch (e) {
      if (istAbgelehnt(e) || (e as any)?.message === WALLET_ANTWORTET_NICHT) throw e;
      if (istRechtKaputt(e)) throw new NeuVerbinden(e);
      letzterFehler = e;
    }
  }
  if (await warteBis(da, warte)) return true;
  throw new NeuVerbinden(letzterFehler ?? undefined);
}

/** Hat der Mensch in der Wallet abgelehnt? (EIP-1193 4001) */
export function istAbgelehnt(e: unknown): boolean {
  const code = (e as any)?.code;
  const text = String((e as any)?.message ?? e ?? '');
  return code === 4001 || /user (rejected|denied)|rejected by user|abgelehnt/i.test(text);
}

/**
 * Uniform signing interface so screens don't care whether the active wallet
 * is our own in-app SecureStore-backed key or a WalletConnect session.
 */
export interface AequitasSigner {
  address: string;
  kind: 'local' | 'walletconnect';
  /** MetaMask-personal_sign-compatible: plain text -> UTF-8, "0x..." hex -> raw bytes. */
  signMessage(message: string): Promise<string>;
  /** EIP-712 (eth_signTypedData_v4). `types` ohne EIP712Domain; Werte duerfen bigint sein. */
  signTypedData(domain: ethers.TypedDataDomain, types: Record<string, readonly ethers.TypedDataField[]>, message: Record<string, unknown>): Promise<string>;
  /** Sends a native AEQ transfer, returns the tx hash. */
  sendTransaction(params: { to: string; value: bigint }): Promise<string>;
}

export function localWalletSigner(address: string, chainIdLesen: ChainIdLesen = chainIdLive): AequitasSigner {
  return {
    address,
    kind: 'local',
    signMessage: (message: string) => wallet.signMessage(message),
    // Nur eine Domaene der Kette, die jetzt gilt (wie walletConnectSigner).
    signTypedData: async (domain, types, message) => {
      const cid = await chainIdLesen({});
      if (!domaeneTraegt(domain.chainId, cid)) throw new Error(DOMAENE_FALSCHE_KETTE);
      return wallet.signTypedData(domain, types, message);
    },
    // sendAEQ holt die Chain-ID selbst live (wallet.ts, sendeUeberweisung).
    sendTransaction: ({ to, value }) => wallet.sendAEQ(to, value),
  };
}

/**
 * `freigegebeneKetten` liefert die Ketten, die die Wallet fuer diese Sitzung
 * freigegeben hat (WalletConnect-Namespaces, live -- ein session_update der
 * Wallet landet dort).
 *
 * Kettengebundene Anfragen (EIP-712 mit chainId, Ueberweisung) gehen
 * ausdruecklich ueber die Aequitas-Kette -- mit der Chain-ID, die der Knoten
 * jetzt meldet (`chainIdLesen`, fail-closed). Vorher liefen alle Anfragen ueber
 * den Routing-Anker eip155:1 (walletconnect.ts); MetaMask Mobile nimmt diese
 * Routing-Kette als aktives Netz und lehnte die V8-Unterschrift ab ("active
 * chainId is different than the one provided") -- und eine Ueberweisung
 * haette es auf Ethereum statt auf Aequitas ausgefuehrt. Fehlt die
 * Aequitas-Kette in der Sitzung, wird nichts gesendet (fail-closed).
 */
export function walletConnectSigner(
  address: string,
  request: WcRequest,
  freigegebeneKetten: () => readonly string[],
  // Richtet das Aequitas-Netz mit dieser Chain-ID in der Wallet ein
  // (walletconnect.ts, aequitasNetzEinrichten). Fehlt sie, wird nicht
  // nachgeholfen.
  walletWechseln?: (chainId: number) => Promise<unknown>,
  // Schaltet eine Wallet, die das Netz schon freigegeben hat, aber auf
  // einem anderen steht, dorthin um (wallet_switchEthereumChain); kennt sie es
  // nicht, laesst es das Netz anlegen. Ohne Angabe: walletWechseln.
  walletUmschalten?: (chainId: number) => Promise<void>,
  chainIdLesen: ChainIdLesen = chainIdLive,
): AequitasSigner {
  const umschalten = walletUmschalten ?? walletWechseln;
  // Lehnt die Wallet eine Ueberweisung nicht klar ab, kann sie gesendet haben.
  // Traegt die Verbindung das Netz oder das Konto nicht, hilft nur eine neue:
  // NeuVerbinden.
  const anfragen = async (args: { method: string; params: unknown[] }, weg?: string) => {
    try {
      return await (weg === undefined ? request(args) : request(args, weg));
    } catch (e) {
      const klar = args.method !== 'eth_sendTransaction' || walletLehntAb(e) || netzBefund(args.method, e) !== null
        || ((e as any)?.code === 5000 && sagtNur(KONTO_FEHLT, e));
      if (!klar) throw new SendenUnklar(e);
      throw istKontoNichtFreigegeben(e) || istRechtKaputt(e) ? new NeuVerbinden(e, true) : e;
    }
  };
  // Letzter Versuch: Kennt die Wallet die freigegebene Kette nicht, hilft kein
  // weiterer ueber diese Verbindung.
  const zuletzt = async (args: { method: string; params: unknown[] }, weg?: string) => {
    try {
      return await anfragen(args, weg);
    } catch (e) {
      throw netzBefund(args.method, e) === 'fehlt' ? new NeuVerbinden(e, true, true) : e;
    }
  };
  // `nochZeit` wirft, wenn die Anfrage nach dem Warten auf die Wallet nicht mehr
  // hinausgehen darf.
  const aufAequitas = async (args: { method: string; params: unknown[] }, cid: number, nochZeit: () => void = () => {}) => {
    const weg = chainCaip(cid);
    if (!freigegebeneKetten().includes(weg)) {
      // Noch nicht freigegeben (Vorfall 01.10.2026: neue Verbindung, Netz in
      // MetaMask unbekannt; ebenso nach dem Chain-ID-Wechsel, solange die
      // Wallet nur die alte ID kennt): erst die Wallet auf Aequitas bringen
      // -- das wartet auch auf ihre Freigabe --, dann neu pruefen.
      // Fail-closed.
      if (walletWechseln) await walletWechseln(cid);
      if (!freigegebeneKetten().includes(weg)) throw new NeuVerbinden();
      nochZeit();
      return zuletzt(args, weg);
    }
    try {
      return await (umschalten ? anfragen : zuletzt)(args, weg);
    } catch (e) {
      // Vorfall 01.10.2026 (MetaMask Mobile): "Invalid chainId". Die Kette
      // ist fuer die Sitzung freigegeben, aber in MetaMask ist ein anderes
      // Netz ausgewaehlt; MetaMask lehnt dann jede Anfrage fuer Aequitas ab.
      // Ebenso, wenn die Wallet das Netz nicht (mehr) kennt, obwohl die Sitzung
      // es nennt. Einmal wechseln, einmal wiederholen -- nicht mehr.
      if (!umschalten || netzBefund(args.method, e) === null) throw e;
      await umschalten(cid);
      nochZeit();
      return zuletzt(args, weg);
    }
  };
  return {
    address,
    kind: 'walletconnect',
    // FIX (Monster Audit follow-up, 2026-07-12, P2): used to forward `message`
    // straight through as personal_sign's params[0] regardless of whether it
    // was plain text or an already-hex-encoded digest — unlike localWalletSigner
    // (see wallet.ts's signMessage, which explicitly disambiguates the two).
    // Per EIP-1193/JSON-RPC, personal_sign's first param is meant to be a
    // 0x-hex byte string; ethers' own JsonRpcSigner.signMessage always
    // hex-encodes before sending, and this interface's own doc comment
    // claims the same "MetaMask-personal_sign-compatible" contract — so this
    // path's correctness for plain-text messages (every trade.tsx/wallet.tsx
    // signed-message string) rested entirely on the connected wallet's own
    // leniency in guessing a non-hex params[0] is UTF-8 text, not on spec
    // compliance. Mirrors wallet.ts's exact isHex check: an already-"0x..."
    // message (e.g. identity.ts's messageHash) is passed through as-is (it's
    // already the correct byte representation); plain text is hex-encoded
    // first.
    signMessage: (message: string) => {
      const isHex = /^0x[0-9a-fA-F]+$/.test(message);
      const hexMessage = isHex ? message : ethers.hexlify(ethers.toUtf8Bytes(message));
      return zuletzt({ method: 'personal_sign', params: [hexMessage, address] });
    },
    // getPayload fuegt EIP712Domain hinzu und schreibt bigints als
    // Dezimaltext -- genau das JSON, das eth_signTypedData_v4 erwartet.
    // Die App unterschreibt nur Domaenen der Aequitas-Kette mit der ID, die
    // jetzt gilt; eine andere chainId ist ein Fehler im Aufrufer und geht
    // nicht an die Wallet.
    signTypedData: async (domain, types, message) => {
      const cid = await chainIdLesen({});
      if (!domaeneTraegt(domain.chainId, cid)) throw new Error(DOMAENE_FALSCHE_KETTE);
      const payload = ethers.TypedDataEncoder.getPayload(domain, types as any, message);
      return aufAequitas({ method: 'eth_signTypedData_v4', params: [address, JSON.stringify(payload)] }, cid);
    },
    // chainId im Auftrag: steht die Wallet trotzdem auf einem anderen Netz,
    // lehnt sie ab, statt dort zu senden.
    sendTransaction: async ({ to, value }) => {
      const beginn = Date.now();
      const nochZeit = () => {
        const seit = Date.now() - beginn;
        if (!(seit >= 0 && seit < SENDEN_BIS_MS)) throw new Error(SENDEN_ZU_SPAET);
      };
      const cid = await chainIdLesen({ ueberweisung: true });
      const hexValue = '0x' + value.toString(16);
      return aufAequitas({
        method: 'eth_sendTransaction',
        params: [{ from: address, to, value: hexValue, chainId: chainIdHex(cid) }],
      }, cid, nochZeit);
    },
  };
}

/**
 * Derselbe Signer; scheitert eine Unterschrift oder Ueberweisung an der
 * Verbindung (NeuVerbinden), erfaehrt es `melden`. Der Fehler geht
 * unveraendert an den Aufrufer weiter.
 */
export function mitMeldungNeuVerbinden(s: AequitasSigner, melden: (e: NeuVerbinden) => void): AequitasSigner {
  const gemeldet = async <T>(p: Promise<T>): Promise<T> => {
    try {
      return await p;
    } catch (e) {
      if (e instanceof NeuVerbinden) melden(e);
      throw e;
    }
  };
  return {
    address: s.address,
    kind: s.kind,
    signMessage: (m) => gemeldet(s.signMessage(m)),
    signTypedData: (d, t, m) => gemeldet(s.signTypedData(d, t, m)),
    sendTransaction: (p) => gemeldet(s.sendTransaction(p)),
  };
}

/**
 * WalletConnect's request() can hang forever with no error and no rejection
 * if the relay socket doesn't recover after the app backgrounds (to let the
 * user confirm in their external wallet) and foregrounds again — nothing in
 * @reown/appkit-react-native or @walletconnect/core listens for that
 * transition to force a reconnect. Without this, a stalled response looks to
 * the user like "I confirmed and nothing happened" with zero feedback.
 * Racing every signer call against a timeout turns that silent hang into a
 * visible, retryable error instead. It does not stop the call: a transfer the
 * wallet still confirms later goes out (code TIMEOUT, see sendeFehlerText in
 * ueberweisung.ts).
 */
export function withTimeout<T>(promise: Promise<T>, ms: number, timeoutMessage: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error(timeoutMessage), { code: 'TIMEOUT' })), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); }
    );
  });
}

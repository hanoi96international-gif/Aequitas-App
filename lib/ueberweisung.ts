// Ueberweisen: Gebuehr, Hoechstbetrag und verstaendliche Fehlermeldungen.
//
// Die Rechnung folgt der Kette (aequitas-chain, x/humanity/keeper/wirtschaft.go,
// gebuehrMitWirtschaft; aktiv seit 26.09.2026 15:00 UTC):
//   - Mensch: die ersten 1.000 AEQ Ausgaben im Monat gebuehrenfrei, danach
//     0,1 % obendrauf -- der Empfaenger bekommt immer den vollen Betrag.
//   - Unternehmen an Mensch: 0 (Lohn, Entnahme). Sonst 0,1 %.
// Den gebuehrenfreien Rest liefert /api/wirtschaft/konto. Ohne diese Auskunft
// rechnet die App mit 0,1 % auf den ganzen Betrag: lieber eine Gebuehr zu
// hoch anzeigen als eine Ueberweisung scheitern lassen.
//
// Gleichgewicht (wirtschaft3.go): Ab dem Stichtag kostet keine Ueberweisung
// etwas. Ob es gilt, meldet der Knoten (gleichgewicht: true) -- die App hat
// keine eigene Uhr dafuer, ein verschobener Stichtag braucht kein Update.
// Fehlt das Feld (alter Knoten, keine Auskunft), bleibt es bei der Gebuehr.

import type { TranslationKey } from '@/contexts/LanguageContext';
import { WALLET_MELDUNG_MAX, fehlerMeldung } from './quantenS';

export const GEBUEHR_BPS = 10; // 0,1 %
const MIKRO = 1_000_000;

export interface WirtschaftKonto {
  art: 'mensch' | 'unternehmen' | 'frei' | 'system' | string;
  guthaben: number;
  aktiv: boolean;
  gebuehrenfrei_rest_monat?: number;
  tausch_frei_rest_monat?: number;
  abgabe_pro_monat_bei_diesem_stand?: number;
  grenze?: number;
  gleichgewicht?: boolean;
}

function runde6(x: number): number {
  return Math.round(x * MIKRO) / MIKRO;
}

/** Gebuehrenfreier Rest dieses Monats (0, wenn unbekannt oder kein Mensch). */
export function freierRest(konto: WirtschaftKonto | null | undefined): number {
  if (!konto || !konto.aktiv || konto.art !== 'mensch') return 0;
  return Math.max(0, konto.gebuehrenfrei_rest_monat ?? 0);
}

/** Gilt laut Knoten das Gleichgewicht (keine Ueberweisungsgebuehr)? Nur ein echtes true zaehlt. */
export function imGleichgewicht(konto: WirtschaftKonto | null | undefined): boolean {
  return konto?.gleichgewicht === true;
}

/** Gebuehr fuer betrag, wie die Kette sie berechnet (Absender-Sicht). */
export function gebuehrFuer(betrag: number, konto: WirtschaftKonto | null | undefined): number {
  if (!(betrag > 0) || !Number.isFinite(betrag)) return 0;
  if (imGleichgewicht(konto)) return 0;
  const pflichtig = Math.max(0, betrag - freierRest(konto));
  return runde6((pflichtig * GEBUEHR_BPS) / 10_000);
}

/** Groesster Betrag, der samt Gebuehr ins Guthaben passt (auf Mikro-AEQ abgerundet). */
export function hoechstbetrag(guthaben: number, konto: WirtschaftKonto | null | undefined): number {
  if (!(guthaben > 0)) return 0;
  if (imGleichgewicht(konto)) return Math.floor(guthaben * MIKRO) / MIKRO;
  const frei = freierRest(konto);
  const satz = GEBUEHR_BPS / 10_000;
  const roh = guthaben <= frei ? guthaben : (guthaben + satz * frei) / (1 + satz);
  let b = Math.floor(roh * MIKRO) / MIKRO;
  // Rundung der Gebuehr kann um ein Mikro-AEQ darueber liegen.
  while (b > 0 && b + gebuehrFuer(b, konto) > guthaben + 1e-9) b = runde6(b - 1 / MIKRO);
  return Math.max(0, b);
}

export type FehlerArt =
  | 'abgebrochen'
  | 'zeitueberschreitung'
  | 'guthaben'
  | 'nonce'
  | 'beschaeftigt'
  | 'freieAdresseVoll'
  | 'nichtAngenommen'
  | 'netz'
  | 'unbekannt';

/** Ordnet eine Fehlermeldung aus Wallet, ethers oder Knoten einer Art zu. */
export function fehlerArt(e: unknown): FehlerArt {
  const roh = e as { code?: unknown; message?: unknown; shortMessage?: unknown; info?: unknown } | null;
  const code = roh?.code;
  const text = [roh?.shortMessage, roh?.message, JSON.stringify(roh?.info ?? '')]
    .filter((x) => typeof x === 'string')
    .join(' ')
    .toLowerCase();
  // Ob die Person abgelehnt hat, sagt nur ihre Wallet. Ein Text als Code kommt von
  // ethers (auch ACTION_REJECTED), eine Zahl von -32768 bis -32000 aus JSON-RPC:
  // Beides kann die Antwort eines Knotens sein, dann zaehlt sein Text nicht.
  const vomKnoten = typeof code === 'string' || (typeof code === 'number' && code >= -32768 && code <= -32000);
  if (code === 4001 || (!vomKnoten && /user rejected|user denied|abgelehnt vom nutzer/.test(text))) return 'abgebrochen';
  if (code === 'TIMEOUT' || /zeit.?ueberschreitung|zeitüberschreitung|timeout|timed out/.test(text)) return 'zeitueberschreitung';
  if (code === 'INSUFFICIENT_FUNDS' || /insufficient|nicht genug|guthaben reicht/.test(text)) return 'guthaben';
  if (/free address|freie adresse/.test(text)) return 'freieAdresseVoll';
  if (/nonce too low|nonce too high|nonce has already been used|nonce.*verbraucht/.test(text)) return 'nonce';
  if (/server busy|beschaeftigt|-32005|try again|retry (shortly|later)/.test(text)) return 'beschaeftigt';
  if (/nur lesend|does not accept|nimmt keine|read.?only/.test(text)) return 'nichtAngenommen';
  if (code === 'NETWORK_ERROR' || code === 'SERVER_ERROR' || /network|failed to fetch|econn|socket/.test(text)) return 'netz';
  return 'unbekannt';
}

/**
 * Eingereicht, aber nicht klar abgelehnt: Die Ueberweisung kann angekommen sein,
 * ein erneutes Senden kann also doppelt zahlen. grund ist der Fehler dazu.
 */
export class SendenUnklar extends Error {
  constructor(readonly grund: unknown) {
    super('Keine sichere Antwort auf das Einreichen');
  }
}

/**
 * Gruende, aus denen ein Knoten eine Ueberweisung ablehnt, bevor er bucht. Nur
 * sie sind eine klare Ablehnung. Jeder andere Text ist es nicht: Der Knoten kann
 * trotz eines Fehlers gebucht haben ("transfer applied but not durable",
 * "outcome unknown"), oder die Meldung meint diese Ueberweisung selbst ("already
 * known", "nonce too low", "nonce already reserved", "nonce unknown"). Auch
 * "has not produced a block" und "MB of disk left" fehlen hier mit Absicht: So
 * antwortet auch ein Folgeknoten, der an den Leiter weiterleiten wollte und keine
 * Antwort bekam, und der Leiter kann da schon gebucht haben. Dasselbe gilt fuer
 * "server busy", "rate limited", "nimmt gerade nichts an" und "nimmt keine". Sie
 * stehen trotzdem hier, weil sie sonst fast immer stimmen; die Ausnahme behebt erst
 * eine Korrektur im Knoten (docs/OFFEN.md im Haupt-Repo, Nr. 162).
 */
const KLARE_ABLEHNUNG =
  /insufficient (balance|funds)|free address|wealth cap|self-transfer not allowed|invalid transfer amount|nonce too high|server busy|rate limited|does not accept|nimmt (gerade nichts an|keine)|zahlt nur das Protokoll|EIP-155|(missing|invalid) params/i;
/** Steht das dabei, zaehlt auch ein bekannter Grund nicht. */
const NICHT_KLAR = /not durable|outcome unknown|forward|weiterleiten/i;
const klarerGrund = (text: unknown): boolean => typeof text === 'string' && KLARE_ABLEHNUNG.test(text) && !NICHT_KLAR.test(text);

/**
 * Hat der Knoten das Einreichen (eth_sendRawTransaction) klar abgelehnt? e ist
 * der Fehler von ethers dazu. Klar ist nur ein Grund aus KLARE_ABLEHNUNG, den der
 * Knoten als JSON-RPC-Antwort nennt; ethers legt sie in error ab, bei
 * INSUFFICIENT_FUNDS in info.error. Eine fehlende, abgerissene oder unlesbare
 * Antwort und jeder HTTP-Fehler sind es nicht.
 */
export function knotenLehntAb(e: unknown): boolean {
  type Rpc = { message?: unknown } | null;
  const f = e as { code?: unknown; error?: Rpc; info?: { error?: Rpc } | null } | null | undefined;
  if (f?.code === 'INSUFFICIENT_FUNDS') return klarerGrund(f.info?.error?.message);
  return f?.code === 'UNKNOWN_ERROR' && klarerGrund(f.error?.message);
}

/**
 * Meldet die Wallet, dass sie getrennt ist (EIP-1193: 4900, 4901)? Dann ist offen,
 * ob sie vorher gesendet hat, gleich welcher Text dabeisteht.
 */
export function istGetrennt(e: unknown): boolean {
  const code = (e as { code?: unknown } | null | undefined)?.code;
  return code === 4900 || code === 4901;
}

/**
 * Hat eine fremde Wallet eth_sendTransaction klar abgelehnt? Klar ist: Die Person
 * hat abgelehnt; die Wallet erlaubt oder kennt die Anfrage oder die Kette nicht
 * (4100, 4200, 4902, -32700 bis -32600 ohne -32603); oder sie nennt einen Grund aus
 * KLARE_ABLEHNUNG. Alles andere ist es nicht, "getrennt" (4900, 4901) auch dann
 * nicht, wenn ein solcher Grund dabeisteht.
 */
export function walletLehntAb(e: unknown): boolean {
  const f = e as { code?: unknown; message?: unknown } | null | undefined;
  if (istGetrennt(e)) return false;
  if (fehlerArt(e) === 'abgebrochen') return true;
  if (typeof f?.code !== 'number') return false;
  return [4100, 4200, 4902, -32700, -32600, -32601, -32602].includes(f.code) || klarerGrund(f.message);
}

/**
 * Was die Seite zeigt, wenn eine Ueberweisung aus der Wallet scheitert: zu einer
 * bekannten Art ihren Text, sonst die Meldung (fehlerMeldung). Bei SendenUnklar
 * und nach einer Zeitueberschreitung (withTimeout haelt das Senden nicht auf) ist
 * offen, ob gesendet wurde; dann steht das da, nie "nichts gesendet".
 */
export function sendeFehlerText(e: unknown, t: (key: TranslationKey) => string): string {
  const mitGrund = (text: string, grund: unknown): string => {
    const m = fehlerMeldung(grund, WALLET_MELDUNG_MAX);
    return m ? `${text} (${m})` : text;
  };
  if (e instanceof SendenUnklar) return mitGrund(t('wallet.err_sendenUnklar'), e.grund);
  const art = fehlerArt(e);
  if (art === 'zeitueberschreitung') return t('wallet.err_sendenUnklar');
  if (art !== 'unbekannt') return t(('wallet.err_' + art) as TranslationKey);
  return mitGrund(t('wallet.errUnknown'), e);
}

/** Betrag exakt, ohne Abkuerzung ("1500.5", nicht "1.50K") -- fuer Bestaetigung und Gebuehr. */
export function betragText(n: number): string {
  if (!Number.isFinite(n)) return '—';
  return n.toFixed(6).replace(/\.?0+$/, '');
}

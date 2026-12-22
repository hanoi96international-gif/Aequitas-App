// Umzug: das Menschsein auf eine neue Wallet holen (Kette: umzug.go,
// Entscheidungen vom 07.11.2026).
//
//   - Wiederherstellungscode: die App erzeugt ihn EINMAL und zeigt ihn EINMAL
//     (hoechstens drei je Wallet; ein neuer ersetzt keinen alten -- sonst
//     ersetzte ein Dieb mit dem Seed den Code des Menschen).
//     Auf der Kette steht nur sein Hash, an die Wallet gebunden. Er wird nicht
//     gespeichert, nicht verschickt und kann nirgends erneut angefordert
//     werden. Mit Gesicht + Code geschieht ein Umzug sofort, und die alte
//     Wallet kann ihn nicht aufhalten.
//   - Ohne Code: Gesicht allein, 14 Tage Frist; in der Zeit kann die alte
//     Wallet widerrufen.
//   - Das Guthaben bleibt bei der alten Wallet. Es gibt kein neues Startgeld.
//   - Stufe 3.6 (Kette: umzug_pq.go): die neue Wallet kann der Tresor sein
//     (lib/tresor.ts). Er unterschreibt Antrag, Code und Widerruf mit
//     ML-DSA-65 statt EIP-191 -- erst, wenn die Kette es annimmt
//     (pq_unterschrift_ab). Das Gesicht bleibt Pflicht.
//
// Saetze werden hier gebaut, Byte fuer Byte wie in der Kette; Antworten des
// Netzes werden nur in Form gebracht.
import * as Crypto from 'expo-crypto';
import { ethers } from 'ethers';
import { API_BASE } from './config';
import { fehlerMeldung, knotenText } from './quantenS';
import type { AequitasSigner } from './signer';
import { istTresorUnterzeichner, type TresorUnterzeichner } from './tresor';

/** Wer unterschreibt: eine gewoehnliche Wallet (EIP-191) oder der Tresor (ML-DSA-65). */
export type Unterzeichner = AequitasSigner | TresorUnterzeichner;

export const CODE_ZEICHEN = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const CODE_LAENGE = 24;
const CHAIN = 1926;
const ADRESSE = /^0x[0-9a-f]{40}$/;
const NULLIFIER = /^[1-9][0-9]{0,77}$/;

/** Ein neuer Code: 24 Zeichen, 120 Bit Zufall (32 Zeichen, 256 % 32 == 0: gleichverteilt). */
export function codeErzeugen(zufall: (n: number) => Uint8Array = (n) => Crypto.getRandomBytes(n)): string {
  const b = zufall(CODE_LAENGE);
  if (!b || b.length < CODE_LAENGE) throw new Error('kein Zufall');
  let s = '';
  for (let i = 0; i < CODE_LAENGE; i++) s += CODE_ZEICHEN[b[i] & 31];
  return s;
}

/**
 * Grossbuchstaben, ohne Bindestriche und Leerzeichen -- oder null.
 * Von Hand abgeschrieben wird leicht O statt 0 und I oder L statt 1; diese
 * Buchstaben kommen in keinem Code vor (CODE_ZEICHEN), die Zuordnung ist also
 * eindeutig (wie bei Crockford Base32). U bleibt ungueltig.
 */
export function codeNormal(roh: string): string | null {
  if (typeof roh !== 'string' || roh.length > 64) return null;
  const s = roh.toUpperCase().replace(/[-\s]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (s.length !== CODE_LAENGE) return null;
  for (const c of s) if (!CODE_ZEICHEN.includes(c)) return null;
  return s;
}

/** Zum Abschreiben: sechs Gruppen zu je vier Zeichen. */
export function codeAnzeige(code: string): string {
  return (code.match(/.{1,4}/g) ?? []).join('-');
}

/** Was auf der Kette steht (umzugCodeHash). */
export function codeHash(alt: string, code: string): string {
  return ethers.sha256(ethers.toUtf8Bytes(`aequitas-umzug-code-v1|chain:${CHAIN}|${alt.toLowerCase()}|${code}`)).slice(2);
}

export function codeSetzenNachricht(alt: string, hash: string, zeit: number): string {
  return `aequitas-umzug-code-setzen-v1|chain:${CHAIN}|${alt.toLowerCase()}|${hash}|${zeit}`;
}

export function antragNachricht(n: string, alt: string, neu: string, zeit: number): string {
  return `aequitas-umzug-v1|chain:${CHAIN}|${n}|${alt.toLowerCase()}|${neu.toLowerCase()}|${zeit}`;
}

export function widerrufNachricht(n: string, neu: string, angekuendigt: number): string {
  return `aequitas-umzug-widerruf-v1|chain:${CHAIN}|${n}|${neu.toLowerCase()}|${angekuendigt}`;
}

/** Fuer den Coordinator: die neue Wallet gehoert dem Aufrufer. */
export function startNachricht(neu: string, nonce: string): string {
  return `aequitas-umzug-start-v1|chain:${CHAIN}|${neu.toLowerCase()}|${nonce}`;
}

async function unterschreibe(signer: AequitasSigner, text: string): Promise<string | null> {
  const roh = await signer.signMessage(text);
  try {
    const sig = ethers.Signature.from(roh).serialized.toLowerCase();
    return ethers.verifyMessage(text, sig).toLowerCase() === signer.address.toLowerCase() ? sig : null;
  } catch {
    return null;
  }
}

/** Die Unterschrift fuer den Koerper: {sig} (EIP-191) oder {pq_pub, pq_sig}
 *  (Tresor, ML-DSA-65) -- genau eins, wie die Kette es verlangt. */
export async function kontoUnterschrift(
  u: Unterzeichner,
  text: string,
): Promise<{ sig: string } | { pq_pub: string; pq_sig: string } | null> {
  if (istTresorUnterzeichner(u)) {
    const s = u.unterschreibe(text);
    return s ? { pq_pub: s.pub, pq_sig: s.sig } : null;
  }
  const sig = await unterschreibe(u, text);
  return sig ? { sig } : null;
}

export interface UmzugOffen {
  nullifier: string;
  alt: string;
  neu: string;
  angekuendigt: number;
  freiAb: number;
  /** Nicht mehr widerrufbar (schon ein Widerruf im letzten Jahr). */
  fest: boolean;
}

export interface UmzugStand {
  aktivAb: number;
  /** Ab wann die Kette Tresor-Unterschriften am Umzug annimmt (0 = noch nicht / unbekannt). */
  pqAb: number;
  /** Seit wann ein Code hinterlegt ist (0 = keiner). */
  codeSeit: number;
  offen: UmzugOffen | null;
}

const zahl = (x: unknown) => (typeof x === 'number' && Number.isSafeInteger(x) && x >= 0 ? x : 0);

/** Stand beim Knoten fuer diese Wallet -- null bei Fehler. */
export async function umzugStand(wallet: string, fetchFn: typeof fetch = fetch): Promise<UmzugStand | null> {
  try {
    const r = await fetchFn(`${API_BASE}/umzug?wallet=${encodeURIComponent(wallet.toLowerCase())}`);
    if (!r.ok) return null;
    const j: any = await r.json();
    const o = j?.offen;
    const offen =
      o && ADRESSE.test(o.alt) && ADRESSE.test(o.neu) && NULLIFIER.test(o.nullifier)
        ? { nullifier: o.nullifier, alt: o.alt, neu: o.neu, angekuendigt: zahl(o.angekuendigt), freiAb: zahl(o.frei_ab), fest: o.fest === true }
        : null;
    // MaxInt64 (schlafend) ist keine sichere Zahl: dann 0 wie "unbekannt".
    return { aktivAb: zahl(j?.aktiv_ab), pqAb: zahl(j?.pq_unterschrift_ab), codeSeit: zahl(j?.code_seit), offen };
  } catch {
    return null;
  }
}

export interface Ergebnis {
  ok: boolean;
  meldung?: string;
  sofort?: boolean;
  freiAb?: number;
}

async function senden(pfad: string, body: unknown, fetchFn: typeof fetch): Promise<Ergebnis & { roh?: any }> {
  try {
    const r = await fetchFn(`${API_BASE}${pfad}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    let j: any = null;
    try {
      j = await r.json();
    } catch {
      /* Statuscode reicht */
    }
    if (!r.ok) {
      const t = typeof j?.error === 'string' ? knotenText(j.error) : `HTTP ${r.status}`;
      return { ok: false, meldung: t };
    }
    return { ok: true, roh: j };
  } catch (e: any) {
    return { ok: false, meldung: fehlerMeldung(e) };
  }
}

/** Den Hash des Codes fuer die eigene Wallet auf der Kette hinterlegen. */
export async function codeHinterlegen(
  signer: Unterzeichner,
  code: string,
  fetchFn: typeof fetch = fetch,
  jetztS: () => number = () => Math.floor(Date.now() / 1000)
): Promise<Ergebnis> {
  const normal = codeNormal(code);
  if (!normal) return { ok: false, meldung: 'code' };
  const wallet = signer.address.toLowerCase();
  const hash = codeHash(wallet, normal);
  const zeit = jetztS();
  const u = await kontoUnterschrift(signer, codeSetzenNachricht(wallet, hash, zeit));
  if (!u) return { ok: false, meldung: 'unterschrift' };
  const r = await senden('/umzug/code', { wallet, code_hash: hash, zeit, ...u }, fetchFn);
  return { ok: r.ok, meldung: r.meldung };
}

/** Was der Coordinator bei /umzug bescheinigt (Form geprueft). */
export interface UmzugBescheinigung {
  alt: string;
  nullifier: string;
  zeit: number;
  modus: 'test' | 'real';
  bescheinigung: string[];
  /** streng: auch ohne Code moeglich; einfach: nur mit Code (Kette: umzug.go). */
  pruefung: 'streng' | 'einfach';
}

export function bescheinigungAusAntwort(j: any): UmzugBescheinigung | null {
  if (!j || j.status !== 'bescheinigt') return null;
  const e = Array.isArray(j.bescheinigung) ? j.bescheinigung : [];
  if (!ADRESSE.test(j.alt) || !NULLIFIER.test(j.nullifier) || !Number.isSafeInteger(j.zeit) || j.zeit <= 0) return null;
  if (j.modus !== 'test' && j.modus !== 'real') return null;
  if (j.pruefung !== 'streng' && j.pruefung !== 'einfach') return null;
  // Audit B1 (14.11.2026): seit Biometrie #118 haengt der Coordinator auch
  // "pq:<ed25519>:<ml-dsa-65>" an (fest 6.686 Zeichen). Bis 1.20.0 verwarf die
  // App deshalb die ganze Antwort -- kein Umzug mehr. Jetzt in genau dieser
  // Form, hoechstens 17 (wie die Kette), unveraendert an die Kette.
  const v3 = /^v3k?:[0-9a-zA-Z.:_x]{1,600}$/;
  const pq = /^pq:[0-9a-f]{64}:[0-9a-f]{6618}$/;
  if (e.length === 0 || e.length > 51 || !e.every((x: unknown) => typeof x === 'string' && (v3.test(x) || pq.test(x)))) {
    return null;
  }
  const anzahlPQ = e.filter((x: string) => x.startsWith('pq:')).length;
  if (anzahlPQ > 17 || e.length - anzahlPQ > 34 || anzahlPQ === e.length) return null;
  return { alt: j.alt, nullifier: j.nullifier, zeit: j.zeit, modus: j.modus, bescheinigung: e, pruefung: j.pruefung };
}

/**
 * Ablehnungen der Kette und des Knotens (umzug.go) in einen Text-Schluessel
 * uebersetzen, damit der Mensch eine verstaendliche Meldung in seiner Sprache
 * sieht statt "rejected: umzug_code: 0x…". Unbekanntes: null (dann bleibt
 * die Meldung, wie sie kam).
 */
export type UmzugGrundSchluessel =
  | 'umzug.codeFalsch'
  | 'umzug.codeEinmal'
  | 'umzug.nurMitCode'
  | 'umzug.grundOffen'
  | 'umzug.grundJahr'
  | 'umzug.grundAbgelaufen'
  | 'umzug.grundFest'
  | 'umzug.grundBeendet'
  | 'umzug.grundZuViele';

export function umzugGrundSchluessel(meldung: string | undefined): UmzugGrundSchluessel | null {
  const m = meldung ?? '';
  const regel = /\b(umzug_[a-z_]+)\b/.exec(m)?.[1];
  switch (regel) {
    case 'umzug_code':
      return 'umzug.codeFalsch';
    case 'umzug_code_fest':
      return 'umzug.codeEinmal';
    case 'umzug_pruefung':
      return 'umzug.nurMitCode';
    case 'umzug_offen':
      return 'umzug.grundOffen';
    case 'umzug_jahresgrenze':
      return 'umzug.grundJahr';
    case 'umzug_zeit':
    case 'umzug_bescheinigung':
      return 'umzug.grundAbgelaufen';
    case 'umzug_fest':
      return 'umzug.grundFest';
    case 'umzug_nicht_offen':
      return 'umzug.grundBeendet';
  }
  if (/too many requests/i.test(m)) return 'umzug.grundZuViele';
  return null;
}

/** Lehnt die Kette einen weiteren Code ab (umzug_code_fest: ein Code je
 *  Wallet, nicht aenderbar -- Regeln vom 08.11.2026)? */
export function codeSchonDa(meldung: string | undefined): boolean {
  return /\bumzug_code_fest\b/.test(meldung ?? '');
}

/** Den Umzug bei der Kette beantragen -- mit Code sofort, sonst 14 Tage. */
export async function antragEinreichen(
  signer: Unterzeichner,
  b: UmzugBescheinigung,
  code: string | null,
  fetchFn: typeof fetch = fetch
): Promise<Ergebnis> {
  const neu = signer.address.toLowerCase();
  let normal: string | null = null;
  if (code && code.trim()) {
    normal = codeNormal(code);
    if (!normal) return { ok: false, meldung: 'code' };
  }
  // Ohne Code nimmt die Kette nur eine streng gepruefte Bescheinigung.
  if (!normal && b.pruefung !== 'streng') return { ok: false, meldung: 'nur_mit_code' };
  const u = await kontoUnterschrift(signer, antragNachricht(b.nullifier, b.alt, neu, b.zeit));
  if (!u) return { ok: false, meldung: 'unterschrift' };
  const r = await senden(
    '/umzug/antrag',
    { neu, alt: b.alt, nullifier: b.nullifier, zeit: b.zeit, modus: b.modus, bescheinigung: b.bescheinigung, pruefung: b.pruefung, code: normal ?? '', ...u },
    fetchFn
  );
  if (!r.ok) return { ok: false, meldung: r.meldung };
  return { ok: true, sofort: r.roh?.sofort === true, freiAb: zahl(r.roh?.frei_ab) };
}

/** Die alte Wallet widerruft einen offenen Umzug. */
export async function widerrufen(signer: Unterzeichner, o: UmzugOffen, fetchFn: typeof fetch = fetch): Promise<Ergebnis> {
  const alt = signer.address.toLowerCase();
  if (alt !== o.alt) return { ok: false, meldung: 'fremd' };
  const u = await kontoUnterschrift(signer, widerrufNachricht(o.nullifier, o.neu, o.angekuendigt));
  if (!u) return { ok: false, meldung: 'unterschrift' };
  const r = await senden(
    '/umzug/widerruf',
    { alt, neu: o.neu, nullifier: o.nullifier, angekuendigt: o.angekuendigt, ...u },
    fetchFn
  );
  return { ok: r.ok, meldung: r.meldung };
}

// Uebergabe von der Aufnahme (biometric-capture, zweck=umzug) an
// app/umzug.tsx -- nur im Speicher, einmal lesbar.
let uebergabe: { status: string; bescheinigung: UmzugBescheinigung | null } | null = null;

export function umzugErgebnisMerken(status: string, bescheinigung: UmzugBescheinigung | null): void {
  uebergabe = { status, bescheinigung };
}

export function umzugErgebnisNehmen(): { status: string; bescheinigung: UmzugBescheinigung | null } | null {
  const u = uebergabe;
  uebergabe = null;
  return u;
}

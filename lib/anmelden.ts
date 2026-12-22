// „Mit Aequitas anmelden“ v1 (aequitas-chain docs/ANMELDEN_MIT_AEQUITAS.md).
//
// Eine Seite zeigt einen QR-Code oder Link:
//
//   aequitasapp://anmelden?ursprung=https%3A%2F%2Fforum.example&nonce=<32 hex>&bis=<unix>&rueckweg=%2Faequitas%2Fanmelden
//
// Die App prueft ihn VOR jeder Anzeige (fail-closed), zeigt gross, bei wem man
// sich anmeldet und dass die Seite die Adresse sieht, und unterschreibt erst
// nach „Anmelden“ eine Nachricht nach EIP-4361 (Sign-In with Ethereum). Den
// Text baut die App selbst aus den geprueften Teilen -- die Seite liefert nie
// fertigen Text. Die Unterschrift geht per POST nur an ursprung + rueckweg,
// also genau an die angezeigte Seite: nur HTTPS, keine Weiterleitungen, keine
// IP-Adressen, kein Heimnetz.
//
// Die Seite prueft mit der Bibliothek sdk/anmelden (Aequitas-Repo): Form,
// Domain, Nonce (nur einmal), Zeit, Unterschrift und is_human beim Knoten.
// Pruefvektoren in beiden Repos halten den Text gleich.
//
// Ehrlich: v1 zeigt der Seite die Adresse (Guthaben und Ueberweisungen sind
// auf der Kette oeffentlich). Ein Pseudonym je Seite kommt mit v2.

import { ethers } from 'ethers';
import { istAequitasChainId } from './kette';
import { leseBegrenzt } from './ketteLive';
import { knotenText } from './quantenS';
import type { AequitasSigner } from './signer';

export const AUSSAGE = 'Mit Aequitas anmelden: ein Mensch, ein Konto. Die Seite sieht diese Adresse.';
export const LINK_MAX = 1024;
export const GUELTIG_MAX_S = 600;
export const ANTWORT_MAX = 4096;
export const ZEITLIMIT_MS = 15_000;

export interface Aufgabe {
  /** https://host[:port], klein geschrieben, ASCII (IDN als xn--). */
  ursprung: string;
  /** 32 Hex, klein. */
  nonce: string;
  /** Unix-Sekunden. */
  bis: number;
  /** Pfad auf demselben Ursprung, beginnt mit genau einem '/'. */
  rueckweg: string;
}

const FELDER = ['ursprung', 'nonce', 'bis', 'rueckweg'] as const;
const URSPRUNG = /^https:\/\/([a-z0-9.-]{1,253})(?::([1-9][0-9]{0,4}))?$/;
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const NONCE = /^[0-9a-f]{32}$/;
const BIS = /^[1-9][0-9]{0,11}$/;
const RUECKWEG = /^\/[A-Za-z0-9._~\-/]{0,199}$/;
// Namen, die nie im oeffentlichen Netz stehen: keine Anmeldung ins Heimnetz.
const NICHT_OEFFENTLICH = ['.localhost', '.local', '.internal', '.home.arpa', '.lan', '.intranet', '.corp', '.private'];

/** Hostname im oeffentlichen DNS: mindestens zwei Teile, keine IP, kein Heimnetz. */
export function hostGueltig(h: string): boolean {
  if (h.length > 253 || h === 'localhost' || NICHT_OEFFENTLICH.some((e) => h.endsWith(e))) return false;
  const teile = h.split('.');
  if (teile.length < 2 || !teile.every((t) => LABEL.test(t))) return false;
  // Letzter Teil mit Buchstaben: schliesst IPv4 und Zahlenformen aus.
  return /[a-z]/.test(teile[teile.length - 1]);
}

export function ursprungGueltig(u: unknown): u is string {
  if (typeof u !== 'string') return false;
  const m = URSPRUNG.exec(u);
  if (!m || !hostGueltig(m[1])) return false;
  if (m[2] !== undefined) {
    const port = Number(m[2]);
    if (port > 65535 || port === 443) return false; // 443 wird weggelassen (eine Schreibweise)
  }
  return true;
}

export function rueckwegGueltig(r: unknown): r is string {
  if (typeof r !== 'string' || !RUECKWEG.test(r) || r.includes('//')) return false;
  return r.split('/').every((s) => s !== '.' && s !== '..');
}

/** Domain nach EIP-4361: host[:port]. */
export function domain(a: Aufgabe): string {
  return a.ursprung.slice('https://'.length);
}

export function ziel(a: Aufgabe): string {
  return a.ursprung + a.rueckweg;
}

/** Die Aufgabe aus den Parametern eines Deep Links (expo-router) -- oder null.
 *  Jedes Feld genau einmal (ein doppeltes kommt als Liste), kein fremdes Feld. */
export function aufgabeAusParametern(p: Record<string, unknown>, jetzt: number): Aufgabe | null {
  if (!p || typeof p !== 'object') return null;
  const schluessel = Object.keys(p).filter((k) => p[k] !== undefined);
  if (schluessel.length !== FELDER.length || !FELDER.every((f) => typeof p[f] === 'string')) return null;
  const ursprung = p.ursprung as string;
  const nonce = p.nonce as string;
  const bisText = p.bis as string;
  const rueckweg = p.rueckweg as string;
  if (!ursprungGueltig(ursprung) || !NONCE.test(nonce) || !BIS.test(bisText) || !rueckwegGueltig(rueckweg)) return null;
  const bis = Number(bisText);
  if (!Number.isSafeInteger(bis) || bis <= jetzt || bis > jetzt + GUELTIG_MAX_S) return null;
  return { ursprung, nonce, bis, rueckweg };
}

/** Die Aufgabe aus einem gescannten Text `aequitasapp://anmelden?...` -- oder null. */
export function aufgabeAusLink(text: unknown, jetzt: number): Aufgabe | null {
  if (typeof text !== 'string' || text.length > LINK_MAX) return null;
  const m = /^aequitasapp:\/\/anmelden\?([^#]*)$/.exec(text);
  if (!m) return null;
  const p: Record<string, string> = {};
  for (const teil of m[1].split('&')) {
    const i = teil.indexOf('=');
    if (i <= 0) return null;
    let k: string;
    let v: string;
    try {
      k = decodeURIComponent(teil.slice(0, i));
      v = decodeURIComponent(teil.slice(i + 1));
    } catch {
      return null;
    }
    if (Object.prototype.hasOwnProperty.call(p, k)) return null; // doppelt
    p[k] = v;
  }
  return aufgabeAusParametern(p, jetzt);
}

/** RFC 3339 ohne Millisekunden, wie die Bibliothek der Seiten. */
export function isoZeit(s: number): string {
  return new Date(s * 1000).toISOString().replace(/\.000Z$/, 'Z');
}

/** Die Nachricht nach EIP-4361, Byte fuer Byte wie sdk/anmelden (nachricht). */
export function nachricht(a: Aufgabe, adresse: string, chainId: number, ausgestellt: number): string {
  if (!istAequitasChainId(chainId)) throw new Error('Chain-ID nicht im Aequitas-Netz');
  return (
    `${domain(a)} wants you to sign in with your Ethereum account:\n` +
    `${ethers.getAddress(adresse)}\n\n` +
    `${AUSSAGE}\n\n` +
    `URI: ${ziel(a)}\n` +
    `Version: 1\n` +
    `Chain ID: ${chainId}\n` +
    `Nonce: ${a.nonce}\n` +
    `Issued At: ${isoZeit(ausgestellt)}\n` +
    `Expiration Time: ${isoZeit(a.bis)}`
  );
}

export type AnmeldeErgebnis = { ok: true } | { ok: false; grund: 'abgelaufen' | 'unterschrift' | 'netz' | 'abgelehnt'; text?: string };

export type Senden = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Unterschreiben und an die Seite schicken. Vorher: Aufgabe noch gueltig;
 * danach: Unterschrift stammt wirklich von dieser Adresse (sonst wird nichts
 * gesendet). POST nur an ziel(a), ohne Weiterleitung, mit Zeitlimit; die
 * Antwort wird hoechstens ANTWORT_MAX Bytes gelesen.
 */
export async function anmelden(
  signer: AequitasSigner,
  a: Aufgabe,
  chainId: number,
  o: { jetzt?: number; senden?: Senden } = {},
): Promise<AnmeldeErgebnis> {
  const jetzt = o.jetzt ?? Math.floor(Date.now() / 1000);
  if (a.bis <= jetzt) return { ok: false, grund: 'abgelaufen' };
  const text = nachricht(a, signer.address, chainId, jetzt);
  let sig: string;
  try {
    sig = ethers.Signature.from(await signer.signMessage(text)).serialized.toLowerCase();
    if (ethers.verifyMessage(text, sig).toLowerCase() !== signer.address.toLowerCase()) return { ok: false, grund: 'unterschrift' };
  } catch {
    return { ok: false, grund: 'unterschrift' };
  }
  const senden = o.senden ?? ((url: string, init: RequestInit) => fetch(url, init));
  const ab = new AbortController();
  const uhr = setTimeout(() => ab.abort(), ZEITLIMIT_MS);
  try {
    const res = await senden(ziel(a), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nachricht: text, sig }),
      redirect: 'error',
      credentials: 'omit',
      signal: ab.signal,
    });
    const roh = await leseBegrenzt(res, ANTWORT_MAX);
    let d: any = null;
    try {
      d = roh ? JSON.parse(roh) : null;
    } catch {
      d = null;
    }
    if (res.ok && d?.ok === true) return { ok: true };
    const grund = typeof d?.fehler === 'string' ? knotenText(d.fehler) : typeof d?.error === 'string' ? knotenText(d.error) : `HTTP ${res.status}`;
    return { ok: false, grund: 'abgelehnt', text: grund };
  } catch {
    return { ok: false, grund: 'netz' };
  } finally {
    clearTimeout(uhr);
  }
}

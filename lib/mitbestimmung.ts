// Mitbestimmung Stufe 1: Meinungsbild (aequitas-chain
// x/humanity/keeper/mitbestimmung.go, docs/MITBESTIMMUNG_STUFE1.md).
//
// Eine Stimme je Mensch, noch NICHT bindend. Jeder verifizierte Mensch kann
// eine Frage stellen, Fragen unterstuetzen und abstimmen; die Kette prueft
// alles selbst. Stimmen sind in Stufe 1 OEFFENTLICH (mit Adresse auf der
// Kette) -- die App sagt das vor jeder Stimme, und die unterschriebene
// Nachricht sagt es auch.
//
// Die Nachrichten muessen Byte fuer Byte denen der Kette entsprechen, sonst
// scheitert die Unterschrift. Prüfvektoren aus dem Go-Code halten das fest
// (lib/__tests__/mitbestimmung.test.ts). Antworten des Knotens sind fremde
// Daten: sie werden nur in Form gebracht, mit festen Grenzen.

import { ethers } from 'ethers';
import type { AequitasSigner } from './signer';
import { knotenText } from './quantenS';

// Wie in mitbestimmung.go.
export const TITEL_MAX = 120;
export const TEXT_MAX = 1000;
export const TAGE_MIN = 7;
export const TAGE_MAX = 30;
export const ZAHL_MAX = 1_000_000;
export const SEITE_MAX = 100;
export type FrageArt = 'janein' | 'zahl';
export type FrageStatus = 'vorgeschlagen' | 'laufend' | 'beendet';
export const WAHL_JA = 'ja';
export const WAHL_NEIN = 'nein';
export const WAHL_ENTHALTUNG = 'enthaltung';

const ADRESSE = /^0x[0-9a-f]{40}$/;
const ID = /^[0-9a-f]{32}$/;

// ------------------------------------------------------------ Text wie normText

// Go strings.TrimSpace (unicode.IsSpace): ASCII-Leerraum, U+0085, U+00A0 und
// die Zs/Zl/Zp-Zeichen -- aber NICHT U+FEFF (das trimmt JavaScripts trim()).
const GO_LEERRAUM = new Set([
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0x85, 0xa0, 0x1680,
  0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a,
  0x2028, 0x2029, 0x202f, 0x205f, 0x3000,
]);

function goTrim(zeichen: string[]): string[] {
  let a = 0;
  let b = zeichen.length;
  while (a < b && GO_LEERRAUM.has(zeichen[a].codePointAt(0)!)) a++;
  while (b > a && GO_LEERRAUM.has(zeichen[b - 1].codePointAt(0)!)) b--;
  return zeichen.slice(a, b);
}

/** Ein Durchgang von normText (unternehmen_verzeichnis.go): Steuerzeichen,
 *  DEL und '|' werden Leerzeichen, Leerraum an den Enden weg, hoechstens max
 *  Zeichen (Unicode-Zeichen, nicht UTF-16-Einheiten). */
function normEinmal(s: string, max: number): string {
  // Einzelne Ersatzhaelften wuerden in Go zu U+FFFD -- hier ebenso.
  const sauber = s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '�');
  const zeichen = Array.from(sauber).map((c) => {
    const p = c.codePointAt(0)!;
    return p < 0x20 || p === 0x7f || c === '|' ? ' ' : c;
  });
  const t = goTrim(zeichen);
  return (t.length > max ? t.slice(0, max) : t).join('');
}

/** normText bis zum Fixpunkt: die Kette verlangt text == normText(text). Nach
 *  dem Kuerzen kann am Ende Leerraum stehen, der beim naechsten Durchgang
 *  wegfiele -- deshalb so lange, bis sich nichts mehr aendert. */
export function normFrageText(s: string, max: number): string {
  let a = typeof s === 'string' ? s : '';
  for (let i = 0; i < 8; i++) {
    const b = normEinmal(a, max);
    if (b === a) return a;
    a = b;
  }
  return a;
}

// ------------------------------------------------------------ Nachrichten

export function textHash(s: string): string {
  return ethers.sha256(ethers.toUtf8Bytes(s)).slice(2);
}

export function frageStellenNachricht(
  von: string, titel: string, text: string, art: FrageArt, min: number, max: number, tage: number, zeit: number,
): string {
  return `Aequitas: Frage stellen\nVon: ${von}\nTitel: ${titel}\nText-Hash: ${textHash(text)}\nArt: ${art}\nSpanne: ${min}-${max}\nTage: ${tage}\nZeit: ${zeit}`;
}

export function frageUnterstuetzenNachricht(id: string, mensch: string, zeit: number): string {
  return `Aequitas: Frage unterstuetzen\nFrage: ${id}\nMensch: ${mensch}\nZeit: ${zeit}`;
}

export function stimmeNachricht(id: string, mensch: string, wahl: string, zeit: number): string {
  return `Aequitas: Stimme (oeffentlich)\nFrage: ${id}\nMensch: ${mensch}\nWahl: ${wahl}\nZeit: ${zeit}`;
}

/** Die ID, die die Kette der Frage gibt (frageID). */
export function frageID(
  von: string, titel: string, text: string, art: FrageArt, min: number, max: number, tage: number, zeit: number,
): string {
  return textHash(frageStellenNachricht(von, titel, text, art, min, max, tage, zeit)).slice(0, 32);
}

// ------------------------------------------------------------ Pruefungen wie die Kette

const ganz = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x);

/** frageFormGueltig: Ja/Nein ohne Spanne; Zahl mit 0 <= min < max <= 1.000.000; 7-30 Tage. */
export function frageFormGueltig(art: string, min: number, max: number, tage: number): boolean {
  if (!ganz(tage) || tage < TAGE_MIN || tage > TAGE_MAX || !ganz(min) || !ganz(max)) return false;
  if (art === 'janein') return min === 0 && max === 0;
  if (art === 'zahl') return min >= 0 && min < max && max <= ZAHL_MAX;
  return false;
}

/** wahlGueltig: ja/nein/enthaltung bzw. eine ganze Zahl in der Spanne, ohne
 *  fuehrende Nullen oder Pluszeichen (die Kette vergleicht die Schreibweise). */
export function wahlGueltig(art: FrageArt, wahl: string, min: number, max: number): boolean {
  if (wahl === WAHL_ENTHALTUNG) return true;
  if (art === 'janein') return wahl === WAHL_JA || wahl === WAHL_NEIN;
  if (!/^(0|-?[1-9][0-9]{0,15})$/.test(wahl)) return false;
  const z = Number(wahl);
  return Number.isSafeInteger(z) && String(z) === wahl && z >= min && z <= max;
}

// ------------------------------------------------------------ Stand vom Knoten

export interface FrageErgebnis {
  ja: number;
  nein: number;
  enthaltung: number;
  median: number | null;
  stimmen: number;
}

export interface Frage {
  id: string;
  von: string;
  titel: string;
  text: string;
  art: FrageArt;
  min: number;
  max: number;
  tage: number;
  gestellt: number;
  unterstuetzer: number;
  beginn: number;
  ende: number;
  status: FrageStatus;
  ergebnis: FrageErgebnis;
}

export interface Stimme {
  mensch: string;
  wahl: string;
  zeit: number;
}

export interface MitbestimmungStand {
  /** Ab wann die Kette Fragen und Stimmen annimmt (0 = noch nicht / unbekannt). */
  aktivAb: number;
  /** Unterstuetzer, ab denen eine Frage zur Abstimmung kommt. */
  schwelle: number;
  fragen: Frage[];
  gesamt: number;
  seite: number;
}

const zahl = (x: unknown) => (ganz(x) && x >= 0 ? x : 0);
const text = (x: unknown, max: number) => (typeof x === 'string' ? x.slice(0, max) : '');

function ergebnisLesen(e: any): FrageErgebnis {
  return {
    ja: zahl(e?.ja),
    nein: zahl(e?.nein),
    enthaltung: zahl(e?.enthaltung),
    median: ganz(e?.median) ? e.median : null,
    stimmen: zahl(e?.stimmen),
  };
}

/** Eine Frage aus der Antwort des Knotens -- null, wenn sie nicht in Form ist. */
export function frageLesen(f: any): Frage | null {
  if (!f || typeof f !== 'object' || !ID.test(f.id) || !ADRESSE.test(f.von)) return null;
  if (f.art !== 'janein' && f.art !== 'zahl') return null;
  if (f.status !== 'vorgeschlagen' && f.status !== 'laufend' && f.status !== 'beendet') return null;
  const min = zahl(f.min);
  const max = zahl(f.max);
  const tage = zahl(f.tage);
  if (!frageFormGueltig(f.art, min, max, tage)) return null;
  const titel = text(f.titel, TITEL_MAX * 2);
  if (!titel) return null;
  return {
    id: f.id, von: f.von, titel, text: text(f.text, TEXT_MAX * 2), art: f.art, min, max, tage,
    gestellt: zahl(f.gestellt), unterstuetzer: zahl(f.unterstuetzer), beginn: zahl(f.beginn), ende: zahl(f.ende),
    status: f.status, ergebnis: ergebnisLesen(f.ergebnis),
  };
}

/** Der Stand vom Knoten in Form gebracht. aktiv_ab ist im Schlaf
 *  math.MaxInt64 -- in JavaScript keine sichere Zahl, also 0 (= nicht aktiv). */
export function standLesen(d: any): MitbestimmungStand | null {
  if (!d || typeof d !== 'object') return null;
  const fragen = Array.isArray(d.fragen)
    ? d.fragen.slice(0, SEITE_MAX).map(frageLesen).filter((f: Frage | null): f is Frage => f !== null)
    : [];
  return {
    aktivAb: ganz(d.aktiv_ab) && d.aktiv_ab > 0 ? d.aktiv_ab : 0,
    schwelle: zahl(d.schwelle),
    fragen,
    gesamt: zahl(d.gesamt),
    seite: zahl(d.seite),
  };
}

/** Die oeffentlichen Stimmen einer Frage (eine Seite). */
export function stimmenLesen(d: any): Stimme[] {
  const l = d?.frage?.stimmen;
  if (!Array.isArray(l)) return [];
  const out: Stimme[] = [];
  for (const s of l.slice(0, SEITE_MAX)) {
    if (s && ADRESSE.test(s.m) && typeof s.w === 'string' && s.w.length <= 20 && ganz(s.z)) {
      out.push({ mensch: s.m, wahl: s.w, zeit: s.z });
    }
  }
  return out;
}

export function istAktiv(stand: MitbestimmungStand | null, jetzt: number): boolean {
  return !!stand && stand.aktivAb > 0 && jetzt >= stand.aktivAb;
}

// ------------------------------------------------------------ Auftraege

/** Unterschreiben und pruefen, dass die Unterschrift wirklich von dieser
 *  Adresse stammt (fail-closed: sonst null, nichts wird gesendet). */
export async function unterschreibe(signer: AequitasSigner, nachricht: string): Promise<string | null> {
  const roh = await signer.signMessage(nachricht);
  try {
    const sig = ethers.Signature.from(roh).serialized.toLowerCase();
    return ethers.verifyMessage(nachricht, sig).toLowerCase() === signer.address.toLowerCase() ? sig : null;
  } catch {
    return null;
  }
}

export type Senden = (pfad: string, koerper: Record<string, unknown>) => Promise<{ ok?: boolean; id?: string; error?: string }>;

export type Ergebnis = { ok: true; id: string } | { ok: false; fehler: string };

function antwort(d: { ok?: boolean; id?: string; error?: string } | null | undefined): Ergebnis {
  if (d?.ok === true && typeof d.id === 'string' && ID.test(d.id)) return { ok: true, id: d.id };
  return { ok: false, fehler: typeof d?.error === 'string' && d.error ? knotenText(d.error, 300) : 'unbekannter Fehler' };
}

const jetztSek = () => Math.floor(Date.now() / 1000);

export interface NeueFrage {
  titel: string;
  text: string;
  art: FrageArt;
  min: number;
  max: number;
  tage: number;
}

/** Eine Frage stellen. Titel und Text werden vorher so normalisiert, wie die
 *  Kette sie speichert -- unterschrieben wird genau das, was gespeichert wird. */
export async function frageStellen(signer: AequitasSigner, f: NeueFrage, senden: Senden, zeit = jetztSek()): Promise<Ergebnis> {
  const von = signer.address.toLowerCase();
  const titel = normFrageText(f.titel, TITEL_MAX);
  const txt = normFrageText(f.text, TEXT_MAX);
  const min = f.art === 'janein' ? 0 : f.min;
  const max = f.art === 'janein' ? 0 : f.max;
  if (!ADRESSE.test(von) || !titel || !frageFormGueltig(f.art, min, max, f.tage)) return { ok: false, fehler: 'form' };
  const sig = await unterschreibe(signer, frageStellenNachricht(von, titel, txt, f.art, min, max, f.tage, zeit));
  if (!sig) return { ok: false, fehler: 'unterschrift' };
  return antwort(await senden('/mitbestimmung/frage', { wallet: von, titel, text: txt, art: f.art, min, max, tage: f.tage, zeit, sig }));
}

export async function unterstuetzen(signer: AequitasSigner, id: string, senden: Senden, zeit = jetztSek()): Promise<Ergebnis> {
  const m = signer.address.toLowerCase();
  if (!ADRESSE.test(m) || !ID.test(id)) return { ok: false, fehler: 'form' };
  const sig = await unterschreibe(signer, frageUnterstuetzenNachricht(id, m, zeit));
  if (!sig) return { ok: false, fehler: 'unterschrift' };
  return antwort(await senden('/mitbestimmung/unterstuetzen', { wallet: m, id, zeit, sig }));
}

/** Abstimmen. Die Stimme ist oeffentlich und bis zum Ende aenderbar. */
export async function abstimmen(signer: AequitasSigner, frage: Frage, wahl: string, senden: Senden, zeit = jetztSek()): Promise<Ergebnis> {
  const m = signer.address.toLowerCase();
  if (!ADRESSE.test(m) || !ID.test(frage.id) || !wahlGueltig(frage.art, wahl, frage.min, frage.max)) return { ok: false, fehler: 'form' };
  const sig = await unterschreibe(signer, stimmeNachricht(frage.id, m, wahl, zeit));
  if (!sig) return { ok: false, fehler: 'unterschrift' };
  return antwort(await senden('/mitbestimmung/stimme', { wallet: m, id: frage.id, wahl, zeit, sig }));
}

/** Anteile in Prozent (gerundet) fuer die Anzeige; ohne Stimmen 0. */
export function anteile(e: FrageErgebnis): { ja: number; nein: number; enthaltung: number } {
  const n = e.ja + e.nein + e.enthaltung;
  if (n === 0) return { ja: 0, nein: 0, enthaltung: 0 };
  return { ja: Math.round((e.ja * 100) / n), nein: Math.round((e.nein * 100) / n), enthaltung: Math.round((e.enthaltung * 100) / n) };
}

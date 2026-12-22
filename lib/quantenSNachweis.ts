// Quantengeld Variante S: der Nachweis nach dem Ende (aequitas
// forschung/quantengeld/DEZENTRAL.md 17, R7) -- in der App nachgerechnet.
//
// Ist ein Token eingeloest oder tot und ist das Ende final, legt jeder
// Validator seinen Abschnitt offen: die gesalzenen Werte (Basis, Wert,
// Stellen-Bit je Stelle), die Salze der Stichprobe, die Messergebnisse der
// Inhaberin, Bindung d, Wahl c und die Stelle der Anmeldung. Die App rechnet
// daraus -- genau wie quantenSNachweisePruefen im Knoten (gegen den Pruefvektor
// getestet) -- Blaetter, Wurzel und Proben nach, gegen die Wurzel und Proben
// der Ausgabe, die die Annahmestelle VOR dem Anmelden von der Kette gelesen hat,
// und zaehlt Treffer und Fehler.
//
// Das zeigt: genau diese Praeparation war bei der Ausgabe festgelegt, so viele
// Messfehler gab es. Es zeigt NICHT, dass ein Quantenrechner gemessen hat.
import { ethers } from 'ethers';
import { CHAIN_ID, QuantenSFehler, abschnitt, kanonisch, merkleWurzel, mitArt, probeHashV2, unterschriftVon, type QuantenSArt } from './quantenS';
import { ABSCHNITT_MAX, apiPruefen, holeJson, type Umgebung, type ValidatorAngabe } from './quantenSInhaberin';
import { probeTeilHash, pruefsumme } from './quantenSStelle';

const DOM = 'aequitas-quanten-s-nachweis-v1';
const SALZ_BITS = 124n;
const HEX64 = /^[0-9a-f]{64}$/;
const BITS = /^[01]+$/;

/** Jeder Fehler dieser Datei nennt seine Art (Nr. 140 Teil 2b, Arten in lib/quantenS.ts). */
function fehler(text: string, art: QuantenSArt): never {
  throw new QuantenSFehler(text, art);
}

/** QuantenSNachweis (quanten_s_nachweis.go), Felder in der Reihenfolge des Knotens. */
export interface Nachweis {
  dom: string;
  k: string;
  n: number;
  t: number;
  x: number;
  von: number;
  bis: number;
  validator: string;
  validatoren: string[];
  wurzel: string;
  proben: string[];
  werte: string[];
  salze: string[];
  x_inhaberin: string;
  d?: string;
  c?: number;
  stelle?: number;
  zeit: number;
  sig: string;
}

export interface NachweisBericht {
  k: string;
  n: number;
  v: number;
  wurzel: string;
  proben: string[];
  wurzel_gegen: '' | 'kette';
  stichprobe: [number, number];
  basen_bekannt: number;
  treffer: number;
  fehler: number;
  stelle?: number;
  stellen_uneinheitlich?: boolean;
  treffer_stelle: number;
  fehler_stelle: number;
}

const FELDER = 'bis,dom,k,n,proben,salze,sig,t,validator,validatoren,von,werte,wurzel,x,x_inhaberin,zeit';

/** quantenSNachweisNachricht: JSON wie Go (feste Reihenfolge, omitempty fuer d, c, stelle), ohne sig. */
export function nachweisNachricht(n: Nachweis): string {
  const o: Record<string, unknown> = {
    dom: n.dom, k: n.k, n: n.n, t: n.t, x: n.x, von: n.von, bis: n.bis, validator: n.validator, validatoren: n.validatoren,
    wurzel: n.wurzel, proben: n.proben, werte: n.werte, salze: n.salze, x_inhaberin: n.x_inhaberin,
  };
  if (n.d) o.d = n.d;
  if (n.c !== undefined && n.c !== null) o.c = n.c;
  if (n.stelle !== undefined && n.stelle !== null) o.stelle = n.stelle;
  o.zeit = n.zeit;
  o.sig = '';
  const h = ethers.sha256(ethers.toUtf8Bytes(JSON.stringify(o))).slice(2);
  return `${DOM}|chain:${CHAIN_ID}|${n.validator}|${n.k}|${n.x}|${h}`;
}

const TEXTE = ['dom', 'k', 'validator', 'wurzel', 'x_inhaberin', 'sig'] as const;
const ZAHLEN = ['n', 't', 'x', 'von', 'bis', 'zeit'] as const;
const LISTEN = ['validatoren', 'proben', 'werte', 'salze'] as const;
const ganzOderLeer = (w: unknown) => w === undefined || w === null || Number.isSafeInteger(w);

/**
 * Streng wie DisallowUnknownFields: nur bekannte Felder, Pflichtfelder
 * vorhanden, und jedes Feld mit dem Typ des Knotens: Texte, ganze Zahlen,
 * Listen von Texten; d ein Text, c und stelle ganze Zahlen, die drei auch
 * leer (fehlt oder null). Ein Feld mit anderem Typ ist ein Fehler der Art
 * antwort, nie ein TypeError beim Pruefen.
 */
export function nachweisLesen(roh: unknown): Nachweis {
  if (!roh || typeof roh !== 'object' || Array.isArray(roh)) fehler('Nachweis: kein Objekt', 'antwort');
  const keys = Object.keys(roh as object);
  const pflicht = FELDER.split(',');
  if (pflicht.some((f) => !keys.includes(f)) || keys.some((f) => !pflicht.includes(f) && f !== 'd' && f !== 'c' && f !== 'stelle')) fehler('Nachweis: Felder', 'antwort');
  const o = roh as Record<string, unknown>;
  const typenStimmen =
    TEXTE.every((f) => typeof o[f] === 'string') &&
    ZAHLEN.every((f) => Number.isSafeInteger(o[f])) &&
    LISTEN.every((f) => Array.isArray(o[f]) && (o[f] as unknown[]).every((w) => typeof w === 'string')) &&
    (o.d === undefined || o.d === null || typeof o.d === 'string') &&
    ganzOderLeer(o.c) &&
    ganzOderLeer(o.stelle);
  if (!typenStimmen) fehler('Nachweis: Typen', 'antwort');
  return roh as Nachweis;
}

/** K gibt der Aufrufer: 64 Hexziffern in Kleinbuchstaben, sonst ein Fehler der Art eingabe. */
function kPruefen(K: string): void {
  if (!HEX64.test(K)) fehler('K hat nicht die Form eines Tokens', 'eingabe');
}

/** quantenSNachweisePruefen: alle Validatoren zusammen, optional gegen Wurzel und Proben der Ausgabe. */
export function nachweisePruefen(K: string, validatoren: string[], nw: Nachweis[], soll: string | null, sollProben: string[] | null): NachweisBericht {
  const v = validatoren.length;
  if (v === 0 || nw.length !== v) fehler(`${nw.length} Nachweise fuer ${v} Validatoren`, 'eingabe');
  // K gibt der Aufrufer, n kommt aus der Antwort des ersten Validators.
  kPruefen(K);
  const n = nw[0].n;
  if (!Number.isInteger(n) || n < 2 || n > 16384) fehler('Nachweis: n ausserhalb von 2 bis 16384', 'antwort');
  const ber: NachweisBericht = { k: K, n, v, wurzel: '', proben: [], wurzel_gegen: '', stichprobe: [0, 0], basen_bekannt: 0, treffer: 0, fehler: 0, treffer_stelle: 0, fehler_stelle: 0 };
  const blaetter: string[] = [];
  const werte: bigint[] = [];
  const xs: number[] = [];
  const dBits: number[] = new Array(n).fill(-1);
  const teile: [string[], string[]] = [[], []];
  let stelle = -2;
  let wahl = -2;
  const grenze = 1n << (SALZ_BITS + 2n);
  nw.forEach((a, j) => {
    const x = j + 1;
    const ab = abschnitt(n, v, x);
    if (a.dom !== DOM || a.k !== K || a.n !== n || a.x !== x || !ab || a.von !== ab.von || a.bis !== ab.bis) fehler(`Nachweis ${x}: K, n oder Abschnitt passen nicht`, 'pruefung');
    if (a.validator !== validatoren[j] || !kanonisch(a.sig) || !unterschriftVon(nachweisNachricht(a), a.sig, validatoren[j])) fehler(`Nachweis ${x}: nicht von Validator ${validatoren[j]} unterschrieben`, 'pruefung');
    const laenge = ab.bis - ab.von;
    if (!Array.isArray(a.werte) || a.werte.length !== laenge || !Array.isArray(a.salze) || a.salze.length !== 2 || a.x_inhaberin.length !== laenge) fehler(`Nachweis ${x}: Laengen`, 'antwort');
    if (j > 0 && (a.wurzel !== nw[0].wurzel || a.proben.join(',') !== nw[0].proben.join(',') || a.validatoren.join(',') !== validatoren.join(','))) {
      fehler(`Nachweis ${x}: Wurzel, Proben oder Validatoren anders als bei Validator 1`, 'pruefung');
    }
    if (!BITS.test(a.x_inhaberin)) fehler(`Nachweis ${x}: x`, 'antwort');
    let da: string | null = null;
    if (a.d || (a.c !== undefined && a.c !== null)) {
      if (!a.d || a.d.length !== laenge || !BITS.test(a.d) || (a.c !== 0 && a.c !== 1)) fehler(`Nachweis ${x}: Bindung oder Wahl`, 'antwort');
      if (wahl === -2) wahl = a.c!;
      else if (wahl !== a.c) fehler('die Nachweise nennen verschiedene Wahlen', 'pruefung');
      da = a.d;
    }
    if (a.stelle !== undefined && a.stelle !== null) {
      if (a.stelle !== 0 && a.stelle !== 1) fehler(`Nachweis ${x}: Stelle`, 'antwort');
      if (stelle === -2) stelle = a.stelle;
      else if (stelle !== a.stelle) ber.stellen_uneinheitlich = true;
    }
    const stellen: [number[], number[]] = [[], []];
    a.werte.forEach((wh, i) => {
      if (typeof wh !== 'string' || !/^[0-9a-f]{1,33}$/.test(wh)) fehler(`Nachweis ${x}: Wert ${i}`, 'antwort');
      const w = BigInt('0x' + wh);
      if (w >= grenze) fehler(`Nachweis ${x}: Wert ${i}`, 'antwort');
      blaetter.push(pruefsumme(K, ab.von + i, w));
      werte.push(w);
      stellen[Number((w >> 2n) & 1n)].push(ab.von + i);
      if (da) dBits[ab.von + i] = Number(da[i]);
    });
    for (let i = 0; i < laenge; i++) xs.push(Number(a.x_inhaberin[i]));
    for (const s of [0, 1] as const) {
      if (!HEX64.test(a.salze[s])) fehler(`Nachweis ${x}: Salz`, 'antwort');
      teile[s].push(probeTeilHash(K, s, x, a.salze[s], stellen[s]));
      ber.stichprobe[s] += stellen[s].length;
    }
  });
  ber.wurzel = mitArt('antwort', () => merkleWurzel(blaetter));
  if (ber.wurzel !== nw[0].wurzel) fehler('die Werte ergeben nicht die Wurzel, die der Validator nennt', 'pruefung');
  ber.proben = [mitArt('antwort', () => probeHashV2(K, 0, teile[0])), mitArt('antwort', () => probeHashV2(K, 1, teile[1]))];
  if (nw[0].proben.length !== 2 || ber.proben[0] !== nw[0].proben[0] || ber.proben[1] !== nw[0].proben[1]) fehler('Werte und Salze ergeben nicht die Proben, die der Validator nennt', 'pruefung');
  if (soll !== null) {
    if (ber.wurzel !== soll) fehler('BEFUND: die offengelegte Praeparation ergibt nicht die Wurzel der Ausgabe', 'pruefung');
    ber.wurzel_gegen = 'kette';
  }
  if (sollProben !== null && (sollProben.length !== 2 || sollProben[0] !== ber.proben[0] || sollProben[1] !== ber.proben[1])) {
    fehler('BEFUND: die offengelegten Salze ergeben nicht die Proben der Ausgabe', 'pruefung');
  }
  if (ber.stellen_uneinheitlich) stelle = -2;
  werte.forEach((w, i) => {
    if (stelle < 0 || wahl < 0 || dBits[i] < 0) return;
    const basis = dBits[i] ^ stelle ^ wahl;
    const u = Number(w & 1n);
    const t = Number((w >> 1n) & 1n);
    ber.basen_bekannt++;
    if (basis === u) {
      ber.treffer++;
      if (xs[i] !== t) ber.fehler++;
      if (Number((w >> 2n) & 1n) === stelle) {
        ber.treffer_stelle++;
        if (xs[i] !== t) ber.fehler_stelle++;
      }
    }
  });
  if (stelle >= 0) ber.stelle = stelle;
  return ber;
}

/**
 * nachweisAbwarten: von jedem Validator den Nachweis holen (bis er ihn nach
 * der Finalitaet herausgibt, hoechstens maxMs) und gegen Wurzel und Proben der
 * Ausgabe pruefen. Scheitert ein Versuch mit einem QuantenSFehler (Netz,
 * Antwort, Form des Nachweises), fragt es nach 10 s noch einmal. Laeuft die
 * Zeit ab, kommt der Fehler des letzten Versuchs mit seiner Art; nur wenn der
 * Validator zuletzt ohne Fehler noch nichts herausgab (HTTP 404), heisst es,
 * er lege (noch) nicht offen (Art kette). Eine andere Antwort ohne Fehler als
 * 200 und 404 (etwa 201) ist ein Fehler der Antwort. Hat K nicht die Form
 * eines Tokens, scheitert es vor der ersten Anfrage (Art eingabe).
 */
export async function nachweisAbwarten(u: Umgebung, K: string, validatoren: ValidatorAngabe[], wurzel: string, proben: string[], maxMs: number): Promise<NachweisBericht> {
  kPruefen(K);
  const ende = u.jetzt() + maxMs;
  const nw: Nachweis[] = [];
  for (const v of validatoren) {
    let zuletzt: unknown = null; // der Fehler des letzten Versuchs, sonst null
    for (;;) {
      try {
        const { status, json } = await holeJson(u, `${apiPruefen(v.api)}/quanten-w/validator/nachweis?k=${K}`, ABSCHNITT_MAX);
        if (status === 200) {
          nw.push(nachweisLesen(json));
          break;
        }
        if (status !== 404) fehler(`Nachweis: HTTP ${status} statt 200 oder 404`, 'antwort');
        zuletzt = null;
      } catch (e) {
        if (!(e instanceof QuantenSFehler)) throw e;
        zuletzt = e;
      }
      if (u.jetzt() >= ende) {
        if (zuletzt !== null) throw zuletzt;
        fehler('Nachweis: der Validator legt (noch) nicht offen', 'kette');
      }
      await u.warten(10_000);
    }
  }
  return nachweisePruefen(K, validatoren.map((v) => v.adresse.trim().toLowerCase()), nw, wurzel, proben);
}

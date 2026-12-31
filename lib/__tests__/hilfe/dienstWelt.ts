// Nachgebauter Dienst der Validatoren und nachgebaute Kette fuer die Tests der
// Ausgabe (quantenSDienstAusgabe.test.ts) und der Zahlung (quantenSZahlung.test.ts).
// Der Dienst prueft wie der Knoten: Unterschriften, Basen oeffnen, derselbe
// Auftrag bringt dieselben Werte, ein anderer zu demselben K wird abgewiesen.
import { ethers } from 'ethers';
import { abschnitt, adresseVon, basenHash, pubVon, unterschriftVon } from '../../quantenS';
import { WalletGesperrt } from '../../quantenSAutomatik';
import { paketAbschnittAus, sAusgabeNachricht } from '../../quantenSAusgeberRunde';
import { vormerkNachricht, type AusgabeWege, type Freigabe } from '../../quantenSDienstAusgabe';
import type { Speicher, Umgebung } from '../../quantenSInhaberin';
import { AUFTRAG_ALT, auftragNachricht, basenOeffnen } from '../../quantenSPraepAuftrag';
import { drbg } from '../../quantenSPraepTresor';
import { antwortBauen, antwortUnterschreiben, bestaetigen, oeffnungFuerStelle, stellenBit, zerlegen, type AbschnittTresor, type Antwort } from '../../quantenSPraeparieren';

export const API = 'https://knoten.test/api';
export const JETZT = 1_800_000_000;
export const AUSGEBER = '99'.repeat(32);
export const VAL = ['61', '62', '63', '64', '65'].map((b) => b.repeat(32));
export const DECKUNG = 3_000_000;
/** Deckung und Pfand (Deckung + 10 %) */
export const BEDARF = 6_300_000;
export const stelle = (b: string) => ({ adresse: adresseVon(b.repeat(32)), schluessel: pubVon(b.repeat(32)) });
export const STELLEN: Freigabe['stellen'] = [stelle('31'), stelle('32')];

export type Merkspeicher = Speicher & { daten: Map<string, string> };

export interface Welt {
  u: Umgebung & { speicher: Merkspeicher; ablage: Merkspeicher };
  w: AusgabeWege;
  f: Freigabe;
  zeit: number;
  gemessen: boolean;
  /** Fehler der Messung: jede passende Stelle falsch */
  kaputt: boolean;
  /** Die Validatoren verschweigen ihre Fehler in der Zaehlung: Der Token wird ausgegeben, besteht seine Stichprobe aber nie. */
  verschwiegen: boolean;
  guthaben: number;
  mensch: boolean;
  /** Uhr des Knotens geht so viele Sekunden anders als die des Geraets */
  knotenUhr: number;
  /** So viele Sekunden liegt der neueste Block des Knotens hinter seiner Uhr */
  rueckstand: number;
  /** lebende Token im Netz, die nicht in `kette` stehen */
  andere: number;
  gesperrt: boolean;
  schluessel: string;
  kette: Map<string, Record<string, any>>;
  ausgaben: Record<string, any>[];
  /** verbrauchte Messungen (je K und Validator hoechstens eine) */
  messungen: number;
  anfragen: string[];
  /** faengt eine Anfrage ab: vor dem Dienst (davor), nach ihm (danach) oder aendert die Antwort */
  stoeren: (nr: number, url: string) => 'davor' | 'danach' | ((o: any) => unknown) | null;
  /** wirft beim Schreiben oder Loeschen Nr. n (jeweils gezaehlt ueber beide Speicher) */
  schreibfehler: number;
  /** der Schreibfehler kommt erst, nachdem der Wert schon steht */
  schreibenDanach: boolean;
  schreibzahl: number;
  loeschfehler: number;
  loeschzahl: number;
  annahme: (q: any) => number;
  /** Rechnet wie der Knoten: Besteht x (Bits als Text) an Stelle b, gegen die Werte der Validatoren und Bindung und Wahl auf der Kette? */
  besteht: (k: string, b: number, x: string) => boolean;
}

export function welt(v = 1): Welt {
  const w = { zeit: JETZT, gemessen: true, kaputt: false, verschwiegen: false, guthaben: 10_000_000, mensch: true, knotenUhr: 0, rueckstand: 0, andere: 0, gesperrt: false, schluessel: AUSGEBER, kette: new Map(), ausgaben: [], messungen: 0,
    anfragen: [], stoeren: () => null, schreibfehler: 0, schreibenDanach: false, schreibzahl: 0, loeschfehler: 0, loeschzahl: 0, annahme: () => 200 } as unknown as Welt;
  const speicher = (): Merkspeicher => {
    const daten = new Map<string, string>();
    return {
      daten,
      lesen: async (k) => daten.get(k) ?? null,
      schreiben: async (k, x) => {
        const ende = ++w.schreibzahl === w.schreibfehler;
        if (!ende || w.schreibenDanach) daten.set(k, x);
        if (ende) throw new Error('App beendet');
      },
      loeschen: async (k) => {
        if (++w.loeschzahl === w.loeschfehler) throw new Error('App beendet');
        daten.delete(k);
      },
    };
  };
  const schluessel = VAL.slice(0, v);
  const eintraege = new Map<string, { auftrag: string; q: any; antwort: Antwort; tresor: AbschnittTresor }>();
  const dienst = (i: number, weg: string, q: any): { status: number; o: unknown } => {
    const ich = schluessel[i];
    const nein = (error: string) => ({ status: 409, o: { error: `rejected: ${error}` } });
    if (weg === 'schluessel') return { status: 200, o: { validator: adresseVon(ich), schluessel: pubVon(ich) } };
    if (weg === 'vormerken') {
      if (Object.keys(q).sort().join() !== 'basen,basen_verschluesselt,inhaberin,n,praeger,praeger_sig,validatoren,x,zeit' || q.basen !== '') return nein('Form');
      if (!unterschriftVon(vormerkNachricht(q.praeger, q.n, q.x, q.validatoren, q.basen_verschluesselt, q.inhaberin, q.zeit), q.praeger_sig, q.praeger)) return nein('Unterschrift');
      if (Math.abs(q.zeit - w.zeit) > 600) return nein('Zeit');
      basenOeffnen(ich, q.basen_verschluesselt, q.n, q.validatoren, q.x, q.inhaberin);
      return { status: 200, o: { validator: adresseVon(ich), x: q.x, status: w.gemessen ? 'gemessen' : 'wartet' } };
    }
    const id = `${q.k}|${i}`;
    const e = eintraege.get(id);
    if (weg === 'abschnitt') {
      const m = auftragNachricht(q);
      if (!unterschriftVon(m, q.praeger_sig, q.praeger) || q.probe_art !== 2) return nein('Auftrag');
      if (q.zeit < w.zeit - AUFTRAG_ALT) return nein('Zeit');
      if (e) return e.auftrag === m ? { status: 200, o: e.antwort } : nein('schon ein anderer Auftrag fuer dieses K');
      const y = [...basenOeffnen(ich, q.basen_verschluesselt, q.n, q.validatoren, q.x, q.inhaberin)].map(Number);
      const z = drbg(ethers.sha256(ethers.toUtf8Bytes(id)).slice(2));
      w.messungen++;
      const bits = (n: number) => Array.from(z(n), (b) => b & 1);
      const uu = bits(y.length);
      const t = bits(y.length);
      const x = uu.map((b, j) => (b === y[j] ? (w.kaputt ? 1 - t[j] : t[j]) : (j * 7) % 2));
      const a = abschnitt(q.n, q.validatoren.length, q.x)!;
      const st = (b: number) => ({ adresse: q.stellen[b], pub: q.stellen_schluessel[b] });
      const g = antwortBauen(ich, { K: q.k, x: q.x, t: q.t, von: a.von, bis: a.bis, schluessel: q.schluessel, stellen: [st(0), st(1)],
        inhaberin: { adresse: q.inhaberin, pub: q.inhaberin_schluessel }, basenHash: basenHash(q.basen_verschluesselt) }, { y, u: uu, t, x }, z);
      if (w.verschwiegen) {
        const { validator: _v, sig: _s, ...ohne } = g.antwort;
        g.antwort = antwortUnterschreiben(ich, { ...ohne, zaehlung: ohne.zaehlung!.map(([treffer]) => [treffer, 0]) });
      }
      eintraege.set(id, { auftrag: m, q, ...g });
      return { status: 200, o: g.antwort };
    }
    if (weg === 'bestaetigen') {
      if (!e) return nein('kein Abschnitt zu diesem K');
      const b = bestaetigen(q, { schluessel: ich, k: q.k, n: e.q.n, t: e.q.t, tol: e.q.tol, x: e.q.x, zeit: e.q.zeit, praeger: e.q.praeger, validatoren: e.q.validatoren, werte: e.tresor.werte, koeff: e.tresor.koeff, probeV2: true });
      return { status: 200, o: { validator: adresseVon(ich), anker: '', bestaetigung: b.sig } };
    }
    throw new Error(`Dienst ${weg}`);
  };
  const kette = (url: string, koerper: any): { status: number; o: unknown } => {
    if (url === `${API}/status`) return { status: 200, o: { quanten_w: { probe_v2_ab: JETZT - 10 } } };
    if (url === `${API}/health/combined`) return { status: 200, o: { chain: { neuester_block_zeit: w.zeit + w.knotenUhr - w.rueckstand } } };
    if (url === `${API}/quanten-w/stand`) return { status: 200, o: { aktiv: true, token_s: w.andere + w.kette.size, stand: w.zeit + w.knotenUhr } };
    const note = url.match(/\/note\?k=([0-9a-f]{64})$/);
    if (note) return w.kette.has(note[1]) ? { status: 200, o: w.kette.get(note[1]) } : { status: 404, o: {} };
    if (url === `${API}/quanten-w/s_ausgeben`) {
      const q = koerper.quanten_w;
      const m = sAusgabeNachricht(koerper.wallet, q.k, q.n, q.t, q.wurzel, q.validatoren, q.proben, q.annahme, q.inhaber, q.deckung, koerper.zeit, q.tol, q.probe_art);
      if (!unterschriftVon(m, q.wallet_sig, koerper.wallet)) return { status: 409, o: { error: 'Unterschrift' } };
      const status = w.annahme(q);
      if (status !== 200) return { status, o: { error: 'abgelehnt' } };
      if (w.kette.has(q.k)) return { status: 409, o: { error: 'quanten_w_doppelt' } };
      w.ausgaben.push(koerper);
      w.kette.set(q.k, { k: q.k, art: 's', n: q.n, t: q.t, v: q.validatoren.length, tol: q.tol, inhaber: q.inhaber, stellen: q.annahme, gebunden: false, gewaehlt: false, fehl: 0,
        probe_art: q.probe_art, wurzel: q.wurzel, proben: q.proben, deckung: q.deckung });
      return { status: 200, o: { ok: true } };
    }
    throw new Error(`Kette ${url}`);
  };
  const fetchFn = (async (url: string, init?: RequestInit) => {
    w.anfragen.push(url);
    const st = w.stoeren(w.anfragen.length, url);
    if (st === 'davor') throw new Error('Netz');
    const koerper = init?.body ? JSON.parse(init.body as string) : null;
    const val = url.match(/^https:\/\/v(\d)\.test\/api\/quanten-w\/validator\/([a-z-]+)(?:\?k=([0-9a-f]{64}))?$/);
    const oeffnung = url.match(/^https:\/\/v(\d)\.test\/api\/quanten-w\/validator\/oeffnung\?k=([0-9a-f]{64})&b=([01])$/);
    let a: { status: number; o: unknown };
    if (oeffnung) {
      // Erst nach der Wahl, nur fuer die Stelle aus dem Auftrag.
      const [x, k, b] = [Number(oeffnung[1]), oeffnung[2], Number(oeffnung[3])];
      const e = eintraege.get(`${k}|${x - 1}`);
      const s = e && { adresse: e.q.stellen[b], pub: e.q.stellen_schluessel[b] };
      a = e && s && w.kette.get(k)?.gewaehlt === true
        ? { status: 200, o: { oeffnung: oeffnungFuerStelle(s, k, b, x, e.antwort.von, e.antwort.bis, e.tresor.werte, e.tresor.salze[b], drbg('0f'.repeat(32))) } }
        : { status: 409, o: { error: 'noch nicht final' } };
    } else if (val?.[2] === 'fuer-inhaberin') {
      const e = eintraege.get(`${val[3]}|${Number(val[1]) - 1}`);
      a = e && w.kette.has(val[3]) ? { status: 200, o: paketAbschnittAus(e.antwort) } : { status: 409, o: {} };
    } else a = val ? dienst(Number(val[1]) - 1, val[2], koerper) : kette(url, koerper);
    if (st === 'danach') throw new Error('Netz');
    const o = typeof st === 'function' ? st(JSON.parse(JSON.stringify(a.o))) : a.o;
    return { ok: a.status === 200, status: a.status, text: async () => (typeof o === 'string' ? o : JSON.stringify(o)) } as unknown as Response;
  }) as unknown as typeof fetch;
  w.u = { fetchFn, speicher: speicher(), ablage: speicher(), zufall: drbg('1a'.repeat(32)), apiBasis: API, warten: async () => {}, jetzt: () => w.zeit * 1000 };
  w.w = {
    wallet: { entsperren: async () => {
      if (w.gesperrt) throw new WalletGesperrt();
      return { privateKey: '0x' + w.schluessel };
    } },
    kontostand: async () => w.guthaben,
    istMensch: async () => w.mensch,
  };
  w.besteht = (k, b, x) => {
    const st = w.kette.get(k)!;
    let falsch = 0;
    for (let i = 0; i < v; i++) {
      const e = eintraege.get(`${k}|${i}`)!;
      e.tresor.werte.forEach((wert, j) => {
        const [basis, bit] = zerlegen(wert);
        const p = e.antwort.von + j;
        if (stellenBit(wert) === b && (Number(st.d[p]) ^ b ^ st.c) === basis && Number(x[p]) !== bit) falsch++;
      });
    }
    return falsch === 0;
  };
  w.f = { deckung: DECKUNG, stellen: STELLEN, validatoren: schluessel.map((s, i) => ({ adresse: adresseVon(s), api: `https://v${i + 1}.test/api` })) };
  return w;
}
